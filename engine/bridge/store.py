"""Stratified local storage for standalone Sidecar: SQLite core + human-readable core + domains."""
from __future__ import annotations

from contextlib import closing
from datetime import datetime, timezone
import json
import os
from pathlib import Path
import re
import sqlite3
import shutil
import subprocess
import sys
from urllib.parse import urlsplit

REPO_ROOT = Path(__file__).resolve().parents[2]
DEFAULT_DATA_DIR = REPO_ROOT / "local" / "data"


def data_root(base_dir: Path | str | None = None) -> Path:
    if base_dir is not None:
        return Path(base_dir)
    env = os.environ.get("SIDECAR_DATA_DIR")
    return Path(env) if env else DEFAULT_DATA_DIR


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


def record_journal_event(event: dict, base_dir: Path | str | None = None) -> bool:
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
    if inserted and lesson:
        record_style_rule(
            lesson,
            persona=str(event.get("persona") or ""),
            domain=domain,
            scene=str(event.get("scene") or ""),
            base_dir=base_dir,
        )
    return inserted


def _style_notes_file(domain: str, base_dir: Path | str | None = None) -> Path:
    return (
        domain_dir(domain, base_dir) / "style-lessons.md"
        if domain and domain != "general"
        else core_dir(base_dir) / "style-lessons.md"
    )


def _strip_style_prefix(line: str) -> str:
    if line.startswith("- [") and "] " in line:
        return line.split("] ", 1)[1].strip()
    return line.lstrip("- ").strip()


def record_style_rule(
    rule_text: str,
    *,
    persona: str,
    domain: str = "general",
    scene: str = "global",
    base_dir: Path | str | None = None,
) -> bool:
    clean = re.sub(r"\s+", " ", (rule_text or "").strip())[:240]
    if not clean:
        return False
    notes_file = _style_notes_file(domain or "general", base_dir)
    notes_file.parent.mkdir(parents=True, exist_ok=True)
    if notes_file.is_file():
        recent = notes_file.read_text(encoding="utf-8").splitlines()[-40:]
        if any(_strip_style_prefix(line) == clean for line in recent):
            return False
    tag = f"{scene or 'global'}/{persona or ''}".strip("/")
    with open(notes_file, "a", encoding="utf-8") as fp:
        fp.write(f"- [{tag}] {clean}\n")
    return True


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
    notes_file = _style_notes_file(domain or "general", base_dir)
    if not notes_file.is_file():
        return ""
    lines = notes_file.read_text(encoding="utf-8").splitlines()
    exact_prefix = f"- [{scene}/{persona}] "
    global_prefix = f"- [global/{persona}] "
    persona_suffix = f"/{persona}] "
    matched = [
        line for line in lines
        if not line.startswith("- [")
        or line.startswith(exact_prefix)
        or line.startswith(global_prefix)
        or (domain == "general" and persona and persona_suffix in line)
    ]
    return "\n".join(matched[-20:]).strip()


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
    return Path(env) if env else (REPO_ROOT / "local" / "sites")


def domains_root(domains_dir: Path | str | None = None) -> Path:
    if domains_dir is not None:
        return Path(domains_dir)
    env = os.environ.get("SIDECAR_DOMAINS_DIR")
    return Path(env) if env else (REPO_ROOT / "local" / "domains")


def personas_root(personas_dir: Path | str | None = None) -> Path:
    if personas_dir is not None:
        return Path(personas_dir)
    env = os.environ.get("SIDECAR_PERSONAS_DIR")
    return Path(env) if env else (REPO_ROOT / "local" / "personas")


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
                out["rules"] = rules_text[:2000]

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
