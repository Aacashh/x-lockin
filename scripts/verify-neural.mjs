import { createServer } from 'node:http';
import { readFileSync, writeFileSync, readdirSync, mkdirSync, mkdtempSync, existsSync, createReadStream, rmSync } from 'node:fs';
import { resolve, join, extname, dirname, basename } from 'node:path';
import { tmpdir } from 'node:os';
import { spawn } from 'node:child_process';
import WebSocket from 'ws';

const root = resolve('.'), out = join(root, '.verification');
mkdirSync(out, { recursive: true });
const assets = readdirSync(join(root, 'dist/assets'));
const worker = assets.find((name) => /^inference\.worker-.*\.js$/.test(name));
const bridge = assets.find((name) => /^offscreen-.*\.js$/.test(name));
if (!worker || !bridge) throw new Error('Build the extension first.');
const CSP = "default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; connect-src 'self'; worker-src 'self'; object-src 'none'";
writeFileSync(join(out, 'model-worker.js'), `
const earlyMessages = [];
globalThis.onmessage = (event) => earlyMessages.push(event);
const originalFetch = globalThis.fetch.bind(globalThis);
globalThis.fetch = (url, init) => {
  const value = String(url);
  return originalFetch(value.startsWith('https://huggingface.co/') ? '/model/' + value.split('/').pop() : url, init);
};
await import('/dist/assets/${worker}');
const handler = globalThis.onmessage;
for (const event of earlyMessages) handler(event);
`);
writeFileSync(join(out, 'index.html'), '<!doctype html><title>Laya neural verification</title><pre id="status">Starting</pre><script type="module" src="/verification/test.js"></script>');
const settings = JSON.parse(readFileSync(join(root, '.verification/settings.json'), 'utf8'));
writeFileSync(join(out, 'test.js'), `
const settings = ${JSON.stringify(settings)};
let listener, created = 0, terminated = 0;
const NativeWorker = globalThis.Worker;
globalThis.Worker = class extends NativeWorker {
  constructor() { super('/verification/model-worker.js', {type:'module'}); created++; }
  terminate() { terminated++; super.terminate(); }
};
globalThis.chrome = { runtime: { sendMessage: async () => ({ok:true}), onMessage: { addListener(fn) { listener = fn; } } } };
const dispatch = (message) => new Promise((resolve) => listener(message, {}, resolve));
window.verification = (async () => {
  await import('/dist/assets/${bridge}');
  const initial = await dispatch({ type:'X_LOCKIN_MODEL_STATUS',target:'offscreen' });
  if (created !== 0 || initial.status.state !== 'unloaded') throw new Error('Status caused model startup.');
  const states = [
    'We are hiring machine learning engineers and paid research interns. Apply for these open roles at our careers page. Remote positions available.',
    'Celebrity breakup gossip and reality TV drama: who wore it best at the party?'
  ];
  const started = performance.now();
  const timer = setInterval(async () => { const state = await dispatch({ type:'X_LOCKIN_MODEL_STATUS',target:'offscreen' }); document.getElementById('status').textContent = JSON.stringify(state.status); console.log('MODEL', state.status.stage, state.status.state); }, 3000);
  const first = await dispatch({ type:'X_LOCKIN_PREDICT_BATCH',target:'offscreen',states,settings,clientId:'test' });
  clearInterval(timer);
  if (!first.ok) throw new Error(first.error);
  if (first.rawPredictions.some((prediction) => !prediction.backend.startsWith('onnx-'))) throw new Error('Not a neural backend.');
  if (first.rawPredictions[0].answers.category.choice === first.rawPredictions[1].answers.category.choice) throw new Error('Distinct inputs returned identical winning topics.');
  if (first.decisions[0].verdict !== 'keep' || first.decisions[1].verdict !== 'filter') throw new Error('Focus routing did not keep the hiring post and collapse the drama post.');
  const pending = dispatch({ type:'X_LOCKIN_PREDICT_BATCH',target:'offscreen',states,settings,clientId:'test' });
  await dispatch({ type:'X_LOCKIN_SHUTDOWN',target:'offscreen' });
  const canceled = await pending;
  if (canceled.ok || terminated !== 1) throw new Error('Shutdown did not cancel work and terminate the model worker.');
  const unloaded = await dispatch({ type:'X_LOCKIN_MODEL_STATUS',target:'offscreen' });
  if (unloaded.status.state !== 'unloaded') throw new Error('Model status remained loaded.');
  const second = await dispatch({ type:'X_LOCKIN_PREDICT_BATCH',target:'offscreen',states:[states[0]],settings,clientId:'test' });
  if (!second.ok) throw new Error(second.error);
  await dispatch({ type:'X_LOCKIN_SHUTDOWN',target:'offscreen' });
  return { initial, first, second, canceled, unloaded, created, terminated, elapsedMs: performance.now()-started };
})();
`);
let modelRequests = 0;
const server = createServer((req, res) => {
  const path = new URL(req.url, 'http://localhost').pathname;
  let file;
  if (path.startsWith('/model/')) { modelRequests++; file = join(root, '.model-cache', path.slice(7)); }
  else if (path.startsWith('/ort/')) file = join(root, 'dist', path);
  else if (path.startsWith('/verification/')) file = join(out, path.slice(14));
  else if (path.startsWith('/dist/')) file = join(root, path);
  else file = join(out, 'index.html');
  if (!file.startsWith(root) || !existsSync(file)) { res.writeHead(404); res.end(); return; }
  res.setHeader('Content-Security-Policy', CSP);
  const types = { '.js':'text/javascript', '.mjs':'text/javascript', '.wasm':'application/wasm', '.html':'text/html', '.json':'application/json' };
  res.setHeader('Content-Type', types[extname(file)] ?? 'application/octet-stream');
  createReadStream(file).pipe(res);
});
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const port = server.address().port;
const profile = mkdtempSync(join(tmpdir(), 'x-lockin-neural-'));
const chrome = spawn('C:/Program Files/Google/Chrome/Application/chrome.exe', ['--headless=new','--no-first-run','--no-default-browser-check','--disable-gpu',`--user-data-dir=${profile}`,'--remote-debugging-port=0',`http://127.0.0.1:${port}/`], { windowsHide: true, stdio: 'ignore' });
let ws;
try {
  const activePort = join(profile, 'DevToolsActivePort');
  for (let i=0; i<200 && !existsSync(activePort); i++) await new Promise((resolve) => setTimeout(resolve, 100));
  if (!existsSync(activePort)) throw new Error('Chrome did not start.');
  const debugPort = readFileSync(activePort,'utf8').split('\n')[0];
  const targets = await (await fetch(`http://127.0.0.1:${debugPort}/json`)).json();
  const target = targets.find((entry) => entry.type === 'page');
  ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((resolve,reject) => { ws.once('open',resolve); ws.once('error',reject); });
  let seq = 0;
  const pending = new Map();
  ws.on('message', (data) => {
    const message = JSON.parse(data);
    if (message.id) { const job = pending.get(message.id); if(job) { pending.delete(message.id); if(message.error) job.reject(new Error(JSON.stringify(message.error))); else job.resolve(message.result); } }
    if (message.method === 'Runtime.consoleAPICalled') console.log(...message.params.args.map((arg) => arg.value ?? arg.description));
    if (message.method === 'Runtime.exceptionThrown') console.log('BROWSER EXCEPTION', JSON.stringify(message.params.exceptionDetails));
  });
  const command = (method, params={}) => new Promise((resolve,reject) => { const id=++seq; pending.set(id,{resolve,reject}); ws.send(JSON.stringify({id,method,params})); });
  await command('Runtime.enable');
  for (let i = 0; i < 200; i++) {
    const ready = await command('Runtime.evaluate', { expression: 'Boolean(window.verification)', returnByValue: true });
    if (ready.result.value) break;
    if (i === 199) throw new Error('Verification page did not initialize.');
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  const result = await command('Runtime.evaluate', { expression:'window.verification', awaitPromise:true, returnByValue:true, timeout:240000 });
  if (result.exceptionDetails) throw new Error(JSON.stringify(result.exceptionDetails));
  const report = { ...result.result.value, modelRequests };
  writeFileSync(join(out,'neural-report.json'),JSON.stringify(report,null,2));
  if (modelRequests !== 6) throw new Error(`Expected only 6 first-load model requests; got ${modelRequests}.`);
  const liveTargets = await (await fetch(`http://127.0.0.1:${debugPort}/json`)).json();
  if (liveTargets.some((entry) => entry.type === 'worker')) throw new Error('Model worker survived shutdown.');
  console.log(JSON.stringify({ backend:report.first.modelStatus.activeProvider, topics:report.first.decisions.map((decision) => [decision.winningCategory.id,decision.verdict]), modelRequests, created:report.created, terminated:report.terminated, elapsedMs:report.elapsedMs, report:join(out,'neural-report.json') },null,2));
  await command('Browser.close');
} finally {
  ws?.close();
  if (chrome.exitCode === null) chrome.kill();
  server.closeAllConnections();
  server.close();
  // Delete only the exact task-created profile under the temporary directory.
  const cleanup = resolve(profile);
  if (dirname(cleanup) !== resolve(tmpdir()) || !/^x-lockin-neural-[A-Za-z0-9]+$/.test(basename(cleanup))) throw new Error('Unexpected cleanup target.');
  try { rmSync(cleanup, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 }); }
  catch { console.warn('Temporary Chrome profile is still locked:', cleanup); }
}
