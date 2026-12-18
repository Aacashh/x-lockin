import { Encoder } from './encoder';
import type { CpuJob, CpuResult } from './cpu-protocol';
import { decide, forInterests, literalTopic, topicTexts, topMatch, type Scores } from '../shared/semantic';
import { LRUCache } from '../shared/cache';
import type { Topic } from '../shared/topics';

const embeddings = new LRUCache<string, Float32Array>(2048);
let encoder: Promise<Encoder> | undefined;
let active: string | undefined;
let cancelled = false;
const base = new URL('../', self.location.href).href;

async function run(job: CpuJob): Promise<CpuResult> {
  const started = performance.now();
  const model = await (encoder ??= Encoder.load(base));
  const embed = async (text: string) => {
    if (cancelled) throw new Error('Request cancelled.');
    const cached = embeddings.get(text);
    if (cached) return cached;
    const vector = await model.encode(text);
    embeddings.set(text, vector);
    return vector;
  };
  if (job.kind === 'embed') return { ok: true, vector: Array.from(await embed(job.text)) };
  const prepare = async (topics: Topic[]) => {
    const candidates = [];
    for (const topic of topics) {
      for (const phrase of topicTexts(topic)) {
        candidates.push({ label: topic.label, vector: await embed(phrase) });
      }
    }
    return candidates;
  };
  // The pilot was calibrated for one plain keep query at Balanced strength.
  // Keep the regular encoder for hide rules, hints and feedback.
  const pair = model.config.reranker && job.strength === 'balanced' &&
    job.rules.topics.length === 1 && !job.rules.topics[0].hints && !job.rules.noiseTopics.length
    ? model.config.reranker : undefined;
  const keep = pair ? [] : await prepare(job.rules.topics);
  const calibration = forInterests(model.config.calibration, job.rules.topics);
  const hide = await prepare(job.rules.noiseTopics);
  const feedback = job.examples.map(({ choice, vector }) => ({ label: choice, vector }));
  const decisions = [];
  const scores: Array<Scores | null> | undefined = job.includeScores ? [] : undefined;
  for (const text of job.texts) {
    if (cancelled) throw new Error('Request cancelled.');
    if (!text) { decisions.push(null); scores?.push(null); continue; }
    if (pair) {
      const label = job.rules.topics[0].label;
      const score = await model.relevance(label, text);
      const relevant = score >= pair.threshold;
      const correction = feedback.length ? topMatch(await embed(text), feedback) : undefined;
      scores?.push({ keep: { label, score }, feedback: correction, hide: undefined });
      const corrected = correction && correction.score >= calibration.feedbackSimilarity;
      const visible = corrected ? correction.label === 'more' : relevant;
      decisions.push({
        verdict: visible ? 'keep' as const : 'filter' as const,
        winningCategory: { label: corrected ? 'Your feedback' : visible ? label : 'Outside your interests' },
        reason: corrected ? 'feedback' as const : visible ? undefined : 'outside_topics' as const,
        canGiveFeedback: true,
      });
      await new Promise<void>((resolve) => setTimeout(resolve, 0));
      continue;
    }
    const vector = await embed(text);
    const ranked = { keep: topMatch(vector, keep), hide: topMatch(vector, hide), feedback: topMatch(vector, feedback) };
    scores?.push(ranked);
    const base = decide(ranked, job.strength, calibration);
    const match = base.reason === 'outside_topics' && literalTopic(text, job.rules.topics, true);
    decisions.push(match ? { verdict: 'keep' as const, winningCategory: { label: match.label }, canGiveFeedback: true } : base);
    // Let cancellation reach the worker between posts.
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
  }
  return { ok: true, decisions, scores, latencyMs: performance.now() - started };
}

self.onmessage = (event: MessageEvent<{ id: string; job?: CpuJob }>) => {
  const { id, job } = event.data;
  if (!job) { if (id === active) cancelled = true; return; }
  active = id;
  cancelled = false;
  void run(job).then(
    (result) => self.postMessage({ id, result }),
    (error: unknown) => self.postMessage({ id, result: { ok: false, error: error instanceof Error ? error.message : 'Inference failed.' } }),
  ).finally(() => { active = undefined; });
};
