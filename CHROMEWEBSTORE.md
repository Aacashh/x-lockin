# Chrome Web Store listing — X-LockIn

Last updated November 20, 2026. Version 1.4.0. Unpublished draft.

## Store listing

**Name**  
X-LockIn — Local GPU Feed Filter

**Short description**  
Choose what you want to see on X and Reddit. Unrelated posts collapse and stay a click away.

**Detailed description**  
Enter the topics you want to see or hide on X and Reddit and add optional keywords. Topics to hide take priority. Collapsed posts can be revealed with Peek. The extension requires the X-LockIn companion running on a Windows PC with an NVIDIA GPU. The popup shows whether the companion is ready, lets you try sample posts, and has a control to turn filtering off and release GPU memory.

**Category**  
Productivity

## Permissions

| Permission | Purpose |
|---|---|
| `storage` | Save categories and filtering preferences on this PC and track which X tabs are visible. |
| `https://x.com/*` | Read nearby posts and collapse unrelated content. |
| `https://twitter.com/*` | Provide the same filtering on the Twitter hostname. |
| `https://www.reddit.com/*`, `https://reddit.com/*` | Read nearby Reddit feed cards and collapse posts outside the selected categories. |
| `http://127.0.0.1/*` | Send text to the user's GPU companion on the same PC. The extension connects to port 8765. |

## Data use

The companion receives post text, quote, community or link context, and the user's categories over the loopback interface. It keeps inference local. Category preferences are stored locally in Chrome. Decisions are cached in the active tab. Setup downloads the public model from Hugging Face. Model setup requests contain no post content or preferences.

## Publishing assets

The current extension includes toolbar PNGs at 16, 48, and 128 pixels. A current popup screenshot, companion distribution instructions, support contact, and hosted privacy policy are pending.

## Version history

| Version | Date | Change |
|---|---|---|
| 1.4.0 | 2026-11-20 | Added topics that take priority and collapse matching posts as Noise. |
| 1.3.0 | 2026-11-20 | Reddit feed filtering and a popup control that frees GPU memory. |
| 1.2.0 | 2026-11-20 | Category and keyword editor, local D3-Lite CUDA companion, and a post test with latency. |
| 1.1.0 | 2026-11-17 | Laya neural inference, local model cache, bounded batches, and model shutdown. |
| 1.0.0 local revision | 2026-11-17 | Immediate power control, idle cleanup, and focus preset. |
