import { getTopics, parseTopics, validateTopicRules, type Topic } from '../shared/topics';
import { STRENGTHS, type FeedBatch, type FeedMessage } from '../shared/feed';
import { request, readState, errorText } from '../shared/extension-ui';

const $ = <T extends HTMLElement>(id: string) => document.querySelector<T>(id)!;
const keep = $<HTMLTextAreaElement>('#keep');
const hide = $<HTMLTextAreaElement>('#hide');
const sample = $<HTMLTextAreaElement>('#sample');
const save = $<HTMLButtonElement>('#save');
const test = $<HTMLButtonElement>('#test');
const file = $<HTMLInputElement>('#file');
const status = $('#status');
const result = $('#result');
const dataStatus = $('#data-status');
const skipOpened = $<HTMLInputElement>('#skip-opened-tweets');
let onboarding = false;
let importPreferences: Partial<Extract<FeedMessage, { type: 'X_LOCKIN_SAVE_RULES' }>> = {};

function format(list: Topic[]): string {
  return list.map(({ label, hints }) => hints ? label + ': ' + hints : label).join('\n');
}

function draft() {
  return validateTopicRules({ topics: parseTopics(keep.value, true), noiseTopics: parseTopics(hide.value, true) });
}

$('#rules').addEventListener('submit', (event) => {
  event.preventDefault();
  void (async () => {
    save.disabled = true;
    status.textContent = 'Saving…';
    try {
      await request({ ...importPreferences, type: 'X_LOCKIN_SAVE_RULES', rules: draft(), finishSetup: onboarding,
        skipOpenedTweets: skipOpened.checked });
      status.textContent = onboarding ? 'Setup complete. Open X or Reddit to start filtering.' : 'Preferences saved.';
      onboarding = false;
      importPreferences = {};
      $('#heading').textContent = 'X-LockIn preferences';
      save.textContent = 'Save preferences';
    } catch (error) { status.textContent = errorText(error); }
    finally { save.disabled = false; }
  })();
});

$('#preview').addEventListener('submit', (event) => {
  event.preventDefault();
  void (async () => {
    test.disabled = true;
    result.textContent = 'Testing on this device…';
    try {
      const response = await request<FeedBatch>({ type: 'X_LOCKIN_CLASSIFY', rules: draft(), strength: importPreferences.strength, states: [sample.value] });
      const decision = response.decisions[0];
      if (!decision) throw new Error('Could not classify this post.');
      const action = decision.verdict === 'filter' ? 'Collapse' : decision.verdict === 'keep' ? 'Keep' : 'Leave visible';
      result.textContent = action + ' · ' + decision.winningCategory.label;
    } catch (error) { result.textContent = errorText(error); }
    finally { test.disabled = false; }
  })();
});

$('#export').addEventListener('click', () => {
  void (async () => {
    try {
      const { settings } = await readState();
      const json = JSON.stringify({
        version: 1, topics: getTopics(settings), noiseTopics: settings.noiseTopics,
        strength: settings.strength, sites: settings.sites, enabled: settings.enabled, skipOpenedTweets: settings.skipOpenedTweets,
      }, null, 2);
      const url = URL.createObjectURL(new Blob([json], { type: 'application/json' }));
      const link = document.createElement('a');
      link.href = url;
      link.download = 'x-lockin-preferences.json';
      link.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (error) { dataStatus.textContent = errorText(error); }
  })();
});

$('#import').addEventListener('click', () => file.click());
file.addEventListener('change', () => {
  const selected = file.files?.[0];
  file.value = '';
  if (!selected) return;
  void (async () => {
    try {
      if (selected.size > 64_000) throw new Error('The preferences file is too large.');
      const data = JSON.parse(await selected.text());
      if (data?.version !== 1) throw new Error('Choose a version 1 X-LockIn preferences file.');
      const rules = validateTopicRules(data);
      importPreferences = {
        strength: STRENGTHS.includes(data.strength) ? data.strength : undefined,
        sites: typeof data.sites?.twitter === 'boolean' && typeof data.sites?.reddit === 'boolean' ? data.sites : undefined,
        enabled: typeof data.enabled === 'boolean' ? data.enabled : undefined,
        skipOpenedTweets: typeof data.skipOpenedTweets === 'boolean' ? data.skipOpenedTweets : undefined,
      };
      if (typeof data.skipOpenedTweets === 'boolean') skipOpened.checked = data.skipOpenedTweets;
      keep.value = format(rules.topics);
      hide.value = format(rules.noiseTopics);
      dataStatus.textContent = 'Preferences loaded. Review the topics and save to apply.';
    } catch (error) { dataStatus.textContent = errorText(error); }
  })();
});

$('#reset').addEventListener('click', () => {
  if (!confirm('Clear the feedback examples saved on this device?')) return;
  void request({ type: 'X_LOCKIN_RESET_FEEDBACK' }).then(
    () => { dataStatus.textContent = 'Personalization reset.'; },
    (error) => { dataStatus.textContent = errorText(error); },
  );
});

void readState().then(({ settings, personalizationNeedsReset }) => {
  onboarding = settings.onboarded === false;
  skipOpened.checked = settings.skipOpenedTweets;
  keep.value = format(getTopics(settings));
  hide.value = format(settings.noiseTopics);
  if (onboarding) {
    $('#heading').textContent = 'Set up X-LockIn';
    save.textContent = 'Start filtering';
  }
  if (personalizationNeedsReset) dataStatus.textContent = 'The model changed. Old feedback is incompatible and will be cleared when you next give feedback or reset personalization.';
  for (const button of [save, test, $<HTMLButtonElement>('#export'), $<HTMLButtonElement>('#import'), $<HTMLButtonElement>('#reset')]) button.disabled = false;
}).catch((error: unknown) => { status.textContent = errorText(error); });
