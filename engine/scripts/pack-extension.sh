#!/usr/bin/env bash
set -euo pipefail
root="$(cd "$(dirname "$0")/../.." && pwd)"
version="$(tr -d '[:space:]' < "$root/VERSION")"
mkdir -p "$root/engine/dist"
python3 - "$root" "$version" <<'PY'
from pathlib import Path
import sys
import json
import re
import hashlib
import tempfile
from zipfile import ZIP_DEFLATED, ZipFile

root = Path(sys.argv[1])
source = root / "extension"
version = sys.argv[2]
match = re.fullmatch(r"(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-alpha\.(0|[1-9]\d*))?", version)
if not match:
    raise SystemExit(f"Invalid Sidecar version: {version}")
parts = [int(part) for part in match.groups()[:3]]
if match[4] is not None:
    parts.append(int(match[4]) + 1)
if not any(parts) or max(parts) > 65535:
    raise SystemExit(f"Invalid Chrome version components: {version}")
chrome_version = ".".join(map(str, parts))
manifest = json.loads((source / "manifest.json").read_text())
if manifest.get("version_name") != version or manifest.get("version") != chrome_version:
    raise SystemExit(f"Manifest version does not match VERSION ({version}, Chrome {chrome_version})")
target = root / "engine" / "dist" / f"sidecar-extension-v{sys.argv[2]}.zip"
persona_files = sorted(
    f"config/personas/{p.name}"
    for p in (source / "config" / "personas").glob("*.json")
    if p.is_file() and not p.name.startswith(".")
)
names = [
    "manifest.json", "content.js", "site-adapters.js", "background.js", "sidepanel.html", "sidepanel.css",
    "sidepanel.js", "options.html", "options.css", "options.js", "bridge.mjs", "setup.mjs", "analysis.mjs",
    "conversation.mjs", "draft-session.mjs", "feedback.mjs", "remote-rsi.mjs", "remote-url.mjs", "result-cache.mjs", "generation-stats.mjs",
    "page-images.mjs", "config/scenes.json", "config/chat-companions.json", "config/site-adapter-prompt.md", *persona_files,
    *(f"icons/sidecar-{size}.png" for size in (16, 32, 48, 128)),
]
files = [source / name for name in names]
markers = set()
private_hashes = set()
for site_file in (root / "local" / "sites").glob("*.json"):
    site = json.loads(site_file.read_text())
    if site.get("origin") and site.get("publicOrigin") is not True:
        markers.add(site["origin"])
        private_hashes.add(hashlib.sha256(site_file.read_bytes()).digest())
for manifest in (root / "local" / "domains").glob("*/domain.json"):
    domain = json.loads(manifest.read_text())
    markers.update(origin for origin in domain.get("defaultOrigins", []) if isinstance(origin, str) and origin)
    markers.update(site["origin"] for site in domain.get("sites", []) if site.get("origin") and site.get("publicOrigin") is not True)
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
        archive.write(root / "LICENSE", "LICENSE")
        for path in files:
            archive.write(path, path.relative_to(source))
    output.replace(target)
print(target)
PY
