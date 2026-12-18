"""Compile the C++/Rust example and compare with Python ORT on the same Colab CPU."""
import json
import hashlib
import os
from pathlib import Path
import shutil
import subprocess
from urllib.request import urlretrieve

import onnxruntime as ort

def run(*args):
    print("Running", args[0], flush=True)
    subprocess.run(args, check=True)

if not shutil.which("rustc"):
    # Keep the toolchain in the disposable working directory. No system updates.
    compiler = Path.cwd() / "rust"
    for component, checksum in {
        "rustc": "92a5c532b9e87912190128704e0d65825912e3b08a6ee9203c4068d6d1df62c4",
        "rust-std": "0aaeffba85359503f874315cd08e0ae8490275d14b41470d36d4fa57fd085916",
    }.items():
        name = component + "-1.85.1-x86_64-unknown-linux-gnu"
        archive = name + ".tar.xz"
        run("curl", "-fsSL", "--max-time", "60", "--retry", "1", "-o", archive,
            "https://static.rust-lang.org/dist/" + archive)
        if hashlib.sha256(Path(archive).read_bytes()).hexdigest() != checksum:
            raise RuntimeError("Unexpected Rust toolchain digest")
        run("tar", "xf", archive)
        run("sh", name + "/install.sh", "--prefix=" + str(compiler), "--disable-ldconfig")
    os.environ["PATH"] = str(compiler / "bin") + ":" + os.environ["PATH"]
for header in ("onnxruntime_c_api.h", "onnxruntime_cxx_api.h", "onnxruntime_cxx_inline.h",
               "onnxruntime_float16.h", "onnxruntime_ep_c_api.h"):
    urlretrieve(f"https://raw.githubusercontent.com/microsoft/onnxruntime/v{ort.__version__}/include/onnxruntime/core/session/{header}", header)
lib = Path(ort.__file__).parent / "capi" / ("libonnxruntime.so." + ort.__version__)
for link in ("libonnxruntime.so", "libonnxruntime.so.1"):
    if not Path(link).is_symlink():
        Path(link).symlink_to(lib)
os.environ["LD_LIBRARY_PATH"] = str(Path.cwd()) + ":" + os.environ.get("LD_LIBRARY_PATH", "")
run("g++", "-std=c++17", "-O2", "-fPIC", "-shared", "inference.cpp", "-I.", "-L.", "-lonnxruntime",
    "-o", "libxlockin_native.so")
run("rustc", "--edition=2021", "--test", "main.rs", "-L", "native=.", "-o", "unit-tests")
run("./unit-tests")
run("rustc", "--edition=2021", "main.rs", "-L", "native=.", "-o", "xlockin-native")
report = json.loads(Path("results/report.json").read_text())
results = {}
for key in ("l2", "l6"):
    folder = Path("results") / key
    ids = json.loads((folder / "example.json").read_text())["input_ids"]
    sep = ids.index(102)
    args = [",".join(map(str, part)) for part in (ids[1:sep], ids[sep+1:-1])]
    proc = subprocess.run(["./xlockin-native", folder / "model.onnx", *args], capture_output=True, text=True,
                          env={**os.environ, "X_LOCKIN_PROFILE": "1"})
    if proc.returncode:
        raise RuntimeError(proc.stderr)
    actual = float(proc.stdout)
    peak = next(line for line in proc.stderr.splitlines() if line.startswith("VmHWM:"))
    expected = report["scores"][key + "_int8"]["test_logits"][0]
    assert abs(actual - expected) < 1e-4, (actual, expected)
    results[key] = {"rust_cpp": actual, "python": expected,
                    "native_peak_mib": int(peak.split()[1]) / 1024}
print(results)
Path("results/native.json").write_text(json.dumps(results, indent=2))
