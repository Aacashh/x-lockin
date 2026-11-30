import { describe, expect, it } from 'vitest';
import { buildQuestionsFromSettings, DEFAULT_SETTINGS, focusPreset, getCategoryAction } from '../src/shared/defaults';

describe('News, tech, AI and hiring focus', () => {
  it('adds the hiring category without multiplying existing custom categories', () => {
    const legacy = { ...DEFAULT_SETTINGS, categories: DEFAULT_SETTINGS.categories.filter((cat) => cat.id !== 'career_opportunities') };
    const once = focusPreset(legacy);
    const twice = focusPreset(once);
    expect(twice.categories).toEqual(once.categories);
    expect(twice.categories.filter((cat) => getCategoryAction(cat) === 'show').map((cat) => cat.id).sort()).toEqual(['ai_ml', 'career_opportunities', 'tech_software', 'world_macro_news']);
  });
  it('does not reactivate excluded categories even when fewer than two remain', () => {
    const none = { ...DEFAULT_SETTINGS, categories: DEFAULT_SETTINGS.categories.map((cat) => ({ ...cat, action: 'off' as const, enabled: false })) };
    const compiled = buildQuestionsFromSettings(none);
    expect(Object.keys(compiled.category.choices)).toEqual(['other', 'unclassified']);
  });
});
