import { getTopics } from '../shared/topics';
import { subscribeSettingsChanged } from '../shared/storage';
import type { FeedSite, Strength } from '../shared/feed';
import { request, readState, errorText } from '../shared/extension-ui';

const $ = <T extends HTMLElement>(id: string) => document.querySelector<T>(id)!;
const status = $('#status');
const controls = $('#controls');
const power = $<HTMLButtonElement>('#power');
const retry = $<HTMLButtonElement>('#retry');
let enabled = false;
let working = false;

async function refresh(): Promise<void> {
  try {
    const { settings, status: model } = await readState();
    const configured = settings.onboarded !== false;
    controls.hidden = !configured;
    $('#preferences').textContent = configured ? 'Edit preferences and test a post' : 'Finish setup';
    enabled = settings.enabled;
    power.textContent = enabled ? 'Pause filtering' : 'Resume filtering';
    retry.hidden = model.state !== 'error';
    status.textContent = !configured ? 'Choose topics to start.' : model.error ||
      (enabled ? 'Filtering is on · English posts' : 'Filtering paused');
    $('#counts').textContent = getTopics(settings).length + ' keep topics · ' + settings.noiseTopics.length + ' hide topics';
    for (const site of ['twitter', 'reddit'] as const) $<HTMLInputElement>('#' + site).checked = settings.sites?.[site] !== false;
    $<HTMLInputElement>('input[value="' + (settings.strength ?? 'balanced') + '"]').checked = true;
  } catch (error) {
    status.textContent = errorText(error);
  }
}

async function change(action: Parameters<typeof request>[0]): Promise<void> {
  if (working) return;
  working = true;
  for (const input of controls.querySelectorAll('input, button')) input.setAttribute('disabled', '');
  try {
    await request(action);
    await refresh();
  } catch (error) {
    await refresh();
    status.textContent = errorText(error);
  } finally {
    working = false;
    for (const input of controls.querySelectorAll('input, button')) input.removeAttribute('disabled');
  }
}

power.addEventListener('click', () => void change({ type: 'X_LOCKIN_SET_ENABLED', enabled: !enabled }));
retry.addEventListener('click', () => void change({ type: 'X_LOCKIN_RETRY_MODEL' }));
$('#strength').addEventListener('change', (event) => {
  void change({ type: 'X_LOCKIN_SET_STRENGTH', strength: (event.target as HTMLInputElement).value as Strength });
});
for (const site of ['twitter', 'reddit'] as FeedSite[]) {
  $<HTMLInputElement>('#' + site).addEventListener('change', (event) => {
    void change({ type: 'X_LOCKIN_SET_SITE', site, enabled: (event.target as HTMLInputElement).checked });
  });
}
subscribeSettingsChanged(() => { if (!working) void refresh(); });
void refresh();
