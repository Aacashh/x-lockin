# X-LockIn

X-LockIn helps you stay on topic when browsing X and modern Reddit. Choose topics to keep, topics to hide, or both. The extension collapses distractions to a short bar with **Peek**.

## Try the browser build

Use desktop Chrome 116 or later. The Web Store release is pending validation. For a local evaluation, use Node.js 22 or later and run:

```sh
npm ci
npm run models
npm run build
```

Open `chrome://extensions`, turn on **Developer mode**, select **Load unpacked**, and choose `dist`. Open the setup tab or use **Finish setup** in the toolbar popup. Pick topics, try a sample, and select **Start filtering**.

The built extension includes the model and runs on the browser's CPU. Once installed it can process available feed content offline. Accessing X and Reddit themselves requires their normal connections.

### Preferences and feedback

Try **tech and AI** on one line in **Topics to keep** and leave **Topics to hide** blank. You can also put each topic on a separate line. Add hints after a colon to narrow a broad label.

```text
AI research: model releases, papers, benchmarks
Photography: lenses, exposure, lighting
```

**Relaxed** collapses fewer posts, **Balanced** is the default, and **Strict** requires a closer match to keep topics. A complete hide label such as “Movies” matches whole words including simple singular forms such as “movie”, even in brief posts or incidental mentions. Other short or uncertain-language posts stay visible. The filter accepts sentences of four or more words when Chrome reports 100% English even with low reliability. Model failures leave unclassified posts visible.

The local All-MiniLM L6 model compares each post with the full topic, individual interests and groups of hints. With no hints it adds context for a few broad terms like tech and AI. Strong hide matches take priority. A direct keep label or comma-separated hint can rescue an otherwise off-topic post. A hide-only profile shows posts that don't match its hide topics. Feedback vectors from a different model are ignored and replaced when you next give feedback or reset personalization.

In **Preferences**, check **Leave opened X posts and replies unfiltered** and save to read a thread without filtering. This applies across X tabs. The default keeps filtering enabled on thread pages. Returning to the timeline restores previous decisions. Up to 1,000 model decisions are shared across tabs for the browser session, including after the extension service worker sleeps. Edited text, model changes, different topics, strength or feedback trigger fresh decisions.

Use **More like this** or **Less like this** on a post to correct the current decision and influence similar close calls. **Undo** reverses the current feedback. **Reset personalization** clears saved feedback from both sites. Peek is temporary. The toolbar popup has a global pause and a switch for each site.

An update installed under the same Chrome extension ID retains preferences. To move this build's preferences between installation IDs, use **Export preferences**, then **Import preferences** and **Save preferences** in the new installation. Users coming from the Windows GPU companion can close its PowerShell window with Ctrl+C. Chrome no longer needs it.

## Developer verification

- `npm test` checks the filter, message boundaries, preferences, and feed integration.
- `npm run build` checks TypeScript and packages one model, with its pinned revision, notices, and ONNX Runtime Web.
- `npm run models -- l6 l3 potion` fetches and verifies all comparison candidates. Build a candidate by setting `X_LOCKIN_MODEL` to its name.
- `node scripts/check-cpu-browser.mjs --integration --screenshot` runs CPU inference on a fresh Chrome profile, exercises X and Reddit fixtures, and writes measurements and a screenshot under `.model-cache/browser/`. Set `CHROME_BIN` if Chrome is outside the default location.
- `python scripts/package-extension.py` makes a reproducible evaluation ZIP from `dist` in `.model-cache/release/`. See [release validation](RELEASE_VALIDATION.md) for the production gates.
- The [reranker pilot](scripts/reranker/README.md) covers Windows Colab training, a separate Chrome build and native Rust/C++ validation.

D3-Lite and the old Laya integration remain available for developer comparisons. The store build uses the browser CPU integration.

[Privacy policy](PRIVACY.md) · [Report an issue](https://github.com/Aacashh/x-lockin/issues)
