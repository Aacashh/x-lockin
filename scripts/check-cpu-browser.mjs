import { spawn } from 'node:child_process';
import { mkdir, mkdtemp, readFile, readdir, writeFile } from 'node:fs/promises';
import { availableParallelism, cpus, totalmem } from 'node:os';
import { resolve } from 'node:path';
import assert from 'node:assert/strict';
import smokeCases from './cpu-smoke-cases.json' with { type: 'json' };

const dist = resolve(process.env.X_LOCKIN_DIST || 'dist');
const config = JSON.parse(await readFile(resolve(dist, 'model/config.json'), 'utf8'));
const fixtureOption = process.argv.find((arg) => arg.startsWith('--fixtures='));
const fixtures = fixtureOption ? JSON.parse(await readFile(fixtureOption.slice('--fixtures='.length), 'utf8')) : smokeCases;
const output = resolve('.model-cache/browser');
await mkdir(output, { recursive: true });
const profile = await mkdtemp(resolve(output, 'profile-'));
const chrome = process.env.CHROME_BIN || (process.platform === 'win32' ? 'C:/Program Files/Google/Chrome/Application/chrome.exe' : 'google-chrome');
const browser = spawn(chrome, [
  '--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check',
  '--disable-background-networking', '--host-resolver-rules=MAP * ~NOTFOUND',
  '--remote-debugging-pipe', '--enable-unsafe-extension-debugging', '--user-data-dir=' + profile,
], { windowsHide: true, stdio: ['ignore', 'ignore', 'pipe', 'pipe', 'pipe'] });
let errors = '';
browser.stderr.on('data', (chunk) => { errors = (errors + chunk).slice(-12000); });
const pending = new Map();
const logs = [];
const listeners = new Map();
let sequence = 0;
let buffer = '';
browser.stdio[4].setEncoding('utf8').on('data', (text) => {
  buffer += text;
  for (let end; (end = buffer.indexOf('\0')) >= 0;) {
    const event = JSON.parse(buffer.slice(0, end));
    buffer = buffer.slice(end + 1);
    if (event.method === 'Runtime.exceptionThrown' || event.method === 'Log.entryAdded') logs.push(event.params);
    if (event.method) listeners.get(event.sessionId)?.(event);
    const job = pending.get(event.id);
    if (!job) continue;
    pending.delete(event.id);
    if (event.error) job.reject(new Error(JSON.stringify(event.error)));
    else job.resolve(event.result);
  }
});
function call(method, params = {}, sessionId) {
  return new Promise((resolve, reject) => {
    const id = ++sequence;
    pending.set(id, { resolve, reject });
    browser.stdio[3].write(JSON.stringify({ id, method, params, sessionId }) + '\0');
  });
}
function fail(error) {
  for (const job of pending.values()) job.reject(error);
  pending.clear();
}
browser.on('error', fail);
browser.on('exit', (code) => fail(new Error('Chrome exited (' + code + ')\n' + errors)));
const timer = setTimeout(() => {
  fail(new Error('Chrome verification timed out. ' + errors));
  browser.kill();
}, fixtureOption ? 10 * 60_000 : 55_000);
const literal = JSON.stringify;
async function open(url) {
  const { targetId } = await call('Target.createTarget', { url });
  const { sessionId } = await call('Target.attachToTarget', { targetId, flatten: true });
  const send = (method, params) => call(method, params, sessionId);
  await send('Runtime.enable');
  await send('Log.enable');
  const evaluate = async (expression) => {
    const { result, exceptionDetails } = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
    if (exceptionDetails) throw new Error(result.description ?? JSON.stringify(exceptionDetails));
    return result.value;
  };
  return { send, evaluate, targetId, sessionId };
}
async function waitFor(page, expression) {
  for (let attempt = 0; attempt < 150; attempt++) {
    if (await page.evaluate(expression)) return;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw new Error('Timed out waiting for ' + expression);
}
const pct = (items, p) => [...items].sort((a, b) => a - b)[Math.ceil(items.length * p) - 1];

try {
  const browserVersion = await call('Browser.getVersion');
  const { id } = await call('Extensions.loadUnpacked', { path: dist });
  const base = 'chrome-extension://' + id + '/';
  const preferences = await open(base + 'src/options/preferences.html');
  await waitFor(preferences, 'document.querySelector("#save")?.textContent === "Start filtering"');
  const send = (message) => preferences.evaluate('chrome.runtime.sendMessage(' + literal(message) + ')');
  const before = await send({ type: 'X_LOCKIN_GET_STATE' });
  assert.equal(before.settings.enabled, false);
  const cold = await preferences.evaluate(`(async () => {
    const start = performance.now();
    const result = await chrome.runtime.sendMessage({ type: 'X_LOCKIN_CLASSIFY', states: [
      'Researchers released an open-source language model with benchmark results across five datasets.'
    ], rules: { topics: [{ label: 'AI research', hints: 'language models, benchmarks, papers' }], noiseTopics: [] } });
    return { result, ms: performance.now() - start };
  })()`);
  assert.equal(cold.result.ok, true, JSON.stringify(cold));
  assert.equal(cold.result.decisions[0].canGiveFeedback, true, JSON.stringify(cold));
  const unknown = await send({ type: 'X_LOCKIN_CLASSIFY', states: ['Hola, la exposición de fotografía presenta los trabajos de varios artistas contemporáneos.'],
    rules: { topics: [{ label: 'AI research', hints: '' }], noiseTopics: [] } });
  assert.equal(unknown.decisions[0].reason, 'unsupported_language');

  const rawLatency = [];
  const scores = [];
  const worker = (await readdir(resolve(dist, 'assets'))).find((file) => file.startsWith('cpu-worker-') && file.endsWith('.js'));
  for (const group of fixtures) {
    let split, site, rows, rules;
    if (Array.isArray(group)) {
      const [subset, source, keep, keepHints, hide, hideHints, cases] = group;
      split = subset;
      site = source;
      rows = cases;
      rules = { topics: [{ label: keep, hints: keepHints }], noiseTopics: [{ label: hide, hints: hideHints }] };
    } else {
      ({ split, site, rules, cases: rows } = group);
    }
    const warm = await preferences.evaluate(`(async () => {
      const results = [];
      for (const text of ${literal(rows.map(([post]) => post))}) {
        const language = await chrome.i18n.detectLanguage(text);
        const started = performance.now();
        const response = await chrome.runtime.sendMessage({
          type: 'X_LOCKIN_CLASSIFY', states: [text], rules: ${literal(rules)}
        });
        results.push({ response, language, ms: performance.now() - started });
      }
      return results;
    })()`);
    for (const { response, ms } of warm) {
      assert.equal(response.ok, true, JSON.stringify(response));
      rawLatency.push(ms);
    }
    for (let start = 0; start < rows.length; start += 8) {
      const subset = rows.slice(start, start + 8);
      const raw = await preferences.evaluate(`new Promise((resolve,reject) => {
        if (!globalThis.benchWorker) globalThis.benchWorker = new Worker(chrome.runtime.getURL(${literal('assets/' + worker)}), {type:'module'});
        const w = globalThis.benchWorker;
        w.onmessage = event => resolve(event.data.result);
        w.onerror = event => reject(Error(event.message));
        w.postMessage({id:'benchmark',job:{kind:'classify',texts:${literal(subset.map(([post]) => post))},rules:${literal(rules)},strength:'balanced',examples:[],includeScores:true}});
      })`);
      assert.equal(raw.ok, true, JSON.stringify(raw));
      raw.scores.forEach((row, index) => scores.push({
        split, site, expected: subset[index][1], keep: row.keep?.score, hide: row.hide?.score,
        verdict: warm[start + index].response.decisions[0].verdict,
        reason: warm[start + index].response.decisions[0].reason,
        language: warm[start + index].language,
      }));
    }
  }

  let visibleFeed;
  if (process.argv.includes('--integration')) {
    const setupRules = { topics: [{ label: 'Chess', hints: 'board games, grandmaster, opening moves' }], noiseTopics: [] };
    assert.equal((await send({ type: 'X_LOCKIN_SAVE_RULES', rules: setupRules, finishSetup: true, skipOpenedTweets: true })).ok, true);
    const feed = await open('about:blank');
    await feed.send('Fetch.enable', { patterns: [{ urlPattern: 'https://x.com/*', resourceType: 'Document' }] });
    listeners.set(feed.sessionId, (event) => {
      if (event.method !== 'Fetch.requestPaused') return;
      void feed.send('Fetch.fulfillRequest', {
        requestId: event.params.requestId, responseCode: 200,
        responseHeaders: [{ name: 'Content-Type', value: 'text/html; charset=utf-8' }],
        body: Buffer.from('<main><article data-testid="tweet"><a href="/player/status/123"></a><div data-testid="tweetText">The chess grandmaster won the tournament after a clever opening and a brilliant endgame.</div></article></main>').toString('base64'),
      });
    });
    await send({ type: 'X_LOCKIN_RETRY_MODEL' });
    const started = performance.now();
    await feed.send('Page.navigate', { url: 'https://x.com/home' });
    await waitFor(feed, 'Boolean(document.querySelector("[data-x-lockin-state=kept]"))');
    const coldFirstVisibleMs = performance.now() - started;
    await feed.evaluate('document.querySelector("details summary").click(); [...document.querySelectorAll("button")].find(button=>button.textContent==="Less like this").click()');
    await waitFor(feed, 'Boolean(document.querySelector("[data-x-lockin-state=filtered]"))');
    await feed.evaluate('document.querySelector("details summary").click(); [...document.querySelectorAll("button")].find(button=>button.textContent==="Undo").click()');
    await waitFor(feed, 'Boolean(document.querySelector("[data-x-lockin-state=kept]"))');
    const latency = await feed.evaluate(`(async () => {
      const samples = [];
      for (let group = 0; group < 8; group++) {
        const main = document.querySelector('main');
        main.replaceChildren();
        const post = document.createElement('article');
        post.dataset.testid = 'tweet';
        post.innerHTML = '<a href="/player/status/' + (200 + group) + '"></a><div data-testid="tweetText">The grandmaster analyzed a tournament chess opening and an endgame involving ' +
          ['two knights', 'a pawn sacrifice', 'a rook exchange', 'opposite bishops', 'a queen sacrifice', 'a forced mate', 'a passed pawn', 'a kingside attack'][group] + '.</div>';
        const started = performance.now();
        await new Promise((resolve, reject) => {
          const observer = new MutationObserver(() => {
            if (!post.hasAttribute('data-x-lockin-state')) return;
            observer.disconnect();
            clearTimeout(timeout);
            resolve();
          });
          observer.observe(post, {attributes:true});
          const timeout = setTimeout(() => { observer.disconnect(); reject(Error('Feed decision timeout')); }, 4000);
          main.append(post);
        });
        samples.push(performance.now() - started);
      }
      return samples;
    })()`);
    visibleFeed = { coldFirstVisibleMs, warmVisibleP95Ms: pct(latency, .95), samples: latency.length };
    // Verify an actual off-topic verdict, independent of feedback, and site redraws.
    await feed.evaluate(`document.querySelector('[data-testid=tweetText]').textContent =
      'The singer announced a summer concert tour and released a new music video for her latest album.'`);
    await waitFor(feed, 'Boolean(document.querySelector("article[data-x-lockin-state=filtered] .x-lockin-btn-peek"))');
    await feed.evaluate('document.querySelector(".x-lockin-ui").remove()');
    await waitFor(feed, 'Boolean(document.querySelector(".x-lockin-btn-peek"))');
    await feed.evaluate('document.querySelector(".x-lockin-btn-peek").click()');
    await waitFor(feed, 'Boolean(document.querySelector("article[data-x-lockin-state=peeked]"))');
    const modern = `<div role="article"><a href="/player/status/123456"></a><article role="none">
      <div dir="auto" class="truncate">Chess grandmaster</div>
      <div dir="auto" lang="en"><span>The singer announced a summer concert tour and released a new music video for her latest album.</span><button>Show more</button></div>
    </article></div>`;
    await feed.evaluate('document.querySelector("main").innerHTML = ' + literal(modern));
    await waitFor(feed, 'Boolean(document.querySelector("[role=article][data-x-lockin-state=filtered] .x-lockin-btn-peek"))');
    await feed.evaluate('document.querySelector("main").innerHTML = ' + literal(modern));
    await waitFor(feed, 'Boolean(document.querySelector("[role=article] .x-lockin-ui[title*=Cached]"))');
    await feed.evaluate('history.pushState({}, "", "/player/status/123456")');
    await waitFor(feed, '!document.querySelector("[data-x-lockin-state], .x-lockin-ui")');
    await feed.evaluate('document.querySelector("main").innerHTML = ' + literal(modern));
    await feed.evaluate('history.back()');
    await waitFor(feed, 'location.pathname === "/home" && Boolean(document.querySelector("[role=article] .x-lockin-ui[title*=Cached]"))');
    assert.equal((await send({ type: 'X_LOCKIN_SET_SITE', site: 'twitter', enabled: false })).ok, true);
    await waitFor(feed, '!document.querySelector("[data-x-lockin-state]")');
    const reddit = await open('about:blank');
    await reddit.send('Fetch.enable', { patterns: [{ urlPattern: 'https://www.reddit.com/*', resourceType: 'Document' }] });
    listeners.set(reddit.sessionId, (event) => {
      if (event.method !== 'Fetch.requestPaused') return;
      void reddit.send('Fetch.fulfillRequest', {
        requestId: event.params.requestId, responseCode: 200,
        responseHeaders: [{ name: 'Content-Type', value: 'text/html; charset=utf-8' }],
        body: Buffer.from('<style>button,summary {min-height:32px; padding:6px}</style><main><shreddit-post thingid="t3_feed" post-title="A grandmaster explains opening traps from a recent chess tournament." subreddit-name="chess"></shreddit-post><shreddit-post thingid="t3_discussion" view-context="comments" post-title="The discussion is open and should stay readable."></shreddit-post></main>').toString('base64'),
      });
    });
    await reddit.send('Page.navigate', { url: 'https://www.reddit.com/r/chess/' });
    await waitFor(reddit, 'Boolean(document.querySelector("[thingid=t3_feed][data-x-lockin-state=kept]"))');
    assert.equal(await reddit.evaluate('document.querySelector("[thingid=t3_discussion]").hasAttribute("data-x-lockin-state")'), false);
    await reddit.evaluate(`document.querySelector('[thingid=t3_feed]').setAttribute('post-title',
      'The singer announced a summer concert tour and released a new music video for her latest album.')`);
    await waitFor(reddit, 'Boolean(document.querySelector(".x-lockin-reddit-bar .x-lockin-btn-peek"))');
    assert.equal(await reddit.evaluate(`[...document.querySelectorAll('.x-lockin-ghost-pill .x-lockin-btn-peek, .x-lockin-ghost-pill summary')]
      .every(control => control.offsetHeight <= control.closest('.x-lockin-ghost-pill').offsetHeight)`), true);
    await reddit.evaluate('history.pushState({}, "", "/r/chess/comments/abc/test/")');
    await waitFor(reddit, '!document.querySelector("[data-x-lockin-state], .x-lockin-reddit-bar")');
    await reddit.evaluate('history.pushState({}, "", "/r/chess/")');
    await waitFor(reddit, 'Boolean(document.querySelector(".x-lockin-reddit-bar .x-lockin-btn-peek"))');
    assert.equal((await send({ type: 'X_LOCKIN_SET_ENABLED', enabled: false })).ok, true);
    await waitFor(reddit, '!document.querySelector("[data-x-lockin-state]")');
    if (process.argv.includes('--screenshot')) {
      await preferences.send('Emulation.setDeviceMetricsOverride', { width:1280, height:800, deviceScaleFactor:1, mobile:false });
      await preferences.send('Page.reload');
      await waitFor(preferences, 'document.querySelector("#keep")?.value.includes("Chess")');
      const { data } = await preferences.send('Page.captureScreenshot', { format: 'png' });
      await writeFile(resolve(output, 'store-screenshot.png'), Buffer.from(data, 'base64'));
    }
  }
  const test = scores.filter((item) => item.split === 'test');
  const wanted = test.filter((item) => item.expected === 'wanted');
  const distractions = test.filter((item) => item.expected !== 'wanted');
  const report = {
    model: config.id, browser: browserVersion.product,
    cpu: cpus()[0]?.model, logicalCpus: availableParallelism(), ramGiB: Math.round(totalmem() / 1024 ** 3),
    coldFirstPreviewMs: cold.ms, warmPreviewP95Ms: pct(rawLatency, .95),
    visibleFeed, dataset: fixtureOption ? 'external' : 'smoke',
    wantedPreserved: wanted.filter((row) => row.verdict !== 'filter').length / wanted.length,
    distractionsCollapsed: distractions.filter((row) => row.verdict === 'filter').length / distractions.length,
    explicitHideRecall: test.filter((row) => row.expected === 'hidden' && row.reason === 'hidden_topic').length /
      test.filter((row) => row.expected === 'hidden').length,
    cases: scores, integration: process.argv.includes('--integration'),
  };
  const name = config.reranker ? 'pair-' + config.reranker.sha256.slice(0, 12) : config.id.split('/')[1].split('@')[0];
  await writeFile(resolve(output, name + (fixtureOption ? '-external' : '') + '.json'), JSON.stringify(report, null, 2));
  console.log(JSON.stringify({ ...report, cases: scores.length }, null, 2));
} catch (error) {
  console.error(error, logs, errors);
  process.exitCode = 1;
} finally {
  clearTimeout(timer);
  browser.kill();
}
