"""Verify the returned pilot on a fresh Windows CLI L4 assignment without retraining."""
from run_windows import dest, here, run, session
import os
import sys
import zipfile
from pathlib import Path

if sys.platform != "win32":
    raise SystemExit("Use the Windows Colab CLI.")
os.environ["PYTHONUTF8"] = "1"
source = Path(sys.argv[1]).resolve()
if not source.is_relative_to(here.parents[1] / ".model-cache"):
    raise SystemExit("Expected a local pilot directory.")
allowed = {"report.json", "l2/model.onnx", "l6/model.onnx", "l2/example.json", "l6/example.json"}
dest.mkdir(parents=True)
with zipfile.ZipFile(dest / "check.zip", "w", compression=zipfile.ZIP_DEFLATED) as archive:
    for name in allowed:
        archive.write(source / name, name)
    for path in (here / "native_test.py", here.parent / "native/inference.cpp", here.parent / "native/main.rs"):
        archive.write(path, path.name)
job = dest / "validate.py"
job.write_text("""
import subprocess, sys, zipfile
with zipfile.ZipFile('/content/check.zip') as archive:
    archive.extractall('/content/results')
    for name in ['main.rs', 'inference.cpp', 'native_test.py']:
        archive.extract(name, '/content')
subprocess.run([sys.executable, '-m', 'pip', 'install', '-q', 'onnxruntime==1.24.2'], check=True, timeout=120)
p = subprocess.run([sys.executable, '-u', 'native_test.py'], stdout=subprocess.PIPE,
                   stderr=subprocess.STDOUT, timeout=280, text=True)
print(p.stdout[-4000:])
p.check_returncode()
""", encoding="utf8")
print("Testing", session, flush=True)
run("new", "-s", session, "--gpu", "L4")
try:
    run("upload", "-s", session, str(dest / "check.zip"), "/content/check.zip")
    run("exec", "-s", session, "-f", str(job), "--timeout", "450")
    run("download", "-s", session, "/content/results/native.json", str(source / "native.json"))
finally:
    run("stop", "-s", session)
