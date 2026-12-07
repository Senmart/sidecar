#!/usr/bin/env bash
set -euo pipefail
root="$(cd "$(dirname "$0")/.." && pwd)"
version="$(tr -d '[:space:]' < "$root/VERSION")"
mkdir -p "$root/dist"
python3 - "$root" "$version" <<'PY'
from pathlib import Path
import sys
import json
import hashlib
import tempfile
from zipfile import ZIP_DEFLATED, ZipFile

root = Path(sys.argv[1])
source = root / "extension"
target = root / "dist" / f"sidecar-extension-v{sys.argv[2]}.zip"
names = [
    "manifest.json", "content.js", "desk.js", "background.js", "sidepanel.html", "sidepanel.css",
    "sidepanel.js", "setup.mjs", "analysis.mjs", "conversation.mjs", "feedback.mjs", "remote-url.mjs",
    "result-cache.mjs", "config/scenes.json", "config/personas.json",
    *(f"icons/sidecar-{size}.png" for size in (16, 32, 48, 128)),
]
files = [source / name for name in names]
markers = set()
private_hashes = set()
for manifest in (root / "domains").glob("*/domain.json"):
    domain = json.loads(manifest.read_text())
    markers.update(site["origin"] for site in domain.get("sites", []) if site.get("origin"))
    markers.update(scene["id"] for scene in domain.get("scenes", []) if scene.get("id"))
    for asset in manifest.parent.rglob("*"):
        if asset.is_file() and not asset.is_symlink():
            private_hashes.add(hashlib.sha256(asset.read_bytes()).digest())
for path in files:
    if path.is_symlink() or not path.resolve().is_relative_to(source.resolve()):
        raise SystemExit(f"Invalid package path: {path.name}")
    body = path.read_bytes()
    if hashlib.sha256(body).digest() in private_hashes or any(marker.encode() in body for marker in markers):
        raise SystemExit(f"Private domain material detected in {path.name}")
with tempfile.TemporaryDirectory(dir=target.parent) as tmp:
    output = Path(tmp) / target.name
    with ZipFile(output, "w", compression=ZIP_DEFLATED) as archive:
        for path in files:
            archive.write(path, path.relative_to(source))
    output.replace(target)
print(target)
PY
