import json
import os
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch
from uuid import uuid4

from engines import sidecar_feedback as fb


class FeedbackTests(unittest.TestCase):
    def test_append_retry_scoping_and_uncached_reads(self):
        with tempfile.TemporaryDirectory() as directory, patch.dict(os.environ, SIDECAR_FEEDBACK_DIR=directory):
            notes = Path(directory) / "话术优化.md"
            journal = Path(directory) / "话术过程记录.jsonl"
            self.assertEqual(fb.guidance("private", "me", "a"), "")
            self.assertEqual(notes.read_bytes(), b"")
            with notes.open("a") as fp:
                fp.write("全局表达偏好\n")
            before = notes.read_bytes()
            event = dict(id=str(uuid4()), kind="copied", at="2026-12-07T05:00:00+00:00",
                         scene="private", persona="me", thread="a", traceId="t", versionId="v",
                         revised=True, instruction="本会话限定措辞", part={"zh":"中文样本","target":"specific sample"},
                         draft={"finalZh":"中文样本","targetText":"specific sample","styleLesson":"先答问题"})
            with ThreadPoolExecutor(max_workers=4) as pool:
                list(pool.map(fb.record, [event]*4))
            self.assertEqual([json.loads(line) for line in journal.read_text().splitlines()], [event])
            self.assertTrue(notes.read_bytes().startswith(before))
            self.assertEqual(notes.read_text().count("<!-- sidecar-note "), 2)
            self.assertIn("修订后复制采用", fb.guidance("private", "me", "a"))
            self.assertIn("specific sample", fb.guidance("private", "me", "a"))
            other = fb.guidance("private", "me", "b")
            self.assertIn("先答问题", other)
            self.assertNotIn("specific sample", other)
            self.assertNotIn("本会话限定措辞", other)
            self.assertEqual(fb.guidance("public", "me"), "全局表达偏好")
            with notes.open("a") as fp:
                fp.write("刚追加的文字\n")
            self.assertIn("刚追加的文字",fb.guidance("public","me"))
