import base64
import json
import sqlite3
import subprocess
from concurrent.futures import ThreadPoolExecutor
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

    def test_chat_companion_reacts_until_asked_for_an_original(self):
        request = {"privateChat": True, "persona": {"id": "me"},
                   "messages": [{"role": "customer", "text": "А завтра?"}],
                   "perspectives": [{"id": "guest", "name": "同伴"}]}
        row = {"id": "guest", "name": "同伴", "roastZh": "他问的是明天呀。", "attentionKeywords": []}

        def run(args, cwd, **kwargs):
            role = (Path(cwd) / "role.md").read_text()
            schema = json.loads((Path(cwd) / "schema.json").read_text())["properties"]
            item = schema["perspectiveReactions"]["items"]
            answer = {"perspectiveReactions": [row]}
            if request.get("task"):
                self.assertEqual(list(schema), ["perspectiveReactions"])
                self.assertNotIn("逐项漏答检查", role)
                self.assertNotIn("认知卡片", role)
                self.assertIn("wouldReplyTarget", role)
                self.assertIn("对方语言", role)
            else:
                self.assertIn("逐项漏答检查", role)
                self.assertNotIn("wouldReplyZh", role)
                answer.update(incomingZh="那明天呢？", incomingPointCount=1, finalZh="好。", targetText="Да.")
            self.assertEqual(set(item["properties"]), set(row))
            self.assertEqual(set(item["required"]), set(row))
            (Path(cwd) / "answer.json").write_text(json.dumps(answer))
            return subprocess.CompletedProcess(args, 0, stdout="")

        with tempfile.TemporaryDirectory() as tmp, patch.dict("os.environ", {"SIDECAR_DATA_DIR": tmp}), \
             patch.object(server, "isolated_home"), patch.object(server.shutil, "which", return_value="codex"), \
             patch.object(server.subprocess, "run", side_effect=run):
            self.assertEqual(server.generate({"conversation": request})["targetText"], "Да.")
            request.pop("persona")
            request["task"] = "perspectives"
            row.update(wouldReplyZh="明天几点方便？", wouldReplyTarget="Во сколько завтра удобно?")
            with patch.object(store, "retrieve_core_context", side_effect=AssertionError("主稿语料")):
                result = server.generate({"conversation": request})
            history = store._summarize_model_call({"response": result})
            self.assertEqual(history["perspectiveReactions"][0]["wouldReplyTarget"], row["wouldReplyTarget"])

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

    def test_role_prompt_enforces_out_of_order_request_structuring_and_omission_check(self):
        self.assertIn("诉求提取", server.ROLE)
        self.assertIn("前置依赖关系 → 决策与紧急优先级 → 自然阅读顺序", server.ROLE)
        self.assertIn("逐项漏答检查", server.ROLE)
        self.assertIn("非空的 background", server.ROLE)
        self.assertNotIn("exampleco", server.ROLE.lower())

    def test_generate_passes_non_empty_background_and_strips_blank_background(self):
        captured = []
        output_fields = []

        def run(args, **kwargs):
            captured.append(json.loads(kwargs["input"]))
            schema = Path(args[args.index("--output-schema") + 1])
            output_fields.append(json.loads(schema.read_text())["properties"])
            output = Path(args[args.index("-o") + 1])
            answer = {"incomingPointCount": 4}
            if "incomingZh" in output_fields[-1]:
                answer["incomingZh"] = "模型生成的来信译文"
            output.write_text(json.dumps(answer, ensure_ascii=False))
            return type("Result", (), {"returncode": 0})()

        base_messages = [
            {"role": "customer", "text": "发票能开专票吗？"},
            {"role": "customer", "text": "如果支持私有部署，部署周期多久？"},
            {"role": "customer", "text": "今天下午就要演示测试账号，前提是你们支持私有部署吗？"},
        ]

        with patch.object(server, "isolated_home"), \
             patch.object(server.store, "retrieve_core_context", return_value={}), \
             patch.object(server.store, "read_guidance", return_value=""), \
             patch.object(server.shutil, "which", return_value="codex"), \
             patch.object(server.subprocess, "run", side_effect=run):
            generated = server.generate({"conversation": {
                "messages": base_messages,
                "persona": {"id": "me"},
                "background": "   \n\t  ",
            }})
            reused = server.generate({"conversation": {
                "messages": base_messages,
                "persona": {"id": "me"},
                "background": "  支持私有部署，测试账号今天可开，专票正常开具  ",
                "incomingZh": "页面提供的来信译文",
            }})

        self.assertNotIn("background", captured[0])
        self.assertEqual(captured[1]["background"], "支持私有部署，测试账号今天可开，专票正常开具")
        self.assertEqual(len(captured[1]["messages"]), 3)
        self.assertEqual(generated["incomingZh"], "模型生成的来信译文")
        self.assertNotIn("incomingZh", output_fields[1])
        self.assertEqual(reused["incomingZh"], "页面提供的来信译文")


    def test_slotted_prefs_routing_and_prefs_version(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            data_dir = root / "data"
            domains_dir = root / "domains"
            biz = domains_dir / "acme"
            biz.mkdir(parents=True)
            (biz / "RULES.md").write_text("老口径：统一原价。", encoding="utf-8")
            (biz / "domain.json").write_text(json.dumps({
                "id": "acme", "label": "Acme", "rulesFile": "RULES.md",
            }), encoding="utf-8")

            with patch.dict("os.environ", {"SIDECAR_DOMAINS_DIR": str(domains_dir)}):
                v0 = store.prefs_version(base_dir=data_dir)
                self.assertTrue(store.record_journal_event({
                    "id": str(uuid4()), "at": "2026-12-09T10:00:00+00:00",
                    "kind": "revision_completed", "scene": "xhs", "persona": "me", "domain": "acme",
                    "draft": {"lessonRoute": "voice", "styleLesson": "不要用感叹号和客套开场"},
                }, base_dir=data_dir))
                v1 = store.prefs_version(base_dir=data_dir)
                self.assertNotEqual(v0, v1)

                self.assertTrue(store.record_journal_event({
                    "id": str(uuid4()), "at": "2026-12-09T10:01:00+00:00",
                    "kind": "revision_completed", "scene": "acme_sales", "persona": "me", "domain": "acme",
                    "draft": {"lessonRoute": "domain_rule", "styleLesson": "新客首单可先给测试额度"},
                }, base_dir=data_dir))
                v2 = store.prefs_version(base_dir=data_dir)
                self.assertNotEqual(v1, v2)

                self.assertTrue(store.record_journal_event({
                    "id": str(uuid4()), "at": "2026-12-09T10:02:00+00:00",
                    "kind": "revision_completed", "scene": "acme_sales", "persona": "me", "domain": "acme",
                    "draft": {"lessonRoute": "ephemeral", "styleLesson": "这单临时加一句明天联系"},
                }, base_dir=data_dir))
                self.assertEqual(v2, store.prefs_version(base_dir=data_dir))

                self.assertTrue(store.record_journal_event({
                    "id": str(uuid4()), "at": "2026-12-09T10:03:00+00:00",
                    "kind": "revision_completed", "scene": "acme_sales", "persona": "me", "domain": "acme",
                    "draft": {
                        "lessonRoute": "source_patch",
                        "styleLesson": "新口径：年付九折。",
                        "patchTarget": "RULES.md",
                    },
                }, base_dir=data_dir))

                slotted = store.read_slotted_prefs("me", domain="acme", scene="completely_different_scene", base_dir=data_dir)
                self.assertIn("不要用感叹号和客套开场", slotted["voicePrefs"])
                self.assertIn("新客首单可先给测试额度", slotted["domainPrefs"])
                self.assertNotIn("这单临时加一句明天联系", slotted["voicePrefs"] + slotted["domainPrefs"])

                general_slotted = store.read_slotted_prefs("me", domain="general", scene="public", base_dir=data_dir)
                self.assertIn("不要用感叹号和客套开场", general_slotted["voicePrefs"])
                self.assertEqual(general_slotted["domainPrefs"], "")

                patches = store.list_pending_patches(base_dir=data_dir)
                self.assertEqual(len(patches), 1)
                self.assertEqual(patches[0]["targetFile"], "RULES.md")

                applied = store.resolve_source_patch(patches[0]["id"], "apply", domain="acme", base_dir=data_dir)
                self.assertEqual(applied["status"], "applied")
                self.assertIn("新口径：年付九折。", (biz / "RULES.md").read_text(encoding="utf-8"))
                self.assertEqual(store.list_pending_patches(base_dir=data_dir), [])

                p2 = store.record_source_patch({
                    "targetFile": "RULES.md",
                    "oldText": "老口径：统一原价。",
                    "newText": "新口径：支持阶梯折扣。",
                    "reason": "更新定价口径",
                }, domain="acme", base_dir=data_dir)
                p3 = store.record_source_patch({
                    "targetFile": "RULES.md",
                    "newText": "不采纳的建议",
                }, domain="acme", base_dir=data_dir)
                self.assertEqual(store.resolve_source_patch(p2["id"], "apply", domain="acme", base_dir=data_dir)["status"], "applied")
                rules_after = (biz / "RULES.md").read_text(encoding="utf-8")
                self.assertIn("新口径：支持阶梯折扣。", rules_after)
                self.assertNotIn("老口径：统一原价。", rules_after)
                self.assertEqual(store.resolve_source_patch(p3["id"], "dismiss", domain="acme", base_dir=data_dir)["status"], "dismissed")
                self.assertNotIn("不采纳的建议", (biz / "RULES.md").read_text(encoding="utf-8"))

    def test_recall_keeps_history_without_learning_guesses(self):
        question = "我跟你说过多少次了，婉拒的要干嘛？"
        for text in (question, "我之前怎么说的？", "还记得我上次的要求吗？"):
            self.assertTrue(store.is_recall(text))
        self.assertFalse(store.is_recall("首轮婉拒时附价目表。"))
        with tempfile.TemporaryDirectory() as tmp:
            event = {"id": "recall", "kind": "revision_completed", "domain": "demo",
                     "persona": "me", "instruction": question,
                     "draft": {"lessonRoute": "domain_rule", "styleLesson": "只致谢。"}}
            self.assertTrue(store.record_journal_event(event, base_dir=tmp))
            self.assertFalse(store.record_journal_event(event, base_dir=tmp))
            self.assertFalse(server.should_consolidate_event(event))
            self.assertFalse(store.domain_prefs_file("demo", tmp).exists())
            with self.assertRaises(ValueError):
                store.record_domain_fact(question, domain="demo", base_dir=tmp)
            for dom, who in (("demo", "me"), ("other", "me"), ("demo", "other")):
                store.record_journal_event(dict(event, id=dom+who, domain=dom, persona=who,
                    instruction="首轮婉拒时附价目表。" + dom + who, draft={}), base_dir=tmp)
            self.assertEqual(store.prior_corrections("demo", "me", question, tmp),
                             ["首轮婉拒时附价目表。demome"])

    def test_confirmed_rules_survive_ranking_and_revision(self):
        with tempfile.TemporaryDirectory() as tmp, patch.dict("os.environ", {
            "SIDECAR_DOMAINS_DIR": tmp + "/domains", "SIDECAR_DATA_DIR": tmp + "/data"
        }):
            root = store.domain_dir("demo")
            root.mkdir(parents=True)
            store.domain_facts_file("demo").write_text("\n".join(f"- plan {i}" for i in range(35)))
            before = store.prefs_version("me", "demo")
            (root / "confirmed-rules.md").write_text("首次婉拒时附价格链接。")
            self.assertNotEqual(before, store.prefs_version("me", "demo"))
            self.assertFalse(store.confirmed_rules("other"))
            def run(args, **kwargs):
                sent = json.loads(kwargs["input"])
                self.assertEqual(sent["confirmedRules"], "首次婉拒时附价格链接。")
                self.assertLessEqual(len(sent["domainFacts"].splitlines()), 10)
                Path(args[args.index("-o")+1]).write_text(json.dumps({
                    "incomingZh":"暂不增加供应商", "incomingPointCount":1,
                    "lessonRoute":"domain_rule", "styleLesson":"只致谢。"}))
                return subprocess.CompletedProcess(args, 0)
            with patch.object(server, "isolated_home"), patch.object(server.shutil, "which", return_value="codex"), patch.object(server.subprocess, "run", side_effect=run):
                result = server.generate({"conversation": {"domain":"demo", "persona":{"id":"me"},
                    "messages":[{"role":"customer", "text":"Our plan is sufficient."}],
                    "revision":"我之前怎么说的？"}})
            self.assertEqual(result["lessonRoute"], "ephemeral")
            self.assertEqual(result["styleLesson"], "")

    def test_generate_injects_slotted_prefs_and_role_priority(self):
        self.assertIn("优先级裁决", server.ROLE)
        self.assertIn("domainPrefs", server.ROLE)
        self.assertIn("voicePrefs", server.ROLE)
        self.assertIn("lessonRoute", server.ROLE)

        captured = []

        def run(args, **kwargs):
            captured.append(json.loads(kwargs["input"]))
            output = Path(args[args.index("-o") + 1])
            output.write_text(json.dumps({
                "incomingZh": "测试消息",
                "incomingPointCount": 1,
                "lessonRoute": "voice",
                "styleLesson": "少用敬语",
            }, ensure_ascii=False))
            return type("Result", (), {"returncode": 0})()

        with patch.object(server, "isolated_home"), \
             patch.object(server.store, "retrieve_core_context", return_value={}), \
             patch.object(server.store, "read_slotted_prefs", return_value={
                 "voicePrefs": "- 少用感叹号",
                 "domainPrefs": "- 报价先给公开价",
             }), \
             patch.object(server.shutil, "which", return_value="codex"), \
             patch.object(server.subprocess, "run", side_effect=run):
            result = server.generate({"conversation": {
                "messages": [{"role": "customer", "text": "报价多少"}],
                "persona": {"id": "me"},
                "domain": "acme",
            }})

        self.assertEqual(captured[0]["voicePrefs"], "- 少用感叹号")
        self.assertEqual(captured[0]["domainPrefs"], "- 报价先给公开价")
        self.assertEqual(result["lessonRoute"], "voice")
        self.assertEqual(result["patchTarget"], "")

    def test_consolidate_feedback_event_rewrites_slot_and_captures_manual_edit(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            data_dir = root / "data"
            domains_dir = root / "domains"
            biz = domains_dir / "acme"
            biz.mkdir(parents=True)
            (biz / "RULES.md").write_text("测试规则。", encoding="utf-8")
            (biz / "domain.json").write_text(json.dumps({
                "id": "acme", "label": "Acme", "rulesFile": "RULES.md",
            }), encoding="utf-8")

            responses = iter([
                {
                    "route": "voice",
                    "summary": "合并去重后的个人偏好",
                    "updatedSlotText": "- 直接给结论，不加客套开场\n- 禁止使用感叹号",
                    "patchTarget": "",
                    "patchOld": "",
                    "patchNew": "",
                },
                {
                    "route": "source_patch",
                    "summary": "客服手动修改并发送了最新计费口径",
                    "updatedSlotText": "",
                    "patchTarget": "RULES.md",
                    "patchOld": "测试规则。",
                    "patchNew": "最新规则：支持按量计费。",
                },
            ])

            def fake_run(args, **kwargs):
                out_path = Path(args[args.index("-o") + 1])
                out_path.write_text(json.dumps(next(responses), ensure_ascii=False), encoding="utf-8")
                return type("Result", (), {"returncode": 0})()

            with patch.dict("os.environ", {"SIDECAR_DATA_DIR": str(data_dir), "SIDECAR_DOMAINS_DIR": str(domains_dir)}), \
                 patch.object(server, "isolated_home"), \
                 patch.object(server.shutil, "which", return_value="codex"), \
                 patch.object(server.subprocess, "run", side_effect=fake_run):
                r1 = server.consolidate_feedback_event({
                    "kind": "revision_completed",
                    "persona": "me",
                    "domain": "acme",
                    "instruction": "别客套，别用感叹号",
                    "draft": {"finalZh": "直接按量计费。", "styleLesson": "禁止使用感叹号", "lessonRoute": "voice"},
                }, base_dir=data_dir, domains_dir=domains_dir)
                self.assertEqual(r1["route"], "voice")
                self.assertIn("禁止使用感叹号", store.read_slotted_prefs("me", domain="acme", base_dir=data_dir)["voicePrefs"])

                r2 = server.consolidate_feedback_event({
                    "kind": "sent_observed",
                    "persona": "me",
                    "domain": "acme",
                    "manuallyEdited": True,
                    "sentText": "支持按量计费，直接开通即可。",
                    "draft": {"finalZh": "统一包年付费。", "targetText": "统一包年付费。"},
                }, base_dir=data_dir, domains_dir=domains_dir)
                self.assertEqual(r2["route"], "source_patch")
                patches = store.list_pending_patches(base_dir=data_dir, domains_dir=domains_dir)
                self.assertEqual(len(patches), 1)
                self.assertEqual(patches[0]["newText"], "最新规则：支持按量计费。")


    def test_generate_inquiry_mode_clears_draft_and_force_reply_blocks_inquiry(self):
        captured_schemas = []
        responses = iter([
            {
                "incomingZh": "我们想签定制 SLA 合同并申请 30% 专属折扣",
                "incomingPointCount": 2,
                "responseMode": "inquiry",
                "inquiry": {
                    "reasonZh": "缺少非标 SLA 合同与高额折扣审批依据",
                    "questions": ["这个客户预计月用量多少？", "是否愿意走商务特批？"],
                    "handoffZh": "建议转交商务负责人评估专属折扣与 SLA",
                },
                "finalZh": "模型误生成的草稿",
                "targetText": "hallucinated draft",
                "replyParts": [{"zh": "误生成", "target": "hallucinated"}],
            },
            {
                "incomingZh": "我们想签定制 SLA 合同并申请 30% 专属折扣",
                "incomingPointCount": 2,
                "responseMode": "inquiry",
                "inquiry": {"reasonZh": "仍想问询", "questions": ["再问一次？"], "handoffZh": ""},
                "finalZh": "先按公开价试用，稳定用量后再谈专属折扣。",
                "targetText": "Please start with public pricing and we can discuss custom discounts with steady volume.",
                "replyParts": [],
            },
        ])

        def fake_run(args, **kwargs):
            schema_path = Path(args[args.index("--output-schema") + 1])
            captured_schemas.append(json.loads(schema_path.read_text()))
            out_path = Path(args[args.index("-o") + 1])
            out_path.write_text(json.dumps(next(responses), ensure_ascii=False), encoding="utf-8")
            return type("Result", (), {"returncode": 0})()

        with patch.object(server, "isolated_home"), \
             patch.object(server.store, "retrieve_core_context", return_value={}), \
             patch.object(server.store, "read_slotted_prefs", return_value={"voicePrefs": "", "domainPrefs": ""}), \
             patch.object(server.store, "read_guidance", return_value=""), \
             patch.object(server.shutil, "which", return_value="codex"), \
             patch.object(server.subprocess, "run", side_effect=fake_run):
            res_inquiry = server.generate({"conversation": {
                "messages": [{"role": "customer", "text": "Can we get 30% off and custom SLA?"}],
                "persona": {"id": "me"},
            }})
            res_forced = server.generate({"conversation": {
                "messages": [{"role": "customer", "text": "Can we get 30% off and custom SLA?"}],
                "persona": {"id": "me"},
                "forceReply": True,
            }})

        self.assertIn("responseMode", captured_schemas[0]["properties"])
        self.assertIn("inquiry", captured_schemas[0]["properties"])
        self.assertEqual(res_inquiry["responseMode"], "inquiry")
        self.assertEqual(res_inquiry["finalZh"], "")
        self.assertEqual(res_inquiry["targetText"], "")
        self.assertEqual(res_inquiry["replyParts"], [])
        self.assertEqual(res_inquiry["inquiry"]["handoffZh"], "建议转交商务负责人评估专属折扣与 SLA")

        self.assertEqual(res_forced["responseMode"], "reply")
        self.assertEqual(res_forced["inquiry"], {"reasonZh": "", "questions": [], "handoffZh": ""})
        self.assertIn("公开价", res_forced["finalZh"])

    def test_consolidate_inquiry_answered_and_overridden_events(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            data_dir = root / "data"
            domains_dir = root / "domains"
            biz = domains_dir / "acme"
            biz.mkdir(parents=True)
            (biz / "RULES.md").write_text("测试规则。", encoding="utf-8")
            (biz / "domain.json").write_text(json.dumps({
                "id": "acme", "label": "Acme", "rulesFile": "RULES.md",
            }), encoding="utf-8")

            captured_payloads = []
            responses = iter([
                {
                    "route": "domain_rule",
                    "summary": "沉淀发票类问题转交财务同事分工",
                    "updatedSlotText": "- 俄卡对公发票需求直接转交财务同事小陈处理",
                    "patchTarget": "",
                    "patchOld": "",
                    "patchNew": "",
                },
                {
                    "route": "domain_rule",
                    "summary": "收紧常规试用咨询的问询门槛",
                    "updatedSlotText": "- 俄卡对公发票需求直接转交财务同事小陈处理\n- 常规试用咨询按默认口径直接拟稿，无需先问询",
                    "patchTarget": "",
                    "patchOld": "",
                    "patchNew": "",
                },
            ])

            def fake_run(args, **kwargs):
                captured_payloads.append(json.loads(kwargs["input"]))
                out_path = Path(args[args.index("-o") + 1])
                out_path.write_text(json.dumps(next(responses), ensure_ascii=False), encoding="utf-8")
                return type("Result", (), {"returncode": 0})()

            with patch.dict("os.environ", {"SIDECAR_DATA_DIR": str(data_dir), "SIDECAR_DOMAINS_DIR": str(domains_dir)}), \
                 patch.object(server, "isolated_home"), \
                 patch.object(server.shutil, "which", return_value="codex"), \
                 patch.object(server.subprocess, "run", side_effect=fake_run):
                r1 = server.consolidate_feedback_event({
                    "kind": "inquiry_answered",
                    "persona": "me",
                    "domain": "acme",
                    "sourceText": "俄卡付款能开对公发票吗？",
                    "answerText": "以后俄卡对公发票一律转交财务同事小陈处理",
                    "inquiry": {"reasonZh": "缺少俄卡发票流程", "questions": ["谁负责俄卡发票？"], "handoffZh": ""},
                }, base_dir=data_dir, domains_dir=domains_dir)
                self.assertEqual(r1["route"], "domain_rule")
                self.assertEqual(captured_payloads[0]["eventKind"], "inquiry_answered")
                self.assertIn("财务同事小陈", store.read_slotted_prefs("me", domain="acme", base_dir=data_dir)["domainPrefs"])

                r2 = server.consolidate_feedback_event({
                    "kind": "inquiry_overridden",
                    "persona": "me",
                    "domain": "acme",
                    "sourceText": "可以给个测试账号吗？",
                    "overrideAction": "force_reply",
                    "inquiry": {"reasonZh": "未确认是否给测试额度", "questions": ["是否赠 5 美元？"], "handoffZh": ""},
                }, base_dir=data_dir, domains_dir=domains_dir)
                self.assertEqual(r2["route"], "domain_rule")
                self.assertEqual(captured_payloads[1]["overrideAction"], "force_reply")
                self.assertIn("无需先问询", store.read_slotted_prefs("me", domain="acme", base_dir=data_dir)["domainPrefs"])

    def test_consolidate_outcome_observed_routes_broker_tactic_and_filters_noise(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            data_dir = root / "data"
            domains_dir = root / "domains"
            biz = domains_dir / "acme"
            biz.mkdir(parents=True)
            (biz / "RULES.md").write_text("测试规则。", encoding="utf-8")
            (biz / "domain.json").write_text(json.dumps({
                "id": "acme", "label": "Acme", "rulesFile": "RULES.md",
            }), encoding="utf-8")

            captured_payloads = []
            responses = iter([
                {
                    "route": "domain_rule",
                    "summary": "先给直观对比单价再邀试用，客户直接推进注册",
                    "updatedSlotText": "- 客户比价时先给直观单价对照再给测试入口，可加快推进注册",
                    "patchTarget": "",
                    "patchOld": "",
                    "patchNew": "",
                },
                {
                    "route": "ephemeral",
                    "summary": "常规礼貌确认，无新增通用经验",
                    "updatedSlotText": "",
                    "patchTarget": "",
                    "patchOld": "",
                    "patchNew": "",
                },
            ])

            def fake_run(args, **kwargs):
                captured_payloads.append(json.loads(kwargs["input"]))
                out_path = Path(args[args.index("-o") + 1])
                out_path.write_text(json.dumps(next(responses), ensure_ascii=False), encoding="utf-8")
                return type("Result", (), {"returncode": 0})()

            with patch.dict("os.environ", {"SIDECAR_DATA_DIR": str(data_dir), "SIDECAR_DOMAINS_DIR": str(domains_dir)}), \
                 patch.object(server, "isolated_home"), \
                 patch.object(server.shutil, "which", return_value="codex"), \
                 patch.object(server.subprocess, "run", side_effect=fake_run):
                r1 = server.consolidate_feedback_event({
                    "kind": "outcome_observed",
                    "persona": "me",
                    "domain": "acme",
                    "sourceText": "你们比官网便宜多少？",
                    "sentText": "按量约官网五折，你可以先拿测试链接跑几条看实际扣费。",
                    "customerReplyText": "那挺直观的，把注册链接发我试一下。",
                    "replyLatencyMs": 150000,
                    "draft": {"finalZh": "按量约官网五折，你可以先拿测试链接跑几条看实际扣费。"},
                }, base_dir=data_dir, domains_dir=domains_dir)
                self.assertEqual(r1["route"], "domain_rule")
                self.assertEqual(captured_payloads[0]["eventKind"], "outcome_observed")
                self.assertEqual(captured_payloads[0]["replyLatencyMs"], 150000)
                self.assertIn("注册链接", captured_payloads[0]["customerReplyText"])
                v1 = store.prefs_version("me", domain="acme", base_dir=data_dir, domains_dir=domains_dir)
                self.assertIn("直观单价对照", store.read_slotted_prefs("me", domain="acme", base_dir=data_dir)["domainPrefs"])

                r2 = server.consolidate_feedback_event({
                    "kind": "outcome_observed",
                    "persona": "me",
                    "domain": "acme",
                    "sourceText": "收到，我明天看下。",
                    "sentText": "好的，有问题随时说。",
                    "customerReplyText": "好的谢谢。",
                    "replyLatencyMs": 45000,
                    "draft": {"finalZh": "好的，有问题随时说。"},
                }, base_dir=data_dir, domains_dir=domains_dir)
                self.assertEqual(r2["route"], "ephemeral")
                self.assertEqual(v1, store.prefs_version("me", domain="acme", base_dir=data_dir, domains_dir=domains_dir))


    def test_post_restart_requires_extension_origin_and_schedules_restart(self):
        from email.message import Message
        import io

        def invoke_post(path, origin, body=b"{}"):
            handler = object.__new__(server.Handler)
            handler.path = path
            headers = Message()
            headers["Host"] = "127.0.0.1:8791"
            headers["Origin"] = origin
            headers["Content-Type"] = "application/json"
            headers["Content-Length"] = str(len(body))
            handler.headers = headers
            handler.rfile = io.BytesIO(body)
            handler.server = type("FakeServer", (), {"server_port": 8791})()
            captured = []
            handler.reply = lambda status, data: captured.append((status, data))
            handler.do_POST()
            return captured, handler.server

        with patch.object(server, "schedule_restart") as mock_restart:
            bad_out, _ = invoke_post("/restart", "https://example.com")
            self.assertEqual(bad_out, [(403, {"error": "仅接受 Sidecar 扩展。"})])
            mock_restart.assert_not_called()

            ok_out, fake_server = invoke_post("/restart", server.ORIGIN)
            self.assertEqual(ok_out, [(200, {"ok": True, "restarting": True})])
            mock_restart.assert_called_once_with(fake_server)

    def test_generate_suggested_revisions_schema_and_normalization(self):
        self.assertIn("suggestedRevisions", server.ROLE)
        captured_schemas = []
        responses = iter([
            {
                "incomingZh": "你们支持按量计费吗？价格怎么算？",
                "incomingPointCount": 2,
                "responseMode": "reply",
                "finalZh": "支持按量计费，按实际 token 消耗扣费。",
                "targetText": "Yes, pay-as-you-go billed by actual token usage.",
                "languageZh": "英语",
                "suggestedRevisions": [
                    {"label": "补单价举例", "prompt": "补充 1-2 个主力模型的公开单价方便客户直观评估"},
                    {"label": "补单价举例", "prompt": "重复标签应被去重"},
                    {"label": "   ", "prompt": "空标签应被过滤"},
                    {"label": "更简短", "prompt": ""},
                    {"label": "附试用入口", "prompt": "顺带提一下免绑卡免费测试额度"},
                ],
            },
            {
                "incomingZh": "我们需要定制合同与专属折扣",
                "incomingPointCount": 1,
                "responseMode": "inquiry",
                "inquiry": {"reasonZh": "缺少商务特批依据", "questions": ["预计月消耗多少？"], "handoffZh": ""},
                "finalZh": "",
                "targetText": "",
                "suggestedRevisions": [{"label": "不应保留", "prompt": "问询态必须清空"}],
            },
        ])

        def fake_run(args, **kwargs):
            schema_path = Path(args[args.index("--output-schema") + 1])
            captured_schemas.append(json.loads(schema_path.read_text()))
            out_path = Path(args[args.index("-o") + 1])
            out_path.write_text(json.dumps(next(responses), ensure_ascii=False), encoding="utf-8")
            return type("Result", (), {"returncode": 0})()

        with patch.object(server, "isolated_home"), \
             patch.object(server.store, "retrieve_core_context", return_value={}), \
             patch.object(server.store, "read_slotted_prefs", return_value={"voicePrefs": "", "domainPrefs": ""}), \
             patch.object(server.store, "read_guidance", return_value=""), \
             patch.object(server.shutil, "which", return_value="codex"), \
             patch.object(server.subprocess, "run", side_effect=fake_run):
            res_reply = server.generate({"conversation": {
                "messages": [{"role": "customer", "text": "Do you support pay-as-you-go pricing?"}],
                "persona": {"id": "me"},
            }})
            res_inquiry = server.generate({"conversation": {
                "messages": [{"role": "customer", "text": "We need custom contract terms"}],
                "persona": {"id": "me"},
            }})

        self.assertIn("suggestedRevisions", captured_schemas[0]["properties"])
        self.assertEqual(res_reply["suggestedRevisions"], [
            {"label": "补单价举例", "prompt": "补充 1-2 个主力模型的公开单价方便客户直观评估"},
            {"label": "更简短", "prompt": "更简短"},
            {"label": "附试用入口", "prompt": "顺带提一下免绑卡免费测试额度"},
        ])
        self.assertEqual(res_inquiry["suggestedRevisions"], [])


    def test_list_model_calls_filters_stats_facets_and_pagination(self):
        with tempfile.TemporaryDirectory() as tmp:
            calls = [
                {
                    "id": "call-1", "kind": "model_call", "status": "succeeded",
                    "at": "2026-12-10T10:00:00+00:00", "channel": "codex",
                    "model": "gpt-6.2-sol", "reasoning": "low", "tier": "ultrafast",
                    "mode": "reply", "domain": "acme", "scene": "acme_sales", "persona": "me",
                    "durationMs": 4000,
                    "usage": {"input_tokens": 1000, "cached_input_tokens": 400, "output_tokens": 200},
                    "request": {"messages": [{"role": "customer", "text": "Can we test API pricing?"}]},
                    "response": {
                        "incomingZh": "可以测试 API 报价吗？",
                        "relationZh": "销售回应 潜在客户",
                        "emotionZh": "冷静审视",
                        "attentionKeywords": ["API 报价"],
                        "finalZh": "可以，先发你测试额度。",
                        "targetText": "Yes, I can send you trial credits.",
                    },
                },
                {
                    "id": "call-2", "kind": "model_call", "status": "timeout",
                    "at": "2026-12-10T11:00:00+00:00", "channel": "codex",
                    "model": "gpt-6.2-sol", "mode": "translate", "domain": "general",
                    "durationMs": 105000, "errorType": "TimeoutExpired", "error": "timeout",
                    "request": {"task": "translate", "text": "Hello world"},
                },
                {
                    "id": "call-3", "kind": "model_call", "status": "succeeded",
                    "at": "2026-12-10T12:00:00+00:00", "channel": "codex",
                    "model": "gpt-6.2-sol", "mode": "reply", "domain": "general",
                    "durationMs": 2000,
                    "usage": {"input_tokens": 500, "cached_input_tokens": 100, "output_tokens": 80},
                    "request": {"messages": [{"role": "customer", "text": "小红书笔记内容"}]},
                    "response": {"incomingZh": "小红书笔记内容", "attentionKeywords": ["笔记"]},
                },
            ]
            for c in calls:
                self.assertTrue(store.record_model_call(c, base_dir=tmp))

            all_res = store.list_model_calls(limit=2, offset=0, base_dir=tmp)
            self.assertEqual(all_res["total"], 3)
            self.assertEqual([i["id"] for i in all_res["items"]], ["call-3", "call-2"])
            self.assertEqual(all_res["stats"]["succeeded"], 2)
            self.assertEqual(all_res["stats"]["timeout"], 1)
            self.assertEqual(all_res["stats"]["totalInputTokens"], 1500)
            self.assertEqual(all_res["stats"]["totalCachedTokens"], 500)
            self.assertEqual(all_res["facets"]["domains"], ["acme", "general"])
            self.assertEqual(all_res["facets"]["modes"], ["reply", "translate"])

            page2 = store.list_model_calls(limit=2, offset=2, base_dir=tmp)
            self.assertEqual([i["id"] for i in page2["items"]], ["call-1"])
            self.assertEqual(page2["items"][0]["attentionKeywords"], ["API 报价"])
            self.assertEqual(page2["items"][0]["relationZh"], "销售回应 潜在客户")

            filtered = store.list_model_calls(domain="acme", status="succeeded", query="报价", base_dir=tmp)
            self.assertEqual(filtered["total"], 1)
            self.assertEqual(filtered["items"][0]["id"], "call-1")

    def test_sent_observed_auto_populates_style_samples_and_deduplicates(self):
        with tempfile.TemporaryDirectory() as tmp:
            e1 = {
                "id": str(uuid4()),
                "at": "2026-12-10T10:00:00+00:00",
                "kind": "sent_observed",
                "persona": "rational",
                "channel": "im",
                "unassisted": True,
                "sourceText": "请问 API 怎么按量计费？",
                "sentText": "按实际消耗计费，没有月租，先跑几条最直观。",
            }
            e2 = {**e1, "id": str(uuid4()), "at": "2026-12-10T10:05:00+00:00"}
            self.assertTrue(store.record_journal_event(e1, base_dir=tmp))
            self.assertTrue(store.record_journal_event(e2, base_dir=tmp))
            with sqlite3.connect(store.db_path(tmp)) as db:
                rows = db.execute("SELECT persona_id, reply, source FROM style_samples").fetchall()
            self.assertEqual(len(rows), 1)
            self.assertEqual(rows[0], ("rational", "按实际消耗计费，没有月租，先跑几条最直观。", "unassisted"))
            ctx = store.retrieve_core_context("API 按量计费怎么算", channel="im", persona_id="rational", base_dir=tmp)
            self.assertEqual(len(ctx["styleSamples"]), 1)
            self.assertIn("没有月租", ctx["styleSamples"][0]["reply"])

    def test_bootstrap_persona_and_unassisted_consolidation(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            data_dir = root / "data"
            domains_dir = root / "domains"

            def fake_bootstrap(args, **kwargs):
                out_path = Path(args[args.index("-o") + 1])
                out_path.write_text(json.dumps({
                    "tagline": "直给务实",
                    "profile": "短句直给，先讲结论再给下一步。",
                    "attention": "先看真正卡点。",
                    "threshold": "有实质问题才回。",
                    "contextShift": "公域更短，私聊更稳。",
                    "samples": ["先拆成两步看清楚。"],
                    "antiPatterns": ["亲亲", "太棒了！"],
                }, ensure_ascii=False), encoding="utf-8")
                return type("Result", (), {"returncode": 0})()

            with patch.object(server, "isolated_home"), \
                 patch.object(server.shutil, "which", return_value="codex"), \
                 patch.object(server.subprocess, "run", side_effect=fake_bootstrap):
                persona = server.bootstrap_persona({
                    "rawSamples": "先拆成两步看清楚。\n这块没那么复杂，拿最小样本跑一轮就行。",
                    "basePersona": {"id": "rational", "color": "#3b82f6"},
                })
            self.assertEqual(persona["name"], "我的分身·直给务实")
            self.assertEqual(persona["role"], "self")
            self.assertIn("亲亲", persona["antiPatterns"])

            def fake_consolidate(args, **kwargs):
                payload = json.loads(kwargs["input"])
                self.assertTrue(payload["unassisted"])
                out_path = Path(args[args.index("-o") + 1])
                out_path.write_text(json.dumps({
                    "route": "voice",
                    "summary": "从自然实发中提炼短句直接风格",
                    "updatedSlotText": "- 直接给结论，不加客套铺垫",
                    "patchTarget": "",
                    "patchOld": "",
                    "patchNew": "",
                }, ensure_ascii=False), encoding="utf-8")
                return type("Result", (), {"returncode": 0})()

            with patch.dict("os.environ", {"SIDECAR_DATA_DIR": str(data_dir), "SIDECAR_DOMAINS_DIR": str(domains_dir)}), \
                 patch.object(server, "isolated_home"), \
                 patch.object(server.shutil, "which", return_value="codex"), \
                 patch.object(server.subprocess, "run", side_effect=fake_consolidate):
                res = server.consolidate_feedback_event({
                    "kind": "sent_observed",
                    "persona": "rational",
                    "domain": "general",
                    "unassisted": True,
                    "sourceText": "这个方案怎么落地？",
                    "sentText": "先拆两步，今天先把最小闭环跑通再扩。",
                }, base_dir=data_dir, domains_dir=domains_dir)
            self.assertEqual(res["route"], "voice")
            self.assertIn("直接给结论", store.read_slotted_prefs("rational", domain="general", base_dir=data_dir)["voicePrefs"])

    def test_domain_facts_unbounded_dedupe_retrieval_and_prefs_version(self):
        with tempfile.TemporaryDirectory() as tmp:
            data_dir = Path(tmp) / "data"
            domains_dir = Path(tmp) / "domains"
            (domains_dir / "acme").mkdir(parents=True)
            v0 = store.prefs_version("me", "acme", base_dir=data_dir, domains_dir=domains_dir)
            long_fact = "Canvas 不额外收费，" + ("仅按实际调用计费。" * 35)
            self.assertGreater(len(long_fact), 260)
            self.assertTrue(store.record_domain_fact(long_fact, domain="acme", base_dir=data_dir, domains_dir=domains_dir))
            self.assertFalse(store.record_domain_fact(long_fact.lower(), domain="acme", base_dir=data_dir, domains_dir=domains_dir))
            v1 = store.prefs_version("me", "acme", base_dir=data_dir, domains_dir=domains_dir)
            self.assertNotEqual(v0, v1)
            inline = store.retrieve_domain_facts(["acme"], "无关词", base_dir=data_dir, domains_dir=domains_dir)
            self.assertIn("Canvas 不额外收费", inline)
            for idx in range(26):
                self.assertTrue(store.record_domain_fact(f"常规产品说明条目 {idx}", domain="acme", base_dir=data_dir, domains_dir=domains_dir))
            all_facts = store.read_domain_facts("acme", base_dir=data_dir, domains_dir=domains_dir)
            self.assertEqual(len(all_facts), 27)
            ranked = store.retrieve_domain_facts(["acme"], "Canvas 收费吗", base_dir=data_dir, domains_dir=domains_dir)
            self.assertIn("Canvas 不额外收费", ranked.splitlines()[0])
            outcome = {}
            with patch.dict("os.environ", {"SIDECAR_DOMAINS_DIR": str(domains_dir)}):
                inserted = store.record_journal_event({
                    "id": "evt-fact-1",
                    "kind": "revision_completed",
                    "domain": "acme",
                    "persona": "me",
                    "draft": {"lessonRoute": "domain_fact", "styleLesson": "接口调用无需代理可直接连接。"},
                }, base_dir=data_dir, outcome=outcome)
            self.assertTrue(inserted)
            self.assertEqual(outcome, {"route": "domain_fact", "text": "接口调用无需代理可直接连接。", "inserted": True})
            self.assertIn("- 接口调用无需代理可直接连接。", store.read_domain_facts("acme", base_dir=data_dir, domains_dir=domains_dir))

    def test_concurrent_domain_fact_saves_keep_each_fact(self):
        with tempfile.TemporaryDirectory() as tmp:
            facts = [f"并发保存的业务事实 {index}" for index in range(20)]

            def save(fact):
                return store.record_domain_fact(fact, domain="demo", base_dir=tmp)

            with ThreadPoolExecutor(max_workers=8) as workers:
                self.assertTrue(all(workers.map(save, facts)))
            self.assertCountEqual(
                store.read_domain_facts("demo", base_dir=tmp),
                [f"- {fact}" for fact in facts],
            )

    def test_rules_md_truncation_widened_to_6000(self):
        with tempfile.TemporaryDirectory() as tmp:
            dom = Path(tmp) / "acme"
            dom.mkdir(parents=True)
            (dom / "domain.json").write_text(json.dumps({"id": "acme", "name": "Acme", "rulesFile": "RULES.md"}), encoding="utf-8")
            marker_mid = "MARKER_AT_4200"
            marker_end = "MARKER_PAST_6200"
            content = ("规则" * 2100) + marker_mid + ("说明" * 1100) + marker_end
            (dom / "RULES.md").write_text(content, encoding="utf-8")
            with patch.dict("os.environ", {"SIDECAR_DOMAINS_DIR": tmp}):
                ctx = store.retrieve_domain_context("acme", "规则", domains_dir=Path(tmp))
            self.assertIn(marker_mid, ctx.get("rules", ""))
            self.assertNotIn(marker_end, ctx.get("rules", ""))

    def test_consolidate_domain_fact_and_audit_logging_success_and_failure(self):
        with tempfile.TemporaryDirectory() as tmp:
            data_dir = Path(tmp) / "data"
            domains_dir = Path(tmp) / "domains"
            (domains_dir / "acme").mkdir(parents=True)

            def fake_ok(args, **kwargs):
                self.assertIn('service_tier="default"', args)
                out_path = Path(args[args.index("-o") + 1])
                out_path.write_text(json.dumps({
                    "route": "domain_fact",
                    "summary": "记录数据留存口径",
                    "factText": "不保存请求内容，也不会用于模型训练。",
                    "updatedSlotText": "",
                    "patchTarget": "",
                    "patchOld": "",
                    "patchNew": "",
                }, ensure_ascii=False), encoding="utf-8")
                stdout = json.dumps({"type": "turn.completed", "usage": {"input_tokens": 120, "output_tokens": 30}}) + "\n"
                return type("Result", (), {"returncode": 0, "stdout": stdout, "stderr": ""})()

            event = {
                "kind": "inquiry_answered",
                "persona": "me",
                "domain": "acme",
                "sourceText": "你们会用请求数据训练模型吗？",
                "answerText": "不保存请求内容，也不会用于训练。",
            }
            with patch.dict("os.environ", {"SIDECAR_DATA_DIR": str(data_dir), "SIDECAR_DOMAINS_DIR": str(domains_dir)}), \
                 patch.object(server, "isolated_home"), \
                 patch.object(server.shutil, "which", return_value="codex"):
                with patch.object(server.subprocess, "run", side_effect=fake_ok):
                    res = server.consolidate_feedback_event(event, base_dir=data_dir, domains_dir=domains_dir)
                self.assertEqual(res["route"], "domain_fact")
                self.assertIn("- 不保存请求内容，也不会用于模型训练。", store.read_domain_facts("acme", base_dir=data_dir, domains_dir=domains_dir))

                def fake_fail(args, **kwargs):
                    return type("Result", (), {"returncode": 1, "stdout": "", "stderr": "auth expired"})()

                with patch.object(server.subprocess, "run", side_effect=fake_fail):
                    self.assertIsNone(server.consolidate_feedback_event(event, base_dir=data_dir, domains_dir=domains_dir))

                with patch.object(server.subprocess, "run", side_effect=server.subprocess.TimeoutExpired(cmd="codex", timeout=45)):
                    self.assertIsNone(server.consolidate_feedback_event(event, base_dir=data_dir, domains_dir=domains_dir))

            calls = store.list_model_calls(mode="consolidate", limit=10, base_dir=data_dir)["items"]
            self.assertEqual({c["tier"] for c in calls}, {"default"})
            statuses = {c["status"]: c for c in calls}
            self.assertEqual(set(statuses.keys()), {"succeeded", "failed", "timeout"})
            self.assertEqual(statuses["succeeded"]["usage"]["inputTokens"], 120)
            self.assertIn("auth expired", statuses["failed"]["error"])


if __name__ == "__main__":
    unittest.main()
