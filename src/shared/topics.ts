import { DEFAULT_CATEGORIES, getCategoryAction, type LockInSettings } from './defaults';

export interface Topic {
  readonly label: string;
  readonly hints: string;
}

export interface TopicRules {
  readonly topics: Topic[];
  readonly noiseTopics: Topic[];
}

const MAX_TOPICS = 20;
const MAX_LABEL = 80;
const MAX_HINTS = 300;
const defaultHints: Record<string, string> = {
  ai_ml: 'papers, model releases, benchmarks',
  tech_software: 'software, open source',
  world_macro_news: 'geopolitics, economy, policy',
  career_opportunities: 'jobs, internships, fellowships',
};

export function getTopics(settings: LockInSettings): Topic[] {
  return settings.topics ?? settings.categories
    .filter((category) => getCategoryAction(category) === 'show')
    .map(({ id, label, description }) => ({
      label: label.replaceAll(':', ' ').replace(/\s+/g, ' ').trim().slice(0, MAX_LABEL),
      hints: DEFAULT_CATEGORIES.some((category) => category.id === id && category.description === description) && defaultHints[id]
        ? defaultHints[id]
        : description.replace(/\s+/g, ' ').trim().slice(0, MAX_HINTS),
    }));
}

export function validateTopics(value: unknown, allowEmpty = false): Topic[] {
  if (!Array.isArray(value)) throw new Error('Expected a list of topics.');
  if (!allowEmpty && value.length === 0) throw new Error('Enter at least one topic to keep.');
  if (value.length > MAX_TOPICS) throw new Error(`Enter up to ${MAX_TOPICS} topics per box.`);
  const seen = new Set<string>();
  return value.map((item) => {
    const label = typeof item?.label === 'string' ? item.label.trim() : '';
    const hints = typeof item?.hints === 'string' ? item.hints.trim() : '';
    if (!label || /[:\r\n]/.test(label) || label.length > MAX_LABEL || hints.length > MAX_HINTS || /[\r\n]/.test(hints)) {
      throw new Error(`Use a category name of up to ${MAX_LABEL} characters and up to ${MAX_HINTS} characters of keywords on each line.`);
    }
    const key = label.toLowerCase();
    if (seen.has(key)) throw new Error(`“${label}” appears more than once.`);
    seen.add(key);
    return { label, hints };
  });
}

export function parseTopics(text: string, allowEmpty = false): Topic[] {
  return validateTopics(text.split(/\r?\n/).filter((line) => line.trim()).map((line) => {
    const [label, ...hints] = line.split(':');
    return { label, hints: hints.join(':') };
  }), allowEmpty);
}

export function validateTopicRules(value: unknown): TopicRules {
  if (!value || typeof value !== 'object') throw new Error('Expected topic preferences.');
  const rules = value as Partial<TopicRules>;
  const topics = validateTopics(rules.topics, true);
  const noiseTopics = validateTopics(rules.noiseTopics, true);
  if (!topics.length && !noiseTopics.length) throw new Error('Add a topic to keep or hide.');
  return { topics, noiseTopics };
}
