/** Default topics, field selection, match hints and strictness presets. */

import type { ChoiceQuestion, NoulQuestion, QuestionsMap, ScoreQuestion } from '../laya/types';
import { MODEL_BASE_URL } from '../laya/model-spec';
import type { Topic } from './topics';
import type { FeedSite, Strength } from './feed';

export type CategoryAction = 'show' | 'collapse' | 'off';

export interface CategoryConfig {
  /** Machine key used in Laya's `choice` question (e.g., `'ai_ml'`). */
  readonly id: string;
  /** Human-readable pill label (e.g., `'AI & ML'`). */
  readonly label: string;
  /** Topic description passed to the neural choice question. */
  readonly description: string;
  /** Backward-compatible boolean kept in sync with `action === 'show'`. */
  readonly enabled: boolean;
  /** Explicit routing action: `'show'` (keep in feed), `'collapse'` (Ghost Bar), or `'off'` (inactive). */
  readonly action?: CategoryAction;
  /** Emoji / short visual glyph for the minimalist UI badge. */
  readonly icon: string;
}

export function getCategoryAction(cat: CategoryConfig): CategoryAction {
  if (cat.action === 'show' || cat.action === 'collapse' || cat.action === 'off') {
    return cat.action;
  }
  return cat.enabled ? 'show' : 'collapse';
}

export interface StateFieldConfig {
  readonly text: boolean;
  readonly author: boolean;
  readonly quoted_text: boolean;
  readonly external_link: boolean;
  readonly media_context: boolean;
  readonly engagement_ratios: boolean;
  /** Optional custom field name -> static/prefix context injected into every evaluated state. */
  readonly customContextField: string;
}

export type StrictnessPreset = 'relaxed' | 'balanced' | 'ruthless';
export type BorderlineBehavior = 'ghost_pill' | 'keep_uncertain';
export type NewsSectionMode = 'smart_filter' | 'hide_completely' | 'off';

export interface ScoreWeights {
  readonly categoryWeight: number;
  readonly noulWeight: number;
  readonly densityWeight: number;
}

export interface LockInSettings {
  readonly enabled: boolean;
  readonly onboarded?: boolean;
  readonly strength?: Strength;
  readonly sites?: Record<FeedSite, boolean>;
  /** Leave X status pages and their replies unfiltered. */
  readonly skipOpenedTweets: boolean;
  readonly feedbackRevision?: number;
  readonly feedbackResetRevision?: number;
  readonly topics?: Topic[];
  readonly noiseTopics: Topic[];
  /** Reserved for a future multilingual checkpoint; this build uses English Laya. */
  readonly multilingual: boolean;
  /** Controls how X's "Today's News" / "What's happening" / Trending sections are handled. */
  readonly newsSectionMode: NewsSectionMode;
  /** Laya `minConfidence` abstention threshold in `[0.35, 0.95]`. */
  readonly minConfidence: number;
  /** Minimum composite `LockInScore` in `[0.25, 0.90]` required to show a post. */
  readonly lockInThreshold: number;
  readonly strictness: StrictnessPreset;
  readonly borderlineBehavior: BorderlineBehavior;
  readonly showSignalBadges: boolean;
  readonly categories: CategoryConfig[];
  readonly stateFields: StateFieldConfig;
  readonly categoryInstructions: string;
  readonly signalGateInstructions: string;
  readonly densityInstructions: string;
  readonly densityRubric: Record<string, string>;
  readonly weights: ScoreWeights;
  readonly whitelistedHandles: string[];
  readonly mutedHandles: string[];
  readonly modelSourceUrl: string;
}

export interface SessionStats {
  readonly postsEvaluated: number;
  readonly signalShown: number;
  readonly distractionsFiltered: number;
  readonly borderlineCount: number;
  readonly peekCount: number;
  readonly lastUpdatedAt: number;
}

export const DEFAULT_CATEGORIES: CategoryConfig[] = [
  {
    id: 'ai_ml',
    label: 'AI & ML',
    icon: '🧠',
    enabled: true,
    action: 'show',
    description:
      'AI research papers, LLM and model releases, new AI features, hands-on reviews, benchmarks, ML engineering, inference, and AI agents.',
  },
  {
    id: 'tech_software',
    label: 'Tech & Dev',
    icon: '⚙️',
    enabled: true,
    action: 'show',
    description:
      'Software engineering, programming, open-source releases, systems, hardware, semiconductors, and dev tools.',
  },
  {
    id: 'science_research',
    label: 'Science',
    icon: '🔬',
    enabled: false,
    action: 'collapse',
    description:
      'Physics, biotech, medicine, space exploration, mathematics, peer-reviewed studies, and scientific discoveries.',
  },
  {
    id: 'world_macro_news',
    label: 'World News',
    icon: '🌍',
    enabled: true,
    action: 'show',
    description:
      'Breaking global news, geopolitics, macroeconomics, central banks, policy shifts, and major factual events.',
  },
  {
    id: 'career_opportunities',
    label: 'Hiring & Jobs',
    icon: '📌',
    enabled: true,
    action: 'show',
    description: 'Concrete job openings, hiring announcements, internships, graduate roles, fellowships, application links, and recruiting opportunities. Excludes generic career advice and hustle posts.',
  },
  {
    id: 'engagement_bait',
    label: 'Engagement Bait',
    icon: '🪝',
    enabled: false,
    action: 'collapse',
    description:
      'Ragebait, vague hooks (unpopular opinion, bookmark this), platitudes, and empty thread farming.',
  },
  {
    id: 'memes_shitposts',
    label: 'Memes & Humor',
    icon: '🎭',
    enabled: false,
    action: 'collapse',
    description: 'Memes, jokes, reaction posts, shitposts, parody, and casual banter.',
  },
  {
    id: 'lifestyle_drama',
    label: 'Drama & Lifestyle',
    icon: '🍿',
    enabled: false,
    action: 'collapse',
    description:
      'Celebrity gossip, influencer drama, relationship takes, personal life updates, and sports feuds.',
  },
  {
    id: 'promo_spam',
    label: 'Promo & Shill',
    icon: '📢',
    enabled: false,
    action: 'collapse',
    description:
      'Crypto or token shilling, giveaways, affiliate spam, DM funnels, and aggressive self-promotion.',
  },
];

export const DEFAULT_STATE_FIELDS: StateFieldConfig = {
  text: true,
  author: true,
  quoted_text: true,
  external_link: true,
  media_context: false,
  engagement_ratios: false,
  customContextField: '',
};

export const DEFAULT_DENSITY_RUBRIC: Record<string, string> = {
  '1': 'Pure noise, meme, engagement bait, or spam',
  '2': 'Casual opinion, superficial reaction, or low-value commentary',
  '3': 'Moderately informative update or technical discussion',
  '4': 'Substantive news, engineering insight, or useful primary resource',
  '5': 'High-density primary source, research breakthrough, or critical world news',
};

export const STRICTNESS_PRESETS: Record<
  StrictnessPreset,
  { readonly minConfidence: number; readonly lockInThreshold: number; readonly label: string }
> = {
  relaxed: { minConfidence: 0.48, lockInThreshold: 0.42, label: 'Relaxed' },
  balanced: { minConfidence: 0.62, lockInThreshold: 0.56, label: 'Balanced' },
  ruthless: { minConfidence: 0.78, lockInThreshold: 0.72, label: 'Ruthless' },
};

export const DEFAULT_SETTINGS: LockInSettings = {
  skipOpenedTweets: false,
  noiseTopics: [],
  enabled: true,
  multilingual: false,
  newsSectionMode: 'smart_filter',
  minConfidence: STRICTNESS_PRESETS.balanced.minConfidence,
  lockInThreshold: STRICTNESS_PRESETS.balanced.lockInThreshold,
  strictness: 'balanced',
  borderlineBehavior: 'ghost_pill',
  showSignalBadges: false,
  categories: DEFAULT_CATEGORIES,
  stateFields: DEFAULT_STATE_FIELDS,
  categoryInstructions:
    'Classify this social post into the single most accurate topic or noise category.',
  signalGateInstructions:
    'Does this post offer factual important news, a useful tech or AI update (research, releases, features, or reviews), or a concrete hiring opportunity? Reject empty hype, spam, and engagement bait.',
  densityInstructions: 'Rate the information density and signal quality of this post from 1 to 5.',
  densityRubric: DEFAULT_DENSITY_RUBRIC,
  weights: {
    categoryWeight: 0.5,
    noulWeight: 0.3,
    densityWeight: 0.2,
  },
  whitelistedHandles: [],
  mutedHandles: [],
  modelSourceUrl: MODEL_BASE_URL,
};

/** Explicit one-click setup; preserves custom categories and handle lists. */
export function focusPreset(settings: LockInSettings): LockInSettings {
  const focusIds = new Set(['ai_ml', 'tech_software', 'world_macro_news', 'career_opportunities']);
  const categories = [...settings.categories];
  for (const cat of DEFAULT_CATEGORIES) {
    if (focusIds.has(cat.id) && !categories.some((item) => item.id === cat.id)) categories.push({ ...cat });
  }
  return {
    ...settings,
    categories: categories.map((cat) => ({ ...cat, enabled: focusIds.has(cat.id), action: focusIds.has(cat.id) ? 'show' : 'collapse' })),
    strictness: 'balanced',
    minConfidence: STRICTNESS_PRESETS.balanced.minConfidence,
    lockInThreshold: STRICTNESS_PRESETS.balanced.lockInThreshold,
    borderlineBehavior: 'ghost_pill',
    signalGateInstructions: DEFAULT_SETTINGS.signalGateInstructions,
    newsSectionMode: 'smart_filter',
    showSignalBadges: false,
  };
}

export const DEFAULT_STATS: SessionStats = {
  postsEvaluated: 0,
  signalShown: 0,
  distractionsFiltered: 0,
  borderlineCount: 0,
  peekCount: 0,
  lastUpdatedAt: Date.now(),
};

export interface LockInQuestions extends QuestionsMap {
  readonly category: ChoiceQuestion;
  readonly is_worth_reading: NoulQuestion;
  readonly density: ScoreQuestion;
}

/**
 * Compiles the user's live settings into the typed 3-head Laya `QuestionsMap`
 * evaluated together for each post by the active classifier.
 */
export function buildQuestionsFromSettings(settings: LockInSettings): LockInQuestions {
  const active = settings.categories.filter((cat) => getCategoryAction(cat) !== 'off');
  const choices: Record<string, string | null> = {};
  for (const cat of active) {
    choices[cat.id] = cat.description || cat.label;
  }
  // Keep the schema valid without silently reactivating excluded categories.
  if (active.length < 2) choices.other = 'Any topic outside the active categories';
  if (active.length === 0) choices.unclassified = 'Unmatched or uncertain content';

  return {
    category: {
      type: 'choice',
      instructions: settings.categoryInstructions,
      choices,
    },
    is_worth_reading: {
      type: 'noul',
      instructions: settings.signalGateInstructions,
    },
    density: {
      type: 'score',
      instructions: settings.densityInstructions,
      choices: settings.densityRubric,
    },
  };
}
