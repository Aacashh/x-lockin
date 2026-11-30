/**
 * @fileoverview Options Studio & Interactive Laya Live Test Sandbox.
 * All edits update `draftSettings` locally and preview live in the Sandbox,
 * writing to `chrome.storage.local` ONLY when the user clicks "Apply Settings".
 */

import type { StateInput } from '../laya/types';
import {
  DEFAULT_SETTINGS,
  getCategoryAction,
  type BorderlineBehavior,
  type CategoryAction,
  type LockInSettings,
} from '../shared/defaults';
import type { BatchPredictResponse, ErrorResponse } from '../shared/messages';
import { applySettingsAndReload, getSettings } from '../shared/storage';

let savedSettings: LockInSettings;
let settings: LockInSettings;

const SAMPLE_TWEETS: Record<
  string,
  { readonly author: string; readonly text: string; readonly quoted: string; readonly link: string }
> = {
  ai: {
    author: '@karpathy',
    text: 'New ModernBERT-based System-1 non-autoregressive decision model achieves 33ms single-pass inference with calibrated probabilities and Shannon entropy gating.',
    quoted: '',
    link: 'arxiv.org/abs/2501.00001',
  },
  news: {
    author: '@Reuters',
    text: 'BREAKING: Central banks coordinate updated cross-border liquidity policy following latest global inflation and semiconductor trade report.',
    quoted: '',
    link: 'reuters.com/markets/global-policy',
  },
  ja: {
    author: '@ai_research_jp',
    text: '新しいオープンソースの人工知能モデルが公開されました。日本語を含む100以上の言語で高速な推論とベンチマーク精度を達成しています。',
    quoted: '',
    link: 'github.com/NandhaKishorM/laya',
  },
  es: {
    author: '@ciencia_hoy',
    text: 'Nuevo estudio científico publicado sobre física cuántica y baterías de estado sólido demuestra un avance importante en densidad energética.',
    quoted: '',
    link: 'nature.com/articles/quantum-study',
  },
  bait: {
    author: '@growth_guru',
    text: 'Unpopular opinion: 99% of engineers are doing it wrong. Read that again. Bookmark this thread before it gets deleted 🧵👇',
    quoted: '',
    link: '',
  },
  promo: {
    author: '@alpha_gems',
    text: '100x presale airdrop live right now! Drop your wallet and DM me for the link in bio before whitelist closes!',
    quoted: '',
    link: '',
  },
};

function isDirty(): boolean {
  return JSON.stringify(settings) !== JSON.stringify(savedSettings);
}

function syncApplyState(toastMsg?: string): void {
  const dirty = isDirty();
  const applyBtn = document.getElementById('btn-apply-options') as HTMLButtonElement;
  const discardBtn = document.getElementById('btn-discard-options') as HTMLButtonElement;
  const toast = document.getElementById('save-toast') as HTMLSpanElement;

  applyBtn.disabled = !dirty;
  applyBtn.classList.toggle('is-dirty', dirty);
  applyBtn.textContent = dirty ? 'Apply & refresh X tabs' : 'Settings applied ✓';
  discardBtn.classList.toggle('hidden', !dirty);

  if (toastMsg) {
    toast.textContent = toastMsg;
  } else {
    toast.textContent = dirty
      ? 'Unapplied changes (apply to refresh X tabs)'
      : 'All settings applied';
  }
}

function updateDraft(patch: Partial<LockInSettings>): void {
  settings = { ...settings, ...patch };
  syncApplyState();
}

function setupTabs(): void {
  const nav = document.getElementById('nav-tabs')!;
  nav.addEventListener('click', (e) => {
    const btn = (e.target as HTMLElement).closest<HTMLButtonElement>('.nav-btn');
    const tabId = btn?.dataset.tab;
    if (!tabId) return;

    nav.querySelectorAll('.nav-btn').forEach((b) => b.classList.remove('is-active'));
    btn.classList.add('is-active');

    document.querySelectorAll('.tab-panel').forEach((p) => p.classList.remove('is-active'));
    document.getElementById(`tab-${tabId}`)?.classList.add('is-active');
  });
}

function renderCategoriesTab(): void {
  (document.getElementById('input-cat-instructions') as HTMLTextAreaElement).value =
    settings.categoryInstructions;
  (document.getElementById('input-noul-instructions') as HTMLTextAreaElement).value =
    settings.signalGateInstructions;
  (document.getElementById('input-score-instructions') as HTMLTextAreaElement).value =
    settings.densityInstructions;

  const list = document.getElementById('category-list')!;
  list.replaceChildren();

  for (const cat of settings.categories) {
    const row = document.createElement('div');
    row.className = 'cat-row';

    const iconInput = document.createElement('input');
    iconInput.type = 'text';
    iconInput.value = cat.icon;
    iconInput.maxLength = 4;
    iconInput.addEventListener('change', () => {
      updateDraft({
        categories: settings.categories.map((c) =>
          c.id === cat.id ? { ...c, icon: iconInput.value || '🏷️' } : c,
        ),
      });
    });

    const labelInput = document.createElement('input');
    labelInput.type = 'text';
    labelInput.value = cat.label;
    labelInput.addEventListener('change', () => {
      updateDraft({
        categories: settings.categories.map((c) =>
          c.id === cat.id ? { ...c, label: labelInput.value.trim() || c.label } : c,
        ),
      });
    });

    const descInput = document.createElement('input');
    descInput.type = 'text';
    descInput.value = cat.description;
    descInput.addEventListener('change', () => {
      updateDraft({
        categories: settings.categories.map((c) =>
          c.id === cat.id ? { ...c, description: descInput.value.trim() } : c,
        ),
      });
    });

    // 3-Way Segmented Control: Show | Collapse | Off
    const seg = document.createElement('div');
    seg.className = 'seg-control';
    const currentAct = getCategoryAction(cat);
    const modes: ReadonlyArray<{ readonly act: CategoryAction; readonly title: string }> = [
      { act: 'show', title: 'Show' },
      { act: 'collapse', title: 'Collapse' },
      { act: 'off', title: 'Off' },
    ];
    for (const m of modes) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.dataset.act = m.act;
      btn.className = `seg-btn${currentAct === m.act ? ' is-active' : ''}`;
      btn.textContent = m.title;
      btn.addEventListener('click', () => {
        updateDraft({
          categories: settings.categories.map((c) =>
            c.id === cat.id
              ? { ...c, action: m.act, enabled: m.act === 'show' }
              : c,
          ),
        });
        renderCategoriesTab();
      });
      seg.appendChild(btn);
    }

    const delBtn = document.createElement('button');
    delBtn.type = 'button';
    delBtn.className = 'ghost-btn';
    delBtn.textContent = '✕';
    delBtn.disabled = settings.categories.length <= 2;
    delBtn.title = 'Remove category';
    delBtn.addEventListener('click', () => {
      if (settings.categories.length <= 2) return;
      updateDraft({
        categories: settings.categories.filter((c) => c.id !== cat.id),
      });
      renderCategoriesTab();
    });

    row.append(iconInput, labelInput, descInput, seg, delBtn);
    list.appendChild(row);
  }
}

function renderFieldsAndHandlesTab(): void {
  const grid = document.getElementById('state-fields-grid')!;
  grid.querySelectorAll<HTMLInputElement>('input[data-field]').forEach((cb) => {
    const key = cb.dataset.field as keyof typeof settings.stateFields;
    if (key in settings.stateFields && typeof settings.stateFields[key] === 'boolean') {
      cb.checked = settings.stateFields[key] as boolean;
    }
  });

  (document.getElementById('input-custom-context') as HTMLInputElement).value =
    settings.stateFields.customContextField;

  const renderTags = (
    containerId: string,
    handles: string[],
    key: 'whitelistedHandles' | 'mutedHandles',
  ) => {
    const container = document.getElementById(containerId)!;
    container.replaceChildren();
    for (const h of handles) {
      const tag = document.createElement('span');
      tag.className = 'handle-tag';
      tag.textContent = `@${h}`;
      const rm = document.createElement('button');
      rm.type = 'button';
      rm.textContent = '×';
      rm.addEventListener('click', () => {
        updateDraft({
          [key]: handles.filter((item) => item !== h),
        } as Partial<LockInSettings>);
        renderFieldsAndHandlesTab();
      });
      tag.appendChild(rm);
      container.appendChild(tag);
    }
  };

  renderTags('whitelist-tags', settings.whitelistedHandles, 'whitelistedHandles');
  renderTags('mute-tags', settings.mutedHandles, 'mutedHandles');
}

function renderGatingTab(): void {
  (document.getElementById('opt-multilingual') as HTMLInputElement).checked = settings.multilingual;
  (document.getElementById('opt-signal-badges') as HTMLInputElement).checked =
    settings.showSignalBadges;
  (document.getElementById('opt-min-conf') as HTMLInputElement).value = String(
    settings.minConfidence,
  );
  document.getElementById('val-min-conf')!.textContent = `${Math.round(
    settings.minConfidence * 100,
  )}%`;
  (document.getElementById('opt-lockin-thresh') as HTMLInputElement).value = String(
    settings.lockInThreshold,
  );
  document.getElementById('val-lockin-thresh')!.textContent = `${Math.round(
    settings.lockInThreshold * 100,
  )}%`;
  (document.getElementById('opt-borderline') as HTMLSelectElement).value =
    settings.borderlineBehavior;

  (document.getElementById('w-cat') as HTMLInputElement).value = String(
    settings.weights.categoryWeight,
  );
  (document.getElementById('w-noul') as HTMLInputElement).value = String(
    settings.weights.noulWeight,
  );
  (document.getElementById('w-dens') as HTMLInputElement).value = String(
    settings.weights.densityWeight,
  );
}

async function runSandbox(): Promise<void> {
  const author = (document.getElementById('sb-author') as HTMLInputElement).value.trim();
  const text = (document.getElementById('sb-text') as HTMLTextAreaElement).value.trim();
  const quoted = (document.getElementById('sb-quoted') as HTMLInputElement).value.trim();
  const link = (document.getElementById('sb-link') as HTMLInputElement).value.trim();

  const stateObj: Record<string, string> = {};
  if (settings.stateFields.text && text) stateObj.text = text;
  if (settings.stateFields.author && author) stateObj.author = author;
  if (settings.stateFields.quoted_text && quoted) stateObj.quoted_text = quoted;
  if (settings.stateFields.external_link && link) stateObj.external_link = link;
  if (settings.stateFields.customContextField.trim()) {
    stateObj.user_context = settings.stateFields.customContextField.trim();
  }

  const state: StateInput = Object.keys(stateObj).length > 0 ? stateObj : text || 'Empty state';

  if (!settings.enabled || !(await getSettings()).enabled) {
    document.getElementById('sb-preview-box')!.textContent = 'Filtering is off. Enable it before testing a post.';
    return;
  }
  const testButton = document.getElementById('btn-run-sandbox') as HTMLButtonElement;
  const preview = document.getElementById('sb-preview-box')!;
  if (testButton.disabled || document.hidden) return;
  testButton.disabled = true;
  preview.textContent = 'Running Laya… First use downloads the model; later loads use the local disk cache.';
  let response: BatchPredictResponse | ErrorResponse;
  try {
    response = await chrome.runtime.sendMessage({ type: 'X_LOCKIN_PREDICT_BATCH', states: [state], settings, preview: true });
  } catch (error) {
    preview.textContent = `Model unavailable: ${String(error)}`;
    return;
  } finally { testButton.disabled = false; }
  if (document.hidden) return;
  if (!response?.ok) { preview.textContent = response?.error ?? 'Model unavailable. Use Retry model in the popup.'; return; }
  const prediction = response.rawPredictions[0];
  const decision = response.decisions[0];
  if (!prediction || !decision) { preview.textContent = 'The model returned no decision.'; return; }

  const previewBox = document.getElementById('sb-preview-box')!;
  previewBox.replaceChildren();
  const previewLine = document.createElement('div');
  if (decision.verdict === 'keep') {
    previewLine.className = 'sb-pill-keep';
    previewLine.textContent = `● SHOWN IN FEED · ${decision.winningCategory.label} · ${Math.round(
      decision.answerConfidence * 100,
    )}% conf · ⚡ ${decision.expectedDensity.toFixed(1)}/5`;
  } else {
    previewLine.className = 'sb-pill-filter';
    previewLine.textContent = `• COLLAPSED BAR · ${decision.winningCategory.label} · ${Math.round(
      decision.answerConfidence * 100,
    )}% conf · [ Peek ]`;
  }
  previewBox.appendChild(previewLine);

  const metricsGrid = document.getElementById('sb-metrics-grid')!;
  metricsGrid.replaceChildren();
  const metricPairs: Array<[string, string]> = [
    ['max(p) Answer Conf', `${Math.round(decision.answerConfidence * 100)}%`],
    ['Entropy Conf', `${Math.round(decision.entropyConfidence * 100)}%`],
    ['Worth Reading (noul)', `${Math.round(decision.signalProbability * 100)}%`],
    ['Density (score 1–5)', `${decision.expectedDensity.toFixed(2)} / 5`],
    ['LockInScore', `${Math.round(decision.lockInScore * 100)}%`],
    ['Abstained?', decision.abstained ? 'YES (low conf)' : 'No'],
  ];

  for (const [k, v] of metricPairs) {
    const cell = document.createElement('div');
    cell.className = 'sb-metric-cell';
    const sp = document.createElement('span');
    sp.textContent = k;
    const st = document.createElement('strong');
    st.textContent = v;
    cell.append(sp, st);
    metricsGrid.appendChild(cell);
  }

  const probBars = document.getElementById('sb-prob-bars')!;
  probBars.replaceChildren();
  const catProbs = prediction.answers.category.probabilities;
  const activeCats = settings.categories.filter((c) => getCategoryAction(c) !== 'off');
  const sortedCats = [...activeCats].sort(
    (a, b) => (catProbs[b.id] ?? 0) - (catProbs[a.id] ?? 0),
  );

  for (const cat of sortedCats) {
    const p = catProbs[cat.id] ?? 0;
    const row = document.createElement('div');
    row.className = 'sb-bar-row';

    const lbl = document.createElement('span');
    lbl.textContent = `${cat.icon} ${cat.label}`;

    const track = document.createElement('div');
    track.className = 'sb-bar-track';

    const fill = document.createElement('div');
    fill.className = `sb-bar-fill ${getCategoryAction(cat) === 'show' ? 'is-signal' : 'is-noise'}`;
    fill.style.width = `${Math.max(2, Math.round(p * 100))}%`;
    track.appendChild(fill);

    const val = document.createElement('span');
    val.textContent = `${(p * 100).toFixed(1)}%`;

    row.append(lbl, track, val);
    probBars.appendChild(row);
  }

  const routingBox = document.getElementById('sb-routing')!;
  routingBox.textContent = `Router: lang=${decision.routing.detectedLang} (${decision.routing.script}) · checkpoint=${decision.routing.selectedCheckpoint} · ${decision.routing.reason} · latency=${decision.latencyMs.toFixed(2)}ms`;
}

function bindEvents(): void {
  // Prompts
  document.getElementById('input-cat-instructions')!.addEventListener('change', (e) => {
    updateDraft({ categoryInstructions: (e.target as HTMLTextAreaElement).value });
  });
  document.getElementById('input-noul-instructions')!.addEventListener('change', (e) => {
    updateDraft({ signalGateInstructions: (e.target as HTMLTextAreaElement).value });
  });
  document.getElementById('input-score-instructions')!.addEventListener('change', (e) => {
    updateDraft({ densityInstructions: (e.target as HTMLTextAreaElement).value });
  });

  // Add category
  document.getElementById('add-category-form')!.addEventListener('submit', (e) => {
    e.preventDefault();
    const icon = (document.getElementById('new-cat-icon') as HTMLInputElement).value.trim() || '📌';
    const label = (document.getElementById('new-cat-label') as HTMLInputElement).value.trim();
    const description = (document.getElementById('new-cat-desc') as HTMLInputElement).value.trim();
    if (!label || !description) return;

    const id =
      label
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '_')
        .replace(/^_|_$/g, '') || `custom_${Date.now()}`;

    if (settings.categories.some((c) => c.id === id)) return;

    updateDraft({
      categories: [
        ...settings.categories,
        { id, label, icon, description, enabled: true, action: 'show' },
      ],
    });
    (document.getElementById('new-cat-label') as HTMLInputElement).value = '';
    (document.getElementById('new-cat-desc') as HTMLInputElement).value = '';
    renderCategoriesTab();
  });

  // State field checkboxes
  document.getElementById('state-fields-grid')!.addEventListener('change', (e) => {
    const cb = e.target as HTMLInputElement;
    const field = cb.dataset.field;
    if (!field) return;
    updateDraft({
      stateFields: {
        ...settings.stateFields,
        [field]: cb.checked,
      },
    });
  });

  document.getElementById('input-custom-context')!.addEventListener('change', (e) => {
    updateDraft({
      stateFields: {
        ...settings.stateFields,
        customContextField: (e.target as HTMLInputElement).value,
      },
    });
  });

  // Whitelist & mute handle forms
  const bindHandleForm = (
    formId: string,
    inputId: string,
    key: 'whitelistedHandles' | 'mutedHandles',
  ) => {
    document.getElementById(formId)!.addEventListener('submit', (e) => {
      e.preventDefault();
      const input = document.getElementById(inputId) as HTMLInputElement;
      const handle = input.value.trim().replace(/^@/, '').toLowerCase();
      if (!handle) return;
      input.value = '';
      const next = Array.from(new Set([...settings[key], handle]));
      updateDraft({ [key]: next } as Partial<LockInSettings>);
      renderFieldsAndHandlesTab();
    });
  };
  bindHandleForm('whitelist-form', 'whitelist-input', 'whitelistedHandles');
  bindHandleForm('mute-form', 'mute-input', 'mutedHandles');

  // Gating & weights
  document.getElementById('opt-multilingual')!.addEventListener('change', (e) => {
    updateDraft({ multilingual: (e.target as HTMLInputElement).checked });
  });
  document.getElementById('opt-signal-badges')!.addEventListener('change', (e) => {
    updateDraft({ showSignalBadges: (e.target as HTMLInputElement).checked });
  });
  document.getElementById('opt-min-conf')!.addEventListener('input', (e) => {
    const v = Number((e.target as HTMLInputElement).value);
    document.getElementById('val-min-conf')!.textContent = `${Math.round(v * 100)}%`;
    updateDraft({ minConfidence: v });
  });
  document.getElementById('opt-lockin-thresh')!.addEventListener('input', (e) => {
    const v = Number((e.target as HTMLInputElement).value);
    document.getElementById('val-lockin-thresh')!.textContent = `${Math.round(v * 100)}%`;
    updateDraft({ lockInThreshold: v });
  });
  document.getElementById('opt-borderline')!.addEventListener('change', (e) => {
    updateDraft({
      borderlineBehavior: (e.target as HTMLSelectElement).value as BorderlineBehavior,
    });
  });

  const updateWeights = () => {
    updateDraft({
      weights: {
        categoryWeight: Number((document.getElementById('w-cat') as HTMLInputElement).value) || 0,
        noulWeight: Number((document.getElementById('w-noul') as HTMLInputElement).value) || 0,
        densityWeight: Number((document.getElementById('w-dens') as HTMLInputElement).value) || 0,
      },
    });
  };
  ['w-cat', 'w-noul', 'w-dens'].forEach((id) => {
    document.getElementById(id)!.addEventListener('change', updateWeights);
  });

  // Freeze and refresh existing feed tabs before using the new rules.
  document.getElementById('btn-apply-options')!.addEventListener('click', async () => {
    const btn = document.getElementById('btn-apply-options') as HTMLButtonElement;
    if (!isDirty() || btn.disabled) return;
    btn.disabled = true;
    btn.textContent = 'Applying…';
    settings = { ...settings, enabled: (await getSettings()).enabled };
    const snapshot = structuredClone(settings);
    try {
      const failures = await applySettingsAndReload(snapshot);
      savedSettings = snapshot;
      syncApplyState(failures ? 'Saved. Refresh any X tabs that could not reload.' : 'Applied and refreshed X tabs');
    } catch (error) { syncApplyState(`Could not apply: ${String(error)}`); }
  });

  document.getElementById('btn-discard-options')!.addEventListener('click', () => {
    settings = structuredClone(savedSettings);
    renderCategoriesTab();
    renderFieldsAndHandlesTab();
    renderGatingTab();
    syncApplyState('Edits discarded');
  });

  // Selecting samples and typing do not run classification; use the Test button.
  document.getElementById('sandbox-presets')!.addEventListener('click', (e) => {
    const btn = (e.target as HTMLElement).closest<HTMLButtonElement>('[data-sample]');
    const key = btn?.dataset.sample;
    if (!key || !SAMPLE_TWEETS[key]) return;
    const s = SAMPLE_TWEETS[key];
    (document.getElementById('sb-author') as HTMLInputElement).value = s.author;
    (document.getElementById('sb-text') as HTMLTextAreaElement).value = s.text;
    (document.getElementById('sb-quoted') as HTMLInputElement).value = s.quoted;
    (document.getElementById('sb-link') as HTMLInputElement).value = s.link;
  });

  document.getElementById('btn-run-sandbox')!.addEventListener('click', () => {
    void runSandbox();
  });

  document.getElementById('btn-reset-defaults')!.addEventListener('click', () => {
    settings = structuredClone(DEFAULT_SETTINGS);
    settings = { ...settings, enabled: savedSettings.enabled };
    renderCategoriesTab();
    renderFieldsAndHandlesTab();
    renderGatingTab();
    syncApplyState('Defaults ready. Apply to save and refresh X tabs.');
  });
}

async function init(): Promise<void> {
  savedSettings = await getSettings();
  settings = structuredClone(savedSettings);
  setupTabs();
  renderCategoriesTab();
  renderFieldsAndHandlesTab();
  renderGatingTab();
  syncApplyState();
  bindEvents();
  const release = () => { void chrome.runtime?.sendMessage({ type: 'X_LOCKIN_CLIENT_VISIBILITY', active: false }).catch(() => {}); };
  document.addEventListener('visibilitychange', () => { if (document.hidden) release(); });
  window.addEventListener('pagehide', release);
}

void init();
