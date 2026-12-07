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

    def test_domain_discovery_reply_library_and_isolated_guidance(self):
        with tempfile.TemporaryDirectory() as tmp:
            domains_dir = Path(tmp) / "domains"
            demo = domains_dir / "acme"
            demo.mkdir(parents=True)
            (demo / "library.md").write_text(
                '<a id="r00"></a>\nR00｜通用基线。保持简短直接。\n\n'
                '<a id="r01"></a>\nR01｜API 报价说明。支持按量付费与免费试用。\n\n'
                '## 项目历史审批反馈\n<a id="r99"></a>\nR99｜不应外溢。\n',
                encoding="utf-8",
            )
            (demo / "RULES.md").write_text("简短报价优先。", encoding="utf-8")
            (demo / "domain.json").write_text(json.dumps({
                "id": "acme",
                "label": "Acme 销售",
                "replyLibrary": "library.md",
                "rulesFile": "RULES.md",
                "links": {"website": "https://example.com"},
                "scenes": [{"id": "acme_sales", "label": "Acme 销售", "channel": "im", "adapter": "any"}],
                "quickRevisions": [["附官网", "补充官网链接"]],
            }, ensure_ascii=False), encoding="utf-8")

            listed = store.list_domain_extensions(domains_dir=domains_dir)
            self.assertEqual(len(listed), 1)
            self.assertEqual(listed[0]["id"], "acme")
            self.assertEqual(listed[0]["dirPath"], str(demo.resolve()))
            self.assertEqual(listed[0]["fileRoles"]["library.md"], "标准话术库 · 按提问关键词检索")
            self.assertEqual(listed[0]["fileRoles"]["RULES.md"], "业务规则与回复口径")
            self.assertEqual(listed[0]["scenes"][0]["domain"], "acme")

            ctx = store.retrieve_domain_context("acme", "请问 API 报价是多少", domains_dir=domains_dir)
            self.assertEqual(ctx["domain"], "acme")
            self.assertEqual(len(ctx["entries"]), 2)
            self.assertTrue(ctx["entries"][0].startswith("R00｜"))
            self.assertIn("API 报价说明", ctx["entries"][1])
            self.assertNotIn("不应外溢", "\n".join(ctx["entries"]))
            self.assertEqual(ctx["links"]["website"], "https://example.com")
            self.assertIn("简短报价优先", ctx["rules"])

            chosen = store.retrieve_domain_context("acme", "报价", domains_dir, selected=["library.md"])
            self.assertIn("entries", chosen)
            self.assertNotIn("rules", chosen)
            none = store.retrieve_domain_context("acme", "报价", domains_dir, selected=[])
            self.assertNotIn("entries", none)
            self.assertNotIn("rules", none)

            data_dir = Path(tmp) / "data"
            event = {
                "id": str(uuid4()),
                "at": "2026-12-07T12:00:00+00:00",
                "kind": "copied",
                "domain": "acme",
                "scene": "acme_sales",
                "persona": "rational",
                "draft": {"finalZh": "ok", "targetText": "ok", "styleLesson": "报价先给公开价"},
            }
            self.assertTrue(store.record_journal_event(event, base_dir=data_dir))
            self.assertIn("报价先给公开价", store.read_guidance("acme_sales", "rational", base_dir=data_dir, domain="acme"))
            self.assertEqual(store.read_guidance("acme_sales", "rational", base_dir=data_dir, domain="general"), "")


if __name__ == "__main__":
    unittest.main()
