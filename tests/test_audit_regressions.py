import contextlib
import copy
import http.client
import io
import json
from pathlib import Path
import tempfile
import unittest
from unittest import mock

from health_journal.assistant import ollama_request
from health_journal.cloud import parse_result
from health_journal.store import Store
from health_journal.validation import AppError
from tests.test_cloud import FOOD, REPORT


class AuditRegressions(unittest.TestCase):
    def setUp(self):
        temporary = tempfile.TemporaryDirectory(prefix="health-audit-synthetic-")
        self.addCleanup(temporary.cleanup)
        self.store = Store(Path(temporary.name) / "vault")

    def test_duplicate_in_same_merge_transaction_keeps_first_name(self):
        result = self.store.merge_documents([("first.txt", b"synthetic"), ("second.txt", b"synthetic")])
        self.assertEqual(result, {"imported": 1, "duplicates": 1})
        self.assertEqual(self.store.documents()[0]["filename"], "first.txt")
        self.assertEqual(len(list(self.store.files.iterdir())), 1)

    def test_merge_checks_existing_attachments_without_nested_connections(self):
        self.store.add_document("old.txt", b"synthetic old")
        original_connection = self.store.connection
        active = False

        @contextlib.contextmanager
        def single_connection():
            nonlocal active
            self.assertFalse(active)
            active = True
            try:
                with original_connection() as database:
                    yield database
            finally:
                active = False

        with mock.patch.object(self.store, "connection", single_connection):
            result = self.store.merge_documents([("new.txt", b"synthetic new"), ("old.txt", b"synthetic old")])
        self.assertEqual(result, {"imported": 1, "duplicates": 1})

    def test_zip_member_limits_both_individual_and_total_bytes(self):
        for limit, remaining in ((4, 20), (20, 4), (0, 0)):
            member = io.BytesIO(b"synthetic test bytes")
            archive = mock.Mock()
            archive.open.return_value = member
            with self.subTest(limit=limit, remaining=remaining), self.assertRaises(AppError) as raised:
                Store._read_zip_member(archive, "manifest.json", limit, remaining)
            self.assertEqual(raised.exception.status, 413)
            self.assertTrue(member.closed)
        archive.open.return_value = io.BytesIO(b"test")
        self.assertEqual(Store._read_zip_member(archive, "entry", 4, 4), b"test")

    def test_zip_read_failure_leaves_empty_vault_unchanged(self):
        backup = self.store.backup()
        with mock.patch.object(Store, "_read_zip_member", side_effect=AppError("synthetic oversized", 413)):
            with self.assertRaises(AppError):
                self.store.restore(backup)
        self.assertEqual(self.store.documents(), [])
        self.assertEqual(self.store.records(), [])
        self.assertEqual(list(self.store.files.iterdir()), [])

    def test_ollama_incomplete_http_response_is_application_error(self):
        response = mock.MagicMock()
        response.__enter__.return_value = response
        response.read.side_effect = http.client.IncompleteRead(b"synthetic partial response")
        opener = mock.Mock()
        opener.open.return_value = response
        with mock.patch("health_journal.assistant.urllib.request.build_opener", return_value=opener):
            with self.assertRaises(AppError) as raised:
                ollama_request("tags")
        self.assertEqual(raised.exception.status, 503)

    def test_model_uppercase_fence_and_explicit_unknown_optional_fields(self):
        food = copy.deepcopy(FOOD)
        food["foods"][0].update(portion=None, confidence=None)
        result = parse_result("```JSON\n" + json.dumps(food) + "\n```", "breakfast")
        self.assertEqual(result["foods"][0]["portion"], "无法从照片确定")
        self.assertEqual(result["foods"][0]["confidence"], "low")
        report = copy.deepcopy(REPORT)
        report["excerpts"][0]["location"] = None
        self.assertEqual(parse_result(json.dumps(report), "document")["excerpts"][0]["location"], "未给出")

    def test_optional_model_fields_do_not_accept_false_or_wrong_types(self):
        for field in ("portion", "confidence"):
            for value in (False, 0, [], {}):
                food = copy.deepcopy(FOOD)
                food["foods"][0][field] = value
                with self.subTest(field=field, value=value), self.assertRaises(AppError):
                    parse_result(json.dumps(food), "breakfast")
