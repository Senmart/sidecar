"""Resolve explicit local path fields only. No text interpolation or shell expansion."""
from __future__ import annotations

import argparse
import json
from pathlib import Path
import re
import sys


def local_root():
    here = Path(__file__).resolve().parent
    # Stop at this distribution even when its table is missing.
    if here.name == "paths" and here.parent.name == ".agents":
        return here.parent.parent
    if here.name == ".agents":
        return here.parent
    for parent in here.parents:
        if (parent / "AGENTS.md").is_file() or (parent / ".git").exists():
            return parent
    raise ValueError("找不到本项目的路径表")


def _unique(pairs):
    result = {}
    for key, value in pairs:
        if key in result:
            raise ValueError(f"重复名称 {key}")
        result[key] = value
    return result


def resolver(root):
    root = Path(root).resolve(strict=True)
    agents = root / ".agents"
    # Workspaces group paths together. Standalone projects keep a flat table.
    folder = agents / "paths"
    source = (folder if folder.is_dir() else agents) / "paths.json"
    table = json.loads(source.read_text(encoding="utf8"), object_pairs_hook=_unique)
    if not isinstance(table, dict) or any(
        not re.fullmatch("[a-z][a-z0-9_]*", k) or k in {"root", "http", "https", "file", "ftp"}
        or not isinstance(v, str) for k, v in table.items()
    ):
        raise ValueError("路径表必须使用唯一的小写名称和路径字符串")
    bases = {"root": root}

    def resolve(ref, chain=()):
        name, sep, tail = ref.partition(":/")
        if not sep or name not in table and name != "root":
            raise ValueError(f"未知路径名称或格式错误 {name}")
        if name in chain:
            raise ValueError(f"循环引用 {name}")
        if name not in bases:
            bases[name] = resolve(table[name], chain + (name,))
        base = bases[name]
        if (tail.startswith("/") or "\\" in tail or ":" in tail or
                any(ord(c) < 32 for c in tail) or ".." in tail.split("/")):
            raise ValueError("无效的相对路径")
        target = (base / tail).resolve()
        if not target.is_relative_to(base):
            raise ValueError("路径超出指定目录")
        return target

    for key in table:
        resolve(key + ":/")
    return resolve


def configured_path(value, root):
    """Keep ordinary native paths unchanged, including absolute paths."""
    if re.match(r"^[a-zA-Z][a-zA-Z0-9_+.-]*:/", value):
        return resolver(root)(value)
    return Path(value)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("path")
    parser.add_argument("--read", action="store_true", help="只输出 UTF-8 正文")
    args = parser.parse_args()
    try:
        path = resolver(local_root())(args.path)
        if args.read:
            sys.stdout.write(path.read_text(encoding="utf8"))
        else:
            print(path)
    except (ValueError, OSError, RuntimeError) as error:
        parser.error(str(error))


if __name__ == "__main__":
    main()
