"""Package the local dist directory reproducibly for Chrome evaluation."""
import json
from pathlib import Path
from zipfile import ZIP_DEFLATED, ZipFile, ZipInfo

root = Path(__file__).resolve().parents[1]
dist = root / "dist"
manifest = json.loads((dist / "manifest.json").read_text(encoding="utf-8"))
entries = sorted(path for path in dist.rglob("*") if path.is_file())
if not (dist / "model" / "model.onnx").is_file():
    raise SystemExit("Build the extension with its model before packaging.")
if sum(path.stat().st_size for path in entries) > 45_000_000:
    raise SystemExit("The unpacked extension exceeds the 45 MB target.")

output = root / ".model-cache" / "release"
output.mkdir(parents=True, exist_ok=True)
target = output / f"x-lockin-{manifest['version']}-evaluation.zip"
with ZipFile(target, "w") as archive:
    for path in entries:
        info = ZipInfo(path.relative_to(dist).as_posix(), (2020, 1, 1, 0, 0, 0))
        info.external_attr = 0o644 << 16
        archive.writestr(info, path.read_bytes(), compress_type=ZIP_DEFLATED, compresslevel=9)
with ZipFile(target) as archive:
    corrupted = archive.testzip()
    if corrupted:
        raise SystemExit(f"Failed to verify {corrupted}.")
print(target)
