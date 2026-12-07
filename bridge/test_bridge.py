import json
from pathlib import Path
import sys
import tempfile
import unittest
from uuid import uuid4

sys.path.insert(0, str(Path(__file__).resolve().parent))
import store  # noqa: E402
import server  # noqa: E402


class BridgeTests(unittest.TestCase):
    def test_sqlite_journal_and_guidance_roundtrip(self):
        with tempfile.TemporaryDirectory() as tmp:
            event = {
                "id": str(uuid4()),
                "at": "2026-12-07T12:00:00+00:00",
                "kind": "copied",
                "scene": "public",
                "persona": "rational",
                "thread": "https://x.com/demo",
                "traceId": "tr-1",
                "versionId": "v-1",
                "draft": {"finalZh": "先看具体案例。", "targetText": "先看具体案例。", "styleLesson": "先答核心不绕弯"},
            }
            self.assertTrue(store.record_journal_event(event, base_dir=tmp))
            self.assertFalse(store.record_journal_event(event, base_dir=tmp))
            guidance = store.read_guidance("public", "rational", base_dir=tmp)
            self.assertIn("先答核心不绕弯", guidance)

    def test_retrieve_core_context_matches_corpus_and_lorebook(self):
        with tempfile.TemporaryDirectory() as tmp:
            core = store.core_dir(tmp)
            core.mkdir(parents=True, exist_ok=True)
            (core / "style-corpus.json").write_text(json.dumps({
                "samples": [{"channel": "comment", "context": "AI 工具选型", "reply": "看场景，别盲目追新。"}]
            }, ensure_ascii=False), encoding="utf-8")
            (core / "lorebook.json").write_text(json.dumps({
                "entries": [{"title": "Sidecar", "keywords": ["sidecar"], "content": "通用表达副驾"}]
            }, ensure_ascii=False), encoding="utf-8")
            ctx = store.retrieve_core_context("聊聊 sidecar 和 AI 工具选型", channel="comment", base_dir=tmp)
            self.assertEqual(len(ctx["styleSamples"]), 1)
            self.assertEqual(ctx["lorebook"][0]["title"], "Sidecar")

    def test_invalid_settings_rejected_before_model_call(self):
        for settings in ({"model": "-bad"}, {"reasoning": "unknown"}, {"tier": ["priority"]}):
            with self.subTest(settings=settings), self.assertRaises(ValueError):
                server.generate(settings)

    def test_extension_identity_matches_packaged_manifest(self):
        self.assertRegex(server.ORIGIN, r"^chrome-extension://[a-p]{32}$")

    def test_defaults_match_codex_sol_high_ultrafast(self):
        self.assertEqual(server.DEFAULT_MODEL, "gpt-6.2-sol")
        self.assertEqual(server.DEFAULT_REASONING, "high")
        self.assertEqual(server.DEFAULT_TIER, "ultrafast")


if __name__ == "__main__":
    unittest.main()
