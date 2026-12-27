"""Stratified local storage for standalone Sidecar: SQLite core + human-readable core + domains."""
from __future__ import annotations

from contextlib import closing
from datetime import datetime, timezone
import hashlib
import json
import os
from pathlib import Path
import re
import sqlite3
import shutil
import subprocess
import sys
from tempfile import TemporaryDirectory
from threading import Lock
from urllib.parse import urlsplit
from uuid import uuid4

if __package__:
    from .path_aliases import configured_path, resolver
else:
    from path_aliases import configured_path, resolver

REPO_ROOT = Path(__file__).resolve().parents[2]
resolve_path = resolver(REPO_ROOT)
DEFAULT_DATA_DIR = resolve_path("data:/")
DOMAIN_FACTS_LOCK = Lock()


def data_root(base_dir: Path | str | None = None) -> Path:
    if base_dir is not None:
        return Path(base_dir)
    env = os.environ.get("SIDECAR_DATA_DIR")
    return configured_path(env, REPO_ROOT) if env else DEFAULT_DATA_DIR


def core_dir(base_dir: Path | str | None = None) -> Path:
    return data_root(base_dir) / "core"


def domain_dir(domain: str, base_dir: Path | str | None = None, *, domains_dir: Path | str | None = None) -> Path:
    if not _DOMAIN_ID_RE.fullmatch(domain):
        raise ValueError("无效领域。")
    if base_dir is not None:
        return data_root(base_dir) / "domains" / domain
    return domains_root(domains_dir) / domain / "runtime"


def db_path(base_dir: Path | str | None = None) -> Path:
    return core_dir(base_dir) / "sidecar.sqlite3"


def _connect(path: Path) -> sqlite3.Connection:
    path.parent.mkdir(parents=True, exist_ok=True)
    conn = sqlite3.connect(str(path), timeout=15)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA journal_mode=WAL")
    conn.execute("PRAGMA synchronous=NORMAL")
    return conn


def init_db(base_dir: Path | str | None = None) -> Path:
    path = db_path(base_dir)
    with closing(_connect(path)) as conn, conn:
        conn.executescript(
            """
            CREATE TABLE IF NOT EXISTS style_samples (
                id TEXT PRIMARY KEY,
                channel TEXT NOT NULL DEFAULT 'comment',
                persona_id TEXT NOT NULL DEFAULT 'rational',
                domain TEXT NOT NULL DEFAULT 'general',
                context TEXT NOT NULL DEFAULT '',
                reply TEXT NOT NULL,
                tags_json TEXT NOT NULL DEFAULT '[]',
                source TEXT NOT NULL DEFAULT 'manual',
                created_at TEXT NOT NULL DEFAULT ''
            );
            CREATE INDEX IF NOT EXISTS idx_style_samples_lookup
                ON style_samples (persona_id, channel, domain);

            CREATE TABLE IF NOT EXISTS contacts (
                id TEXT PRIMARY KEY,
                name TEXT NOT NULL,
                aliases_json TEXT NOT NULL DEFAULT '[]',
                domain TEXT NOT NULL DEFAULT 'general',
                platform TEXT NOT NULL DEFAULT '',
                handle TEXT NOT NULL DEFAULT '',
                warmth TEXT NOT NULL DEFAULT '',
                summary TEXT NOT NULL DEFAULT '',
                notes TEXT NOT NULL DEFAULT '',
                updated_at TEXT NOT NULL DEFAULT ''
            );
            CREATE INDEX IF NOT EXISTS idx_contacts_domain_name
                ON contacts (domain, name);

            CREATE TABLE IF NOT EXISTS action_journal (
                id TEXT PRIMARY KEY,
                at TEXT NOT NULL,
                kind TEXT NOT NULL,
                domain TEXT NOT NULL DEFAULT 'general',
                scene TEXT NOT NULL,
                persona TEXT NOT NULL,
                thread TEXT NOT NULL DEFAULT '',
                trace_id TEXT NOT NULL DEFAULT '',
                version_id TEXT NOT NULL DEFAULT '',
                revised INTEGER NOT NULL DEFAULT 0,
                instruction TEXT NOT NULL DEFAULT '',
                style_lesson TEXT NOT NULL DEFAULT '',
                payload_json TEXT NOT NULL
            );
            CREATE INDEX IF NOT EXISTS idx_journal_scope
                ON action_journal (domain, scene, persona, at DESC);
            CREATE INDEX IF NOT EXISTS idx_journal_thread
                ON action_journal (thread, at DESC);

            CREATE TABLE IF NOT EXISTS insights (
                id TEXT PRIMARY KEY,
                at TEXT NOT NULL,
                persona TEXT NOT NULL,
                domains_json TEXT NOT NULL DEFAULT '[]',
                source_url TEXT NOT NULL DEFAULT '',
                source_title TEXT NOT NULL DEFAULT '',
                excerpt TEXT NOT NULL DEFAULT '',
                thought TEXT NOT NULL DEFAULT '',
                insight TEXT NOT NULL,
                action TEXT NOT NULL DEFAULT ''
            );
            CREATE INDEX IF NOT EXISTS idx_insights_at
                ON insights (at DESC);

            CREATE TABLE IF NOT EXISTS cruise_findings (
                id TEXT PRIMARY KEY,
                at TEXT NOT NULL,
                platform TEXT NOT NULL DEFAULT '',
                url TEXT NOT NULL DEFAULT '',
                author TEXT NOT NULL DEFAULT '',
                score INTEGER NOT NULL DEFAULT 0,
                status TEXT NOT NULL DEFAULT 'pending_review',
                persona TEXT NOT NULL DEFAULT '',
                summary TEXT NOT NULL DEFAULT '',
                opinion TEXT NOT NULL DEFAULT '',
                payload_json TEXT NOT NULL DEFAULT '{}'
            );
            CREATE INDEX IF NOT EXISTS idx_cruise_status_at
                ON cruise_findings (status, at DESC);
            """
        )
    try:
        os.chmod(path, 0o600)
    except OSError:
        pass
    return path


def reply_generation_times(as_of_ms: int, base_dir: Path | str | None = None) -> list[dict]:
    path = db_path(base_dir)
    if not path.is_file():
        return []
    with sqlite3.connect(path) as conn:
        rows = conn.execute("""
            SELECT id, json_extract(payload_json, '$.durationMs') FROM action_journal
            WHERE kind = 'generation_completed' AND json_extract(payload_json, '$.mode') = 'reply'
              AND json_type(payload_json, '$.durationMs') = 'integer'
              AND json_extract(payload_json, '$.durationMs') >= 0
              AND julianday(at) > julianday(? / 1000.0, 'unixepoch', '-1 day')
              AND julianday(at) <= julianday(? / 1000.0, 'unixepoch')
        """, (as_of_ms, as_of_ms))
        return [{"id": event_id, "durationMs": ms} for event_id, ms in rows]


_SECRET_FIELD = re.compile(r"^(?:authorization|api[-_ ]?key|(?:access|refresh|remote)[-_ ]?token|token|password|secret|密码|令牌)$", re.I)
_INLINE_SECRET = re.compile(
    r"(Bearer\s+)[A-Za-z0-9._~+/=-]+|\bsk-(?:proj-)?[A-Za-z0-9_-]{16,}|"
    r"((?:api[-_ ]?key|(?:access|refresh|remote)[-_ ]?token|password|密码|令牌)[\x22\x27]?\s*[:=：]\s*[\x22\x27]?)[^\s,，;；&\x22\x27]+",
    re.I,
)


def scrub_call_data(value):
    if isinstance(value, dict):
        return {
            key: "[已隐藏]" if _SECRET_FIELD.fullmatch(key) else scrub_call_data(item)
            for key, item in value.items()
        }
    if isinstance(value, list):
        return [scrub_call_data(item) for item in value]
    if isinstance(value, str):
        return _INLINE_SECRET.sub(lambda match: (match[1] or match[2] or "") + "[已隐藏]", value)
    return value


def record_model_call(event: dict, base_dir: Path | str | None = None) -> bool:
    event = scrub_call_data(event)
    with closing(_connect(init_db(base_dir))) as conn, conn:
        cur = conn.execute(
            """
            INSERT INTO action_journal (id, at, kind, domain, scene, persona, payload_json)
            VALUES (?, ?, 'model_call', ?, ?, ?, ?)
            ON CONFLICT(id) DO UPDATE SET payload_json = excluded.payload_json
            WHERE action_journal.kind = 'model_call'
              AND json_extract(action_journal.payload_json, '$.status') = 'started'
            """,
            (event["id"], event["at"], event.get("domain") or "general",
             event.get("scene") or "", event.get("persona") or "",
             json.dumps(event, ensure_ascii=False, separators=(",", ":"))),
        )
        return cur.rowcount > 0


def _summarize_model_call(payload: dict) -> dict:
    req = payload.get("request") if isinstance(payload.get("request"), dict) else {}
    resp = payload.get("response") if isinstance(payload.get("response"), dict) else {}
    messages = req.get("messages") if isinstance(req.get("messages"), list) else []
    latest_customer = next(
        (m for m in reversed(messages) if isinstance(m, dict) and m.get("role") == "customer" and isinstance(m.get("text"), str)),
        None,
    )
    incoming_text = ""
    if latest_customer:
        incoming_text = str(latest_customer.get("text") or "").strip()
    elif isinstance(req.get("text"), str):
        incoming_text = req["text"].strip()
    elif payload.get("mode") == "consolidate":
        incoming_text = str(req.get("instruction") or req.get("answerText") or req.get("sourceText") or req.get("finalSent") or "").strip()

    persona_obj = req.get("persona") if isinstance(req.get("persona"), dict) else {}
    usage = payload.get("usage") if isinstance(payload.get("usage"), dict) else {}
    inquiry = resp.get("inquiry") if isinstance(resp.get("inquiry"), dict) else {}
    perspectives = resp.get("perspectiveReactions") if isinstance(resp.get("perspectiveReactions"), list) else []

    return {
        "id": str(payload.get("id") or ""),
        "at": str(payload.get("at") or ""),
        "finishedAt": str(payload.get("finishedAt") or ""),
        "status": str(payload.get("status") or ""),
        "mode": str(payload.get("mode") or req.get("task") or req.get("mode") or "reply"),
        "domain": str(payload.get("domain") or req.get("domain") or "general"),
        "scene": str(payload.get("scene") or req.get("scene") or ""),
        "persona": str(payload.get("persona") or persona_obj.get("id") or ""),
        "personaName": str(persona_obj.get("name") or ""),
        "channel": str(payload.get("channel") or ""),
        "model": str(payload.get("model") or ""),
        "reasoning": str(payload.get("reasoning") or ""),
        "tier": str(payload.get("tier") or ""),
        "durationMs": payload.get("durationMs") if isinstance(payload.get("durationMs"), (int, float)) else None,
        "imageCount": int(payload.get("imageCount") or 0),
        "httpStatus": payload.get("httpStatus"),
        "error": str(payload.get("error") or ""),
        "errorType": str(payload.get("errorType") or ""),
        "usage": {
            "inputTokens": int(usage.get("input_tokens") or usage.get("inputTokens") or 0),
            "cachedInputTokens": int(usage.get("cached_input_tokens") or usage.get("cachedInputTokens") or 0),
            "outputTokens": int(usage.get("output_tokens") or usage.get("outputTokens") or 0),
        } if usage else None,
        "contactName": str(req.get("contactName") or ""),
        "thread": str(req.get("thread") or ""),
        "background": str(req.get("background") or "")[:600],
        "revision": str(req.get("revision") or "")[:400],
        "incomingText": incoming_text[:1200],
        "incomingZh": str(resp.get("incomingZh") or "")[:1200],
        "relationZh": str(resp.get("relationZh") or ""),
        "emotionZh": str(resp.get("emotionZh") or ""),
        "actionsZh": [str(a) for a in (resp.get("actionsZh") or []) if isinstance(a, str) and a.strip()][:4],
        "attentionKeywords": [str(k) for k in (resp.get("attentionKeywords") or []) if isinstance(k, str) and k.strip()][:8],
        "responseMode": str(resp.get("responseMode") or ""),
        "thoughtZh": str(resp.get("thoughtZh") or "")[:1000],
        "actionZh": str(resp.get("actionZh") or "")[:600],
        "draftZh": str(resp.get("draftZh") or "")[:800],
        "finalZh": str(resp.get("finalZh") or "")[:1600],
        "targetText": str(resp.get("targetText") or "")[:1600],
        "languageZh": str(resp.get("languageZh") or ""),
        "styleLesson": str(resp.get("styleLesson") or resp.get("factText") or resp.get("summary") or ""),
        "lessonRoute": str(resp.get("lessonRoute") or resp.get("route") or ""),
        "inquiry": {
            "reasonZh": str(inquiry.get("reasonZh") or ""),
            "questions": [str(q) for q in (inquiry.get("questions") or []) if isinstance(q, str) and q.strip()][:3],
            "handoffZh": str(inquiry.get("handoffZh") or ""),
        } if (inquiry.get("reasonZh") or inquiry.get("questions") or inquiry.get("handoffZh")) else None,
        "perspectiveReactions": [
            {
                "id": str(pr.get("id") or ""),
                "name": str(pr.get("name") or ""),
                "emotionZh": str(pr.get("emotionZh") or ""),
                "attentionKeywords": [str(k) for k in (pr.get("attentionKeywords") or []) if isinstance(k, str) and k.strip()][:6],
                "roastZh": str(pr.get("roastZh") or "")[:600],
                "wouldReplyZh": str(pr.get("wouldReplyZh") or "")[:1600],
                "wouldReplyTarget": str(pr.get("wouldReplyTarget") or "")[:1600],
                "insightZh": str(pr.get("insightZh") or "")[:400],
            }
            for pr in perspectives[:6] if isinstance(pr, dict)
        ],
    }


def list_model_calls(
    *,
    limit: int = 40,
    offset: int = 0,
    status: str = "",
    mode: str = "",
    domain: str = "",
    query: str = "",
    base_dir: Path | str | None = None,
) -> dict:
    path = db_path(base_dir)
    empty = {
        "items": [],
        "total": 0,
        "stats": {
            "total": 0, "succeeded": 0, "failed": 0, "timeout": 0,
            "avgDurationMs": 0, "totalInputTokens": 0, "totalCachedTokens": 0, "totalOutputTokens": 0,
        },
        "facets": {"domains": [], "modes": []},
    }
    if not path.is_file():
        return empty

    safe_limit = max(1, min(200, int(limit) if isinstance(limit, int) else 40))
    safe_offset = max(0, int(offset) if isinstance(offset, int) else 0)
    f_status = str(status or "").strip()
    f_mode = str(mode or "").strip()
    f_domain = str(domain or "").strip()
    f_query = str(query or "").strip().casefold()

    with closing(_connect(path)) as conn:
        rows = conn.execute(
            "SELECT payload_json FROM action_journal WHERE kind = 'model_call' ORDER BY at DESC"
        ).fetchall()

    domains_set: set[str] = set()
    modes_set: set[str] = set()
    matched: list[dict] = []
    succeeded = failed = timeout_cnt = 0
    dur_sum = dur_cnt = 0
    in_tok = cached_tok = out_tok = 0

    for row in rows:
        try:
            payload = json.loads(row["payload_json"])
        except (ValueError, TypeError):
            continue
        if not isinstance(payload, dict):
            continue
        item = _summarize_model_call(payload)
        if item["domain"]:
            domains_set.add(item["domain"])
        if item["mode"]:
            modes_set.add(item["mode"])
        if f_status and item["status"] != f_status:
            continue
        if f_mode and item["mode"] != f_mode:
            continue
        if f_domain and item["domain"] != f_domain:
            continue
        if f_query:
            haystack = " ".join([
                item["incomingText"], item["incomingZh"], item["relationZh"], item["emotionZh"],
                " ".join(item["attentionKeywords"]), item["finalZh"], item["targetText"],
                item["thoughtZh"], item["revision"], item["background"], item["error"],
                item["domain"], item["scene"], item["model"], item["contactName"],
            ]).casefold()
            if f_query not in haystack:
                continue

        matched.append(item)
        if item["status"] == "succeeded":
            succeeded += 1
        elif item["status"] == "timeout":
            timeout_cnt += 1
        elif item["status"] == "failed":
            failed += 1
        if isinstance(item["durationMs"], (int, float)) and item["durationMs"] >= 0:
            dur_sum += item["durationMs"]
            dur_cnt += 1
        if item["usage"]:
            in_tok += item["usage"]["inputTokens"]
            cached_tok += item["usage"]["cachedInputTokens"]
            out_tok += item["usage"]["outputTokens"]

    return {
        "items": matched[safe_offset:safe_offset + safe_limit],
        "total": len(matched),
        "stats": {
            "total": len(matched),
            "succeeded": succeeded,
            "failed": failed,
            "timeout": timeout_cnt,
            "avgDurationMs": round(dur_sum / dur_cnt) if dur_cnt else 0,
            "totalInputTokens": in_tok,
            "totalCachedTokens": cached_tok,
            "totalOutputTokens": out_tok,
        },
        "facets": {
            "domains": sorted(domains_set),
            "modes": sorted(modes_set),
        },
    }


def record_style_sample(sample: dict, base_dir: Path | str | None = None) -> bool:
    if not isinstance(sample, dict):
        return False
    reply = str(sample.get("reply") or "").strip()
    if len(reply) < 4:
        return False
    persona_id = str(sample.get("personaId") or sample.get("persona") or "rational").strip() or "rational"
    channel = str(sample.get("channel") or "comment").strip() or "comment"
    domain = str(sample.get("domain") or "general").strip() or "general"
    context = str(sample.get("context") or "").strip()[:600]
    source = str(sample.get("source") or "sent").strip() or "sent"
    created_at = str(sample.get("createdAt") or datetime.now(timezone.utc).isoformat())
    tags = sample.get("tags") if isinstance(sample.get("tags"), list) else []
    path = init_db(base_dir)
    with closing(_connect(path)) as conn, conn:
        exists = conn.execute(
            "SELECT 1 FROM style_samples WHERE persona_id = ? AND reply = ? LIMIT 1",
            (persona_id, reply[:1200]),
        ).fetchone()
        if exists:
            return False
        cur = conn.execute(
            """
            INSERT OR IGNORE INTO style_samples (
                id, channel, persona_id, domain, context, reply, tags_json, source, created_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                str(sample.get("id") or uuid4()),
                channel,
                persona_id,
                domain,
                context,
                reply[:1200],
                json.dumps([str(t) for t in tags if isinstance(t, str) and t.strip()], ensure_ascii=False),
                source,
                created_at,
            ),
        )
        return cur.rowcount > 0


def is_recall(text: str) -> bool:
    """A request to recall earlier instructions is not a new instruction."""
    return bool(re.search(
        r"说过多少次|说了多少遍|说过几次|说过多少遍|说了多少次|(?:之前|以前|上次|先前|原来|刚才|之前的更正).{0,16}(?:怎么说|怎么讲|怎么跟你说|是怎么回|怎么回|怎么更正|说过什么|怎么改|怎么要求|怎么处理|怎么教|怎么定|咋说|说的什么)"
        r"|(?:记不记得|还记得|忘了|忘记了).{0,24}(?:我|之前|上次|说过|要求|更正|规则)"
        r"|(?:我.{0,5}说过|跟你说了).{0,32}(?:要干嘛|怎么办|怎么回|怎么做|怎么处理|多少次|几遍)"
        r"|(?:按|查|回顾|回忆).{0,4}(?:历次|之前|以前|上次).{0,5}(?:更正|修改|要求|规则|说的)",
        re.sub(r"\s+", "", str(text or ""))))


def confirmed_rules(domain, base_dir=None, *, domains_dir=None):
    if domain == "general" or not _DOMAIN_ID_RE.fullmatch(domain):
        return ""
    path = domain_dir(domain, base_dir, domains_dir=domains_dir) / "confirmed-rules.md"
    return path.read_text(encoding="utf-8").strip() if path.is_file() else ""


def prior_corrections(domain, persona, query, base_dir=None):
    """Only operator wording, scoped to the active persona and domain."""
    terms = _domain_terms(query)
    path = db_path(base_dir)
    if not path.is_file():
        return []
    with closing(sqlite3.connect(path.resolve().as_uri() + "?mode=ro", uri=True)) as conn:
        rows = conn.execute("""
            SELECT instruction FROM action_journal
            WHERE kind='revision_completed' AND domain=? AND persona=?
              AND instruction<>'' ORDER BY at DESC
        """, (domain, persona))
        choices = dict.fromkeys(text.strip()[:400] for text, in rows if not is_recall(text))
    ranked = [(len(terms & _domain_terms(line)), line) for line in choices]
    return [line for score, line in sorted(ranked, key=lambda row: -row[0]) if score][:8]


def record_journal_event(event: dict, base_dir: Path | str | None = None, *, outcome: dict | None = None) -> bool:
    if not isinstance(event, dict) or not event.get("id"):
        return False
    path = init_db(base_dir)
    draft = event.get("draft") if isinstance(event.get("draft"), dict) else {}
    domain = str(event.get("domain") or "general")
    with _connect(path) as conn:
        cur = conn.execute(
            """
            INSERT OR IGNORE INTO action_journal (
                id, at, kind, domain, scene, persona, thread,
                trace_id, version_id, revised, instruction, style_lesson, payload_json
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                str(event["id"]),
                str(event.get("at") or datetime.now(timezone.utc).isoformat()),
                str(event.get("kind") or ""),
                domain,
                str(event.get("scene") or ""),
                str(event.get("persona") or ""),
                str(event.get("thread") or ""),
                str(event.get("traceId") or ""),
                str(event.get("versionId") or ""),
                1 if event.get("revised") else 0,
                str(event.get("instruction") or ""),
                str(draft.get("styleLesson") or ""),
                json.dumps(event, ensure_ascii=False, separators=(",", ":")),
            ),
        )
        inserted = cur.rowcount > 0

    lesson = str(draft.get("styleLesson") or "").strip()
    route = str(draft.get("lessonRoute") or "").strip()
    persona_id = str(event.get("persona") or "me").strip() or "me"
    if inserted and event.get("kind") == "sent_observed":
        sent_text = str(event.get("sentText") or "").strip()
        if len(sent_text) >= 4:
            sample_source = (
                "unassisted" if event.get("unassisted")
                else ("edited" if event.get("manuallyEdited") else "sent_as_is")
            )
            record_style_sample(
                {
                    "id": str(event["id"]),
                    "personaId": persona_id,
                    "channel": str(event.get("channel") or ("im" if event.get("thread") else "comment")),
                    "domain": domain,
                    "context": str(event.get("sourceText") or ""),
                    "reply": sent_text,
                    "source": sample_source,
                    "createdAt": str(event.get("at") or datetime.now(timezone.utc).isoformat()),
                },
                base_dir=base_dir,
            )
    if inserted and lesson and route != "ephemeral" and not is_recall(event.get("instruction")):
        saved_route = route
        saved_ok = False
        if route == "source_patch":
            old_text = ""
            new_text = lesson
            if "→" in lesson:
                parts = [p.strip() for p in lesson.split("→", 1)]
                if len(parts) == 2 and parts[1]:
                    old_text, new_text = parts[0], parts[1]
            record_source_patch(
                {
                    "targetFile": str(draft.get("patchTarget") or "").strip(),
                    "oldText": old_text,
                    "newText": new_text,
                    "reason": str(event.get("instruction") or lesson)[:240],
                },
                domain=domain,
                base_dir=base_dir,
            )
            saved_ok = True
        elif route == "domain_fact" and domain and domain != "general":
            saved_ok = record_domain_fact(lesson, domain=domain, base_dir=base_dir)
        elif route == "voice":
            saved_ok = merge_pref_slot_local("voice", lesson, persona=persona_id, domain="general", base_dir=base_dir)
        elif route == "domain_rule" and domain and domain != "general":
            saved_ok = merge_pref_slot_local("domain_rule", lesson, persona=persona_id, domain=domain, base_dir=base_dir)
        else:
            target_slot = "domain_rule" if (domain and domain != "general") else "voice"
            saved_route = target_slot
            saved_ok = merge_pref_slot_local(target_slot, lesson, persona=persona_id, domain=domain, base_dir=base_dir)
        if isinstance(outcome, dict):
            outcome.update({"route": saved_route, "text": lesson, "inserted": saved_ok})
    return inserted


def _safe_persona_id(persona: str) -> str:
    cleaned = re.sub(r"[^A-Za-z0-9_-]+", "_", (persona or "me").strip()).strip("_")
    return cleaned[:64] or "me"


def _style_notes_file(domain: str, base_dir: Path | str | None = None, *, domains_dir: Path | str | None = None) -> Path:
    return (
        domain_dir(domain, base_dir, domains_dir=domains_dir) / "style-lessons.md"
        if domain and domain != "general"
        else core_dir(base_dir) / "style-lessons.md"
    )


def voice_prefs_file(persona: str = "me", base_dir: Path | str | None = None) -> Path:
    return core_dir(base_dir) / "voice-prefs" / f"{_safe_persona_id(persona)}.md"


def domain_prefs_file(
    domain: str,
    base_dir: Path | str | None = None,
    *,
    domains_dir: Path | str | None = None,
) -> Path:
    if not domain or domain == "general":
        raise ValueError("业务口径槽需要具体 domain。")
    return domain_dir(domain, base_dir, domains_dir=domains_dir) / "domain-prefs.md"


def domain_facts_file(
    domain: str,
    base_dir: Path | str | None = None,
    *,
    domains_dir: Path | str | None = None,
) -> Path:
    if not domain or domain == "general":
        raise ValueError("业务事实清单需要具体 domain。")
    return domain_dir(domain, base_dir, domains_dir=domains_dir) / "domain-facts.md"


def _normalize_fact_lines(text: str) -> list[str]:
    out: list[str] = []
    seen: set[str] = set()
    for raw in (text or "").splitlines():
        item = _strip_style_prefix(raw.strip())
        item = re.sub(r"\s+", " ", item)[:600]
        if not item:
            continue
        key = item.casefold()
        if key in seen:
            continue
        seen.add(key)
        out.append(f"- {item}")
    return out


def read_domain_facts(
    domain: str,
    base_dir: Path | str | None = None,
    *,
    domains_dir: Path | str | None = None,
) -> list[str]:
    if not domain or domain == "general" or not _DOMAIN_ID_RE.fullmatch(domain):
        return []
    path = domain_facts_file(domain, base_dir, domains_dir=domains_dir)
    if not path.is_file():
        return []
    return _normalize_fact_lines(path.read_text(encoding="utf-8"))


def record_domain_fact(
    fact_text: str,
    *,
    domain: str,
    base_dir: Path | str | None = None,
    domains_dir: Path | str | None = None,
) -> bool:
    clean = re.sub(r"\s+", " ", _strip_style_prefix((fact_text or "").strip()))[:600]
    if len(clean) < 2:
        raise ValueError("业务事实内容过短。")
    if is_recall(clean):
        raise ValueError("这句话是在回查以前的要求，没有保存为新事实。")
    target = domain_facts_file(domain, base_dir, domains_dir=domains_dir)
    with DOMAIN_FACTS_LOCK:
        existing = _normalize_fact_lines(target.read_text(encoding="utf-8")) if target.is_file() else []
        if any(_strip_style_prefix(line).casefold() == clean.casefold() for line in existing):
            return False
        existing.append(f"- {clean}")
        target.parent.mkdir(parents=True, exist_ok=True)
        with TemporaryDirectory(dir=target.parent) as tmp:
            updated = Path(tmp) / target.name
            updated.write_text("\n".join(existing) + "\n", encoding="utf-8")
            updated.replace(target)
    return True


def retrieve_domain_facts(
    domain_ids: list[str] | str,
    query: str = "",
    *,
    base_dir: Path | str | None = None,
    domains_dir: Path | str | None = None,
    inline_line_limit: int = 25,
    inline_char_limit: int = 3200,
    top_k: int = 10,
    max_chars: int = 4500,
) -> str:
    raw_list = [domain_ids] if isinstance(domain_ids, str) else list(domain_ids or [])
    clean_ids = [d for d in dict.fromkeys(str(x).strip() for x in raw_list) if d and d != "general" and _DOMAIN_ID_RE.fullmatch(d)]
    facts: list[str] = []
    seen: set[str] = set()
    for dom in clean_ids:
        for line in read_domain_facts(dom, base_dir=base_dir, domains_dir=domains_dir):
            key = _strip_style_prefix(line).casefold()
            if key not in seen:
                seen.add(key)
                facts.append(line)
    if not facts:
        return ""
    joined = "\n".join(facts)
    if len(facts) <= inline_line_limit and len(joined) <= inline_char_limit:
        return joined
    terms = _domain_terms(query)
    if not terms:
        picked = facts[-top_k:]
    else:
        ranked: list[tuple[int, int, str]] = []
        for idx, line in enumerate(facts):
            score = len(terms & _domain_terms(line))
            if score > 0:
                ranked.append((score, idx, line))
        ranked.sort(key=lambda row: (-row[0], -row[1]))
        picked = [line for _, _, line in ranked[:top_k]]
    out: list[str] = []
    used = 0
    for line in picked:
        extra = len(line) + (1 if out else 0)
        if out and used + extra > max_chars:
            break
        out.append(line)
        used += extra
    return "\n".join(out)


def pending_patches_file(
    domain: str = "general",
    base_dir: Path | str | None = None,
    *,
    domains_dir: Path | str | None = None,
) -> Path:
    if domain and domain != "general":
        return domain_dir(domain, base_dir, domains_dir=domains_dir) / "pending-patches.jsonl"
    return core_dir(base_dir) / "pending-patches.jsonl"


def _strip_style_prefix(line: str) -> str:
    if line.startswith("- [") and "] " in line:
        return line.split("] ", 1)[1].strip()
    return line.lstrip("-•* ").strip()


def _normalize_slot_lines(text: str, *, max_lines: int = 15) -> list[str]:
    out: list[str] = []
    seen: set[str] = set()
    for raw in (text or "").splitlines():
        item = _strip_style_prefix(raw.strip())
        item = re.sub(r"\s+", " ", item)[:240]
        if not item:
            continue
        key = item.casefold()
        if key in seen:
            continue
        seen.add(key)
        out.append(f"- {item}")
    return out[-max_lines:]


def _legacy_lines_for(persona: str, domain: str, scene: str = "", base_dir: Path | str | None = None, *, domains_dir: Path | str | None = None) -> list[str]:
    legacy = _style_notes_file(domain or "general", base_dir, domains_dir=domains_dir)
    if not legacy.is_file():
        return []
    lines = legacy.read_text(encoding="utf-8").splitlines()
    exact_prefix = f"- [{scene}/{persona}] "
    global_prefix = f"- [global/{persona}] "
    persona_suffix = f"/{persona}] "
    matched = [
        line for line in lines
        if line.strip()
        and (
            not line.startswith("- [")
            or (scene and line.startswith(exact_prefix))
            or line.startswith(global_prefix)
            or (persona and persona_suffix in line)
        )
    ]
    return _normalize_slot_lines("\n".join(matched), max_lines=15)


def prefs_version(
    persona: str = "me",
    domain: str = "general",
    base_dir: Path | str | None = None,
    *,
    domains_dir: Path | str | None = None,
) -> str:
    digest = hashlib.sha256()
    candidates: list[Path] = [voice_prefs_file(persona or "me", base_dir), _style_notes_file("general", base_dir)]
    if domain and domain != "general" and _DOMAIN_ID_RE.fullmatch(domain):
        candidates.append(domain_prefs_file(domain, base_dir, domains_dir=domains_dir))
        candidates.append(domain_facts_file(domain, base_dir, domains_dir=domains_dir))
        candidates.append(_style_notes_file(domain, base_dir, domains_dir=domains_dir))
    else:
        seen_doms: set[str] = set()
        for dom_id in discover_domains(domains_dir):
            seen_doms.add(dom_id)
            candidates.append(domain_prefs_file(dom_id, base_dir, domains_dir=domains_dir))
            candidates.append(domain_facts_file(dom_id, base_dir, domains_dir=domains_dir))
            candidates.append(_style_notes_file(dom_id, base_dir, domains_dir=domains_dir))
        if base_dir is not None:
            droot = data_root(base_dir) / "domains"
            if droot.is_dir():
                for entry in sorted(droot.iterdir()):
                    if entry.is_dir() and _DOMAIN_ID_RE.fullmatch(entry.name) and entry.name not in seen_doms:
                        candidates.append(entry / "domain-prefs.md")
                        candidates.append(entry / "domain-facts.md")
                        candidates.append(entry / "style-lessons.md")
    candidates.extend(p.with_name("confirmed-rules.md") for p in list(candidates) if p.name == "domain-facts.md")
    for path in candidates:
        if path.is_file():
            try:
                digest.update(str(path.name).encode("utf-8"))
                digest.update(b"\0")
                digest.update(path.read_bytes())
                digest.update(b"\0")
            except OSError:
                continue
    return digest.hexdigest()[:12]


def write_pref_slot(
    slot: str,
    content: str,
    *,
    persona: str = "me",
    domain: str = "general",
    base_dir: Path | str | None = None,
    domains_dir: Path | str | None = None,
) -> str:
    lines = _normalize_slot_lines(content, max_lines=15)
    if slot == "voice":
        target = voice_prefs_file(persona or "me", base_dir)
    elif slot == "domain_rule":
        target = domain_prefs_file(domain, base_dir, domains_dir=domains_dir)
    else:
        raise ValueError(f"未知偏好槽位：{slot}")
    target.parent.mkdir(parents=True, exist_ok=True)
    target.write_text(("\n".join(lines) + "\n") if lines else "", encoding="utf-8")
    return prefs_version(persona, domain, base_dir, domains_dir=domains_dir)


def merge_pref_slot_local(
    slot: str,
    rule_text: str,
    *,
    persona: str = "me",
    domain: str = "general",
    base_dir: Path | str | None = None,
    domains_dir: Path | str | None = None,
) -> bool:
    clean = re.sub(r"\s+", " ", _strip_style_prefix((rule_text or "").strip()))[:240]
    if not clean:
        return False
    if slot == "domain_rule" and domain and domain != "general":
        target = domain_prefs_file(domain, base_dir, domains_dir=domains_dir)
        existing = (
            _normalize_slot_lines(target.read_text(encoding="utf-8"), max_lines=15)
            if target.is_file()
            else _legacy_lines_for(persona or "me", domain, "", base_dir, domains_dir=domains_dir)
        )
    else:
        target = voice_prefs_file(persona or "me", base_dir)
        existing = (
            _normalize_slot_lines(target.read_text(encoding="utf-8"), max_lines=15)
            if target.is_file()
            else _legacy_lines_for(persona or "me", "general", "", base_dir)
        )
    if any(_strip_style_prefix(line).casefold() == clean.casefold() for line in existing):
        return False
    merged = (existing + [f"- {clean}"])[-15:]
    target.parent.mkdir(parents=True, exist_ok=True)
    target.write_text("\n".join(merged) + "\n", encoding="utf-8")
    return True


def read_slotted_prefs(
    persona: str = "me",
    domain: str = "general",
    scene: str = "",
    base_dir: Path | str | None = None,
    *,
    domains_dir: Path | str | None = None,
) -> dict:
    vp_file = voice_prefs_file(persona or "me", base_dir)
    voice_lines = (
        _normalize_slot_lines(vp_file.read_text(encoding="utf-8"), max_lines=15)
        if vp_file.is_file()
        else _legacy_lines_for(persona or "me", "general", scene, base_dir)
    )
    domain_lines: list[str] = []
    if domain and domain != "general" and _DOMAIN_ID_RE.fullmatch(domain):
        dp_file = domain_prefs_file(domain, base_dir, domains_dir=domains_dir)
        domain_lines = (
            _normalize_slot_lines(dp_file.read_text(encoding="utf-8"), max_lines=15)
            if dp_file.is_file()
            else _legacy_lines_for(persona or "me", domain, scene, base_dir, domains_dir=domains_dir)
        )
    return {
        "voicePrefs": "\n".join(voice_lines).strip(),
        "domainPrefs": "\n".join(domain_lines).strip(),
        "prefsVersion": prefs_version(persona, domain, base_dir, domains_dir=domains_dir),
    }


def record_style_rule(
    rule_text: str,
    *,
    persona: str,
    domain: str = "general",
    scene: str = "global",
    slot: str = "",
    base_dir: Path | str | None = None,
    domains_dir: Path | str | None = None,
) -> bool:
    resolved_slot = slot if slot in ("voice", "domain_rule") else (
        "domain_rule" if (domain and domain != "general") else "voice"
    )
    return merge_pref_slot_local(
        resolved_slot,
        rule_text,
        persona=persona or "me",
        domain=domain or "general",
        base_dir=base_dir,
        domains_dir=domains_dir,
    )


def record_source_patch(
    patch: dict,
    *,
    domain: str = "general",
    base_dir: Path | str | None = None,
    domains_dir: Path | str | None = None,
) -> dict | None:
    if not isinstance(patch, dict):
        return None
    new_text = re.sub(r"\s+", " ", str(patch.get("newText") or "").strip())[:600]
    if not new_text:
        return None
    old_text = re.sub(r"\s+", " ", str(patch.get("oldText") or "").strip())[:400]
    target_file = str(patch.get("targetFile") or "").strip()[:160]
    reason = re.sub(r"\s+", " ", str(patch.get("reason") or "").strip())[:240]
    dom = domain if (domain and domain != "general" and _DOMAIN_ID_RE.fullmatch(domain)) else "general"
    pfile = pending_patches_file(dom, base_dir, domains_dir=domains_dir)
    pfile.parent.mkdir(parents=True, exist_ok=True)
    if pfile.is_file():
        for raw in pfile.read_text(encoding="utf-8").splitlines():
            try:
                row = json.loads(raw)
            except ValueError:
                continue
            if (
                row.get("status") == "pending"
                and row.get("targetFile", "") == target_file
                and str(row.get("newText", "")).casefold() == new_text.casefold()
            ):
                return None
    item = {
        "id": str(patch.get("id") or uuid4()),
        "at": str(patch.get("at") or datetime.now(timezone.utc).isoformat()),
        "domain": dom,
        "targetFile": target_file,
        "oldText": old_text,
        "newText": new_text,
        "reason": reason,
        "status": "pending",
    }
    with open(pfile, "a", encoding="utf-8") as fp:
        fp.write(json.dumps(item, ensure_ascii=False, separators=(",", ":")) + "\n")
    return item


def _iter_patch_files(base_dir: Path | str | None = None, *, domains_dir: Path | str | None = None) -> list[tuple[str, Path]]:
    files: list[tuple[str, Path]] = [("general", pending_patches_file("general", base_dir))]
    for dom_id in discover_domains(domains_dir):
        files.append((dom_id, pending_patches_file(dom_id, base_dir, domains_dir=domains_dir)))
    if base_dir is not None:
        droot = data_root(base_dir) / "domains"
        if droot.is_dir():
            seen = {dom for dom, _ in files}
            for entry in sorted(droot.iterdir()):
                if entry.is_dir() and _DOMAIN_ID_RE.fullmatch(entry.name) and entry.name not in seen:
                    files.append((entry.name, entry / "pending-patches.jsonl"))
    return files


def list_pending_patches(base_dir: Path | str | None = None, *, domains_dir: Path | str | None = None) -> list[dict]:
    out: list[dict] = []
    for _, pfile in _iter_patch_files(base_dir, domains_dir=domains_dir):
        if not pfile.is_file():
            continue
        for raw in pfile.read_text(encoding="utf-8").splitlines():
            try:
                row = json.loads(raw)
            except ValueError:
                continue
            if isinstance(row, dict) and row.get("status") == "pending":
                out.append(row)
    out.sort(key=lambda r: str(r.get("at") or ""), reverse=True)
    return out


def resolve_source_patch(
    patch_id: str,
    action: str,
    *,
    domain: str = "",
    base_dir: Path | str | None = None,
    domains_dir: Path | str | None = None,
) -> dict:
    if action not in ("apply", "dismiss"):
        raise ValueError("无效操作，仅支持 apply 或 dismiss。")
    candidates = (
        [(domain, pending_patches_file(domain, base_dir, domains_dir=domains_dir))]
        if domain
        else _iter_patch_files(base_dir, domains_dir=domains_dir)
    )
    for dom_id, pfile in candidates:
        if not pfile.is_file():
            continue
        rows = []
        found = None
        for raw in pfile.read_text(encoding="utf-8").splitlines():
            if not raw.strip():
                continue
            try:
                row = json.loads(raw)
            except ValueError:
                continue
            if row.get("id") == patch_id and row.get("status") == "pending":
                found = row
            rows.append(row)
        if not found:
            continue
        if action == "apply":
            applied_to = _apply_patch_to_domain_source(found, dom_id, domains_dir=domains_dir, base_dir=base_dir)
            found["appliedTo"] = applied_to
        found["status"] = "applied" if action == "apply" else "dismissed"
        found["resolvedAt"] = datetime.now(timezone.utc).isoformat()
        pfile.write_text(
            "\n".join(json.dumps(r, ensure_ascii=False, separators=(",", ":")) for r in rows) + "\n",
            encoding="utf-8",
        )
        return found
    raise ValueError("未找到对应的待审补丁。")


def _apply_patch_to_domain_source(
    patch: dict,
    domain: str,
    *,
    domains_dir: Path | str | None = None,
    base_dir: Path | str | None = None,
) -> str:
    spec = discover_domains(domains_dir).get(domain) if (domain and domain != "general") else None
    if not spec:
        slot = "domain_rule" if (domain and domain != "general") else "voice"
        merge_pref_slot_local(slot, patch.get("newText") or "", domain=domain or "general", base_dir=base_dir, domains_dir=domains_dir)
        return slot
    base: Path = spec["_dir"].resolve()
    rel = str(patch.get("targetFile") or "").strip()
    if not rel:
        rel = str(spec.get("rulesFile") or spec.get("replyLibrary") or "RULES.md").strip()
    target = (base / rel).resolve()
    if (
        not target.is_relative_to(base)
        or target.name == "domain.json"
        or target.suffix.lower() not in (".md", ".txt")
    ):
        raise ValueError("补丁目标文件不合法，仅允许修改业务域内的 .md/.txt 文档。")
    old_text = str(patch.get("oldText") or "").strip()
    new_text = str(patch.get("newText") or "").strip()
    today = datetime.now(timezone.utc).strftime("%Y-%m-%d")
    if target.is_file():
        content = target.read_text(encoding="utf-8")
        if old_text and old_text in content:
            updated = content.replace(old_text, new_text, 1)
        else:
            sep = "" if content.endswith("\n") else "\n"
            updated = f"{content}{sep}\n- [修订更新 {today}] {new_text}\n"
        target.write_text(updated, encoding="utf-8")
    else:
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_text(f"- [修订更新 {today}] {new_text}\n", encoding="utf-8")
    return str(target.relative_to(base))


def record_insight(item: dict, base_dir: Path | str | None = None) -> bool:
    if not isinstance(item, dict) or not item.get("id"):
        return False
    insight_text = str(item.get("insight") or item.get("thought") or "").strip()
    if not insight_text:
        return False
    path = init_db(base_dir)
    at = str(item.get("at") or datetime.now(timezone.utc).isoformat())
    persona = str(item.get("persona") or "")
    domains = item.get("domains") if isinstance(item.get("domains"), list) else []
    source_url = str(item.get("sourceUrl") or "")
    source_title = str(item.get("sourceTitle") or "")
    excerpt = str(item.get("excerpt") or "")[:600]
    thought = str(item.get("thought") or "")
    action = str(item.get("action") or "")
    sql = (
        "INSERT OR IGNORE INTO insights "
        "(id, at, persona, domains_json, source_url, source_title, excerpt, thought, insight, action) "
        "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)"
    )
    with _connect(path) as conn:
        cur = conn.execute(
            sql,
            (
                str(item["id"]), at, persona,
                json.dumps([str(d) for d in domains], ensure_ascii=False),
                source_url, source_title, excerpt, thought, insight_text, action,
            ),
        )
        inserted = cur.rowcount > 0
    if inserted:
        md_file = core_dir(base_dir) / "insights.md"
        md_file.parent.mkdir(parents=True, exist_ok=True)
        tag = f"（{', '.join(str(d) for d in domains)}）" if domains else ""
        src = f" · {source_url}" if source_url else ""
        with open(md_file, "a", encoding="utf-8") as fp:
            fp.write(f"- [{at[:10]}] **{persona}**{tag}：{insight_text}{src}\n")
    return inserted


def read_guidance(
    scene: str,
    persona: str,
    base_dir: Path | str | None = None,
    domain: str = "general",
) -> str:
    slotted = read_slotted_prefs(persona or "me", domain=domain or "general", scene=scene or "", base_dir=base_dir)
    if domain and domain != "general":
        return slotted["domainPrefs"]
    return slotted["voicePrefs"]


def _read_json(path: Path, fallback: dict) -> dict:
    if not path.is_file():
        return fallback
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
        return data if isinstance(data, dict) else fallback
    except (OSError, ValueError):
        return fallback


def _bigrams(text: str) -> set[str]:
    clean = re.sub(r"[\s\W_]+", "", (text or "").lower())
    return {clean[i : i + 2] for i in range(len(clean) - 1)} if len(clean) >= 2 else set()


def retrieve_core_context(
    query: str,
    *,
    channel: str = "comment",
    persona_id: str = "rational",
    contact_name: str = "",
    base_dir: Path | str | None = None,
    sample_limit: int = 4,
    lore_limit: int = 3,
) -> dict:
    root = data_root(base_dir)
    q_norm = (query or "").lower().strip()
    q_grams = _bigrams(q_norm)

    samples: list[dict] = []
    seen_replies: set[str] = set()
    sqlite_file = db_path(root)
    if sqlite_file.is_file():
        try:
            with _connect(sqlite_file) as conn:
                rows = conn.execute(
                    "SELECT channel, context, reply, tags_json FROM style_samples WHERE persona_id = ?",
                    (persona_id,),
                ).fetchall()
                for row in rows:
                    rep = (row["reply"] or "").strip()
                    if rep and rep not in seen_replies:
                        seen_replies.add(rep)
                        samples.append({
                            "channel": row["channel"],
                            "context": row["context"],
                            "reply": rep,
                            "tags": json.loads(row["tags_json"] or "[]"),
                        })
        except (sqlite3.Error, ValueError):
            pass

    corpus = _read_json(core_dir(root) / "style-corpus.json", {})
    for item in corpus.get("samples") or []:
        if not isinstance(item, dict):
            continue
        rep = str(item.get("reply") or "").strip()
        if rep and rep not in seen_replies:
            seen_replies.add(rep)
            samples.append(item)

    scored_samples = []
    for idx, sample in enumerate(samples):
        score = 0
        s_ch = sample.get("channel") or "comment"
        if s_ch == channel:
            score += 10
        elif {s_ch, channel} == {"comment", "im"}:
            score += 3
        if q_grams:
            text = f"{sample.get('context', '')} {sample.get('reply', '')} {' '.join(sample.get('tags') or [])}"
            score += min(len(q_grams & _bigrams(text)), 12)
        scored_samples.append((score, -idx, sample))
    scored_samples.sort(key=lambda r: (-r[0], -r[1]))
    top_samples = [
        {"channel": s.get("channel", ""), "context": s.get("context", ""), "reply": s.get("reply", "")}
        for _, _, s in scored_samples[:sample_limit]
    ]

    lore_data = _read_json(core_dir(root) / "lorebook.json", {})
    scored_lore = []
    for entry in lore_data.get("entries") or []:
        if not isinstance(entry, dict) or entry.get("enabled") is False:
            continue
        hits = sum(1 for kw in (entry.get("keywords") or []) if isinstance(kw, str) and kw.strip() and kw.lower().strip() in q_norm)
        title = str(entry.get("title") or "").strip()
        if title and title.lower() in q_norm:
            hits += 1
        if hits > 0:
            scored_lore.append((hits, int(entry.get("priority") or 0), entry))
    scored_lore.sort(key=lambda r: (-r[0], -r[1]))
    top_lore = [{"title": e.get("title", ""), "content": e.get("content", "")} for _, _, e in scored_lore[:lore_limit]]

    contact_node = None
    c_norm = (contact_name or "").lower().strip()
    if c_norm and sqlite_file.is_file():
        try:
            with _connect(sqlite_file) as conn:
                for row in conn.execute("SELECT * FROM contacts").fetchall():
                    aliases = [str(a).lower().strip() for a in json.loads(row["aliases_json"] or "[]")]
                    if c_norm in {row["id"].lower(), row["name"].lower(), row["handle"].lower(), *aliases}:
                        contact_node = {
                            "name": row["name"], "domain": row["domain"], "warmth": row["warmth"],
                            "summary": row["summary"], "notes": row["notes"],
                        }
                        break
        except (sqlite3.Error, ValueError):
            pass

    out: dict = {}
    if top_samples:
        out["styleSamples"] = top_samples
    if top_lore:
        out["lorebook"] = top_lore
    if contact_node:
        out["contactMemory"] = contact_node
    return out


_DOMAIN_ID_RE = re.compile(r"^[a-z0-9][a-z0-9_-]{0,63}$")


def sites_root(sites_dir: Path | str | None = None) -> Path:
    if sites_dir is not None:
        return Path(sites_dir)
    env = os.environ.get("SIDECAR_SITES_DIR")
    return configured_path(env, REPO_ROOT) if env else resolve_path("sites:/")


def domains_root(domains_dir: Path | str | None = None) -> Path:
    if domains_dir is not None:
        return Path(domains_dir)
    env = os.environ.get("SIDECAR_DOMAINS_DIR")
    return configured_path(env, REPO_ROOT) if env else resolve_path("domains:/")


def personas_root(personas_dir: Path | str | None = None) -> Path:
    if personas_dir is not None:
        return Path(personas_dir)
    env = os.environ.get("SIDECAR_PERSONAS_DIR")
    return configured_path(env, REPO_ROOT) if env else resolve_path("personas:/")


def list_local_personas(personas_dir: Path | str | None = None) -> list[dict]:
    root = personas_root(personas_dir)
    if not root.is_dir():
        return []
    items: list[dict] = []
    seen: set[str] = set()
    for path in sorted(root.glob("*.json"), key=lambda p: p.name.casefold()):
        if path.name.startswith(".") or path.name == "index.json" or not path.is_file():
            continue
        try:
            raw = json.loads(path.read_text(encoding="utf-8"))
        except (OSError, ValueError):
            continue
        rows = raw if isinstance(raw, list) else ([raw] if isinstance(raw, dict) else [])
        for row in rows:
            if not isinstance(row, dict):
                continue
            pid = str(row.get("id") or "").strip()
            name = str(row.get("name") or "").strip()
            profile = str(row.get("profile") or "").strip()
            if not pid or not name or not profile or pid in seen:
                continue
            seen.add(pid)
            entry = {
                "id": pid,
                "name": name,
                "enabled": row.get("enabled", True) is not False,
                "profile": profile,
            }
            for key in ("tagline", "category", "referenceFigure", "role", "color", "evidenceSource", "attention", "threshold", "contextShift", "replyInstructions"):
                if isinstance(row.get(key), str) and row[key].strip():
                    entry[key] = row[key].strip()
            for key in ("domains", "samples", "antiPatterns", "attentionKeywords"):
                if isinstance(row.get(key), list):
                    entry[key] = [str(v).strip() for v in row[key] if isinstance(v, str) and v.strip()]
            items.append(entry)
    return items


def _domain_terms(text: str) -> set[str]:
    words = set(re.findall(r"[a-zа-яё0-9]{3,}", (text or "").casefold()))
    for phrase in re.findall(r"[\u3400-\u9fff]+", text or ""):
        words.update(phrase[i : i + 2] for i in range(len(phrase) - 1))
    # Generic invitations also appear in unrelated sample replies.
    return words - {"давайте", "пожалуйста", "здравствуйте", "please", "hello"}


def discover_domains(domains_dir: Path | str | None = None) -> dict[str, dict]:
    root = domains_root(domains_dir)
    if not root.is_dir():
        return {}
    found: dict[str, dict] = {}
    for entry in sorted(root.iterdir()):
        if not entry.is_dir() or entry.name.startswith("."):
            continue
        manifest = entry / "domain.json"
        if not manifest.is_file():
            continue
        data = _read_json(manifest, {})
        domain_id = str(data.get("id") or entry.name).strip()
        if not _DOMAIN_ID_RE.fullmatch(domain_id):
            continue
        found[domain_id] = {**data, "id": domain_id, "_dir": entry}
    return found


def _normalize_origin(raw: object) -> str:
    if not isinstance(raw, str):
        return ""
    origin = raw.strip().rstrip("/")
    if not origin or re.search(r"[\s*?#]", origin):
        return ""
    try:
        url = urlsplit(origin)
        if (url.scheme not in ("http", "https") or not url.hostname or url.username is not None
                or url.password is not None or url.path or url.query or url.fragment):
            return ""
        port = url.port
    except ValueError:
        return ""
    host = f"[{url.hostname}]" if ":" in url.hostname else url.hostname
    default_port = 443 if url.scheme == "https" else 80
    return f"{url.scheme}://{host}" + (f":{port}" if port is not None and port != default_port else "")


def _parse_site_entry(site: dict, *, fallback_id: str = "") -> dict | None:
    if not isinstance(site, dict):
        return None
    origin = _normalize_origin(site.get("origin"))
    if not origin:
        return None
    raw_kind = str(site.get("kind") or "web").strip()
    kind = "chat" if raw_kind in ("chat", "desk-chat") else raw_kind
    entry = {
        "origin": origin,
        "label": str(site.get("label") or origin),
        "kind": kind,
    }
    site_id = str(site.get("id") or fallback_id).strip()
    if site_id and _DOMAIN_ID_RE.fullmatch(site_id):
        entry["id"] = site_id
    if isinstance(site.get("capture"), dict):
        entry["capture"] = site["capture"]
    if entry["kind"] == "web" and site.get("activation") == "whitelist":
        entry["activation"] = "whitelist"
    if site.get("publicOrigin") is True:
        entry["publicOrigin"] = True
    return entry


def _domain_sites(spec: dict) -> list[dict]:
    sites = []
    for site in spec.get("sites") or []:
        parsed = _parse_site_entry(site)
        if parsed:
            sites.append(parsed)
    return sites


def list_site_adapters(sites_dir: Path | str | None = None) -> list[dict]:
    root = sites_root(sites_dir)
    if not root.is_dir():
        return []
    items: list[dict] = []
    seen: set[str] = set()
    for path in sorted(root.glob("*.json"), key=lambda p: p.name.casefold()):
        if path.name.startswith(".") or not path.is_file():
            continue
        data = _read_json(path, {})
        parsed = _parse_site_entry(data, fallback_id=path.stem)
        if not parsed:
            continue
        site_id = parsed.get("id") or path.stem
        if not _DOMAIN_ID_RE.fullmatch(site_id) or site_id in seen:
            continue
        seen.add(site_id)
        parsed["id"] = site_id
        parsed["filePath"] = str(path.resolve())
        items.append(parsed)
    return items


def list_domain_extensions(domains_dir: Path | str | None = None) -> list[dict]:
    items: list[dict] = []
    for domain_id, spec in discover_domains(domains_dir).items():
        scenes = []
        for scene in spec.get("scenes") or []:
            if not isinstance(scene, dict) or not scene.get("id") or not scene.get("label"):
                continue
            scenes.append({
                "id": str(scene["id"]),
                "label": str(scene["label"]),
                "domain": domain_id,
                "channel": str(scene.get("channel") or "im"),
                "adapter": str(scene.get("adapter") or "any"),
                "library": bool(scene.get("library", True)),
                "instruction": str(scene.get("instruction") or ""),
            })
        quick = [
            [str(pair[0]), str(pair[1])]
            for pair in (spec.get("quickRevisions") or [])
            if isinstance(pair, (list, tuple)) and len(pair) == 2 and pair[0] and pair[1]
        ]
        sites = _domain_sites(spec)
        default_origins = list(dict.fromkeys(
            origin for origin in (
                [_normalize_origin(o) for o in (spec.get("defaultOrigins") or [])]
                + [s["origin"] for s in sites]
            ) if origin
        ))
        base: Path = spec["_dir"].resolve()
        library_rel = spec.get("replyLibrary")
        rules_rel = spec.get("rulesFile")
        files = [
            str(p.relative_to(base))
            for p in sorted(
                (
                    p for p in base.rglob("*")
                    if p.is_file() and p.resolve().is_relative_to(base) and p.name != "domain.json"
                    and not any(part.startswith(".") for part in p.relative_to(base).parts)
                    and p.relative_to(base).parts[0] != "runtime"
                    and p.suffix.lower() in (".md", ".txt", ".json", ".pdf")
                ),
                key=lambda p: (p.name.casefold(), str(p.relative_to(base)).casefold()),
            )
        ]
        file_roles = {}
        for rel in files:
            if rel == library_rel:
                file_roles[rel] = "标准话术库 · 按提问关键词检索"
            elif rel == rules_rel:
                file_roles[rel] = "业务规则与回复口径"
            elif rel.lower().endswith(".pdf"):
                file_roles[rel] = "PDF 附件资料 · 抽取前 12 页"
            else:
                file_roles[rel] = "补充参考文档"
        items.append({
            "id": domain_id,
            "label": str(spec.get("label") or domain_id),
            "dirPath": str(base),
            "runtimeDir": str(base / "runtime"),
            "defaultOrigins": default_origins,
            "hasKnowledge": bool(files or library_rel or rules_rel or spec.get("links")),
            "scenes": scenes,
            "quickRevisions": quick,
            "sites": sites,
            "files": files,
            "fileRoles": file_roles,
        })
    return items


def _pdf_excerpt(path: Path) -> str:
    binary = shutil.which("pdftotext")
    if binary:
        cmd = [binary, "-f", "1", "-l", "12", str(path), "-"]
    elif sys.platform == "darwin":
        script = """ObjC.import("PDFKit"); function run(argv) {
          const doc = $.PDFDocument.alloc.initWithURL($.NSURL.fileURLWithPath(argv[0]));
          let text = "";
          for (let i = 0; i < Math.min(doc.pageCount, 12) && text.length < 6000; i++)
            text += (ObjC.unwrap(doc.pageAtIndex(i).string) || "") + " ";
          return text.slice(0, 6000);
        }"""
        cmd = ["/usr/bin/osascript", "-l", "JavaScript", "-e", script, str(path)]
    else:
        return ""
    try:
        result = subprocess.run(cmd, capture_output=True, text=True, errors="replace", timeout=5)
        return result.stdout.strip()[:6000] if result.returncode == 0 else ""
    except (OSError, subprocess.TimeoutExpired):
        return ""


def retrieve_domain_context(
    domain_id: str,
    query: str,
    domains_dir: Path | str | None = None,
    *, selected: list[str] | None = None,
) -> dict:
    if selected is not None and (not isinstance(selected, list) or not all(isinstance(f, str) for f in selected)):
        raise ValueError("请选择清单中的资料。")
    spec = discover_domains(domains_dir).get(domain_id)
    if not spec:
        return {}
    base: Path = spec["_dir"].resolve()
    out: dict = {"domain": domain_id}

    library_rel = spec.get("replyLibrary")
    if isinstance(library_rel, str) and library_rel.strip() and (selected is None or library_rel in selected):
        lib_path = (base / library_rel).resolve()
        if lib_path.is_file() and lib_path.is_relative_to(base):
            raw = lib_path.read_text(encoding="utf-8")
            shared = raw.split("## 项目历史审批反馈", 1)[0]
            blocks = re.split(r'<a id="r[^"]+"></a>', shared, flags=re.I)[1:]
            if blocks:
                terms = _domain_terms(query)
                ranked: list[tuple[int, str]] = []
                base_entry = ""
                for block in blocks:
                    text = block.strip()
                    if not re.match(r"^R\d+[A-Z]*[｜|]", text):
                        continue
                    if text.startswith("R00｜") or text.startswith("R00|"):
                        base_entry = text
                        continue
                    heading = text.split("。", 1)[0]
                    score = len(terms & _domain_terms(text)) + 3 * len(terms & _domain_terms(heading))
                    if score:
                        ranked.append((score, text))
                ranked.sort(key=lambda row: -row[0])
                entries = ([base_entry[:2000]] if base_entry else []) + [t[:2600] for _, t in ranked[:3]]
                if entries:
                    out["entries"] = entries
            elif shared.strip():
                out["entries"] = [shared.strip()[:4000]]

    rules_rel = spec.get("rulesFile")
    if isinstance(rules_rel, str) and rules_rel.strip() and (selected is None or rules_rel in selected):
        rules_path = (base / rules_rel).resolve()
        if rules_path.is_file() and rules_path.is_relative_to(base):
            rules_text = rules_path.read_text(encoding="utf-8").strip()
            if rules_text:
                out["rules"] = rules_text[:6000]

    facts_text = retrieve_domain_facts(domain_id, query, domains_dir=domains_dir)
    if facts_text:
        out["facts"] = facts_text

    if selected:
        references = []
        for name in selected[:32]:
            if not isinstance(name, str) or name in (library_rel, rules_rel):
                continue
            file = (base / name).resolve()
            if not file.is_relative_to(base) or not file.is_file() or any(p.startswith(".") for p in Path(name).parts):
                continue
            if file.suffix.lower() in (".md", ".txt", ".json") and file.name != "domain.json":
                with file.open(encoding="utf-8", errors="replace") as stream:
                    references.append({"file": name, "text": stream.read(4000)})
            elif file.suffix.lower() == ".pdf":
                references.append({"attachment": name, "text": _pdf_excerpt(file)})
        if references:
            out["materials"] = references
    links = spec.get("links")
    if isinstance(links, dict) and links:
        out["links"] = {str(k): str(v) for k, v in links.items() if isinstance(k, str) and isinstance(v, str)}

    pricing = _retrieve_domain_pricing(
        domain_id,
        query,
        domains_dir=domains_dir,
        base_dir=None if domains_dir is None else Path(domains_dir).parent / "data",
    )
    if pricing:
        out["pricing"] = pricing

    return out if len(out) > 1 else {}


_PRICING_TRIGGER_RE = re.compile(
    r"(价格|报价|费用|费率|多少钱|成本|模型|price|pricing|cost|rate|model|api|token|цен|стоим|тариф|модел)",
    re.I,
)


def _retrieve_domain_pricing(
    domain_id: str,
    query: str,
    *,
    base_dir: Path | str | None = None,
    domains_dir: Path | str | None = None,
    limit: int = 6,
) -> dict:
    if not _PRICING_TRIGGER_RE.search(query or ""):
        return {}
    candidates = [domains_root(domains_dir) / domain_id / "runtime"]
    if base_dir is not None:
        candidates.append(data_root(base_dir) / "domains" / domain_id)
    ddir = next((p for p in candidates if p.is_dir() and any(p.glob("*-models.json"))), None)
    if ddir is None:
        return {}
    model_files = sorted(ddir.glob("*-models.json"))
    if not model_files:
        return {}
    data = _read_json(model_files[0], {})
    rows = data.get("models")
    if not isinstance(rows, list) or not rows:
        return {}
    q_lower = (query or "").lower()
    tokens = [tok for tok in re.findall(r"[a-z0-9._-]{2,}", q_lower) if tok not in {"api", "the", "and", "for", "per", "usd"}]
    scored = []
    for idx, row in enumerate(rows):
        if not isinstance(row, list) or len(row) < 3:
            continue
        name, cat, price = str(row[0]), str(row[1]), str(row[2])
        hay = f"{name} {cat}".lower()
        score = sum(3 if tok in name.lower() else 1 for tok in tokens if tok in hay)
        if score > 0:
            scored.append((score, -idx, f"{name} ({cat}): {price}"))
    scored.sort(key=lambda r: (-r[0], -r[1]))
    matched = [item for _, _, item in scored[:limit]]
    if not matched:
        return {}
    return {"source": str(data.get("source") or ""), "date": str(data.get("date") or ""), "items": matched}


def retrieve_domains_context(
    domain_ids: list[str],
    query: str,
    domains_dir: Path | str | None = None,
    *,
    selected_by_domain: dict[str, list[str]] | None = None,
) -> dict:
    clean_ids = [d for d in dict.fromkeys(str(x).strip() for x in (domain_ids or [])) if d and d != "general"]
    if not clean_ids:
        return {}
    if len(clean_ids) == 1:
        did = clean_ids[0]
        sel = selected_by_domain.get(did, []) if isinstance(selected_by_domain, dict) else None
        return retrieve_domain_context(did, query, domains_dir, selected=sel)
    bundle: list[dict] = []
    for did in clean_ids[:6]:
        sel = selected_by_domain.get(did, []) if isinstance(selected_by_domain, dict) else None
        ctx = retrieve_domain_context(did, query, domains_dir, selected=sel)
        if ctx:
            bundle.append(ctx)
    return {"domains": bundle} if bundle else {}
