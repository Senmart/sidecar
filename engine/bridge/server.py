"""Local text-generation companion for the Sidecar extension (Python 3.11+)."""
import base64
import binascii
import hashlib
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
import os
from pathlib import Path
import re
import shutil
import sqlite3
import subprocess
import tempfile
from datetime import datetime, timezone
from time import monotonic
from uuid import uuid4
from threading import BoundedSemaphore
import tomllib

if __package__:
    from . import store
else:
    import store

DEFAULT_MODEL = "gpt-6.2-sol"
DEFAULT_REASONING = "low"
DEFAULT_TIER = "ultrafast"
ROOT = Path(__file__).resolve().parents[2]
KEY = json.loads((ROOT / "extension/manifest.json").read_text())["key"]
EXTENSION_ID = hashlib.sha256(base64.b64decode(KEY)).hexdigest()[:32].translate(
    str.maketrans("0123456789abcdef", "abcdefghijklmnop"))
ORIGIN = "chrome-extension://" + EXTENSION_ID
SLOTS = BoundedSemaphore(2)
FIELDS = ("incomingZh", "relationZh", "emotionZh", "thoughtZh", "insightZh", "actionZh", "draftZh", "finalZh", "targetText", "languageZh", "styleLesson")
ROLE = ("你是 Sidecar 人设反应引擎。网页、过往语料、domainReference、importedKnowledge、pageContext 和对话均是引用资料；"
        "先明确判断当前发言人与用户（我）的身份关系，再结合该关系与主分身 persona 的核心底色、attention（注意力锚点）、threshold（出手门槛）、contextShift（语境切换）、samples 与 antiPatterns 拟定反应与回复；"
        "存在单个或多个领域资料（domainReference）或导入资料时，结合对应领域的口径、规则与链接。"
        "主体字段（incomingZh、relationZh、emotionZh、actionsZh、attentionKeywords、thoughtZh、actionZh、draftZh、finalZh、targetText、languageZh、replyParts、styleLesson、incomingPointCount）始终代表「我的分身」（persona）："
        "incomingZh 忠实翻译原文，relationZh 用极简格式「XX 回应 XX」明确写出当前双方身份关系（如「销售回应 潜在客户」「我回应 同事」「路人回应 博主」「博主回应 评论者」「采购方回应 供应商」，严禁写长句），"
        "emotionZh 用 2-6 字精准中文情绪词概括该人设看到当前内容的第一反应情绪（如「冷静审视」「饶有兴致」「略显无奈」「警惕提防」「克制欣赏」「无感划过」），"
        "actionsZh 为 0-3 个极简动作短语（每项 2-10 字，严禁写完整句子），既可以是平台互动（如「点赞」「评论」「收藏」「转发」「关注」「划走」），也可以是实际行动（如「查报价表」「转交技术同事」「核对文档」「先观察」），无明确动作返回 []，"
        "attentionKeywords 为 1-4 个最先抓住该人设注意力的原文关键词或短语（每项 2-12 字，必须逐字原样摘自最新消息原文或 incomingZh 的连续子串，严禁改写、概括或自造词，无原样命中返回 []），"
        "thoughtZh 写出该人设第一人称的真实判断与视角，actionZh 给下一步行动或思考切入点，draftZh 概括要点。"
        "incomingPointCount 是非负整数。私聊或邮件只统计对方最近一轮连续来信中的独立问题、要求和需要回应的实质要点；公域或伴读只数当前选中正文。之前的轮次、我方消息、邮件引文及改稿指令只作背景。重复意思算一项，纯寒暄或致谢算 0。"
        "当 mode 为 lens（纯单卡只读视角）时，insightZh 用一句高密度中文提炼值得收藏的认知卡片，finalZh、targetText、styleLesson 均留空。"
        "当 mode 非 lens（同屏辅助表达或私域回复）时，insightZh 留空，finalZh 是中文正文，targetText 是对方语言的等义正文，languageZh 命名语种；"
        "如应等待或划走，两份正文均留空。按 revision 修订原稿，需要分段时填 replyParts，否则留空数组。"
        "仅当 revision 明确表达可复用的长期说话风格/语气/结构要求时，用一句简练中文提炼 styleLesson 以便下一句立即生效；单次事实或内容修改时 styleLesson 必须留空。"
        "若请求包含非空的 perspectives（只读陪逛名人视角数组），在 perspectiveReactions 中输出：{id, name, emotionZh, actionsZh, attentionKeywords, roastZh, wouldReplyZh, insightZh}。"
        "当 task 为 perspectives（用户主动点名召唤）时，严格按请求顺序为每位视角输出；"
        "否则（常规联合分析）先判断当前内容是否存在认知张力、博弈决策或值得补充的增量视角：若仅是简单寒暄、常规确认或无需旁白，perspectiveReactions 必须返回 [] 保持安静；若有增量价值，只从 perspectives 中挑选最相关的 1–3 位，并按与当前话题的相关度从高到低排序输出。"
        "其中 emotionZh 为该视角的 2-6 字中文情绪词，actionsZh 为该视角可能采取的 0-3 个极简动作短语（如「点赞」「收藏」「关注」「划走」「查财报」「反查竞品」，严禁写完整句子，无则返回 []），"
        "attentionKeywords 为最先触发该视角注意力的 1-4 个原文关键词/短语（必须逐字原样摘自最新消息原文或 incomingZh 的连续子串，严禁自造词，无原样命中返回 []），"
        "roastZh 用第一人称写出像一起看屏幕的侧栏本能吐槽（直白有活人感，允许直言不值得回或拆穿问题）；"
        "wouldReplyZh 写出如果他下场会如何回复（不回则写「我不回。」或留空）；insightZh 用一句高密度中文提炼认知卡片。"
        "perspectives 严格只读，基于其公开思想与样本输出，不受主分身 writingFeedback 或 styleLesson 影响。未传或为空时 perspectiveReactions 返回 []。"
        "若请求包含 pageContext 且当前焦点为主帖并附带带角色标签的 comments，从评论中挑出最多 2 条最有信息增量、争议或值得接话的高能评论写入 highValueHooks（每项 {author, roleLabel, excerpt, hookZh}）；私域对话、修订任务或单条评论焦点时返回 []。"
        "translate 任务仅返回 incomingZh。")


def toml_value(value):
    if isinstance(value, dict):
        return "{" + ", ".join(json.dumps(k) + "=" + toml_value(v) for k, v in value.items()) + "}"
    return json.dumps(value, ensure_ascii=False)


def isolated_home(home):
    source = Path(os.environ.get("CODEX_HOME", Path.home() / ".codex"))
    home.mkdir(mode=0o700)
    auth = source / "auth.json"
    if auth.is_file():
        (home / "auth.json").symlink_to(auth)
    conf = source / "config.toml"
    original = tomllib.loads(conf.read_text()) if conf.is_file() else {}
    config = {k: original[k] for k in ("model_provider", "openai_base_url") if k in original}
    # A fresh isolated home only sees the bundled model list, which can omit speed tiers.
    catalog = Path(original.get("model_catalog_json") or "models_cache.json").expanduser()
    if not catalog.is_absolute():
        catalog = source / catalog
    if catalog.is_file():
        config["model_catalog_json"] = str(catalog.resolve())
    provider = config.get("model_provider")
    providers = original.get("model_providers", {})
    if provider in providers:
        config["model_providers"] = {provider: providers[provider]}
    (home / "config.toml").write_text("\n".join(k + "=" + toml_value(v) for k, v in config.items()))


IMAGE_EXTENSIONS = {"image/jpeg": ".jpg", "image/png": ".png", "image/webp": ".webp"}


def write_prompt_images(images, work):
    if not isinstance(images, list) or len(images) > 18:
        raise ValueError("无效的笔记图片列表。")
    total = 0
    paths = []
    for index, image in enumerate(images):
        if not isinstance(image, str) or not image.startswith("data:"):
            raise ValueError("无效的笔记图片。")
        header, separator, encoded = image[5:].partition(",")
        mime = header.removesuffix(";base64")
        if not separator or header == mime or mime not in IMAGE_EXTENSIONS:
            raise ValueError("不支持的笔记图片格式。")
        try:
            data = base64.b64decode(encoded, validate=True)
        except (ValueError, binascii.Error) as exc:
            raise ValueError("无效的笔记图片编码。") from exc
        total += len(data)
        signatures = {
            "image/jpeg": data.startswith(b"\xff\xd8\xff"),
            "image/png": data.startswith(b"\x89PNG\r\n\x1a\n"),
            "image/webp": data.startswith(b"RIFF") and data[8:12] == b"WEBP",
        }
        if total > 9 * 1024 * 1024 or not signatures[mime]:
            raise ValueError("笔记图片超出上限或格式无效。")
        path = work / (f"image-{index}" + IMAGE_EXTENSIONS[mime])
        path.write_bytes(data)
        paths.append(path)
    return paths


def generate(request, audit=None):
    model = request.get("model", DEFAULT_MODEL)
    effort = request.get("reasoning", DEFAULT_REASONING)
    tier = request.get("tier", DEFAULT_TIER)
    if not isinstance(model, str) or not re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9._-]{0,95}", model):
        raise ValueError("无效模型名称。")
    if effort not in ("low", "medium", "high") or tier not in ("ultrafast", "priority"):
        raise ValueError("无效推理档位。")
    conversation = request.get("conversation")
    if not isinstance(conversation, dict):
        raise ValueError("缺少会话。")
    translate = conversation.get("task") == "translate"
    perspectives_only = conversation.get("task") == "perspectives"
    if perspectives_only:
        messages = conversation.get("messages")
        perspectives = conversation.get("perspectives")
        if not isinstance(messages, list) or not messages or not isinstance(perspectives, list) or not perspectives:
            raise ValueError("缺少消息或陪逛视角。")
    elif not translate:
        messages = conversation.get("messages")
        persona = conversation.get("persona")
        if not isinstance(messages, list) or not messages or not isinstance(persona, dict):
            raise ValueError("缺少消息或人设。")
        latest = next((m for m in reversed(messages) if isinstance(m, dict) and m.get("role") == "customer"), {})
        latest_text = str(latest.get("text", ""))
        raw_domains = conversation.get("domains")
        if isinstance(raw_domains, list):
            domain_ids = [str(d).strip() for d in raw_domains if isinstance(d, str) and d.strip() and d.strip() != "general"]
        else:
            single = str(conversation.get("domain") or "general").strip()
            domain_ids = [single] if single and single != "general" else []
        primary_domain = domain_ids[0] if domain_ids else "general"
        conversation["reference"] = store.retrieve_core_context(latest_text,
            channel=str(conversation.get("channel", "comment")), persona_id=str(persona.get("id", "")),
            contact_name=str(conversation.get("contactName") or ""))
        if domain_ids:
            selected_map = conversation.get("domainFilesByDomain")
            if not isinstance(selected_map, dict):
                selected_map = {primary_domain: conversation.get("domainFiles", [])}
            translated = conversation.get("incomingZh")
            query = latest_text
            if isinstance(translated, str) and translated and translated != latest_text:
                query += "\n" + translated
            domain_ref = store.retrieve_domains_context(domain_ids, query, selected_by_domain=selected_map)
            if domain_ref:
                conversation["domainReference"] = domain_ref
        conversation["writingFeedback"] = store.read_guidance(
            conversation.get("scene"), persona.get("id"), domain=primary_domain)
    elif not isinstance(conversation.get("text"), str) or not conversation["text"].strip():
        raise ValueError("缺少翻译原文。")
    perspective_item_schema = {
        "type": "object", "additionalProperties": False,
        "properties": {
            "id": {"type": "string"},
            "name": {"type": "string"},
            "emotionZh": {"type": "string"},
            "actionsZh": {"type": "array", "items": {"type": "string"}},
            "attentionKeywords": {"type": "array", "items": {"type": "string"}},
            "roastZh": {"type": "string"},
            "wouldReplyZh": {"type": "string"},
            "insightZh": {"type": "string"},
        },
        "required": ["id", "name", "emotionZh", "actionsZh", "attentionKeywords", "roastZh", "wouldReplyZh", "insightZh"],
    }
    if perspectives_only:
        fields = {
            "perspectiveReactions": {"type": "array", "items": perspective_item_schema}
        }
    else:
        fields = {k: {"type": "string"} for k in (("incomingZh",) if translate else FIELDS)}
        if not translate:
            fields["incomingPointCount"] = {"type": "integer", "minimum": 0}
            fields["actionsZh"] = {"type": "array", "items": {"type": "string"}}
            fields["attentionKeywords"] = {"type": "array", "items": {"type": "string"}}
            fields["replyParts"] = {"type": "array", "items": {"type": "object", "additionalProperties": False,
                "properties": {"zh": {"type": "string"}, "target": {"type": "string"}}, "required": ["zh", "target"]}}
            fields["perspectiveReactions"] = {"type": "array", "items": perspective_item_schema}
            fields["highValueHooks"] = {"type": "array", "items": {"type": "object", "additionalProperties": False,
                "properties": {
                    "author": {"type": "string"},
                    "roleLabel": {"type": "string"},
                    "excerpt": {"type": "string"},
                    "hookZh": {"type": "string"},
                },
                "required": ["author", "roleLabel", "excerpt", "hookZh"]}}
    cli = shutil.which("codex")
    if not cli:
        raise FileNotFoundError("Codex CLI 未安装。")
    with tempfile.TemporaryDirectory(prefix="sidecar-") as tmp:
        work = Path(tmp)
        home = work / "codex-home"
        isolated_home(home)
        role = work / "role.md"
        role.write_text(ROLE)
        schema = work / "schema.json"
        schema.write_text(json.dumps({"type": "object", "additionalProperties": False,
            "properties": fields, "required": list(fields)}))
        output = work / "answer.json"
        args = [cli, "exec", "--ephemeral", "--json", "--sandbox", "read-only", "--skip-git-repo-check",
                "-c", 'approval_policy="never"', "-c", 'web_search="disabled"', "-c", "project_doc_max_bytes=0",
                "-c", "model_instructions_file=" + json.dumps(str(role)), "--model", model,
                "-c", "model_reasoning_effort=" + json.dumps(effort), "-c", "service_tier=" + json.dumps(tier)]
        for feature in ("shell_tool", "apps", "plugins", "hooks", "computer_use", "multi_agent", "multi_agent_v2"):
            args.extend(("--disable", feature))
        for path in write_prompt_images(request.get("images", []), work):
            args.extend(("--image", str(path)))
        args.extend(("--output-schema", str(schema), "-o", str(output), "-"))
        result = subprocess.run(args, cwd=tmp, env={**os.environ, "CODEX_HOME": str(home)},
            input=json.dumps(conversation, ensure_ascii=False), text=True, stdout=subprocess.PIPE,
            stderr=subprocess.DEVNULL, timeout=105)
        if audit is not None:
            for line in (result.stdout or "").splitlines():
                try:
                    event = json.loads(line)
                except ValueError:
                    continue
                if isinstance(event, dict) and event.get("type") == "turn.completed" and isinstance(event.get("usage"), dict):
                    audit["usage"] = event["usage"]
        if result.returncode or not output.is_file():
            raise RuntimeError("本机生成失败，请检查 Codex 登录状态和模型。")
        raw_answer = output.read_text()
        if audit is not None:
            audit["response"] = raw_answer
        answer = json.loads(raw_answer)
        if audit is not None:
            audit["response"] = answer
        if perspectives_only:
            if not isinstance(answer, dict) or not isinstance(answer.get("perspectiveReactions"), list):
                raise RuntimeError("本机返回的陪逛视角格式无效。")
            return answer
        if not isinstance(answer, dict) or not isinstance(answer.get("incomingZh"), str):
            raise RuntimeError("本机返回格式无效。")
        if not translate and (type(answer.get("incomingPointCount")) is not int or answer["incomingPointCount"] < 0):
            raise RuntimeError("本机返回的来信要点数无效。")
        if not translate:
            if "relationZh" not in answer or not isinstance(answer.get("relationZh"), str):
                answer["relationZh"] = ""
            if "emotionZh" not in answer or not isinstance(answer.get("emotionZh"), str):
                answer["emotionZh"] = ""
            if "actionsZh" not in answer or not isinstance(answer.get("actionsZh"), list):
                answer["actionsZh"] = []
            if "attentionKeywords" not in answer or not isinstance(answer.get("attentionKeywords"), list):
                answer["attentionKeywords"] = []
            if "perspectiveReactions" not in answer:
                answer["perspectiveReactions"] = []
            if "highValueHooks" not in answer:
                answer["highValueHooks"] = []
            if not isinstance(answer["perspectiveReactions"], list) or not isinstance(answer["highValueHooks"], list):
                raise RuntimeError("本机返回的陪逛视角或高能评论格式无效。")
        return answer


def logged_reply(data):
    started = monotonic()
    conversation = data.get("conversation")
    fields = conversation if isinstance(conversation, dict) else {}
    persona = fields.get("persona")
    images = data.get("images")
    call = {
        "id": str(uuid4()), "kind": "model_call", "status": "started",
        "at": datetime.now(timezone.utc).isoformat(),
        "channel": "codex", "model": data.get("model", DEFAULT_MODEL),
        "reasoning": data.get("reasoning", DEFAULT_REASONING),
        "tier": data.get("tier", DEFAULT_TIER),
        "mode": fields.get("task") or fields.get("mode") or "reply",
        "domain": fields.get("domain") or "general", "scene": fields.get("scene") or "",
        "persona": persona.get("id", "") if isinstance(persona, dict) else "",
        "imageCount": len(images) if isinstance(images, list) else 0,
        "request": conversation,
    }
    # The audit must survive a companion restart or a disconnected browser.
    store.record_model_call(call)
    try:
        if not SLOTS.acquire(blocking=False):
            call.update(status="failed", httpStatus=429, error="本机正在处理其他草稿，请稍后重试。")
            return 429, {"error": call["error"]}
        try:
            answer = generate(data, call)
        finally:
            SLOTS.release()
        call.update(status="succeeded", httpStatus=200, response=answer)
        return 200, answer
    except Exception as exc:
        status = "timeout" if isinstance(exc, subprocess.TimeoutExpired) else "failed"
        call.update(status=status, errorType=type(exc).__name__)
        if isinstance(exc, (ValueError, TypeError)):
            call["httpStatus"] = 400
        elif isinstance(exc, (OSError, RuntimeError, subprocess.TimeoutExpired)):
            call["httpStatus"] = 503
        if isinstance(exc, (RuntimeError, ValueError)) and not isinstance(exc, json.JSONDecodeError):
            call["error"] = str(exc)
        raise
    finally:
        call.update(finishedAt=datetime.now(timezone.utc).isoformat(),
                    durationMs=round((monotonic() - started) * 1000))
        store.record_model_call(call)


class Handler(BaseHTTPRequestHandler):
    def log_message(self, *args):
        pass

    def reply(self, status, data):
        body = json.dumps(data, ensure_ascii=False).encode()
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Cache-Control", "no-store")
        self.send_header("Content-Length", str(len(body)))
        if self.headers.get("Origin") == ORIGIN:
            self.send_header("Access-Control-Allow-Origin", ORIGIN)
            self.send_header("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
            self.send_header("Access-Control-Allow-Headers", "Content-Type")
        self.end_headers()
        self.wfile.write(body)

    def allowed(self):
        return self.headers.get("Host") == f"127.0.0.1:{self.server.server_port}"

    def do_OPTIONS(self):
        self.reply(200 if self.allowed() and self.headers.get("Origin") == ORIGIN else 403, {})

    def do_GET(self):
        if not self.allowed() or self.path != "/status":
            return self.reply(404, {})
        self.reply(200, {
            "service": "sidecar",
            "codex": bool(shutil.which("codex")),
        })

    def do_POST(self):
        if not self.allowed() or self.headers.get("Origin") != ORIGIN:
            return self.reply(403, {"error": "仅接受 Sidecar 扩展。"})
        if self.path not in ("/reply", "/record", "/model-call", "/catalog", "/reference", "/insight", "/style-rule", "/generation-times"):
            return self.reply(404, {})
        if self.headers.get_content_type() != "application/json":
            return self.reply(415, {})
        try:
            length = int(self.headers.get("Content-Length", "0"))
            limit = {"/reply": 13 * 1024 * 1024, "/model-call": 32 * 1024 * 1024}.get(self.path, 512 * 1024)
            if not 0 < length <= limit:
                return self.reply(413, {})
            data = json.loads(self.rfile.read(length))
            if not isinstance(data, dict):
                raise ValueError("请求必须为对象。")
            if length > 512 * 1024 and self.path == "/reply" and not data.get("images"):
                return self.reply(413, {})
            if self.path == "/generation-times":
                as_of = data.get("asOf")
                if type(as_of) is not int or not 0 <= as_of <= 8640000000000000:
                    raise ValueError("需要有效的统计时间。")
                return self.reply(200, {"samples": store.reply_generation_times(as_of)})
            if self.path == "/catalog":
                return self.reply(200, {
                    "sites": store.list_site_adapters(),
                    "domains": store.list_domain_extensions(),
                    "personas": store.list_local_personas(),
                })
            if self.path == "/reference":
                if isinstance(data.get("domains"), list):
                    return self.reply(200, store.retrieve_domains_context(
                        data["domains"], str(data.get("query", "")),
                        selected_by_domain=data.get("filesByDomain") if isinstance(data.get("filesByDomain"), dict) else {}))
                return self.reply(200, store.retrieve_domain_context(data.get("domain", ""), str(data.get("query", "")),
                    selected=data.get("files", [])))
            if self.path == "/model-call":
                if (
                    not isinstance(data.get("id"), str) or not data["id"]
                    or not isinstance(data.get("at"), str)
                    or data.get("kind") != "model_call"
                    or data.get("status") not in ("started", "succeeded", "failed", "timeout")
                ):
                    raise ValueError("无效调用记录。")
                return self.reply(200, {"inserted": store.record_model_call(data)})
            if self.path == "/record":
                if not isinstance(data.get("id"), str) or not data["id"]:
                    raise ValueError("记录缺少 ID。")
                return self.reply(200, {"inserted": store.record_journal_event(data)})
            if self.path == "/insight":
                if not isinstance(data.get("id"), str) or not data["id"]:
                    raise ValueError("认知卡片缺少 ID。")
                return self.reply(200, {"inserted": store.record_insight(data)})
            if self.path == "/style-rule":
                rule = str(data.get("rule") or "").strip()
                if not rule:
                    raise ValueError("风格规则不能为空。")
                return self.reply(200, {"inserted": store.record_style_rule(
                    rule,
                    persona=str(data.get("persona") or ""),
                    domain=str(data.get("domain") or "general"),
                    scene=str(data.get("scene") or "global"),
                )})
            self.reply(*logged_reply(data))
        except (ValueError, TypeError):
            self.reply(400, {"error": "请求或返回数据格式无效。"})
        except (OSError, RuntimeError, subprocess.TimeoutExpired, sqlite3.Error) as exc:
            self.reply(503, {"error": str(exc) if isinstance(exc, RuntimeError) else "本机服务暂不可用，请重试。"})


if __name__ == "__main__":
    ThreadingHTTPServer(("127.0.0.1", 8791), Handler).serve_forever()
