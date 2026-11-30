export interface Batch {
  inputIds: number[][]; attentionMask: number[][];
  markerPos: number[][]; markerMask: boolean[][]; qtype: number[];
}
export interface Provider {
  runEncoder(batch: Batch): Promise<{ lastHidden: unknown }>;
  runHead(hidden: unknown, batch: Batch): Promise<{ logits: number[][]; act: number[][] }>;
}
export interface Answer {
  type: 'choice' | 'score' | 'noul'; choice?: string; score?: number; noul?: number;
  probabilities?: Record<string, number>; confidence: number; answer_confidence: number; low_confidence?: boolean;
}
export interface Result {
  model: string; answers: Record<string, Answer>;
  usage: { input_tokens: number; state_tokens?: number; truncated?: boolean; options?: Record<string, { total: number; distinct: number; tokens_per_option: number }> };
}
export class Agent {
  constructor(options: { provider: Provider; tok: import('./tokenizer.js').TokenizerLike; cfg: Record<string, unknown>; revision: string });
  predictBatch(states: unknown[], questions: Record<string, unknown>, options: { batchSize: number; maxLen: number; headMaxLen: number; minConfidence?: number }): Promise<Result[]>;
}
