import type { FeedDecision, Strength } from '../shared/feed';
import type { Example, Scores } from '../shared/semantic';
import type { TopicRules } from '../shared/topics';

export const CPU_HOST = 'src/offscreen/cpu.html';

export type CpuJob =
  | { kind: 'classify'; texts: Array<string | null>; rules: TopicRules; strength: Strength; examples: Example[]; includeScores?: boolean }
  | { kind: 'embed'; text: string };

export type CpuResult =
  | { ok: true; decisions: Array<FeedDecision | null>; scores?: Array<Scores | null>; latencyMs: number }
  | { ok: true; vector: number[] }
  | { ok: false; error: string };

export type CpuMessage =
  | { target: 'cpu'; type: 'run'; id: string; job: CpuJob }
  | { target: 'cpu'; type: 'cancel'; id: string }
  | { target: 'cpu'; type: 'status' };
