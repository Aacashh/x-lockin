"""Use the native Windows Colab CLI. Allocate one session and release it after retrieval."""
import hashlib
import json
import os
from pathlib import Path
import subprocess
import sys
import time
import uuid
import zipfile

here = Path(__file__).resolve().parent
session = "xlockin-" + uuid.uuid4().hex[:8]
dest = here.parents[1] / ".model-cache" / session
cli = ["colab", "--auth=oauth2"]


def run(*args, **kw):
    return subprocess.run(cli + list(args), check=True, **kw)


def bundle():
    paths = [here / p for p in ("benchmark.py", "train.py", "pairs.py", "native_test.py")]
    paths.extend(here.parent / "native" / p for p in ("inference.cpp", "main.rs"))
    files = {p.name: p.read_text(encoding="utf-8") for p in paths}
    code = "files = " + repr(files) + "\n" + (here / "remote.py").read_text(encoding="utf-8")
    (dest / "job.py").write_text(code, encoding="utf-8")
    print("Session", session, "output", dest, "source sha256", hashlib.sha256(code.encode()).hexdigest(), flush=True)


if __name__ == "__main__":
    if sys.platform != "win32":
        raise SystemExit("Use Windows Python and the Windows Colab CLI.")
    os.environ["PYTHONUTF8"] = "1"
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")
    dest.mkdir(parents=True)
    bundle()
    order = ("H100", "A100", "L4")
    start = order.index(sys.argv[1]) if len(sys.argv) == 2 else 0
    for gpu in order[start:]:
        print("Requesting", gpu, flush=True)
        attempt = subprocess.run(cli + ["new", "-s", session, "--gpu", gpu], capture_output=True, text=True, encoding="utf8")
        message = attempt.stdout + attempt.stderr
        print(message[:1000], flush=True)
        if attempt.returncode == 0:
            break
        if not any(term in message.lower() for term in ("400", "503", "quota", "unavailable", "capacity", "resource_exhausted", "not available")):
            raise SystemExit("Allocation failed. Check colab sessions before retrying.")
    else:
        raise SystemExit("No requested accelerator available.")
    try:
        run("exec", "-s", session, "-f", str(dest / "job.py"), "--timeout", "1200")
        for i in range(3):
            try:
                run("download", "-s", session, "/content/pilot.zip", str(dest / "pilot.zip"))
                with zipfile.ZipFile(dest / "pilot.zip") as bundle_file:
                    bundle_file.extractall(dest)
                break
            except (subprocess.CalledProcessError, zipfile.BadZipFile):
                if i == 2:
                    raise
                time.sleep(3)
        report = json.loads((dest / "report.json").read_text())
        print("Results", dest, report["gpu"], list(report["scores"]), flush=True)
    finally:
        run("stop", "-s", session)
