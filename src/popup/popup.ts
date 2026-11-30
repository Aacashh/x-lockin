import type { FeedDecision, GpuStatus } from '../shared/gpu';
import type { RuntimeMessage } from '../shared/messages';
import { getSettings } from '../shared/storage';
import { getTopics, parseTopics, type Topic, type TopicRules } from '../shared/topics';

const topicsForm = document.querySelector<HTMLFormElement>('#topics-form')!;
const topicsField = document.querySelector<HTMLTextAreaElement>('#topics')!;
const noiseField = document.querySelector<HTMLTextAreaElement>('#noise-topics')!;
const toggle = document.querySelector<HTMLButtonElement>('#toggle-enabled')!;
const saveButton = document.querySelector<HTMLButtonElement>('#save-topics')!;
const saveStatus = document.querySelector<HTMLParagraphElement>('#save-status')!;
const gpuStatus = document.querySelector<HTMLParagraphElement>('#gpu-status')!;
const testForm = document.querySelector<HTMLFormElement>('#test-form')!;
const testButton = document.querySelector<HTMLButtonElement>('#test-post')!;
const sample = document.querySelector<HTMLTextAreaElement>('#sample')!;
const testResult = document.querySelector<HTMLParagraphElement>('#test-result')!;
let enabled: boolean | null = null;
let status: GpuStatus | null | undefined;
let powerPending: 'on' | 'off' | null = null;
let powerError = '';
let testing = false;

async function request<T>(message: RuntimeMessage): Promise<T> {
  const result = await chrome.runtime.sendMessage(message);
  if (!result?.ok) throw new Error(result?.error ?? 'The extension did not respond.');
  return result;
}

function describeError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function readTopicField(field: HTMLTextAreaElement, allowEmpty = false): Topic[] | null {
  try {
    return parseTopics(field.value, allowEmpty);
  } catch (error) {
    field.setCustomValidity(describeError(error));
    field.setAttribute('aria-invalid', 'true');
    field.focus();
    field.reportValidity();
    return null;
  }
}

function readTopicRules(): TopicRules | null {
  const topics = readTopicField(topicsField);
  if (!topics) return null;
  const noiseTopics = readTopicField(noiseField, true);
  return noiseTopics ? { topics, noiseTopics } : null;
}

function formatTopics(topics: Topic[]): string {
  return topics.map(({ label, hints }) => hints ? `${label}: ${hints}` : label).join('\n');
}

function needsUnload(): boolean {
  return enabled === false && (status?.status === 'ready' || status?.status === 'loading' ||
    Boolean(powerError && status && status.status !== 'paused' && status.status !== 'idle'));
}

function renderGpuStatus(): void {
  toggle.textContent = enabled === false ? needsUnload() ? 'Retry GPU unload' : 'Turn on filtering' : 'Turn off & unload GPU';
  toggle.setAttribute('aria-disabled', String(powerPending !== null));
  testButton.disabled = enabled !== true || powerPending !== null || testing ||
    !status || !['idle', 'ready', 'loading'].includes(status.status);

  let message: string;
  if (powerPending === 'off') message = 'Turning off filtering and unloading the GPU…';
  else if (powerPending === 'on') message = 'Turning on filtering…';
  else if (enabled === false) {
    if (status?.status === 'paused' || status?.status === 'idle') message = 'Filtering off · GPU memory released';
    else if (needsUnload()) message = powerError || 'Filtering off · D3-Lite is still loaded';
    else message = 'Filtering off · GPU service offline';
  } else if (status?.status === 'ready') message = `D3-Lite · ${status.device}`;
  else if (status?.status === 'loading') message = 'D3-Lite GPU is loading…';
  else if (status?.status === 'idle') message = 'D3-Lite will load when needed';
  else if (status?.status === 'paused') message = 'GPU paused · Turn filtering off and on';
  else if (status === undefined) message = 'Checking D3-Lite GPU…';
  else message = status?.error || powerError || 'GPU offline · Run Start-D3.ps1';

  if (gpuStatus.textContent !== message) gpuStatus.textContent = message;
}

async function refreshGpuStatus(): Promise<void> {
  if (powerPending) return;
  const revision = powerRevision;
  try {
    const response = await request<{ status: GpuStatus }>({ type: 'X_LOCKIN_GPU_STATUS' });
    if (revision === powerRevision) status = response.status;
  } catch {
    if (revision === powerRevision) status = null;
  }
  renderGpuStatus();
}

for (const field of [topicsField, noiseField]) {
  field.addEventListener('input', () => {
    field.setCustomValidity('');
    field.removeAttribute('aria-invalid');
    saveStatus.textContent = '';
  });
}
topicsForm.addEventListener('submit', async (event) => {
  event.preventDefault();
  const rules = readTopicRules();
  if (!rules) return;
  saveButton.disabled = true;
  saveStatus.textContent = 'Saving…';
  try {
    await request({ type: 'X_LOCKIN_SAVE_TOPICS', ...rules });
    saveStatus.textContent = 'Categories saved.';
  } catch (error) {
    saveStatus.textContent = describeError(error);
  } finally {
    saveButton.disabled = false;
  }
});

let powerRevision = 0;
toggle.addEventListener('click', async () => {
  if (enabled === null || powerPending) return;
  const turnOn = enabled === false && !needsUnload();
  powerRevision++;
  powerPending = turnOn ? 'on' : 'off';
  powerError = '';
  if (!turnOn) testResult.textContent = '';
  renderGpuStatus();
  try {
    const response = await request<{ status?: GpuStatus; gpuError?: string }>({ type: 'X_LOCKIN_SET_ENABLED', enabled: turnOn });
    enabled = turnOn;
    powerError = response.gpuError ?? '';
    if (response.status) status = response.status;
  } catch (error) {
    saveStatus.textContent = describeError(error);
  } finally {
    powerPending = null;
    renderGpuStatus();
    await refreshGpuStatus();
  }
});

testForm.addEventListener('submit', async (event) => {
  event.preventDefault();
  if (enabled !== true || powerPending || testing) return;
  const rules = readTopicRules();
  const state = sample.value.trim();
  if (!rules || !state) return;
  testing = true;
  renderGpuStatus();
  const revision = powerRevision;
  try {
    if (status?.status !== 'ready') {
      testResult.textContent = 'Loading D3-Lite…';
      let model = (await request<{ status: GpuStatus }>({ type: 'X_LOCKIN_GPU_LOAD' })).status;
      const deadline = Date.now() + 180_000;
      while (model.status === 'loading' && Date.now() < deadline) {
        await new Promise((resolve) => window.setTimeout(resolve, 1_500));
        if (revision !== powerRevision) return;
        model = (await request<{ status: GpuStatus }>({ type: 'X_LOCKIN_GPU_STATUS' })).status;
      }
      if (model.status !== 'ready') throw new Error(model.error ?? 'D3-Lite is still loading. Try again when it’s ready.');
    }
    if (revision !== powerRevision) return;
    testResult.textContent = 'Classifying…';
    const started = performance.now();
    const result = await request<{ decisions: Array<FeedDecision | null>; latencyMs: number }>({
      type: 'X_LOCKIN_CLASSIFY',
      states: [state],
      ...rules,
    });
    if (revision !== powerRevision) return;
    const decision = result.decisions[0];
    if (!decision) throw new Error('D3-Lite could not classify this post.');
    let label = 'Noise';
    if (decision.verdict === 'keep') label = `Keep · ${decision.winningCategory.label}`;
    else if (decision.reason === 'hidden_topic') label = 'Noise · matched a topic to hide';
    testResult.textContent = `${label} (${Math.round(decision.answerConfidence * 100)}%) · ${Math.round(result.latencyMs)} ms inference · ${Math.round(performance.now() - started)} ms total`;
  } catch (error) {
    if (revision === powerRevision) testResult.textContent = describeError(error);
  } finally {
    testing = false;
    renderGpuStatus();
  }
});

async function init(): Promise<void> {
  try {
    const settings = await getSettings();
    topicsField.value = formatTopics(getTopics(settings));
    noiseField.value = formatTopics(settings.noiseTopics);
    enabled = settings.enabled;
    topicsField.disabled = false;
    noiseField.disabled = false;
    toggle.disabled = false;
    saveButton.disabled = false;
    renderGpuStatus();
  } catch (error) {
    saveStatus.textContent = describeError(error);
  }
  await refreshGpuStatus();
  const timer = window.setInterval(() => { void refreshGpuStatus(); }, 3_000);
  window.addEventListener('pagehide', () => window.clearInterval(timer), { once: true });
}
void init();
