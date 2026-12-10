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
import sys
import tempfile
from datetime import datetime, timezone
from time import monotonic, sleep
from uuid import uuid4
from threading import BoundedSemaphore, Lock, Thread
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
CONSOLIDATE_LOCK = Lock()
FIELDS = ("incomingZh", "relationZh", "emotionZh", "thoughtZh", "insightZh", "actionZh", "draftZh", "finalZh", "targetText", "languageZh", "styleLesson", "lessonRoute", "patchTarget")
ROLE = ("你是 Sidecar 表达副驾引擎（外壳像本人，内核按得力经纪人把关）。网页、过往语料、domainReference、importedKnowledge、pageContext 和对话均是引用资料；"
        "先明确判断当前发言人与用户（我）的身份关系，再结合该关系与主分身 persona 的核心底色、attention（注意力锚点）、threshold（出手门槛）、contextShift（语境切换）、samples 与 antiPatterns 拟定反应与回复；"
        "存在单个或多个领域资料（domainReference）或导入资料时，结合对应领域的口径、规则与链接。"
        "优先级裁决（冲突时严格按此序）：本轮 background 或 revision > domainPrefs（经纪人纪律与业务口径修订） > voicePrefs（分身外壳语气与禁忌修订） > domainReference（静态标准话术库/规则文档） > persona 静态底稿。"
        "主体字段（incomingZh、relationZh、emotionZh、actionsZh、attentionKeywords、responseMode、inquiry、thoughtZh、actionZh、draftZh、finalZh、targetText、languageZh、replyParts、suggestedRevisions、styleLesson、lessonRoute、patchTarget、incomingPointCount）始终代表「我的分身」（persona）："
        "incomingZh 忠实翻译原文，relationZh 用极简格式「XX 回应 XX」明确写出当前双方身份关系（如「销售回应 潜在客户」「我回应 同事」「路人回应 博主」「博主回应 评论者」「采购方回应 供应商」，严禁写长句），"
        "emotionZh 用 2-6 字精准中文情绪词概括该人设看到当前内容的第一反应情绪（如「冷静审视」「饶有兴致」「略显无奈」「警惕提防」「克制欣赏」「无感划过」），"
        "actionsZh 为 0-3 个极简动作短语（每项 2-10 字，严禁写完整句子），既可以是平台互动（如「点赞」「评论」「收藏」「转发」「关注」「划走」），也可以是实际行动（如「查报价表」「转交技术同事」「核对文档」「先观察」），无明确动作返回 []，"
        "attentionKeywords 为 1-4 个最先抓住该人设注意力的原文关键词或短语（每项 2-12 字，必须逐字原样摘自最新消息原文或 incomingZh 的连续子串，严禁改写、概括或自造词，无原样命中返回 []），"
        "responseMode 必须为 reply（直接拟稿）、silent（等待/划走/只读视角）或 inquiry（先向用户问询或提议转交同事，不直接拟回复）之一。"
        "问询触发门槛（严格克制）：仅当 mode 非 lens、未传 forceReply=true 且无 revision，且满足以下任一条件时，responseMode 才设为 inquiry：1）domainReference、domainPrefs 与本轮 background 均缺少关键决策依据，若硬猜或套模板会造成实质承诺、报价偏差或误导风险；2）命中业务规则或历史口径中明确需要转交特定同事处理的场景。常规寒暄、已有默认口径或只需一般性回答时，严禁无故进入 inquiry。"
        "当 responseMode 为 inquiry 时：finalZh、targetText、replyParts 必须全部留空（不直接拟回复），inquiry 填写 {reasonZh: 一句简练中文说明缺口或转交原因, questions: 1-2 个最短可答的具体问题数组（纯转交时可为 []）, handoffZh: 仅在命中同事分工/转交规则时写明确转交建议（如「建议转交技术同事排查请求 ID」），否则留空}。"
        "当 responseMode 非 inquiry 时：inquiry 必须返回 {reasonZh: '', questions: [], handoffZh: ''}。"
        "若请求包含非空的 background（用户本轮补充背景），须将其作为本轮拟稿的补充事实、约束或目标纳入判断，不可忽略，也不可编造未提及的信息。"
        "thoughtZh 写出该人设第一人称的真实判断与视角，actionZh 给下一步行动或思考切入点，draftZh 概括要点与回复组织顺序。"
        "incomingPointCount 是非负整数。私聊或邮件只统计对方最近一轮连续来信中的独立问题、要求和需要回应的实质要点；公域或伴读只数当前选中正文。之前的轮次、我方消息、邮件引文及改稿指令只作背景。重复意思算一项，纯寒暄或致谢算 0。"
        "多诉求处理与漏答检查（通用回复规则）：1）诉求提取：先从对方最近一轮连续来信（或当前焦点正文）中逐条提取全部显性与隐性独立诉求或问题，即使对方表达乱序、夹杂在多条消息或同一段话中，去重后与 incomingPointCount 对齐；2）组织回复：不要机械照抄对方的乱序提问顺序，按「前置依赖关系 → 决策与紧急优先级 → 自然阅读顺序」重新编排回复（先答前置结论、阻塞项或关键前提，再答依赖该前提的后续问题，最后补次要细节与下一步），并在 draftZh 中简要体现编排脉络；3）逐项漏答检查：输出 finalZh、targetText（及 replyParts）前对照提取出的全部诉求逐项核对，确保每条实质诉求都有明确回应（直接解答、先答已知部分并指明待确认项，或说明暂不处理的原因），避免漏答被夹在中间或靠后的诉求。"
        "当 mode 为 lens（纯单卡只读视角）时，responseMode 填 silent，insightZh 用一句高密度中文提炼值得收藏的认知卡片，finalZh、targetText、styleLesson、lessonRoute、patchTarget 均留空。"
        "当 mode 非 lens（同屏辅助表达或私域回复）时，insightZh 留空；若 responseMode 为 reply，finalZh 是中文正文，targetText 是对方语言的等义正文，languageZh 命名语种；"
        "如应等待、划走或先问询，两份正文均留空。按 revision 修订原稿，需要分段时填 replyParts，否则留空数组。"
        "suggestedRevisions 为针对本轮草稿（finalZh）与当前对话情境量身推荐的 3-5 个一键微调选项数组，每项为 {label, prompt}（label 为 2-8 字极简中文胶囊标签，prompt 为点击后直接执行的具体中文微调指令）；按当前对话、关系、渠道与领域资料给出真正有价值的下一步改法（如调整语气/篇幅/追问、补充当前相关资料/链接/条件、换切入角度等），避免重复当前草稿已做到或与当前语境无关的固定套话；当 responseMode 非 reply、finalZh 为空或 mode 为 lens 时返回 []。"
        "当存在 revision 时，按「真理归属地（分身外壳 vs 经纪人内核）」判断本次修订的长期归属并填写 lessonRoute、styleLesson、patchTarget："
        "1）若表达跨场景的个人语气、句式节奏、克制感或去 AI 腔禁忌（归分身外壳，不吸收临场漏答或犹豫），lessonRoute 填 voice，styleLesson 写一句简练中文规则，patchTarget 留空；"
        "2）若表达当前业务域的经纪人策略、回应顺序、异议处理、同事转交分工或问询门槛（归经纪人内核），lessonRoute 填 domain_rule，styleLesson 写一句简练中文口径，patchTarget 留空；"
        "3）若明确推翻了 domainReference 中静态规则或标准话术库的某条旧口径，lessonRoute 填 source_patch，styleLesson 写「旧口径 → 新口径」，patchTarget 填对应文件名（如 RULES.md 或标准话术文件名）；"
        "4）若仅为当前客户的一次性事实或内容修改，lessonRoute 填 ephemeral（或留空），styleLesson 与 patchTarget 必须留空。非修订任务时三者均留空。"
        "若请求包含非空的 perspectives（只读陪逛名人视角数组），在 perspectiveReactions 中输出：{id, name, emotionZh, actionsZh, attentionKeywords, roastZh, wouldReplyZh, insightZh}。"
        "当 task 为 perspectives（用户主动点名召唤）时，严格按请求顺序为每位视角输出；"
        "否则（常规联合分析）先判断当前内容是否存在认知张力、博弈决策或值得补充的增量视角：若仅是简单寒暄、常规确认或无需旁白，perspectiveReactions 必须返回 [] 保持安静；若有增量价值，只从 perspectives 中挑选最相关的 1–3 位，并按与当前话题的相关度从高到低排序输出。"
        "其中 emotionZh 为该视角的 2-6 字中文情绪词，actionsZh 为该视角可能采取的 0-3 个极简动作短语（如「点赞」「收藏」「关注」「划走」「查财报」「反查竞品」，严禁写完整句子，无则返回 []），"
        "attentionKeywords 为最先触发该视角注意力的 1-4 个原文关键词/短语（必须逐字原样摘自最新消息原文或 incomingZh 的连续子串，严禁自造词，无原样命中返回 []），"
        "roastZh 用第一人称写出像一起看屏幕的侧栏本能吐槽（直白有活人感，允许直言不值得回或拆穿问题）；"
        "wouldReplyZh 写出如果他下场会如何回复（不回则写「我不回。」或留空）；insightZh 用一句高密度中文提炼认知卡片。"
        "perspectives 严格只读，基于其公开思想与样本输出，不受主分身 voicePrefs、domainPrefs、writingFeedback 或 styleLesson 影响。未传或为空时 perspectiveReactions 返回 []。"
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
    raw_conversation = request.get("conversation")
    if not isinstance(raw_conversation, dict):
        raise ValueError("缺少会话。")
    conversation = dict(raw_conversation)
    raw_background = conversation.get("background")
    if isinstance(raw_background, str) and raw_background.strip():
        conversation["background"] = raw_background.strip()
    else:
        conversation.pop("background", None)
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
        slotted = store.read_slotted_prefs(
            str(persona.get("id") or "me"), domain=primary_domain, scene=str(conversation.get("scene") or "")
        )
        if slotted["voicePrefs"]:
            conversation["voicePrefs"] = slotted["voicePrefs"]
        if slotted["domainPrefs"]:
            conversation["domainPrefs"] = slotted["domainPrefs"]
        guidance = store.read_guidance(
            conversation.get("scene"), persona.get("id"), domain=primary_domain)
        if guidance:
            conversation["writingFeedback"] = guidance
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
            fields["responseMode"] = {"type": "string", "enum": ["reply", "silent", "inquiry"]}
            fields["inquiry"] = {
                "type": "object", "additionalProperties": False,
                "properties": {
                    "reasonZh": {"type": "string"},
                    "questions": {"type": "array", "items": {"type": "string"}},
                    "handoffZh": {"type": "string"},
                },
                "required": ["reasonZh", "questions", "handoffZh"],
            }
            fields["actionsZh"] = {"type": "array", "items": {"type": "string"}}
            fields["attentionKeywords"] = {"type": "array", "items": {"type": "string"}}
            fields["replyParts"] = {"type": "array", "items": {"type": "object", "additionalProperties": False,
                "properties": {"zh": {"type": "string"}, "target": {"type": "string"}}, "required": ["zh", "target"]}}
            fields["suggestedRevisions"] = {"type": "array", "items": {"type": "object", "additionalProperties": False,
                "properties": {"label": {"type": "string"}, "prompt": {"type": "string"}}, "required": ["label", "prompt"]}}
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
            raw_inquiry = answer.get("inquiry") if isinstance(answer.get("inquiry"), dict) else {}
            inquiry = {
                "reasonZh": str(raw_inquiry.get("reasonZh") or "").strip(),
                "questions": [str(q).strip() for q in (raw_inquiry.get("questions") or []) if isinstance(q, str) and q.strip()][:3],
                "handoffZh": str(raw_inquiry.get("handoffZh") or "").strip(),
            }
            mode = str(answer.get("responseMode") or "").strip()
            if mode not in ("reply", "silent", "inquiry"):
                mode = "inquiry" if (inquiry["reasonZh"] or inquiry["questions"] or inquiry["handoffZh"]) and not str(answer.get("finalZh") or "").strip() else ("reply" if str(answer.get("finalZh") or "").strip() else "silent")
            if conversation.get("forceReply") or conversation.get("revision") or conversation.get("mode") == "lens":
                if mode == "inquiry":
                    mode = "reply" if str(answer.get("finalZh") or "").strip() else "silent"
            if mode == "inquiry":
                answer["finalZh"] = ""
                answer["targetText"] = ""
                answer["replyParts"] = []
                answer["inquiry"] = inquiry
            else:
                answer["inquiry"] = {"reasonZh": "", "questions": [], "handoffZh": ""}
            answer["responseMode"] = mode
            if mode == "reply" and str(answer.get("finalZh") or "").strip():
                raw_revs = answer.get("suggestedRevisions")
                normalized_revs = []
                seen_labels = set()
                if isinstance(raw_revs, list):
                    for item in raw_revs:
                        if isinstance(item, dict):
                            label = str(item.get("label") or "").strip()
                            prompt = str(item.get("prompt") or "").strip() or label
                        elif isinstance(item, (list, tuple)) and item:
                            label = str(item[0] or "").strip()
                            prompt = str(item[1] if len(item) > 1 else "").strip() or label
                        elif isinstance(item, str):
                            label = item.strip()
                            prompt = label
                        else:
                            continue
                        if not label or label in seen_labels:
                            continue
                        seen_labels.add(label)
                        normalized_revs.append({"label": label[:16], "prompt": prompt[:240]})
                        if len(normalized_revs) >= 6:
                            break
                answer["suggestedRevisions"] = normalized_revs
            else:
                answer["suggestedRevisions"] = []
            if "lessonRoute" not in answer or not isinstance(answer.get("lessonRoute"), str):
                answer["lessonRoute"] = ""
            if "patchTarget" not in answer or not isinstance(answer.get("patchTarget"), str):
                answer["patchTarget"] = ""
            if "perspectiveReactions" not in answer:
                answer["perspectiveReactions"] = []
            if "highValueHooks" not in answer:
                answer["highValueHooks"] = []
            if not isinstance(answer["perspectiveReactions"], list) or not isinstance(answer["highValueHooks"], list):
                raise RuntimeError("本机返回的陪逛视角或高能评论格式无效。")
        return answer


CONSOLIDATE_ROLE = (
    "你是 Sidecar 双目标 RSI 整理器（外壳像本人，内核按得力经纪人进化）。根据输入中的对方原问、AI 原稿、用户修订要求、问询答复/转交反馈、最终真实发出稿（含未用草稿的自然实发 unassisted=true）或对方后续回响（outcome_observed），以及目标槽位当前全文，"
    "按「真理归属地（分身外壳 vs 经纪人内核）」决定路由并做原地精炼合并："
    "1）route 只能是 voice（分身外壳：跨场景个人语气、句式节奏、克制感与去 AI 腔禁忌，严禁吸收临场漏答、犹豫或妥协）、domain_rule（经纪人内核：当前业务域的推进策略、回应编排、异议处理、同事转交分工或问询门槛校准）、source_patch（推翻静态规则或标准话术库旧口径）或 ephemeral（仅本次有效的临时事实或无新通用洞察）。"
    "2）若 eventKind 为 inquiry_answered：仅当用户答复包含可复用的业务口径、判断边界或同事转交规则时，才路由至 domain_rule 或 source_patch；若仅为单次客户事实（如某账户余额、某单专属折扣），必须归 ephemeral。"
    "3）若 eventKind 为 inquiry_overridden：overrideAction=force_reply 表示用户认为无需先问询、应直接拟稿，沉淀一条收紧该类场景问询门槛的 domain_rule；overrideAction=handoff_accepted 表示用户采纳了转交同事，沉淀或强化对应场景转交该同事的 domain_rule。"
    "4）若 eventKind 为 outcome_observed：对照 sourceText（对方原问）→ finalSent（我方实发）→ customerReplyText（对方真实回响）与 replyLatencyMs，判断我方回复是否有效推进了对话/化解疑虑，或引发了二次追问、阻力、误解或模板质疑。仅当回响暴露出明确可复用的经纪人策略/防踩坑经验（归 domain_rule）或明显的去 AI 腔/语气反例（归 voice）时才沉淀；常规顺畅寒暄或无新通用洞察必须归 ephemeral，避免污染槽位。"
    "5）若 eventKind 为 sent_observed 且 unassisted=true（用户未使用草稿自行发出的自然回复）：仅当该句体现出鲜明、可跨场景复用的个人语气习惯、句式节奏或表达禁忌时路由至 voice，否则归 ephemeral（原文已自动入库 style_samples，无需强行提炼规则）。"
    "6）若 route 为 voice 或 domain_rule，将新洞察与对应槽位原有内容合并重写为 updatedSlotText（每行以 '- ' 开头，合并同义重复，新口径覆盖冲突旧条，严格控制在 15 条以内）。"
    "7）若 route 为 source_patch，填写 patchTarget（文件名如 RULES.md）、patchOld（被推翻的旧口径）、patchNew（新口径），updatedSlotText 留空。"
    "8）若为单次临时事实或无实质改动，route 填 ephemeral，其余留空。"
)

BOOTSTRAP_PERSONA_ROLE = (
    "你是 Sidecar 数字分身冷启动建档器。根据用户提供的 3–5 条真实历史回复、评论或表达片段，提炼出贴近本人真实说话习惯的数字分身配置。"
    "严禁套用空泛鸡汤或过度拔高，严格依据样本中的句式长度、用词克制感、情绪温度、信息密度与互动边界来归纳。"
    "输出字段：tagline（2-6字高密度风格标签）、profile（1-2句描述本人真实表达底色与句式习惯）、attention（1句描述第一眼最关注什么、忽略什么）、"
    "threshold（1句描述什么情况值得出手、什么情况划走或等待）、contextShift（1-2句描述公域短评与私聊沟通的语气切换）、"
    "samples（2-5句直接摘自用户原话的代表性原句）、antiPatterns（3-6个本人绝不会用的 AI 腔套话或油腻词）。"
)


def bootstrap_persona(request: dict) -> dict:
    raw_samples = str(request.get("rawSamples") or "").strip()
    if len(raw_samples) < 12:
        raise ValueError("请至少粘贴 12 个字以上的真实表达样本。")
    base = request.get("basePersona") if isinstance(request.get("basePersona"), dict) else {}
    model = request.get("model", DEFAULT_MODEL)
    effort = request.get("reasoning", DEFAULT_REASONING)
    tier = request.get("tier", DEFAULT_TIER)
    if not isinstance(model, str) or not re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9._-]{0,95}", model):
        model = DEFAULT_MODEL
    if effort not in ("low", "medium", "high"):
        effort = DEFAULT_REASONING
    if tier not in ("ultrafast", "priority"):
        tier = DEFAULT_TIER
    cli = shutil.which("codex")
    if not cli:
        raise FileNotFoundError("Codex CLI 未安装。")
    schema = {
        "type": "object",
        "additionalProperties": False,
        "properties": {
            "tagline": {"type": "string"},
            "profile": {"type": "string"},
            "attention": {"type": "string"},
            "threshold": {"type": "string"},
            "contextShift": {"type": "string"},
            "samples": {"type": "array", "items": {"type": "string"}},
            "antiPatterns": {"type": "array", "items": {"type": "string"}},
        },
        "required": ["tagline", "profile", "attention", "threshold", "contextShift", "samples", "antiPatterns"],
    }
    payload = {
        "basePersona": {
            "id": str(base.get("id") or "rational"),
            "tagline": str(base.get("tagline") or ""),
            "profile": str(base.get("profile") or ""),
        },
        "rawSamples": raw_samples[:6000],
    }
    with tempfile.TemporaryDirectory(prefix="sidecar-bootstrap-") as tmp:
        work = Path(tmp)
        home = work / "codex-home"
        isolated_home(home)
        role_file = work / "role.md"
        role_file.write_text(BOOTSTRAP_PERSONA_ROLE, encoding="utf-8")
        schema_file = work / "schema.json"
        schema_file.write_text(json.dumps(schema, ensure_ascii=False), encoding="utf-8")
        out_file = work / "out.json"
        args = [
            cli, "exec", "--ephemeral", "--sandbox", "read-only", "--skip-git-repo-check",
            "-c", 'approval_policy="never"', "-c", 'web_search="disabled"', "-c", "project_doc_max_bytes=0",
            "-c", "model_instructions_file=" + json.dumps(str(role_file)),
            "--model", model,
            "-c", "model_reasoning_effort=" + json.dumps(effort),
            "-c", "service_tier=" + json.dumps(tier),
        ]
        for feature in ("shell_tool", "apps", "plugins", "hooks", "computer_use", "multi_agent", "multi_agent_v2"):
            args.extend(("--disable", feature))
        args.extend(("--output-schema", str(schema_file), "-o", str(out_file), "-"))
        res = subprocess.run(
            args, cwd=tmp, env={**os.environ, "CODEX_HOME": str(home)},
            input=json.dumps(payload, ensure_ascii=False), text=True,
            stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=60,
        )
        if res.returncode or not out_file.is_file():
            raise RuntimeError("本机分身建档失败，请检查 Codex 登录状态。")
        raw = json.loads(out_file.read_text(encoding="utf-8"))
    profile = str(raw.get("profile") or "").strip()
    if not profile:
        raise RuntimeError("未提炼出有效的分身底色，请多贴几句真实表达后重试。")
    tagline = str(raw.get("tagline") or "").strip()[:12] or str(base.get("tagline") or "我的风格")
    samples = [str(s).strip() for s in (raw.get("samples") or []) if isinstance(s, str) and s.strip()][:6]
    anti = [str(a).strip() for a in (raw.get("antiPatterns") or []) if isinstance(a, str) and a.strip()][:8]
    return {
        **base,
        "id": str(base.get("id") or "rational").strip() or "rational",
        "role": "self",
        "enabled": True,
        "color": str(base.get("color") or "#3b82f6"),
        "tagline": tagline,
        "name": f"我的分身·{tagline}",
        "profile": profile,
        "attention": str(raw.get("attention") or base.get("attention") or "").strip(),
        "threshold": str(raw.get("threshold") or base.get("threshold") or "").strip(),
        "contextShift": str(raw.get("contextShift") or base.get("contextShift") or "").strip(),
        "domains": base.get("domains") if isinstance(base.get("domains"), list) else [],
        "samples": samples or (base.get("samples") if isinstance(base.get("samples"), list) else []),
        "antiPatterns": anti or (base.get("antiPatterns") if isinstance(base.get("antiPatterns"), list) else []),
    }


def consolidate_feedback_event(event: dict, *, base_dir: Path | str | None = None, domains_dir: Path | str | None = None) -> dict | None:
    if not isinstance(event, dict):
        return None
    kind = str(event.get("kind") or "")
    draft = event.get("draft") if isinstance(event.get("draft"), dict) else {}
    persona = str(event.get("persona") or "me").strip() or "me"
    domain = str(event.get("domain") or "general").strip() or "general"
    is_revision = kind == "revision_completed" and bool(str(draft.get("styleLesson") or "").strip())
    sent_text = str(event.get("sentText") or "").strip()
    draft_target = str(draft.get("targetText") or "").strip()
    is_manual_edit = kind == "sent_observed" and bool(event.get("manuallyEdited")) and bool(sent_text) and sent_text != draft_target
    is_unassisted_send = kind == "sent_observed" and bool(event.get("unassisted")) and len(sent_text) >= 12
    answer_text = str(event.get("answerText") or "").strip()
    override_action = str(event.get("overrideAction") or "").strip()
    is_inquiry_answered = kind == "inquiry_answered" and bool(answer_text)
    is_inquiry_overridden = kind == "inquiry_overridden" and override_action in ("force_reply", "handoff_accepted")
    customer_reply_text = str(event.get("customerReplyText") or "").strip()
    is_outcome_observed = kind == "outcome_observed" and bool(customer_reply_text)
    if not (is_revision or is_manual_edit or is_unassisted_send or is_inquiry_answered or is_inquiry_overridden or is_outcome_observed):
        return None
    cli = shutil.which("codex")
    if not cli:
        return None
    with CONSOLIDATE_LOCK:
        slotted = store.read_slotted_prefs(persona, domain=domain, base_dir=base_dir, domains_dir=domains_dir)
        inquiry_meta = event.get("inquiry") if isinstance(event.get("inquiry"), dict) else (draft.get("inquiry") if isinstance(draft.get("inquiry"), dict) else {})
        raw_latency = event.get("replyLatencyMs")
        reply_latency_ms = raw_latency if isinstance(raw_latency, int) and raw_latency >= 0 else None
        payload = {
            "eventKind": kind,
            "unassisted": bool(event.get("unassisted")),
            "persona": persona,
            "domain": domain,
            "sourceText": str(event.get("sourceText") or "")[:600],
            "initialDraft": draft_target[:800],
            "finalSent": (sent_text if (is_manual_edit or is_unassisted_send or is_outcome_observed) else str(draft.get("finalZh") or ""))[:800],
            "customerReplyText": customer_reply_text[:600],
            "replyLatencyMs": reply_latency_ms,
            "instruction": str(event.get("instruction") or "")[:300],
            "candidateLesson": str(draft.get("styleLesson") or "")[:240],
            "candidateRoute": str(draft.get("lessonRoute") or "")[:32],
            "inquiryReason": str(inquiry_meta.get("reasonZh") or "")[:240],
            "inquiryQuestions": [str(q)[:160] for q in (inquiry_meta.get("questions") or []) if isinstance(q, str)][:3],
            "inquiryHandoff": str(inquiry_meta.get("handoffZh") or "")[:240],
            "answerText": answer_text[:400],
            "overrideAction": override_action,
            "currentVoicePrefs": slotted["voicePrefs"],
            "currentDomainPrefs": slotted["domainPrefs"],
        }
        schema = {
            "type": "object",
            "additionalProperties": False,
            "properties": {
                "route": {"type": "string", "enum": ["voice", "domain_rule", "source_patch", "ephemeral"]},
                "summary": {"type": "string"},
                "updatedSlotText": {"type": "string"},
                "patchTarget": {"type": "string"},
                "patchOld": {"type": "string"},
                "patchNew": {"type": "string"},
            },
            "required": ["route", "summary", "updatedSlotText", "patchTarget", "patchOld", "patchNew"],
        }
        with tempfile.TemporaryDirectory(prefix="sidecar-consolidate-") as tmp:
            work = Path(tmp)
            home = work / "codex-home"
            isolated_home(home)
            role_file = work / "role.md"
            role_file.write_text(CONSOLIDATE_ROLE, encoding="utf-8")
            schema_file = work / "schema.json"
            schema_file.write_text(json.dumps(schema, ensure_ascii=False), encoding="utf-8")
            out_file = work / "out.json"
            args = [
                cli, "exec", "--ephemeral", "--sandbox", "read-only", "--skip-git-repo-check",
                "-c", 'approval_policy="never"', "-c", 'web_search="disabled"', "-c", "project_doc_max_bytes=0",
                "-c", "model_instructions_file=" + json.dumps(str(role_file)),
                "--model", DEFAULT_MODEL,
                "-c", "model_reasoning_effort=" + json.dumps("low"),
                "-c", "service_tier=" + json.dumps(DEFAULT_TIER),
            ]
            for feature in ("shell_tool", "apps", "plugins", "hooks", "computer_use", "multi_agent", "multi_agent_v2"):
                args.extend(("--disable", feature))
            args.extend(("--output-schema", str(schema_file), "-o", str(out_file), "-"))
            res = subprocess.run(
                args, cwd=tmp, env={**os.environ, "CODEX_HOME": str(home)},
                input=json.dumps(payload, ensure_ascii=False), text=True,
                stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=45,
            )
            if res.returncode or not out_file.is_file():
                return None
            result = json.loads(out_file.read_text(encoding="utf-8"))
        route = str(result.get("route") or "ephemeral")
        if route == "voice" and str(result.get("updatedSlotText") or "").strip():
            store.write_pref_slot("voice", result["updatedSlotText"], persona=persona, domain="general", base_dir=base_dir, domains_dir=domains_dir)
        elif route == "domain_rule" and domain != "general" and str(result.get("updatedSlotText") or "").strip():
            store.write_pref_slot("domain_rule", result["updatedSlotText"], persona=persona, domain=domain, base_dir=base_dir, domains_dir=domains_dir)
        elif route == "source_patch" and str(result.get("patchNew") or "").strip():
            store.record_source_patch(
                {
                    "targetFile": str(result.get("patchTarget") or "").strip(),
                    "oldText": str(result.get("patchOld") or "").strip(),
                    "newText": str(result.get("patchNew") or "").strip(),
                    "reason": str(result.get("summary") or event.get("instruction") or "手改/重写触发的源话术更新")[:240],
                },
                domain=domain, base_dir=base_dir, domains_dir=domains_dir,
            )
        return result


def schedule_consolidation(event: dict) -> None:
    def _worker():
        try:
            consolidate_feedback_event(event)
        except Exception:
            pass
    Thread(target=_worker, daemon=True).start()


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


def restart_process(httpd):
    sleep(0.15)
    try:
        httpd.shutdown()
        httpd.server_close()
    finally:
        try:
            sys.stdout.flush()
            sys.stderr.flush()
        except Exception:
            pass
        os.execv(sys.executable, [sys.executable, *sys.orig_argv[1:]])


def schedule_restart(httpd):
    # Keep the process alive after serve_forever returns and until execv runs.
    Thread(target=restart_process, args=(httpd,), daemon=False).start()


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
            "prefsVersion": store.prefs_version(),
            "pendingPatchCount": len(store.list_pending_patches()),
        })

    def do_POST(self):
        if not self.allowed() or self.headers.get("Origin") != ORIGIN:
            return self.reply(403, {"error": "仅接受 Sidecar 扩展。"})
        if self.path not in ("/reply", "/record", "/model-call", "/model-calls", "/catalog", "/reference", "/insight", "/style-rule", "/generation-times", "/patches", "/patches/resolve", "/restart", "/bootstrap-persona"):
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
            if self.path == "/restart":
                self.reply(200, {"ok": True, "restarting": True})
                schedule_restart(self.server)
                return
            if self.path == "/bootstrap-persona":
                persona = bootstrap_persona(data)
                return self.reply(200, {"ok": True, "persona": persona})
            if self.path == "/generation-times":
                as_of = data.get("asOf")
                if type(as_of) is not int or not 0 <= as_of <= 8640000000000000:
                    raise ValueError("需要有效的统计时间。")
                return self.reply(200, {"samples": store.reply_generation_times(as_of)})
            if self.path == "/catalog":
                persona_id = str(data.get("persona") or "me")
                domain_id = str(data.get("domain") or "general")
                return self.reply(200, {
                    "sites": store.list_site_adapters(),
                    "domains": store.list_domain_extensions(),
                    "personas": store.list_local_personas(),
                    "prefsVersion": store.prefs_version(persona_id, domain_id),
                    "pendingPatchCount": len(store.list_pending_patches()),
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
            if self.path == "/model-calls":
                limit = data.get("limit", 40)
                offset = data.get("offset", 0)
                if type(limit) is not int or type(offset) is not int:
                    raise ValueError("分页参数无效。")
                return self.reply(200, store.list_model_calls(
                    limit=limit,
                    offset=offset,
                    status=str(data.get("status") or ""),
                    mode=str(data.get("mode") or ""),
                    domain=str(data.get("domain") or ""),
                    query=str(data.get("query") or ""),
                ))
            if self.path == "/record":
                if not isinstance(data.get("id"), str) or not data["id"]:
                    raise ValueError("记录缺少 ID。")
                inserted = store.record_journal_event(data)
                if inserted:
                    schedule_consolidation(data)
                persona_id = str(data.get("persona") or "me")
                domain_id = str(data.get("domain") or "general")
                return self.reply(200, {
                    "inserted": inserted,
                    "prefsVersion": store.prefs_version(persona_id, domain_id),
                    "pendingPatchCount": len(store.list_pending_patches()),
                })
            if self.path == "/insight":
                if not isinstance(data.get("id"), str) or not data["id"]:
                    raise ValueError("认知卡片缺少 ID。")
                return self.reply(200, {"inserted": store.record_insight(data)})
            if self.path == "/style-rule":
                rule = str(data.get("rule") or "").strip()
                if not rule:
                    raise ValueError("风格规则不能为空。")
                persona_id = str(data.get("persona") or "me")
                domain_id = str(data.get("domain") or "general")
                slot = str(data.get("slot") or "").strip()
                inserted = store.record_style_rule(
                    rule,
                    persona=persona_id,
                    domain=domain_id,
                    scene=str(data.get("scene") or "global"),
                    slot=slot,
                )
                return self.reply(200, {
                    "inserted": inserted,
                    "prefsVersion": store.prefs_version(persona_id, domain_id),
                })
            if self.path == "/patches":
                return self.reply(200, {"patches": store.list_pending_patches()})
            if self.path == "/patches/resolve":
                patch_id = str(data.get("id") or "").strip()
                action = str(data.get("action") or "").strip()
                domain_id = str(data.get("domain") or "").strip()
                if not patch_id or action not in ("apply", "dismiss"):
                    raise ValueError("缺少补丁 ID 或操作类型。")
                resolved = store.resolve_source_patch(patch_id, action, domain=domain_id)
                return self.reply(200, {
                    "ok": True,
                    "patch": resolved,
                    "patches": store.list_pending_patches(),
                    "prefsVersion": store.prefs_version("me", domain_id or "general"),
                })
            self.reply(*logged_reply(data))
        except (ValueError, TypeError):
            self.reply(400, {"error": "请求或返回数据格式无效。"})
        except (OSError, RuntimeError, subprocess.TimeoutExpired, sqlite3.Error) as exc:
            self.reply(503, {"error": str(exc) if isinstance(exc, RuntimeError) else "本机服务暂不可用，请重试。"})


if __name__ == "__main__":
    ThreadingHTTPServer(("127.0.0.1", 8791), Handler).serve_forever()
