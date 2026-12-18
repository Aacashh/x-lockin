"""Make an isolated unpacked Chrome candidate from a completed pilot and a regular L6 build."""
import hashlib
import json
from pathlib import Path
import shutil
import sys

root = Path(__file__).resolve().parents[2]
source = Path(sys.argv[1]).resolve()
dist = root / "dist"
candidate = source / (sys.argv[2] if len(sys.argv) == 3 else "preview")
config = json.loads((dist / "model/config.json").read_text())
if not config["id"].startswith("Xenova/all-MiniLM-L6-v2@"):
    raise SystemExit("Build the default L6 extension first.")
if not source.is_relative_to(root / ".model-cache") or candidate.resolve().parent != source or candidate.exists():
    raise SystemExit("Choose a pilot under .model-cache without an existing preview directory.")
pair = json.loads((source / "config.json").read_text())
def vocabulary(directory):
    return json.loads((directory / "tokenizer.json").read_text(encoding="utf-8"))["model"]["vocab"]
if vocabulary(source) != vocabulary(dist / "model"):
    raise SystemExit("Incompatible WordPiece vocabulary.")
graph = source / "model.onnx"
pair["sha256"] = hashlib.sha256(graph.read_bytes()).hexdigest()
config["id"] += "+" + pair["sha256"]
config["reranker"] = pair
shutil.copytree(dist, candidate)
shutil.copyfile(graph, candidate / "model/reranker.onnx")
(candidate / "model/config.json").write_text(json.dumps(config, indent=2))
with (candidate / "model/model-notices.txt").open("a") as notices:
    print("\nPilot reranker. Fine-tuned and quantized by X-LockIn under Apache 2.0.", file=notices)
    print(f"https://huggingface.co/{pair['repository']}/tree/{pair['revision']}", file=notices)
print(candidate)
