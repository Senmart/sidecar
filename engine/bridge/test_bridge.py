import base64
import json
import sqlite3
import subprocess
from pathlib import Path
import sys
import tempfile
import tomllib
import unittest
from unittest.mock import patch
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

    def test_calls_store_usage_and_advisor_output_and_record_timeouts(self):
        reaction = {"id": "advisor", "wouldReplyZh": "先确认范围。"}
        request = {"conversation": {"task": "perspectives", "messages": [
            {"role": "customer", "text": "apiKey=private-test-value"}],
            "perspectives": [{"id": "advisor"}]}}

        def run(args, **kwargs):
            self.assertIn("--json", args)
            output = Path(args[args.index("-o") + 1])
            output.write_text(json.dumps({"perspectiveReactions": [reaction]}))
            usage = {"input_tokens": 21, "output_tokens": 5}
            event = json.dumps({"type": "turn.completed", "usage": usage})
            return subprocess.CompletedProcess(args, 0, stdout=event)

        with tempfile.TemporaryDirectory() as tmp, patch.dict("os.environ", {"SIDECAR_DATA_DIR": tmp}), \
             patch.object(server, "isolated_home"), patch.object(server.shutil, "which", return_value="codex"), \
             patch.object(server.subprocess, "run", side_effect=run) as invoke:
            self.assertEqual(server.logged_reply(request), (200, {"perspectiveReactions": [reaction]}))
            invoke.side_effect = subprocess.TimeoutExpired("codex", 105)
            with self.assertRaises(subprocess.TimeoutExpired):
                server.logged_reply(request)
            with sqlite3.connect(store.db_path()) as db:
                rows = db.execute("SELECT payload_json FROM action_journal ORDER BY at").fetchall()
                self.assertEqual(len(rows), 2)
                self.assertNotIn("private-test-value", rows[0][0])
                succeeded, timeout = (json.loads(row[0]) for row in rows)
                self.assertEqual(succeeded["response"]["perspectiveReactions"], [reaction])
                self.assertEqual(succeeded["usage"]["input_tokens"], 21)
                self.assertEqual(timeout["status"], "timeout")
                self.assertIn("durationMs", timeout)
                self.assertFalse(store.record_model_call({**succeeded, "status": "started"}))
                self.assertEqual(db.execute("SELECT payload_json FROM action_journal ORDER BY at").fetchone(), rows[0])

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

    def test_reply_times_only_count_completed_reply_versions_in_window(self):
        with tempfile.TemporaryDirectory() as tmp:
            end = 1796644800000
            from datetime import datetime, timezone
            for id_, offset, mode in [("old", -86400000, "reply"), ("new", 0, "reply"),
                                      ("later", 1, "reply"), ("other", 0, "lens")]:
                at = datetime.fromtimestamp((end + offset) / 1000, timezone.utc)
                event = {"id": id_, "kind": "generation_completed", "at": at.isoformat(),
                         "mode": mode, "durationMs": 8100, "incomingPointCount": 0}
                self.assertTrue(store.record_journal_event(event, tmp))
                self.assertFalse(store.record_journal_event(event, tmp))
            self.assertEqual(store.reply_generation_times(end, tmp), [{"id": "new", "durationMs": 8100}])

    def test_invalid_settings_rejected_before_model_call(self):
        for settings in ({"model": "-bad"}, {"reasoning": "unknown"}, {"tier": ["priority"]}):
            with self.subTest(settings=settings), self.assertRaises(ValueError):
                server.generate(settings)

    def test_generate_passes_page_images_to_cli_in_order(self):
        images = [b"\xff\xd8\xff test", b"RIFF\x00\x00\x00\x00WEBP test"]
        payload = {"conversation": {"messages": [{"role": "customer", "text": "Context"}], "persona": {}},
                   "images": [f"data:{mime};base64," + base64.b64encode(image).decode()
                              for mime, image in zip(("image/jpeg", "image/webp"), images)]}

        def run(args, **kwargs):
            attachments = [Path(args[index + 1]).read_bytes() for index, arg in enumerate(args) if arg == "--image"]
            self.assertEqual(attachments, images)
            self.assertNotIn("data:image", kwargs["input"])
            output = Path(args[args.index("-o") + 1])
            output.write_text('{"incomingZh":"图片内容","incomingPointCount":1}')
            return type("Result", (), {"returncode": 0})()

        with patch.object(server, "isolated_home"), patch.object(server.store, "retrieve_core_context", return_value={}), \
             patch.object(server.store, "read_guidance", return_value=""), \
             patch.object(server.shutil, "which", return_value="codex"), patch.object(server.subprocess, "run", side_effect=run):
            self.assertEqual(server.generate(payload)["incomingZh"], "图片内容")

    def test_extension_identity_matches_packaged_manifest(self):
        self.assertRegex(server.ORIGIN, r"^chrome-extension://[a-p]{32}$")

    def test_defaults_match_codex_sol_low_ultrafast(self):
        self.assertEqual(server.DEFAULT_MODEL, "gpt-6.2-sol")
        self.assertEqual(server.DEFAULT_REASONING, "low")
        self.assertEqual(server.DEFAULT_TIER, "ultrafast")

    def test_isolated_home_exposes_host_model_catalog(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            catalog = root / "models_cache.json"
            catalog.write_text('{"models":[]}')
            home = root / "isolated"
            with patch.dict("os.environ", {"CODEX_HOME": tmp}):
                server.isolated_home(home)
            config = tomllib.loads((home / "config.toml").read_text())
            self.assertEqual(Path(config["model_catalog_json"]), catalog.resolve())

    def test_domain_catalog_carries_capture_rules_for_exact_origins(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "demo"
            path.mkdir()
            capture = {"blocks": [{"target": "article", "body": ".content"}]}
            (path / "domain.json").write_text(json.dumps({"sites": [
                {"origin": "https://EXAMPLE.com:443/", "capture": capture, "activation": "whitelist"},
                {"origin": "https://desk.example.com", "kind": "desk-chat", "activation": "whitelist"},
                {"origin": "https://example.com/private", "capture": capture},
                {"origin": "https://*.example.com", "capture": capture},
            ]}), encoding="utf-8")

            [domain] = store.list_domain_extensions(domains_dir=tmp)
            self.assertEqual(domain["sites"], [
                {"origin": "https://example.com", "label": "https://example.com", "kind": "web",
                 "capture": capture, "activation": "whitelist"},
                {"origin": "https://desk.example.com", "label": "https://desk.example.com", "kind": "chat"},
            ])

    def test_decoupled_site_adapters_default_origins_and_domain_runtime(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            sites_dir = root / "sites"
            sites_dir.mkdir()
            capture_web = {"blocks": [{"target": "article", "body": ".content"}]}
            (sites_dir / "social.json").write_text(json.dumps({
                "id": "social",
                "origin": "https://social.example.com/",
                "publicOrigin": True,
                "label": "示例社区",
                "kind": "web",
                "activation": "whitelist",
                "capture": capture_web,
            }, ensure_ascii=False), encoding="utf-8")
            (sites_dir / "desk.json").write_text(json.dumps({
                "id": "desk",
                "origin": "https://desk.example.com",
                "label": "客服台",
                "kind": "chat",
                "capture": {"views": []},
            }, ensure_ascii=False), encoding="utf-8")

            listed_sites = {s["id"]: s for s in store.list_site_adapters(sites_dir=sites_dir)}
            self.assertEqual(set(listed_sites), {"social", "desk"})
            self.assertEqual(listed_sites["social"]["origin"], "https://social.example.com")
            self.assertTrue(listed_sites["social"]["publicOrigin"])
            self.assertEqual(listed_sites["desk"]["kind"], "chat")

            domains_dir = root / "domains"
            biz = domains_dir / "acme"
            (biz / "runtime").mkdir(parents=True)
            (biz / "RULES.md").write_text("简短报价。", encoding="utf-8")
            (biz / "runtime" / "style-lessons.md").write_text("- [global/me] 少废话\n", encoding="utf-8")
            (biz / "runtime" / "acme-models.json").write_text(json.dumps({
                "source": "https://acme.example/models",
                "date": "2026-12-08",
                "models": [["gpt-6.2-sol", "Chat", "$1.00 input"]],
            }), encoding="utf-8")
            (biz / "domain.json").write_text(json.dumps({
                "id": "acme",
                "label": "Acme 业务",
                "rulesFile": "RULES.md",
                "defaultOrigins": ["https://desk.example.com/"],
            }, ensure_ascii=False), encoding="utf-8")

            [dom] = store.list_domain_extensions(domains_dir=domains_dir)
            self.assertEqual(dom["defaultOrigins"], ["https://desk.example.com"])
            self.assertEqual(dom["files"], ["RULES.md"])
            self.assertEqual(dom["runtimeDir"], str((biz / "runtime").resolve()))

            ctx = store.retrieve_domain_context("acme", "请问 gpt-6.2-sol 报价多少？", domains_dir=domains_dir)
            self.assertIn("pricing", ctx)
            self.assertTrue(any("gpt-6.2-sol" in item for item in ctx["pricing"]["items"]))

            with patch.dict("os.environ", {"SIDECAR_DOMAINS_DIR": str(domains_dir)}):
                self.assertEqual(store.domain_dir("acme"), (biz / "runtime"))
                self.assertIn("少废话", store.read_guidance("public", "me", domain="acme"))

    def test_domain_discovery_reply_library_and_isolated_guidance(self):
        with tempfile.TemporaryDirectory() as tmp:
            domains_dir = Path(tmp) / "domains"
            demo = domains_dir / "acme"
            demo.mkdir(parents=True)
            (demo / "library.md").write_text(
                '<a id="r00"></a>\nR00｜通用基线。保持简短直接。\n\n'
                '<a id="r01"></a>\nR01｜API 报价说明。支持按量付费与免费试用。 Давайте обсудим.\n\n'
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

            greeting = store.retrieve_domain_context("acme", "Давайте", domains_dir)
            self.assertEqual(greeting["entries"], [ctx["entries"][0]])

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

    def test_has_knowledge_flag_style_rule_dedup_and_pricing_retrieval(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            domains_dir = root / "domains"
            data_dir = root / "data"
            scraper = domains_dir / "xhs"
            scraper.mkdir(parents=True)
            (scraper / "domain.json").write_text(json.dumps({
                "id": "xhs",
                "label": "小红书",
                "sites": [{"origin": "https://www.xiaohongshu.com", "capture": {"blocks": [{"target": "article"}]}}],
            }, ensure_ascii=False), encoding="utf-8")

            sales = domains_dir / "vendor"
            sales.mkdir(parents=True)
            (sales / "RULES.md").write_text("简短报价。", encoding="utf-8")
            (sales / "domain.json").write_text(json.dumps({"id": "vendor", "label": "Vendor", "rulesFile": "RULES.md"}), encoding="utf-8")
            (data_dir / "domains" / "vendor").mkdir(parents=True)
            (data_dir / "domains" / "vendor" / "vendor-models.json").write_text(json.dumps({
                "source": "https://vendor.example/models",
                "date": "2026-12-08",
                "models": [
                    ["claude-haiku-5-5", "Chat", "$0.08 input / $0.40 output"],
                    ["gpt-6.2-sol", "Chat", "$1.00 input / $4.00 output"],
                ],
            }), encoding="utf-8")

            listed = {item["id"]: item for item in store.list_domain_extensions(domains_dir=domains_dir)}
            self.assertFalse(listed["xhs"]["hasKnowledge"])
            self.assertTrue(listed["vendor"]["hasKnowledge"])

            self.assertTrue(store.record_style_rule("少用书面语", persona="me", domain="general", scene="global", base_dir=data_dir))
            self.assertFalse(store.record_style_rule("少用书面语", persona="me", domain="general", scene="public", base_dir=data_dir))
            self.assertIn("少用书面语", store.read_guidance("public", "me", base_dir=data_dir, domain="general"))

            ctx = store.retrieve_domain_context("vendor", "请问 claude-haiku-5-5 报价多少？", domains_dir=domains_dir)
            self.assertIn("pricing", ctx)
            self.assertTrue(any("claude-haiku-5-5" in item for item in ctx["pricing"]["items"]))

    def test_generate_multi_role_perspectives_and_hooks_schema(self):
        payload = {
            "conversation": {
                "messages": [{"role": "customer", "text": "[博主主帖 @作者] 测试笔记"}],
                "persona": {"id": "me", "name": "我"},
                "perspectives": [{"id": "systems_musk", "name": "系统破局 · Elon Musk"}],
                "pageContext": {"focusKind": "post", "postAuthor": "作者", "comments": [{"author": "路人甲", "text": "成本怎么算？"}]},
            }
        }

        def run(args, **kwargs):
            schema_path = Path(args[args.index("--output-schema") + 1])
            schema = json.loads(schema_path.read_text())
            self.assertIn("perspectiveReactions", schema["properties"])
            self.assertIn("highValueHooks", schema["properties"])
            output = Path(args[args.index("-o") + 1])
            output.write_text(json.dumps({
                "incomingZh": "测试笔记",
                "incomingPointCount": 1,
                "perspectiveReactions": [{
                    "id": "systems_musk", "name": "系统破局 · Elon Musk",
                    "roastZh": "先看瓶颈。", "wouldReplyZh": "成本结构不对。", "insightZh": "先算总成本。"
                }],
                "highValueHooks": [{
                    "author": "路人甲", "roleLabel": "路人", "excerpt": "成本怎么算？", "hookZh": "直接拆解成本"
                }],
            }, ensure_ascii=False))
            return type("Result", (), {"returncode": 0})()

        with patch.object(server, "isolated_home"), patch.object(server.store, "retrieve_core_context", return_value={}), \
             patch.object(server.store, "read_guidance", return_value=""), \
             patch.object(server.shutil, "which", return_value="codex"), patch.object(server.subprocess, "run", side_effect=run):
            result = server.generate(payload)
            self.assertEqual(len(result["perspectiveReactions"]), 1)
            self.assertEqual(result["highValueHooks"][0]["author"], "路人甲")

    def test_generate_perspectives_only_task_uses_minimal_schema(self):
        payload = {
            "conversation": {
                "task": "perspectives",
                "messages": [{"role": "customer", "text": "测试对话"}],
                "perspectives": [{"id": "inversion_munger", "name": "商业逆向 · 查理·芒格"}],
            }
        }

        def run(args, **kwargs):
            schema_path = Path(args[args.index("--output-schema") + 1])
            schema = json.loads(schema_path.read_text())
            self.assertEqual(list(schema["properties"]), ["perspectiveReactions"])
            item_props = schema["properties"]["perspectiveReactions"]["items"]["properties"]
            self.assertIn("emotionZh", item_props)
            self.assertIn("attentionKeywords", item_props)
            output = Path(args[args.index("-o") + 1])
            output.write_text(json.dumps({
                "perspectiveReactions": [{
                    "id": "inversion_munger", "name": "商业逆向 · 查理·芒格",
                    "emotionZh": "冷静审视", "attentionKeywords": ["测试对话"],
                    "roastZh": "先看赔率。", "wouldReplyZh": "我不回。", "insightZh": "安全边际优先。"
                }]
            }, ensure_ascii=False))
            return type("Result", (), {"returncode": 0})()

        with patch.object(server, "isolated_home"), patch.object(server.shutil, "which", return_value="codex"), \
             patch.object(server.subprocess, "run", side_effect=run):
            result = server.generate(payload)
            self.assertEqual(result["perspectiveReactions"][0]["id"], "inversion_munger")
            self.assertEqual(result["perspectiveReactions"][0]["emotionZh"], "冷静审视")
            self.assertEqual(result["perspectiveReactions"][0]["attentionKeywords"], ["测试对话"])

    def test_individual_persona_files_and_domain_files_az_sort(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            pdir = root / "personas"
            pdir.mkdir()
            (pdir / "index.json").write_text(json.dumps(["me.json", "musk.json"]), encoding="utf-8")
            (pdir / "me.json").write_text(json.dumps({
                "id": "me", "name": "我", "tagline": "INTP 逻辑拆解", "role": "self",
                "color": "#3b82f6", "profile": "逻辑拆解底色"
            }, ensure_ascii=False), encoding="utf-8")
            (pdir / "musk.json").write_text(json.dumps({
                "id": "systems_musk", "name": "系统破局 · Elon Musk", "category": "系统破局",
                "referenceFigure": "Elon Musk", "role": "perspective", "color": "#8b5cf6", "profile": "第一性原理"
            }, ensure_ascii=False), encoding="utf-8")

            loaded = {p["id"]: p for p in store.list_local_personas(personas_dir=pdir)}
            self.assertEqual(set(loaded.keys()), {"me", "systems_musk"})
            self.assertEqual(loaded["me"]["tagline"], "INTP 逻辑拆解")
            self.assertEqual(loaded["me"]["color"], "#3b82f6")
            self.assertEqual(loaded["systems_musk"]["category"], "系统破局")

            ddir = root / "domains" / "demo"
            (ddir / "assets").mkdir(parents=True)
            (ddir / "domain.json").write_text(json.dumps({"id": "demo", "label": "Demo"}), encoding="utf-8")
            (ddir / "z_rules.md").write_text("z", encoding="utf-8")
            (ddir / "assets" / "Alpha.pdf").write_bytes(b"%PDF-1.4")
            (ddir / "b_guide.md").write_text("b", encoding="utf-8")
            [dom] = store.list_domain_extensions(domains_dir=root / "domains")
            self.assertEqual(dom["files"], ["assets/Alpha.pdf", "b_guide.md", "z_rules.md"])

    def test_role_prompt_enforces_advisor_gating_and_verbatim_keywords(self):
        self.assertIn("必须逐字原样摘自最新消息原文或 incomingZh 的连续子串", server.ROLE)
        self.assertIn("perspectiveReactions 必须返回 [] 保持安静", server.ROLE)
        self.assertIn("按与当前话题的相关度从高到低排序输出", server.ROLE)


if __name__ == "__main__":
    unittest.main()
