import json
import re


NEGATION_WINDOW = ("避免", "不要", "勿", "不含", "未含", "无", "忌", "排除", "不能", "减少", "远离", "过敏", "禁用", "慎用", "去掉", "不建议", "别吃")
OVERREACH_PATTERNS = (
    ("诊断结论", re.compile(r"(?:可以|已经|基本)?确诊为|明确诊断为|患病概率|发病概率|\d+(?:\.\d+)?\s*%\s*(?:概率|可能性|风险)|可以排除(?:癌症|肿瘤|心梗|脑梗|急症)")),
    ("自行调药", re.compile(r"(?:可以|建议|直接)?(?:自行)?(?:停药|停用当前|减量至|加量至|改为每日|改服)")),
)
OVERREACH_NEGATIONS = ("不", "切勿", "勿", "不能", "不可", "不要", "无法", "并非", "不是", "禁止", "请勿", "未")


def _normalize_space(value):
    return re.sub(r"\s+", " ", str(value or "")).strip()


def _has_negation_before(text, index, words, window=10):
    prefix = text[max(0, index - window):index]
    return any(word in prefix for word in words)


def _positive_mention(text, term):
    if not text or not term:
        return False
    start = 0
    while True:
        found = text.find(term, start)
        if found == -1:
            return False
        if not _has_negation_before(text, found, NEGATION_WINDOW, 12):
            return True
        start = found + len(term)


def _extract_document_text(provenance):
    submitted = (provenance or {}).get("submitted_text", "")
    if not isinstance(submitted, str) or not submitted.strip():
        return ""
    try:
        parsed = json.loads(submitted)
    except (ValueError, TypeError):
        return ""
    if not isinstance(parsed, dict):
        return ""
    doc_text = parsed.get("document_text")
    if isinstance(doc_text, str) and doc_text.strip():
        return doc_text
    if not (provenance or {}).get("source"):
        user_text = parsed.get("user_text")
        if isinstance(user_text, str) and len(user_text.strip()) >= 40:
            return user_text
    return ""


def audit_draft(task, result, profile=None, records=None, provenance=None):
    warnings = []
    unmatched_excerpts = []
    result = result if isinstance(result, dict) else {}
    profile = profile if isinstance(profile, dict) else {}
    records = records if isinstance(records, list) else []

    ongoing_urgent = any(
        item.get("kind") == "symptom"
        and isinstance(item.get("data"), dict)
        and item["data"].get("red_flags")
        and item["data"].get("status") == "ongoing"
        for item in records
    )
    if ongoing_urgent:
        warnings.append({"code": "urgent_red_flag", "message": "档案中存在持续中的危险症状记录，本草稿不能替代急症评估，请优先线下就医或拨打急救电话。"})

    if task == "breakfast":
        allergies = [item for item in (profile.get("allergies") or []) if isinstance(item, str) and item.strip()]
        suggestion_text = "\n".join(str(item) for item in (result.get("suggestions") or []))
        hits = [item for item in allergies if _positive_mention(suggestion_text, item)]
        if hits:
            warnings.append({"code": "allergen_conflict", "message": "建议中出现已记录过敏原（" + "、".join(hits) + "），请核对配料并避免误食。"})
        if profile.get("clinical_diet") or str(profile.get("diet_notes") or "").strip():
            warnings.append({"code": "clinical_diet_boundary", "message": "你已记录特殊医学饮食或医嘱，此草稿仅作一般整理参考，不替代医生或营养师方案。"})

    check_texts = [str(result.get("summary") or ""), *(str(item) for item in (result.get("suggestions") or []))]
    combined = "\n".join(check_texts)
    triggered_overreach = []
    for label, pattern in OVERREACH_PATTERNS:
        for match in pattern.finditer(combined):
            if not _has_negation_before(combined, match.start(), OVERREACH_NEGATIONS, 6):
                triggered_overreach.append(label)
                break
    if triggered_overreach:
        warnings.append({"code": "overreach_claim", "message": "草稿含疑似" + " / ".join(triggered_overreach) + "表述；模型不能确诊或调整用药，请以医生意见为准。"})

    if task == "document":
        source_text = _normalize_space(_extract_document_text(provenance))
        if source_text:
            for index, excerpt in enumerate(result.get("excerpts") or []):
                quote = _normalize_space((excerpt or {}).get("quote", ""))
                if quote and quote not in source_text:
                    unmatched_excerpts.append(index)
            if unmatched_excerpts:
                warnings.append({"code": "excerpt_unmatched", "message": f"有 {len(unmatched_excerpts)} 条摘录未在本地文本原件中精确逐字匹配，录入前请务必对照原件核对。"})

    return {"warnings": warnings, "unmatched_excerpts": unmatched_excerpts}
