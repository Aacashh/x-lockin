import type { StateInput } from '../laya/types';
import type { FeedDecision, Strength } from './feed';
import type { Topic } from './topics';

// A plain preference can name several interests on one line. Keep the full
// label as context while also matching each independently.
function interestParts(label: string): string[] {
  const parts = label.split(/\s+(?:and|or|&)\s+|\s*[,;]\s*/i).map((part) => part.trim()).filter(Boolean).slice(0, 8);
  return parts.length > 1 ? parts : [label];
}

// Context for ambiguous, broad labels. These are embedding prompts only.
// Custom hints take precedence and never become part of other users' settings.
const context = new Map<string, string[]>([
  ['tech', ['software engineering, programming, open source, databases',
    'computer hardware, processors, semiconductors, consumer electronics']],
  ['ai', ['artificial intelligence, machine learning, neural networks',
    'large language models, generative AI, inference']],
  ['movies', ['films, cinema, directors, actors, box office']],
]);

// Match whole terms only. Preserve compound labels such as "AI research".
export function literalTopic(text: string, topics: Topic[], includeHints = false): Topic | undefined {
  const words = (value: string) => normalizeText(value).toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
  const haystack = ' ' + words(text).join(' ') + ' ';
  return topics.find(({ label, hints }) => {
    const phrases = includeHints ? [label, ...interestParts(label), ...hints.split(',')] : [label];
    return phrases.some((phrase) => {
      const tokens = words(phrase);
      if (!tokens.length || tokens.join('').length < 2) return false;
      const term = tokens.join(' ');
      if (haystack.includes(' ' + term + ' ')) return true;
      const pluralAcronym = /\b[A-Z]{2,}s$/.test(phrase.trim());
      return term.length > 2 && /[a-z]s$/.test(term) && (pluralAcronym || !/(ss|us|is|news)$/.test(term)) &&
        haystack.includes(' ' + term.slice(0, -1) + ' ');
    });
  });
}

export function topicTexts(topic: Topic): string[] {
  const full = normalizeText([topic.label, topic.hints].filter(Boolean).join('. '));
  const hints = topic.hints.split(',').map(normalizeText).filter(Boolean);
  const parts = interestParts(topic.label);
  const groups = [full];
  if (parts.length > 1) groups.push(...parts);
  if (!hints.length) {
    for (const part of parts) {
      const key = part.toLowerCase();
      groups.push(...(context.get(key === 'technology' ? 'tech' : key === 'artificial intelligence' ? 'ai' : key) ?? []));
    }
  }
  if (hints.length < 4) return [...new Set(groups)];
  const size = Math.max(2, Math.ceil(hints.length / 5));
  for (let i = 0; i < hints.length; i += size) groups.push(hints.slice(i, i + size).join(', '));
  return [...new Set(groups)];
}

export interface Example {
  id: string;
  choice: 'more' | 'less';
  vector: number[];
}
export interface RankedTopic { label: string; score: number }
export interface Calibration {
  hide: number;
  keep: number;
  collapse: Record<Strength, number>;
  plainCollapse?: Record<Strength, number>;
  feedbackSimilarity: number;
}

/** A single short label usually has lower cosine similarity than detailed hints. */
export function forInterests(config: Calibration, topics: Topic[]): Calibration {
  if (!config.plainCollapse || topics.length !== 1 || topics[0].hints.trim()) return config;
  return { ...config, collapse: config.plainCollapse };
}
export interface Scores {
  keep: RankedTopic | undefined;
  hide: RankedTopic | undefined;
  feedback: RankedTopic | undefined;
}

export function normalizeText(value: string): string {
  return value.normalize('NFKC').replace(/https?:\/\/\S+/gi, ' ').replace(/\s+/g, ' ').trim();
}

export function modelInput(state: StateInput): { text: string; primary: string } {
  const bounded = (value: unknown, limit: number) => typeof value === 'string' ? normalizeText(value.slice(0, limit)) : '';
  if (typeof state === 'string') {
    const text = bounded(state, 3000);
    return { text, primary: text };
  }
  const main = bounded(state.text, 2600);
  const link = bounded(state.external_link, 240);
  const community = bounded(state.subreddit, 80).replace(/^r\//i, '').replaceAll('_', ' ');
  const body = bounded(state.quoted_text, 450);
  const primary = [main, body, link].filter(Boolean).join(' ');
  // A subreddit name can dominate a sentence embedding even for unrelated
  // stories. Use it only to disambiguate brief titles.
  const brief = primary.split(/\s+/, 9).length <= 8;
  return { primary, text: brief && primary && community ? primary + ' ' + community : primary };
}

export function cosine(a: ArrayLike<number>, b: ArrayLike<number>): number {
  if (a.length !== b.length) return -1;
  let dot = 0;
  for (let i = 0; i < a.length; i++) dot += a[i] * b[i];
  return dot;
}

export function normalizeVector(vector: Float32Array): Float32Array {
  const length = Math.sqrt(cosine(vector, vector));
  if (!Number.isFinite(length) || length <= 0) throw new Error('The model returned an invalid embedding.');
  return vector.map((value) => value / length);
}

export function topMatch(
  vector: Float32Array, candidates: ReadonlyArray<{ label: string; vector: ArrayLike<number> }>,
): RankedTopic | undefined {
  let best: RankedTopic | undefined;
  for (const candidate of candidates) {
    const score = cosine(vector, candidate.vector);
    if (!best || score > best.score) best = { label: candidate.label, score };
  }
  return best;
}

export function decide(scores: Scores, strength: Strength, calibration: Calibration): FeedDecision {
  const { keep, hide, feedback } = scores;
  if (hide && hide.score >= calibration.hide) {
    return { verdict: 'filter', winningCategory: { label: hide.label }, reason: 'hidden_topic', canGiveFeedback: true };
  }
  if (!keep && hide && calibration.hide - hide.score <= 0.06 &&
      feedback?.label === 'less' && feedback.score >= calibration.feedbackSimilarity) {
    return { verdict: 'filter', winningCategory: { label: 'Your feedback' }, reason: 'feedback', canGiveFeedback: true };
  }
  if (!keep || keep.score >= calibration.keep) {
    return { verdict: 'keep', winningCategory: { label: keep?.label ?? 'Visible' }, canGiveFeedback: true };
  }

  const boundary = calibration.collapse[strength];
  if (feedback && feedback.score >= calibration.feedbackSimilarity && Math.abs(keep.score - boundary) <= 0.06) {
    return {
      verdict: feedback.label === 'more' ? 'keep' : 'filter',
      winningCategory: { label: 'Your feedback' }, reason: 'feedback', canGiveFeedback: true,
    };
  }
  if (keep.score < boundary) {
    return { verdict: 'filter', winningCategory: { label: 'Outside your interests' }, reason: 'outside_topics', canGiveFeedback: true };
  }
  return { verdict: 'borderline', winningCategory: { label: keep.label }, reason: 'uncertain', canGiveFeedback: true };
}
