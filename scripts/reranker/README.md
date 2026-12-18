# X-LockIn relevance pilot

On 18 December 2026 the Windows Colab CLI rejected H100, returned repeated HTTP 503 responses for A100, then allocated an NVIDIA L4. Training and a separate native verification ran there. Both sessions were stopped. No WSL commands, browsing history, feedback vectors or real user posts were used.

## What to try

Use Chrome's **Load unpacked** with the generated L6 candidate. Set **Balanced**, enter **tech and AI** on one line in **Topics to keep**, and leave the hide field blank. The pilot reads one interest and one post together and can reject posts that merely mention a keyword. It uses the existing language and minimum-text gates. Similar feedback examples can override the pilot's verdict. The normal embedding path handles other strengths, multiple lines, hints and hide rules. The optional candidate carries both graphs, shares the verified WordPiece vocabulary, and loads each graph on demand. It exceeds the normal 45 MB unpacked target.

The default build keeps the smaller single-graph package. It splits plain interest lists, adds semantic context for a few broad labels and uses a separate threshold for one unhinted keep label. Among thresholds from 0.10 to 0.30 in increments of 0.01, 0.17–0.19 tied at 19/24 raw decisions on the calibration set. Balanced uses 0.19. Relaxed and Strict are provisional. The default is a development baseline.

## Evidence

Each split in [pairs.py](pairs.py) uses distinct authored post texts. Each row supplies two relevant posts, a misleading near-match and one unrelated post sampled from another topic. Texts can recur under other queries within a split. The training, calibration and test splits contain 112, 24 and 48 pairs. Half the test pairs use “tech and AI”. The other six test interests are absent from training. These are small diagnostic checks. Multiple runs informed development, so reserve an independent human-reviewed set for release.

| Model or pipeline | Wanted kept /24 | Unrelated hidden /24 | Tech wanted /12 | Tech unrelated hidden /12 |
|---|---:|---:|---:|---:|
| Updated default in Chrome | 16 | 19 | 7 | 11 |
| Qwen3 reranker 0.6B | 17 | 15 | 5 | 9 |
| L2 before training | 4 | 21 | 0 | 11 |
| L2 tuned FP32 | 14 | 15 | 6 | 8 |
| L2 tuned INT8 | 12 | 15 | 6 | 8 |
| L6 before training | 5 | 22 | 0 | 11 |
| L6 tuned FP32 | 20 | 22 | 10 | 12 |
| L6 tuned INT8 | 20 | 22 | 10 | 12 |
| L6 pilot in Chrome | 20 | 22 | 10 | 12 |

The L6 Chrome pilot missed the KV cache and SQLite posts. It also missed two relevant posts outside tech. Its 83% wanted retention is below the [95% release target](../../RELEASE_VALIDATION.md). The regular Chrome smoke suite kept 4/4 and collapsed 8/8. A separate [topic regression](../topic-regression.json) kept all five tech posts and hid all five unrelated posts, but the hide-only profile caught just six of ten intended hides. Neither build has been validated on representative live feeds.

| Graph | Disk MB | Single-thread CPU p50 / p95 ms | INT8 verdict changes vs FP32 | Native peak MiB |
|---|---:|---:|---:|---:|
| L2 FP32 | 62.5 | 1.59 / 1.95 | | |
| L2 INT8 | 15.8 | 0.90 / 1.06 | 4/48 | 50.6 |
| L6 FP32 | 91.0 | 5.76 / 6.71 | | |
| L6 INT8 | 23.1 | 2.45 / 2.92 | 0/48 | 59.5 |

Timings are warm ONNX Runtime CPU calls on 184 short pretokenized pairs on the Colab host. Native peak measures Linux VmHWM in a fresh Rust/C++ process loading and scoring one pair. Chrome, tokenization, a GPU trainer and a persistent HTTP service are outside that measurement. The original Python peak RSS values inherited the parent trainer's high-water mark and are invalid. The benchmark now reads process-specific VmHWM. Native validation compared one score per model with Python within 0.0001 and passed both Rust tests. The [native example](../native/README.md) exposes a C ABI and Rust CLI for local inference. Chrome communicates with no server.

## Method and sources

- [Qwen3-Reranker-0.6B](https://huggingface.co/Qwen/Qwen3-Reranker-0.6B) reports 65.80 on MTEB-R. Use its instruction template and the difference between yes and no logits. The teacher sees a relevance question about the post's main subject. Only training logits enter the loss.
- [MiniLM cross-encoders](https://huggingface.co/cross-encoder/ms-marco-MiniLM-L6-v2) report MS MARCO Dev MRR@10 of 34.85 for L2 and 39.01 for L6. Retrieval benchmarks motivated the shortlist. They do not measure tweet filtering.
- Fine-tune each student for five epochs with AdamW, batch size 16, learning rate 0.00003 and seed 17. Targets mix 80% authored labels and 20% teacher probabilities at temperature 2. Select thresholds by calibration accuracy with ties favoring wanted posts. Freeze each tuned threshold before comparing ONNX precision. This pilot does not isolate the effect of distillation from supervised tuning.
- [PrismML](https://prismml.com/) describes specialized low-bit model families. Its results do not establish a lossless conversion for this classifier. This experiment uses [ONNX Runtime dynamic INT8](https://onnxruntime.ai/docs/performance/model-optimizations/quantization.html) on MatMul and Gather operators. The L2 changes show why checking individual verdicts matters. Further compression should first compare quantization-aware training against these scores.
- [ONNX Runtime C++ API](https://onnxruntime.ai/docs/get-started/with-cpp.html) runs the graph. Rust prepares the pair and calls C++ through a small C interface. Reuse the session handle for repeated calls in a long-lived application.

## Reproduce from Windows PowerShell

The first command allocates a billable GPU through the signed-in Windows CLI and releases it in a finally block. It prints the local results folder under .model-cache. Use its name in place of RUN. The model revisions are pinned in train.py. Colab's CUDA, driver and PyTorch versions can vary.

```powershell
python -u scripts/reranker/run_windows.py
npm run build
python scripts/reranker/preview.py .model-cache/RUN/l6
python scripts/reranker/browser_cases.py | Set-Content -Encoding utf8 .model-cache/pilot-test.json
$env:X_LOCKIN_DIST = '.model-cache/RUN/l6/preview'
node scripts/check-cpu-browser.mjs --fixtures=.model-cache/pilot-test.json --integration
Remove-Item Env:X_LOCKIN_DIST
```

The reranker threshold for the recorded L6 run was −1.6028727293. The graph SHA-256 was `c8311086e93c5ebd3da98d5d1fa4d94da0f0db1e220af9c4ecb71d3a724a1d1f`. The original native dependency installation timed out. Running `python scripts/reranker/validate_windows.py .model-cache/RUN` separately verifies the existing graphs on a fresh billable L4 with a checksum-verified Rust toolchain and writes native.json. The main launcher now uses the same validation code.
