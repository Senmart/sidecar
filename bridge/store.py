"""Stratified local storage for standalone Sidecar: SQLite core + human-readable core + domains."""
from __future__ import annotations

from datetime import datetime, timezone
import json
import os
from pathlib import Path
import re
import sqlite3
import shutil
import subprocess
import sys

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
    if not _DOMAIN_ID_RE.fullmatch(domain):
        raise ValueError("无效领域。")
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
        notes_file = (
            domain_dir(domain, base_dir) / "style-lessons.md"
            if domain and domain != "general"
            else core_dir(base_dir) / "style-lessons.md"
        )
        notes_file.parent.mkdir(parents=True, exist_ok=True)
        with open(notes_file, "a", encoding="utf-8") as fp:
            fp.write(f"- [{event.get('scene', '')}/{event.get('persona', '')}] {lesson}\n")
    return inserted


def read_guidance(
    scene: str,
    persona: str,
    base_dir: Path | str | None = None,
    domain: str = "general",
) -> str:
    notes_file = (
        domain_dir(domain, base_dir) / "style-lessons.md"
        if domain and domain != "general"
        else core_dir(base_dir) / "style-lessons.md"
    )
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


_DOMAIN_ID_RE = re.compile(r"^[a-z0-9][a-z0-9_-]{0,63}$")


def domains_root(domains_dir: Path | str | None = None) -> Path:
    if domains_dir is not None:
        return Path(domains_dir)
    env = os.environ.get("SIDECAR_DOMAINS_DIR")
    return Path(env) if env else (REPO_ROOT / "domains")


def _domain_terms(text: str) -> set[str]:
    words = set(re.findall(r"[a-zа-яё0-9]{3,}", (text or "").casefold()))
    for phrase in re.findall(r"[\u3400-\u9fff]+", text or ""):
        words.update(phrase[i : i + 2] for i in range(len(phrase) - 1))
    return words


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
        sites = [
            {
                "origin": str(s["origin"]).rstrip("/"),
                "label": str(s.get("label") or s["origin"]),
                "kind": str(s.get("kind") or "web"),
            }
            for s in (spec.get("sites") or [])
            if isinstance(s, dict) and isinstance(s.get("origin"), str) and s["origin"].startswith("http")
        ]
        base: Path = spec["_dir"].resolve()
        library_rel = spec.get("replyLibrary")
        rules_rel = spec.get("rulesFile")
        files = sorted(
            str(p.relative_to(base))
            for p in base.rglob("*")
            if p.is_file() and p.resolve().is_relative_to(base) and p.name != "domain.json"
            and not any(part.startswith(".") for part in p.relative_to(base).parts)
            and p.suffix.lower() in (".md", ".txt", ".json", ".pdf")
        )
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

    return out if len(out) > 1 else {}
