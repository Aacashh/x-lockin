# X-LockIn 2.0 release validation

All-MiniLM L6 is the default for local evaluation. Its 23 MB INT8 graph ships with the tokenizer and ONNX Runtime Web. The smoke thresholds in [cpu-models.json](scripts/cpu-models.json) are provisional. Chrome executes the model in a worker with one WASM inference thread.

## Browser smoke results

Chrome 159 on a Ryzen 9 4900H with 16 logical CPUs and about 15 GiB available RAM. Chrome had GPU acceleration disabled. The fixture contains 23 authored examples, including 12 held-out cases with four wanted posts and eight distractions. Feed timing uses a local X fixture and measures post insertion through the DOM decision. The cold number includes fixture navigation on a restarted inference host. The browser suite also exercises setup, feedback, Undo, per-site pause, Reddit discussion protection, and global pause.

| Model | Wanted kept | Distractions collapsed | Cold first feed decision | Warm feed p95 |
|---|---:|---:|---:|---:|
| Potion Base 2M | 3 of 4 | 7 of 8 | 337 ms | 35 ms |
| MiniLM L3 INT8 | 4 of 4 | 7 of 8 | 428 ms | 34 ms |
| MiniLM L6 INT8 | 4 of 4 | 8 of 8 | 329 ms | 50 ms |

These measurements predate the addition of literal topic matches and grouped hints. MiniLM L3 had a smaller package and lower warm latency in this run. L6 was selected after a follow-up comparison with longer topic lists. The production comparison remains open until representative test results are available.

## Public release gates

1. Assemble at least 1,000 human-reviewed English post–preference cases from both sites using material cleared for testing. Include want, unrelated, substantive hide, incidental mentions, mixed subjects, short posts, long threads, link-only posts, and quotes. Group by author, time, and topic family to keep related examples out of different splits. Put multilingual safety checks in a separate slice.
2. Use a calibration split to set separate keep and hide thresholds. Track false hides on wanted and incidental-match examples and recall of substantive hide topics. Freeze the thresholds before the held-out run. The held-out Balanced results must preserve at least 95% of wanted posts and collapse at least 70% of distractions.
3. Run the visible-feed benchmark on a four-core, 8 GB reference laptop. Use cold and warm runs, scroll bursts, mixed post lengths, and multiple tabs. Record cold first visible decision, warm queue-to-render p95, memory and recovery after idle. The cold target is at most 2 seconds and warm p95 at most 250 ms. Choose the fastest candidate that meets both performance and quality targets.
4. Review the privacy policy at a publicly reachable URL, verify the release ZIP and screenshot, and use the [store listing draft](CHROMEWEBSTORE.md) to prepare submission. Hold the public release if the quality or speed targets are unmet.

The browser harness accepts a JSON file with `--fixtures=path/to/fixtures.json`. Each group has `split` (`calibration` or `test`), `site` (`x` or `reddit`), `rules` (arrays named `topics` and `noiseTopics`, each containing `label` and `hints`), and `cases` (arrays of `[post text, expected label]`). Use `wanted`, `distraction`, and `hidden` as labels. The report includes each model's scores, verdicts, explicit hide recall, and preview timing. Protect external fixture reports according to their data source.

## Reranker pilot

The separate [pilot report](scripts/reranker/README.md) covers post-training, CPU compression, and an experimental build. Its small authored test set does not meet the public release gates above.

## From-scratch feasibility

A shared subword embedding encoder with about 16,000 entries and 96 dimensions is roughly 1.6 million parameters including a small pooling or convolutional head. A future experiment could train on post and topic pairs with main subject, substantive secondary subject, and incidental or unrelated labels. Generalization depends on diverse topic families, hard negatives, and independently labeled examples. Keep topic-family evaluation separate from training, and retain D3-Lite as a comparison. [StarSpace](https://arxiv.org/abs/1709.03856) · [Colab resource limits](https://research.google.com/colaboratory/faq.html)
