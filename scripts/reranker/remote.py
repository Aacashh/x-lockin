"""The Windows launcher prepends a fixed dictionary of experiment sources."""
import shutil
import subprocess
import sys
from pathlib import Path

for name, source in files.items():
    Path(name).write_text(source, encoding="utf-8")
subprocess.run(["nvidia-smi", "--query-gpu=name,memory.total", "--format=csv"], check=True)
subprocess.run([sys.executable, "-m", "pip", "install", "-q", "transformers==4.57.6",
                "onnx==1.20.1", "onnxruntime==1.24.2"], check=True, timeout=300)
subprocess.run([sys.executable, "-u", "train.py"], check=True, timeout=900)
try:
    subprocess.run([sys.executable, "-u", "native_test.py"], check=True, timeout=180)
except (subprocess.CalledProcessError, subprocess.TimeoutExpired) as error:
    print("Native validation failed", error)
shutil.make_archive("/content/pilot", "zip", "results")
print("Saved pilot.zip")
