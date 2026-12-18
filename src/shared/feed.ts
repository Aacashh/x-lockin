import type { StateInput } from '../laya/types';
import type { TopicRules } from './topics';

export type FeedSite = 'twitter' | 'reddit';
export type Strength = 'relaxed' | 'balanced' | 'strict';
export type FeedbackChoice = 'more' | 'less' | 'undo';

export interface FeedDecision {
  verdict: 'keep' | 'filter' | 'borderline';
  winningCategory: { label: string };
  reason?: 'hidden_topic' | 'outside_topics' | 'uncertain' | 'unsupported_language' | 'insufficient_text' | 'feedback';
  canGiveFeedback?: boolean;
}

export interface FeedBatch {
  decisions: Array<FeedDecision | null>;
  latencyMs: number;
}

export type FeedMessage =
  | { type: 'X_LOCKIN_CLASSIFY'; states: readonly StateInput[]; rules?: TopicRules; strength?: Strength }
  | { type: 'X_LOCKIN_CLIENT_VISIBILITY'; active: boolean }
  | { type: 'X_LOCKIN_GET_STATE' | 'X_LOCKIN_RESET_FEEDBACK' | 'X_LOCKIN_RETRY_MODEL' }
  | { type: 'X_LOCKIN_SAVE_RULES'; rules: TopicRules; finishSetup?: boolean; strength?: Strength; sites?: Record<FeedSite, boolean>; enabled?: boolean; skipOpenedTweets?: boolean }
  | { type: 'X_LOCKIN_SET_ENABLED'; enabled: boolean }
  | { type: 'X_LOCKIN_SET_STRENGTH'; strength: Strength }
  | { type: 'X_LOCKIN_SET_SITE'; site: FeedSite; enabled: boolean }
  | { type: 'X_LOCKIN_FEEDBACK'; state: StateInput; postId: string; choice: FeedbackChoice };

export const STRENGTHS = ['relaxed', 'balanced', 'strict'] as const;

/** X uses both /handle/status/id and /i/web/status/id for detail views. */
export function isXStatusPath(pathname: string): boolean {
  return /^\/(?:[^/]+|i\/web)\/status\/\d+(?:\/|$)/i.test(pathname);
}

export function siteFromUrl(url: string | undefined): FeedSite | undefined {
  try {
    const { protocol, hostname } = new URL(url ?? '');
    if (protocol !== 'https:') return;
    if (hostname === 'x.com' || hostname === 'twitter.com') return 'twitter';
    if (hostname === 'reddit.com' || hostname === 'www.reddit.com') return 'reddit';
  } catch {
    return;
  }
  return undefined;
}
