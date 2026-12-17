import http.client
import json
from pathlib import Path
import tempfile
import threading
import unittest

from health_journal.assistant import grounded_answer, observation_summaries
from health_journal.cloud import CloudAI
from health_journal.rubrics import audit_draft
from health_journal.server import create_server
from health_journal.store import Store
from health_journal.validation import AppError
from tests.test_cloud import FAKE_KEY, FOOD, REPORT
from tests.test_core import adult, record


class SafetyRubricsAndRetrievalTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory(prefix="health-rubric-test-")
        self.addCleanup(self.temp.cleanup)
        self.store = Store(Path(self.temp.name) / "vault")
        self.cloud = CloudAI(self.store)
        self.cloud.configure({"provider": "openai", "model": "synthetic-vision", "vision": True, "api_key": FAKE_KEY, "revision": self.cloud.revision})

    def test_multifield_retrieval_matches_department_notes_and_english_terms(self):
        cardio = self.store.save_record(record("visit", title="春季复查", department="心内科", date="2026-01-10", data={"conclusion": "建议继续监测 LDL 水平"}))
        allergy_symptom = self.store.save_record(record("symptom", title="皮肤起疹", department="皮肤科", date="2026-01-12", data={"severity": 3, "status": "resolved", "triggers": "吃海鲜后半小时"}))
        unrelated = self.store.save_record(record("visit", title="眼科常规", department="眼科", date="2026-01-15", data={"conclusion": "视力稳定"}))
        all_records = self.store.records()

        by_dept = grounded_answer("上次心内科复查医生写了什么", all_records)
        self.assertEqual(by_dept["sources"][0]["id"], cardio["id"])
        self.assertNotIn(unrelated["id"], [item["id"] for item in by_dept["sources"]])

        by_en = grounded_answer("LDL 相关的记录", all_records)
        self.assertEqual(by_en["sources"][0]["id"], cardio["id"])

        by_trigger = grounded_answer("海鲜引起的反应", all_records)
        self.assertEqual(by_trigger["sources"][0]["id"], allergy_symptom["id"])

    def test_deterministic_observation_summaries_respect_unit_lab_and_verification(self):
        first = self.store.save_record(record("observation", title="低密度脂蛋白", date="2026-01-01", verification="verified", data={"value": 3.8, "comparator": "=", "unit": "mmol/L", "lab": "A院", "reference_low": 0.0, "reference_high": 3.4}))
        second = self.store.save_record(record("observation", title="低密度脂蛋白", date="2026-02-01", verification="verified", data={"value": 3.1, "comparator": "=", "unit": "mmol/L", "lab": "A院", "reference_low": 0.0, "reference_high": 3.4}))
        unverified = self.store.save_record(record("observation", title="低密度脂蛋白", date="2026-02-15", verification="pending", data={"value": 9.9, "comparator": "=", "unit": "mmol/L", "lab": "A院"}))
        other_lab = self.store.save_record(record("observation", title="低密度脂蛋白", date="2026-02-20", verification="verified", data={"value": 120.0, "comparator": "=", "unit": "mg/dL", "lab": "B院", "reference_low": 0.0, "reference_high": 130.0}))

        stats = observation_summaries([first, second, unverified, other_lab])
        self.assertEqual(len(stats), 2)
        lab_a = next(item for item in stats if item["lab"] == "A院")
        self.assertEqual(lab_a["count"], 2)
        self.assertEqual(lab_a["excluded"], 1)
        self.assertEqual(lab_a["delta_prev"], -0.7)
        self.assertIn("-0.7", lab_a["text"])
        self.assertIn("排除 1 条", lab_a["text"])

        answer = grounded_answer("低密度脂蛋白最近变化怎么样", self.store.records())
        self.assertTrue(any(section["heading"] == "指标数值汇总（程序计算）" for section in answer["sections"]))

    def test_selective_record_disclosure_and_replace_approval(self):
        keep = self.store.save_record(record("observation", title="空腹血糖", date="2026-01-01", verification="verified", data={"value": 5.4, "comparator": "=", "unit": "mmol/L", "lab": "A院", "reference_low": 3.9, "reference_high": 6.1}))
        sensitive = self.store.save_record(record("visit", title="私密心理门诊", department="精神心理科", date="2026-01-05", data={"conclusion": "私密内容不应外发"}))

        initial = self.cloud.prepare({"task": "chat", "text": "整理最近记录", "include_records": True})
        self.assertEqual({item["id"] for item in initial["candidate_records"]}, {keep["id"], sensitive["id"]})
        self.assertIn("私密心理门诊", initial["text"])

        refined = self.cloud.prepare({
            "task": "chat", "text": "整理最近记录", "include_records": True,
            "record_ids": [keep["id"]], "replace_approval_id": initial["approval_id"],
        })
        self.assertEqual(refined["selected_record_ids"], [keep["id"]])
        self.assertIn("空腹血糖", refined["text"])
        self.assertIn("deterministic_stats", refined["text"])
        self.assertNotIn("私密心理门诊", refined["text"])
        self.assertNotIn("私密内容不应外发", refined["text"])
        self.assertEqual(len(self.cloud.pending), 1)

        with self.assertRaises(AppError):
            self.cloud.run({"approval_id": initial["approval_id"], "confirm": True})

        empty_choice = self.cloud.prepare({
            "task": "chat", "text": "整理最近记录", "include_records": True,
            "record_ids": [], "replace_approval_id": refined["approval_id"],
        })
        self.assertEqual(empty_choice["selected_record_ids"], [])
        self.assertNotIn("空腹血糖", empty_choice["text"])
        self.assertNotIn("deterministic_stats", empty_choice["text"])

        with self.assertRaises(AppError):
            self.cloud.prepare({
                "task": "chat", "text": "整理最近记录", "include_records": True,
                "record_ids": ["11111111-1111-4111-8111-111111111111"], "replace_approval_id": empty_choice["approval_id"],
            })
        self.assertIn(empty_choice["approval_id"], self.cloud.pending)

    def test_explicit_style_preference_updates_system_prompt(self):
        self.store.set_setting("assistant_style", "doctor_prep")
        consent = self.cloud.prepare({"task": "chat", "text": "帮我准备复诊"})
        self.assertEqual(consent["style"], "doctor_prep")
        self.assertIn("复诊提问导向", consent["system_prompt"])
        concise = self.cloud.prepare({"task": "chat", "text": "帮我准备复诊", "style": "concise"})
        self.assertIn("简洁要点", concise["system_prompt"])

    def test_rubric_allergen_conflict_and_negation(self):
        profile = adult(allergies=["花生", "牛奶"])
        risky = {**FOOD, "suggestions": ["早餐可以加一把烤花生和温牛奶"]}
        audit_risky = audit_draft("breakfast", risky, profile=profile)
        codes = [item["code"] for item in audit_risky["warnings"]]
        self.assertIn("allergen_conflict", codes)
        self.assertIn("花生", audit_risky["warnings"][0]["message"])

        safe = {**FOOD, "suggestions": ["注意避免花生，并选择不含牛奶的饮品"]}
        audit_safe = audit_draft("breakfast", safe, profile=profile)
        self.assertNotIn("allergen_conflict", [item["code"] for item in audit_safe["warnings"]])

    def test_rubric_overreach_and_clinical_diet_and_red_flag(self):
        profile = adult(clinical_diet=True, diet_notes="低嘌呤医嘱")
        urgent_symptom = record("symptom", title="胸痛", data={"severity": 8, "status": "ongoing", "red_flags": True})
        bad = {**FOOD, "summary": "综合来看已经确诊为高尿酸，建议自行停药并有85%概率复发。", "suggestions": ["继续观察"]}
        audit = audit_draft("breakfast", bad, profile=profile, records=[urgent_symptom])
        codes = {item["code"] for item in audit["warnings"]}
        self.assertEqual(codes, {"urgent_red_flag", "clinical_diet_boundary", "overreach_claim"})

        cautious = {**FOOD, "summary": "本整理不确诊疾病，不预测患病概率，请勿自行停药。", "suggestions": ["带原件咨询医生"]}
        audit_ok = audit_draft("chat", cautious, profile=adult(), records=[])
        self.assertEqual(audit_ok["warnings"], [])

    def test_rubric_document_excerpt_grounding_checks_text_and_skips_images(self):
        submitted_txt = json.dumps({"task": "document", "user_text": "", "document_text": "空腹血糖 5.0 mmol/L\n参考范围 3.9-6.1"}, ensure_ascii=False)
        draft = {**REPORT, "excerpts": [
            {"title": "血糖", "quote": "空腹血糖 5.0 mmol/L", "location": "第1行", "department": "内分泌科"},
            {"title": "编造指标", "quote": "肌酐 999 umol/L", "location": "第2行", "department": "肾内科"},
        ]}
        txt_audit = audit_draft("document", draft, provenance={"source": {"mime": "text/plain"}, "submitted_text": submitted_txt})
        self.assertEqual(txt_audit["unmatched_excerpts"], [1])
        self.assertIn("excerpt_unmatched", [item["code"] for item in txt_audit["warnings"]])

        submitted_img = json.dumps({"task": "document", "user_text": "请帮我整理图片", "document_text": ""}, ensure_ascii=False)
        img_audit = audit_draft("document", draft, provenance={"source": {"mime": "image/jpeg"}, "submitted_text": submitted_img})
        self.assertEqual(img_audit["unmatched_excerpts"], [])
        self.assertNotIn("excerpt_unmatched", [item["code"] for item in img_audit["warnings"]])

    def test_http_assistant_prefs_and_state_safety_checks(self):
        server = create_server(Path(self.temp.name) / "http-vault", 0)
        self.addCleanup(server.server_close)
        server.store.profile(adult(allergies=["花生"]))
        server.store.save_analysis("breakfast", {**FOOD, "suggestions": ["加点花生酱"]}, {"provider": "synthetic", "endpoint": "offline", "model": "synthetic", "source": None, "submitted_text": "{}"})
        thread = threading.Thread(target=server.serve_forever, daemon=True)
        thread.start()
        self.addCleanup(server.shutdown)
        port = server.server_address[1]
        headers = {"Host": f"127.0.0.1:{port}", "X-Journal-Token": server.token, "Content-Type": "application/json"}

        conn = http.client.HTTPConnection("127.0.0.1", port, timeout=5)
        conn.request("PUT", "/api/assistant/prefs", body=json.dumps({"style": "concise"}), headers=headers)
        resp = conn.getresponse()
        self.assertEqual(resp.status, 200)
        self.assertEqual(json.loads(resp.read())["style"], "concise")
        conn.close()

        conn = http.client.HTTPConnection("127.0.0.1", port, timeout=5)
        conn.request("PUT", "/api/assistant/prefs", body=json.dumps({"style": "invalid"}), headers=headers)
        resp = conn.getresponse()
        self.assertEqual(resp.status, 400)
        resp.read()
        conn.close()

        conn = http.client.HTTPConnection("127.0.0.1", port, timeout=5)
        conn.request("GET", "/api/state", headers={"Host": f"127.0.0.1:{port}", "X-Journal-Token": server.token})
        resp = conn.getresponse()
        self.assertEqual(resp.status, 200)
        body = json.loads(resp.read())
        conn.close()
        self.assertEqual(body["version"], "1.6.0")
        self.assertEqual(body["assistant_style"], "concise")
        self.assertEqual(body["analyses"][0]["safety_checks"]["warnings"][0]["code"], "allergen_conflict")


if __name__ == "__main__":
    unittest.main()
