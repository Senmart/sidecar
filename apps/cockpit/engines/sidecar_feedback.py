"""Append-only Sidecar action history and live, scoped writing feedback."""
from contextlib import contextmanager
from datetime import datetime, timedelta, timezone
import fcntl
import hashlib
import json
import os
from pathlib import Path
from uuid import UUID

ROOT = Path(__file__).resolve().parents[3] / "data" / "sidecar"
START = "<!-- sidecar-note "
END = "<!-- /sidecar-note "
TITLES = {
    "revision_requested": "提出修订", "revision_completed": "修订成稿",
    "revision_failed": "修订未完成", "copied": "复制采用", "sent_observed": "会话已见发出",
}
LOCAL_TIME = timezone(timedelta(hours=8))


def _root():
    return Path(os.environ.get("SIDECAR_FEEDBACK_DIR") or ROOT)


@contextmanager
def _files():
    root = _root()
    root.mkdir(parents=True, exist_ok=True)

    def private_open(path, flags):
        return os.open(path, flags, 0o600)

    with open(root / "话术过程记录.jsonl", "a+", encoding="utf-8", opener=private_open) as journal:
        fcntl.flock(journal, fcntl.LOCK_EX)
        with open(root / "话术优化.md", "a+", encoding="utf-8", opener=private_open) as notes:
            yield journal, notes


def _append(fp, content):
    fp.seek(0, os.SEEK_END)
    fp.write(content)
    fp.flush()
    os.fsync(fp.fileno())


def _scope(scene, persona, thread):
    return {"scene": scene, "persona": persona,
            "thread": hashlib.sha256(thread.encode()).hexdigest() if thread else ""}


def _quote(text):
    return "\n".join("> " + line for line in text.splitlines())


def _block(event, body, local):
    scope = _scope(event["scene"], event["persona"], event["thread"] if local else "")
    uid = event["id"] + ("-thread" if local else "-style")
    scope["id"] = uid
    title = TITLES[event["kind"]]
    if event.get("revised") and event["kind"] in ("copied", "sent_observed"):
        title = "修订后" + title
    stamp = datetime.fromisoformat(event["at"]).astimezone(LOCAL_TIME).strftime("%Y-%m-%d %H:%M")
    return (START + json.dumps(scope, ensure_ascii=True) + " -->\n"
            + f"### {stamp} · {title}\n\n" + _quote(body) + "\n"
            + END + uid + " -->\n\n")


def _notes(event):
    kind = event["kind"]
    if kind == "revision_failed":
        return []
    if kind == "revision_requested":
        return [_block(event, "操作者提出的修改要求：" + event["instruction"], True)]
    if kind == "revision_completed":
        detail = "候选修订稿：" + event["draft"]["finalZh"]
    else:
        detail = "本次使用的中文：" + event["part"]["zh"] + "\n目标语：" + event["part"]["target"]
    if event.get("instruction"):
        detail = "修改要求：" + event["instruction"] + "\n" + detail
    blocks = [_block(event, detail, True)]
    lesson = event["draft"].get("styleLesson", "").strip()
    if lesson:
        blocks.append(_block(event, "可参考的表达方式：" + lesson, False))
    return blocks


def record(event):
    if not isinstance(event, dict) or event.get("kind") not in TITLES:
        raise ValueError("未知的话术记录类型。")
    uid = str(UUID(event.get("id") or ""))
    if uid != event["id"]:
        raise ValueError("记录编号无效。")
    for key in ("scene","persona","thread","traceId","versionId","at"):
        if not isinstance(event.get(key),str) or not event[key] or len(event[key]) > 8192:
            raise ValueError("话术记录缺少有效标识。")
    when = datetime.fromisoformat(event["at"])
    if when.tzinfo is None:
        raise ValueError("话术记录缺少时间偏移。")
    draft = event.get("draft")
    if not isinstance(draft, dict) or not all(isinstance(draft.get(k), str) for k in ("finalZh", "targetText")):
        raise ValueError("话术记录缺少双语原稿。")
    if not isinstance(event.get("instruction",""), str) or not isinstance(draft.get("styleLesson",""), str):
        raise ValueError("修订要求或表达心得格式错误。")
    if event["kind"] in ("copied","sent_observed"):
        part = event.get("part")
        if not isinstance(part, dict) or not all(isinstance(part.get(k),str) and part[k].strip() for k in ("zh","target")):
            raise ValueError("采用记录缺少实际使用的分段。")
    # Produce the note before writing either file, including on a retry.
    blocks = _notes(event)
    line = json.dumps(event, ensure_ascii=False, separators=(",",":"))
    with _files() as (journal, notes):
        journal.seek(0)
        for raw in journal:
            existing = json.loads(raw)
            if existing["id"] == uid:
                if existing != event:
                    raise ValueError("同一编号的话术记录不一致。")
                break
        else:
            _append(journal, line + "\n")
        notes.seek(0)
        previous = set(notes.read().splitlines())
        for block in blocks:
            marker = block.rstrip().splitlines()[-1]
            if marker not in previous:
                _append(notes, "\n" + block)
    return {"ok":True}


def guidance(scene, persona, thread=""):
    if not all(isinstance(s,str) for s in (scene,persona,thread)):
        raise ValueError("话术优化资料范围无效。")
    scope = _scope(scene,persona,thread)
    # Read the human-maintained file on every generation. Unscoped manual notes are shared.
    with _files() as (_, notes):
        notes.seek(0)
        lines = notes.readlines()
    selected, block, meta = [], [], None
    for line in lines:
        if line.startswith(START):
            meta = json.loads(line[len(START):].removesuffix("\n").removesuffix(" -->"))
            block = []
        elif meta is not None:
            if line.strip() == END + meta["id"] + " -->":
                if (meta["scene"] == scene and meta["persona"] == persona
                        and (not meta["thread"] or meta["thread"] == scope["thread"])):
                    selected.extend(block)
                meta = None
            else:
                block.append(line)
        else:
            selected.append(line)
    return "".join(selected).strip()


if __name__ == "__main__":
    # Local Node runners use the same reader and scoping rules as the cockpit.
    import sys

    request = json.load(sys.stdin)
    sys.stdout.write(guidance(request["scene"], request["persona"], request.get("thread", "")))
