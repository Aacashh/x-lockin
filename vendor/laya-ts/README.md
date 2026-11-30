# Vendored Laya TypeScript runtime

Upstream: https://github.com/NandhaKishorM/laya
Revision: b1d656952f0f9581ea691a70cb6f38abf3eb13a9
License: Apache-2.0 (LICENSE)

`upstream/` contains pristine TypeScript source. `PROVENANCE.json` records each file's SHA-256. `runtime/` is transpiled by `node scripts/vendor-laya.mjs`. The generated generic provider loaders and tokenizer file loader deliberately throw: the extension supplies a custom provider for verified, cache-first artifacts, local ORT/WASM assets, external weights, tensor disposal, WebGPU/CPU fallback and cancellation. Core tokenization, sequence construction and typed output decoding remain upstream code. The small declarations describe only the integration surface used here.

`model-README.md`, `model-rl_agent_config.json`, `model-tokenizer.json` and `model-files.json` document the pinned community q4 export and supply deterministic test fixtures. These fixture files are not imported into the shipped extension; production downloads and verifies the pinned data on demand.
