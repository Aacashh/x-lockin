import { mkdirSync, writeFileSync } from 'node:fs';
import { DEFAULT_SETTINGS, focusPreset } from '../src/shared/defaults';
mkdirSync('.verification', { recursive: true });
writeFileSync('.verification/settings.json', JSON.stringify(focusPreset(DEFAULT_SETTINGS), null, 2));
