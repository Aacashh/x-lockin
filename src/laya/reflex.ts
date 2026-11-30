/**
 * Local keyword scorer with Laya-shaped choice/noul/score output.
 * These scores are heuristics, not trained or calibrated neural probabilities.
 * This module never performs ONNX inference; loading weights cannot change that.
 */

import {
  answerConfidence,
  applyAbstentionGate,
  expectedScore,
  normalizedEntropyConfidence,
  softmax,
} from './math';
import type {
  ChoiceAnswer,
  ChoiceMap,
  ChoiceQuestion,
  MinConfidenceThreshold,
  NoulAnswer,
  NoulQuestion,
  QuestionSchema,
  QuestionsMap,
  RoutingDiagnostics,
  ScoreAnswer,
  ScoreQuestion,
  StateInput,
  AnswersForQuestions,
} from './types';

interface ExtractedSignals {
  readonly fullText: string;
  readonly lowerText: string;
  readonly tokens: string[];
  readonly tokenSet: Set<string>;
  readonly charCount: number;
  readonly wordCount: number;
  readonly hasPrimarySourceUrl: boolean;
  readonly hasUrl: boolean;
  readonly numericFactHits: number;
  readonly baitPatternHits: number;
  readonly promoPatternHits: number;
  readonly memeSlangHits: number;
  readonly uppercaseRatio: number;
  readonly exclamationCount: number;
}

const STOP_WORDS = new Set([
  'the', 'a', 'an', 'and', 'or', 'but', 'in', 'on', 'at', 'to', 'for', 'of', 'with',
  'by', 'from', 'is', 'are', 'was', 'were', 'be', 'been', 'this', 'that', 'these',
  'those', 'it', 'its', 'as', 'if', 'about', 'into', 'than', 'then', 'so', 'such',
  'not', 'no', 'yes', 'all', 'any', 'can', 'will', 'just', 'more', 'most', 'other',
  'new', 'your', 'you', 'we', 'they', 'he', 'she', 'their', 'our', 'my', 'me',
  'has', 'have', 'had', 'do', 'does', 'did', 'what', 'which', 'who', 'when', 'where',
  'how', 'why', 'post', 'tweet', 'posts', 'tweets', 'related', 'news', 'content',
]);

/**
 * Curated multilingual priors for the default taxonomy IDs.
 * User-edited descriptions and newly added custom categories automatically blend
 * with dynamic token matching from their own label + description text.
 */
const CATEGORY_PRIORS: Record<
  string,
  { readonly strong: readonly string[]; readonly medium: readonly string[]; readonly regex?: RegExp }
> = {
  career_opportunities: {
    strong: ['hiring', 'job opening', 'open roles', 'we are hiring', "we're hiring", 'apply now', 'internship', 'internships', 'fellowship', 'graduate role', 'vacancy', 'vacancies', 'recruiting'],
    medium: ['recruiter', 'careers', 'position', 'salary', 'remote', 'full-time', 'part-time', 'applications', 'intern', 'recruitment'],
    regex: /\b(hiring|internships?|fellowships?|vacanc(?:y|ies)|job openings?|open roles?|join our team|apply (?:here|now)|careers\.)\b/i,
  },
  ai_ml: {
    strong: [
      'llm', 'llms', 'gpt', 'claude', 'gemini', 'llama', 'mistral', 'qwen', 'deepseek',
      'openai', 'anthropic', 'deepmind', 'huggingface', 'transformer', 'transformers',
      'neural', 'diffusion', 'benchmark', 'evals', 'finetune', 'rlhf', 'inference',
      'weights', 'arxiv', 'token', 'tokens', 'agentic', 'rag', 'embeddings', 'pytorch',
      'onnx', 'webgpu', 'cuda', 'tensor', 'modernbert', 'attention', 'multimodal',
      '人工知能', '生成ai', '機械学習', 'inteligencia artificial', 'ia', 'machine learning',
    ],
    medium: [
      'ai', 'ml', 'model', 'models', 'agent', 'agents', 'reasoning', 'training',
      'dataset', 'gpu', 'vram', 'quantization', 'alignment', 'synthetic', 'prompt',
      'robotics', 'autonomous', 'vision', 'speech', 'paper', 'preprint', 'sota',
    ],
    regex: /\b(llm|rag|rlhf|rlcd|sota|vram|onnx|cuda|gpt-?\d|o[134]-mini|arxiv\.org)\b/i,
  },
  tech_software: {
    strong: [
      'typescript', 'javascript', 'rust', 'golang', 'python', 'kubernetes', 'docker',
      'postgres', 'sqlite', 'linux', 'compiler', 'open-source', 'opensource', 'github',
      'webassembly', 'wasm', 'latency', 'throughput', 'distributed', 'microservices',
      'frontend', 'backend', 'api', 'sdk', 'database', 'kernel', 'chromium', 'browser',
      'semiconductor', 'tsmc', 'nvidia', 'amd', 'arm64', 'riscv', 'cybersecurity',
      'ソフトウェア', 'プログラミング', 'desarrollo', 'tecnología', 'código',
    ],
    medium: [
      'code', 'coding', 'software', 'engineer', 'engineering', 'developer', 'devops',
      'architecture', 'refactor', 'deploy', 'cloud', 'server', 'cli', 'repo', 'release',
      'v1', 'v2', 'patch', 'bug', 'memory', 'cache', 'tech', 'startup', 'hardware',
    ],
    regex: /\b(github\.com|gitlab\.com|npm|cargo|pip|v\d+\.\d+|localhost|http\/\d|cve-\d+)\b/i,
  },
  science_research: {
    strong: [
      'physics', 'quantum', 'fusion', 'astronomy', 'nasa', 'spacex', 'telescope', 'jwst',
      'exoplanet', 'biology', 'biotech', 'crispr', 'genome', 'protein', 'neuroscience',
      'clinical', 'trial', 'vaccine', 'cancer', 'chemistry', 'superconductor', 'battery',
      'climate', 'glacier', 'archaeology', 'theorem', 'mathematics', 'peer-reviewed',
      'nature.com', 'science.org', 'lancet', '科学', '研究', '宇宙', 'ciencia', 'estudio',
    ],
    medium: [
      'study', 'research', 'researchers', 'scientists', 'discovery', 'experiment',
      'laboratory', 'journal', 'published', 'findings', 'molecule', 'particle',
      'orbit', 'rocket', 'mars', 'lunar', 'solar', 'medical', 'brain', 'cells',
    ],
    regex: /\b(nature\.com|science\.org|cell\.com|nejm\.org|nasa\.gov|esa\.int|p\s*<\s*0\.0\d)\b/i,
  },
  world_macro_news: {
    strong: [
      'reuters', 'apnews', 'bbc', 'bloomberg', 'ft.com', 'wsj', 'economist',
      'geopolitics', 'parliament', 'senate', 'congress', 'treaty', 'ceasefire',
      'sanctions', 'tariffs', 'central bank', 'federal reserve', 'inflation', 'gdp',
      'interest rate', 'election', 'supreme court', 'un', 'nato', 'eu', 'antitrust',
      'regulation', 'policy', 'ministry', 'embassy', '国際ニュース', '経済', 'noticias',
    ],
    medium: [
      'breaking', 'official', 'announced', 'report', 'reports', 'government',
      'economy', 'economic', 'trade', 'energy', 'oil', 'markets', 'recession',
      'diplomatic', 'summit', 'global', 'world', 'crisis', 'budget', 'bill', 'law',
    ],
    regex: /\b(reuters\.com|apnews\.com|bbc\.com|bloomberg\.com|ft\.com|cpi|gdp|fomc)\b/i,
  },
  engagement_bait: {
    strong: [
      'unpopular opinion', 'hot take', 'bookmark this', 'thank me later', 'read that again',
      'let that sink in', 'agree or disagree', 'what is your excuse', 'nobody talks about',
      'most people miss', 'stop scrolling', '100% agree', 'ratio', 'ragebait',
      'controversial take', 'change my mind', 'thread 🧵', 'a thread:', 'you are not ready',
      'drop your', 'comment below', 'repost if', 'like if you',
    ],
    medium: [
      'honestly', 'literally', 'imagine', 'wake up', 'overrated', 'underrated',
      'insane', 'wild', 'crazy', 'everyone', 'nobody', 'always', 'never', 'truth',
      'mindset', 'grind', 'hustle', 'rich', 'wealth', 'secret', 'hack', 'hacks',
    ],
    regex: /(unpopular opinion|hot take|bookmark this|let that sink in|agree\??$|🧵|👇)/i,
  },
  memes_shitposts: {
    strong: [
      'shitpost', 'meme', 'memes', 'lmao', 'lmfao', 'rofl', 'bruh', 'brooo', 'skibidi',
      'delulu', 'fr fr', 'ngl', 'iykyk', 'me irl', 'pov:', 'nobody:', 'lowkey',
      'deadass', 'copium', 'hopium', 'goated', 'sus', 'clown', '😂', '💀', '😭', '🤡',
    ],
    medium: [
      'lol', 'haha', 'hahaha', 'omg', 'wtf', 'bro', 'dude', 'funny', 'joke',
      'hilarious', 'vibes', 'mood', 'crying', 'screaming', 'real', 'based', 'cringe',
    ],
    regex: /(😂{2,}|💀{2,}|😭{2,}|^pov:|\blmao\b|\blmfao\b|\bbruh\b)/i,
  },
  lifestyle_drama: {
    strong: [
      'drama', 'beef', 'canceled', 'cancelled', 'gossip', 'celebrity', 'celebrities',
      'kardashian', 'relationship', 'dating', 'breakup', 'boyfriend', 'girlfriend',
      'marriage', 'divorce', 'outfit', 'ootd', 'gym', 'workout', 'brunch', 'vacation',
      'selfie', 'horoscope', 'astrology', 'zodiac', 'reality tv', 'influencer',
      'taylor swift', 'entertainment · trending', 'sports · trending', 'music · trending',
      'celebrities · trending', 'pop · trending', 'fashion · trending', 'nba', 'nfl',
      'premier league', 'champions league', 'ufc', 'wwe', 'fifa', 'touchdown',
      'box office', 'billboard', 'grammys', 'oscars', 'met gala', 'fanbase', 'stans',
    ],
    medium: [
      'vibe', 'morning', 'night', 'coffee', 'dinner', 'party', 'weekend', 'love',
      'hate', 'toxic', 'red flag', 'green flag', 'friends', 'family', 'mood', 'tea',
      'drama', 'match', 'score', 'jersey', 'fans', 'concert', 'album', 'tour',
      'entertainment', 'sports', 'hollywood', 'actor', 'actress', 'singer', 'rapper',
      'playoffs', 'tournament', 'coach', 'referee', 'halftime',
    ],
    regex: /\b(entertainment\s*·\s*trending|sports\s*·\s*trending|music\s*·\s*trending|celebrities\s*·\s*trending|nba|nfl|ufc|wwe|billboard)\b/i,
  },
  promo_spam: {
    strong: [
      'giveaway', 'airdrop', 'presale', 'whitelist', 'tokenomics', 'memecoin', '100x',
      '1000x', 'promo code', 'discount', 'limited offer', 'dm me', 'link in bio',
      'sign up now', 'free guide', 'grab yours', 'drop your email', 'affiliate',
      'sponsored', 'waitlist', 'crypto pump', 'solana gem', 'ca:', 'referral',
    ],
    medium: [
      'buy', 'sell', 'launch', 'launched', 'saas', 'producthunt', 'subscribe',
      'newsletter', 'course', 'ebook', 'free', 'win', 'winner', 'claim', 'earn',
      'passive income', 'roi', 'discount', 'offer', 'check out my',
    ],
    regex: /(link in bio|dm me|\$\d+[kKmM]\/mo|100x|airdrop|presale|use code)/i,
  },
};

const PRIMARY_SOURCE_DOMAINS =
  /\b(arxiv\.org|github\.com|huggingface\.co|nature\.com|science\.org|reuters\.com|apnews\.com|bbc\.com|bloomberg\.com|ft\.com|acm\.org|ieee\.org|nist\.gov|nasa\.gov|mit\.edu|stanford\.edu|openai\.com|anthropic\.com|deepmind\.google)\b/i;

const BAIT_PATTERNS =
  /(unpopular opinion|hot take|bookmark this|let that sink in|read that again|stop scrolling|nobody talks about|agree\?|change my mind|you(?:'|’)re doing it wrong|here(?:'|’)s why:|👇|🧵)/gi;

const PROMO_PATTERNS =
  /(link in bio|dm me|drop your|reply ["']|comment ["']|use code|giveaway|airdrop|presale|100x|waitlist|limited spots|passive income)/gi;

const MEME_SLANG_PATTERNS =
  /(\blmao\b|\blmfao\b|\bbruh\b|\bdeadass\b|\bfr fr\b|\biykyk\b|^pov:|😂|💀|🤡)/gi;

/**
 * Serializes any `StateInput` deterministically into a readable string, preserving
 * structured field names (just as Laya serializes dict states before tokenization).
 */
export function serializeState(state: StateInput): string {
  if (typeof state === 'string') return state.trim();
  const parts: string[] = [];
  for (const key of Object.keys(state).sort()) {
    const val = state[key];
    if (val === undefined || val === null || val === '') continue;
    if (typeof val === 'object') {
      parts.push(`${key}: ${JSON.stringify(val)}`);
    } else {
      parts.push(`${key}: ${String(val)}`);
    }
  }
  return parts.join('\n');
}

function tokenize(text: string): string[] {
  const matches = text.toLowerCase().match(/[\p{L}\p{N}_-]+/gu);
  return matches ?? [];
}

function extractSignals(serialized: string): ExtractedSignals {
  const lowerText = serialized.toLowerCase();
  const tokens = tokenize(serialized);
  const tokenSet = new Set(tokens);

  const letters = serialized.match(/[A-Za-z]/g) ?? [];
  const upperLetters = serialized.match(/[A-Z]/g) ?? [];
  const uppercaseRatio = letters.length > 0 ? upperLetters.length / letters.length : 0;

  const exclamationCount = (serialized.match(/!/g) ?? []).length;
  const hasUrl = /https?:\/\/|www\.|\.[a-z]{2,4}\//i.test(serialized);
  const hasPrimarySourceUrl = PRIMARY_SOURCE_DOMAINS.test(serialized);
  const numericFactHits = (serialized.match(/\b\d+(\.\d+)?(%|x|ms|gb|tb|mb|b|m|k|fps|hz|nm)?\b/gi) ?? []).length;
  const baitPatternHits = (serialized.match(BAIT_PATTERNS) ?? []).length;
  const promoPatternHits = (serialized.match(PROMO_PATTERNS) ?? []).length;
  const memeSlangHits = (serialized.match(MEME_SLANG_PATTERNS) ?? []).length;

  return {
    fullText: serialized,
    lowerText,
    tokens,
    tokenSet,
    charCount: serialized.length,
    wordCount: tokens.length,
    hasPrimarySourceUrl,
    hasUrl,
    numericFactHits,
    baitPatternHits,
    promoPatternHits,
    memeSlangHits,
    uppercaseRatio,
    exclamationCount,
  };
}

function normalizeChoicesMap(choices: readonly string[] | ChoiceMap): ChoiceMap {
  if (Array.isArray(choices)) {
    const map: ChoiceMap = {};
    for (const label of choices) {
      map[label] = null;
    }
    return map;
  }
  return choices as ChoiceMap;
}

function scoreDynamicDescription(
  signals: ExtractedSignals,
  label: string,
  description: string | null,
): number {
  const descriptorText = `${label.replace(/[_-]+/g, ' ')} ${description ?? ''}`;
  const keywords = tokenize(descriptorText).filter((t) => t.length >= 2 && !STOP_WORDS.has(t));
  if (keywords.length === 0) return 0;

  let hits = 0;
  for (const kw of keywords) {
    if (signals.tokenSet.has(kw)) {
      hits += 1.0;
    } else if (kw.length >= 5 && signals.lowerText.includes(kw)) {
      hits += 0.65;
    }
  }

  // Normalize gently so longer user descriptions don't overpower concise ones
  return Math.min(4.8, (hits / Math.sqrt(keywords.length)) * 2.6);
}

function scoreChoiceLogit(
  signals: ExtractedSignals,
  label: string,
  description: string | null,
  multilingualBonus: number,
): number {
  let logit = 0.05; // Small baseline bias

  // 1. Dynamic overlap with label + user-edited description (works for ANY custom category)
  logit += scoreDynamicDescription(signals, label, description);

  // 2. Built-in calibrated priors when label matches standard archetype
  const prior = CATEGORY_PRIORS[label];
  if (prior) {
    for (const term of prior.strong) {
      if (term.includes(' ') || /[^\x00-\x7F]/.test(term)) {
        if (signals.lowerText.includes(term.toLowerCase())) logit += 1.45;
      } else if (signals.tokenSet.has(term.toLowerCase())) {
        logit += 1.45;
      }
    }
    for (const term of prior.medium) {
      if (term.includes(' ')) {
        if (signals.lowerText.includes(term.toLowerCase())) logit += 0.6;
      } else if (signals.tokenSet.has(term.toLowerCase())) {
        logit += 0.6;
      }
    }
    if (prior.regex && prior.regex.test(signals.fullText)) {
      logit += 1.3;
    }
  }

  // 3. Structural modifiers for signal vs noise categories
  const isSignalBucket =
    label === 'ai_ml' ||
    label === 'tech_software' ||
    label === 'science_research' ||
    label === 'world_macro_news' ||
    label === 'career_opportunities';

  if (isSignalBucket) {
    if (signals.hasPrimarySourceUrl) logit += 0.9;
    if (signals.numericFactHits >= 2 && signals.wordCount >= 12) logit += 0.45;
    if (signals.baitPatternHits > 0) logit -= 0.7;
    if (signals.memeSlangHits > 0) logit -= 0.6;
  }

  if (label === 'engagement_bait' && signals.baitPatternHits > 0) {
    logit += 1.8 * Math.min(2, signals.baitPatternHits);
  }
  if (label === 'promo_spam' && signals.promoPatternHits > 0) {
    logit += 1.9 * Math.min(2, signals.promoPatternHits);
  }
  if (label === 'memes_shitposts') {
    if (signals.memeSlangHits > 0) logit += 1.8 * Math.min(2, signals.memeSlangHits);
    if (signals.wordCount <= 6 && !signals.hasPrimarySourceUrl) logit += 0.65;
  }

  // Subtle calibration bump when multilingual checkpoint routing handles non-English text
  if (multilingualBonus > 0 && logit > 0.3) {
    logit += multilingualBonus;
  }

  return logit;
}

function evaluateChoiceQuestion(
  signals: ExtractedSignals,
  question: ChoiceQuestion,
  routing: RoutingDiagnostics,
  minConfidence?: MinConfidenceThreshold,
): ChoiceAnswer {
  const choicesMap = normalizeChoicesMap(question.choices);
  const labels = Object.keys(choicesMap);
  const multilingualBonus =
    routing.selectedCheckpoint === 'multilingual' && routing.detectedLang !== 'en' ? 0.25 : 0;

  const logits = labels.map((label) =>
    scoreChoiceLogit(signals, label, choicesMap[label], multilingualBonus),
  );

  // Temperature = 0.48 sharpens clear topical matches across 8-12 category spaces
  // while keeping genuinely unmatched inputs near-uniform for abstention gating.
  const probsArray = softmax(logits, 0.48);
  const probabilities: Record<string, number> = {};

  let bestIdx = 0;
  for (let i = 0; i < labels.length; i++) {
    probabilities[labels[i]] = probsArray[i];
    if (probsArray[i] > probsArray[bestIdx]) {
      bestIdx = i;
    }
  }

  const ansConf = answerConfidence(probsArray);
  const entConf = normalizedEntropyConfidence(probsArray);
  const abstention = applyAbstentionGate(ansConf, minConfidence, labels.length);

  return {
    type: 'choice',
    choice: labels[bestIdx],
    probabilities,
    confidence: entConf,
    answer_confidence: ansConf,
    ...abstention,
  };
}

function computeSignalDensityScalar(signals: ExtractedSignals, extraInstructions: string): number {
  let score = 2.6; // Neutral baseline in [1, 5]

  if (signals.hasPrimarySourceUrl) score += 1.1;
  else if (signals.hasUrl) score += 0.35;

  if (signals.wordCount >= 28) score += 0.55;
  else if (signals.wordCount >= 14) score += 0.25;
  else if (signals.wordCount <= 5) score -= 0.8;

  if (signals.numericFactHits >= 2) score += 0.45;
  if (signals.baitPatternHits > 0) score -= 1.05 * Math.min(2, signals.baitPatternHits);
  if (signals.promoPatternHits > 0) score -= 1.2 * Math.min(2, signals.promoPatternHits);
  if (signals.memeSlangHits > 0) score -= 1.1 * Math.min(2, signals.memeSlangHits);
  if (signals.uppercaseRatio > 0.45 && signals.charCount > 15) score -= 0.6;
  if (signals.exclamationCount >= 3) score -= 0.4;

  // Incorporate alignment with any custom user instructions keywords
  const instructionTokens = tokenize(extraInstructions).filter(
    (t) => t.length >= 4 && !STOP_WORDS.has(t),
  );
  let customMatches = 0;
  for (const t of instructionTokens) {
    if (signals.tokenSet.has(t)) customMatches++;
  }
  if (customMatches > 0) {
    score += Math.min(0.6, customMatches * 0.2);
  }

  // Factor in domain signal from built-in technical/news/science priors
  let domainBoost = 0;
  for (const signalKey of ['ai_ml', 'tech_software', 'science_research', 'world_macro_news', 'career_opportunities']) {
    const prior = CATEGORY_PRIORS[signalKey];
    for (const term of prior.strong) {
      if (signals.lowerText.includes(term.toLowerCase())) {
        domainBoost += 0.35;
      }
    }
  }
  score += Math.min(1.1, domainBoost);

  return Math.min(5.0, Math.max(1.0, score));
}

function evaluateNoulQuestion(
  signals: ExtractedSignals,
  question: NoulQuestion,
  minConfidence?: MinConfidenceThreshold,
): NoulAnswer {
  const density = computeSignalDensityScalar(signals, question.instructions);
  // Map [1, 5] density around midpoint 2.85 to calibrated yes/no logit
  const zYes = (density - 2.85) * 1.45;
  const probs = softmax([zYes, -zYes], 1.0);
  const yesProb = probs[0];
  const noProb = probs[1];
  const ansConf = Math.max(yesProb, noProb);
  const abstention = applyAbstentionGate(ansConf, minConfidence, 2);

  return {
    type: 'noul',
    answer: yesProb >= 0.5 ? 'yes' : 'no',
    yes_prob: yesProb,
    no_prob: noProb,
    probabilities: {
      yes: yesProb,
      no: noProb,
    },
    confidence: ansConf,
    answer_confidence: ansConf,
    ...abstention,
  };
}

function evaluateScoreQuestion(
  signals: ExtractedSignals,
  question: ScoreQuestion,
  minConfidence?: MinConfidenceThreshold,
): ScoreAnswer {
  const keys = Object.keys(question.choices);
  const scalar = computeSignalDensityScalar(signals, question.instructions);

  // Build smooth Gaussian logits over the ordered rubric levels + rubric description match
  const logits = keys.map((key) => {
    const numeric = Number.parseFloat(key);
    const dist = Number.isNaN(numeric) ? 2 : Math.abs(numeric - scalar);
    const descBoost = scoreDynamicDescription(signals, key, question.choices[key]) * 0.25;
    return -0.95 * dist * dist + descBoost;
  });

  const probsArray = softmax(logits, 0.85);
  const probabilities: Record<string, number> = {};
  let bestIdx = 0;

  for (let i = 0; i < keys.length; i++) {
    probabilities[keys[i]] = probsArray[i];
    if (probsArray[i] > probsArray[bestIdx]) {
      bestIdx = i;
    }
  }

  const winningKey = keys[bestIdx];
  const ansConf = answerConfidence(probsArray);
  const entConf = normalizedEntropyConfidence(probsArray);
  const expScore = expectedScore(probabilities);
  const abstention = applyAbstentionGate(ansConf, minConfidence, keys.length);

  return {
    type: 'score',
    choice: winningKey,
    numeric_score: Number.parseFloat(winningKey) || expScore,
    expected_score: expScore,
    probabilities,
    confidence: entConf,
    answer_confidence: ansConf,
    ...abstention,
  };
}

/**
 * Executes all questions in parallel over a single serialized `state` in `< 1ms`.
 */
export function runReflexPrediction<Q extends QuestionsMap>(
  state: StateInput,
  questions: Q,
  routing: RoutingDiagnostics,
  options: { readonly minConfidence?: MinConfidenceThreshold; readonly maxLen?: number } = {},
): {
  answers: AnswersForQuestions<Q>;
  stateTokens: number;
  promptTokens: number;
  truncated: boolean;
} {
  const maxChars = (options.maxLen ?? 512) * 4;
  const rawSerialized = serializeState(state);
  const truncated = rawSerialized.length > maxChars;
  const clipped = truncated ? rawSerialized.slice(0, maxChars) : rawSerialized;
  const signals = extractSignals(clipped);

  const answers: Record<string, unknown> = {};
  let promptCharCount = 0;

  for (const [qId, qSchema] of Object.entries(questions) as Array<[string, QuestionSchema]>) {
    promptCharCount += qSchema.instructions.length;
    if (qSchema.type === 'choice') {
      answers[qId] = evaluateChoiceQuestion(signals, qSchema, routing, options.minConfidence);
    } else if (qSchema.type === 'noul') {
      answers[qId] = evaluateNoulQuestion(signals, qSchema, options.minConfidence);
    } else if (qSchema.type === 'score') {
      answers[qId] = evaluateScoreQuestion(signals, qSchema, options.minConfidence);
    }
  }

  return {
    answers: answers as AnswersForQuestions<Q>,
    stateTokens: Math.max(1, Math.ceil(clipped.length / 4)),
    promptTokens: Math.max(1, Math.ceil(promptCharCount / 4)),
    truncated,
  };
}
