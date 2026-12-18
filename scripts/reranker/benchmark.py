"""Fresh Linux CPU process per graph. Includes ORT and Python in peak RSS."""
import json
import os
import sys
import time
from pathlib import Path

import numpy as np
import onnxruntime as ort

options = ort.SessionOptions()
options.intra_op_num_threads = options.inter_op_num_threads = 1
session = ort.InferenceSession(sys.argv[1], options, providers=["CPUExecutionProvider"])
rows = [{k: np.array([v], dtype=np.int64) for k, v in row.items()}
        for row in json.loads(Path("inputs.json").read_text())]
session.run(None, rows[0])
timings, scores = [], []
for row in rows:
    start = time.perf_counter()
    scores.append(session.run(None, row)[0].item())
    timings.append((time.perf_counter() - start) * 1000)
# getrusage can retain the GPU trainer's high-water mark across fork/exec.
peak = next(line for line in Path("/proc/self/status").read_text().splitlines() if line.startswith("VmHWM:"))
print(json.dumps({"bytes": os.stat(sys.argv[1]).st_size, "peak_rss_mib": int(peak.split()[1]) / 1024,
                  "p50_ms": np.median(timings), "p95_ms": np.percentile(timings, 95), "logits": scores}))
