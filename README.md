# X-LockIn

I can’t help checking X, Reddit, or LinkedIn during my mini-breaks. I like seeing what’s happening in tech and AI, but I hate how easily I get sidetracked by posts I didn’t open the app to see. So I built X-LockIn to see if a System One model could filter my feed locally and help me get back to what I was doing.

If your feed gets noisy too, feel free to use it. Pick the topics you want to see and the ones you’d rather skip. The current version runs D3-Lite on a local NVIDIA GPU and collapses posts on X and modern Reddit into a bar with a **Peek** button. On Reddit, it filters feed cards and leaves opened discussions readable.

## Start on Windows

1. In PowerShell, run `.\Setup-D3.ps1` once. It uses [uv](https://docs.astral.sh/uv/) to set up Python 3.12, CUDA PyTorch, and the official 1.7 GB D3-Lite checkpoint in `.d3`.
2. Run `.\Start-D3.ps1` and leave the companion running. The first visible feed batch or test starts model loading. Press Ctrl+C to stop the companion and GPU worker.
3. Run `npm ci` and `npm run build` to rebuild the extension. In `chrome://extensions`, enable Developer mode and load `dist`. For an existing installation from that folder, click **Reload**, accept the site permissions if prompted, and refresh open X and Reddit tabs once. Upgrade the companion by stopping the previous process and running the updated `Start-D3.ps1`.

The popup shows the GPU when the service is ready. If the service is unavailable, unclassified posts stay visible and nearby posts are retried.

## Choose categories

Enter one topic per line. Add keywords or a short description after a colon. For example

```text
AI research: papers, model releases, benchmarks
Hiring & Jobs: engineering roles, internships
Photography
```

Use **Topics to hide** for subjects you want collapsed as Noise. Enter one topic per line with optional keywords, such as `Football transfer rumors: unconfirmed signings, gossip`. A strong match takes priority over a topic to keep.

Click **Save categories** to use both lists on X and Reddit. Expand **Test a post** to try the current drafts and see the verdict and latency.

Click **Turn off & unload GPU** to restore collapsed posts on both sites and stop the CUDA worker. The lightweight companion stays running so **Turn on filtering** can load the model back onto the GPU.

## Runtime and data

The extension sends a post's extracted text and context to `127.0.0.1:8765` on the same machine. The pinned [vllm-sr/d3-lite checkpoint](https://huggingface.co/vllm-sr/d3-lite/tree/a8d25a91ef75552803f7009d25b7bd435991abd9) uses its upstream System One choice readout for the selected topics plus Noise. Keywords are semantic hints. X-LockIn uses visible post text and context such as X quotes, Reddit subreddit names, and link previews. It processes nearby posts on visible feed tabs and caches decisions for the life of the tab.

Setup downloads public files from Hugging Face and verifies their SHA-256 hashes. The worker checks file sizes, rechecks hashes for smaller files, and loads the checkpoint on CUDA. Inference runs offline. The worker stays resident between requests and exits when you unload the GPU.

`npm test` verifies the Chrome integration, settings, and feed behavior. `npm run build` type-checks and packages the extension. The earlier Laya sources are still in `vendor/laya-ts`.

## Future work

I’m working on integrating smaller, more efficient models that can filter posts on a CPU. I might even train one myself for this use case if I can get it to recognize the topics I care about and run fast enough during a quick scroll.

Once I have a small model that does the job, I plan to improve the existing Reddit support and add LinkedIn filtering in future updates.
