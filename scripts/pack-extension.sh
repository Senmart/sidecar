#!/usr/bin/env bash
set -euo pipefail
root="$(cd "$(dirname "$0")/.." && pwd)"
version="$(tr -d '[:space:]' < "$root/VERSION")"
mkdir -p "$root/dist"
python3 - "$root" "$version" <<'PY'
from pathlib import Path
import sys
import tempfile
from zipfile import ZIP_DEFLATED, ZipFile

root = Path(sys.argv[1])
source = root / "extension"
target = root / "dist" / f"sidecar-extension-v{sys.argv[2]}.zip"
files = sorted(path for pattern in ("*.html", "*.js", "*.mjs", "*.css", "manifest.json", "config/*.json", "icons/*.png")
               for path in source.glob(pattern) if path.is_file() and not path.is_symlink())
with tempfile.TemporaryDirectory(dir=target.parent) as tmp:
    output = Path(tmp) / target.name
    with ZipFile(output, "w", compression=ZIP_DEFLATED) as archive:
        for path in files:
            archive.write(path, path.relative_to(source))
    output.replace(target)
print(target)
PY
