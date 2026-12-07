"""Stratified local storage for standalone Sidecar: SQLite core + human-readable core + domains."""
from __future__ import annotations

from datetime import datetime, timezone
import json
import os
from pathlib import Path
import re
import sqlite3

REPO_ROOT = Path(__file__).resolve().parents[1]
DEFAULT_DATA_DIR = REPO_ROOT / "data"


def data_root(base_dir: Path | str | None = None) -> Path:
    if base_dir is not None:
        return Path(base_dir)
    env = os.environ.get("SIDECAR_DATA_DIR")
    return Path(env) if env else DEFAULT_DATA_DIR


def core_dir(base_dir: Path | str | None = None) -> Path:
    return data_root(base_dir) / "core"


def domain_dir(domain: str, base_dir: Path | str | None = None) -> Path:
    return data_root(base_dir) / "domains" / domain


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
    with _connect(path) as conn:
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
            """
        )
    try:
        os.chmod(path, 0o600)
    except OSError:
        pass
    return path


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
        notes_file = core_dir(base_dir) / "style-lessons.md"
        notes_file.parent.mkdir(parents=True, exist_ok=True)
        with open(notes_file, "a", encoding="utf-8") as fp:
            fp.write(f"- [{event.get('scene', '')}/{event.get('persona', '')}] {lesson}\n")
    return inserted


def read_guidance(scene: str, persona: str, base_dir: Path | str | None = None) -> str:
    notes_file = core_dir(base_dir) / "style-lessons.md"
    if not notes_file.is_file():
        return ""
    lines = notes_file.read_text(encoding="utf-8").splitlines()
    prefix = f"- [{scene}/{persona}] "
    matched = [line for line in lines if not line.startswith("- [") or line.startswith(prefix)]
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
