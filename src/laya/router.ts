/**
 * @fileoverview Zero-dependency Script & Language Router mirroring Laya's
 * multilingual checkpoint routing (`english` ModernBERT-large vs `multilingual` mmBERT-base).
 *
 * INTERVIEW ARCHITECTURE NOTE:
 * Running a 421M English-specialized ModernBERT checkpoint on Japanese, Hindi, or
 * Arabic posts yields poor tokenization efficiency and degraded calibration.
 * Before inference runs, Laya's router inspects Unicode codepoint blocks and high-signal
 * Latin-script diacritics/stopwords in <0.05ms to decide whether to route the state
 * to the `multilingual` checkpoint (100+ languages) or keep it on `english`.
 */

import type { ModelPreset, RoutingDiagnostics } from './types';

interface ScriptProfile {
  readonly script: string;
  readonly defaultLang: string;
  readonly count: number;
}

const SCRIPT_RANGES: ReadonlyArray<{
  readonly name: string;
  readonly lang: string;
  readonly regex: RegExp;
}> = [
  { name: 'Hiragana/Katakana', lang: 'ja', regex: /[\u3040-\u30FF]/g },
  { name: 'Hangul', lang: 'ko', regex: /[\uAC00-\uD7AF\u1100-\u11FF]/g },
  { name: 'Han/CJK', lang: 'zh', regex: /[\u4E00-\u9FFF]/g },
  { name: 'Devanagari', lang: 'hi', regex: /[\u0900-\u097F]/g },
  { name: 'Arabic', lang: 'ar', regex: /[\u0600-\u06FF]/g },
  { name: 'Cyrillic', lang: 'ru', regex: /[\u0400-\u04FF]/g },
  { name: 'Greek', lang: 'el', regex: /[\u0370-\u03FF]/g },
  { name: 'Thai', lang: 'th', regex: /[\u0E00-\u0E7F]/g },
];

const LATIN_LANG_HINTS: ReadonlyArray<{
  readonly lang: string;
  readonly markers: RegExp;
}> = [
  {
    lang: 'es',
    markers: /[¿¡ñáéíóúü]|\b(el|la|los|las|que|para|por|una|con|sobre|inteligencia|noticias)\b/gi,
  },
  {
    lang: 'fr',
    markers: /[àâçéèêëîïôûùüÿœ]|\b(le|la|les|des|une|dans|pour|avec|sur|intelligence|nouvelles)\b/gi,
  },
  {
    lang: 'de',
    markers: /[äöüß]|\b(der|die|das|und|mit|für|ein|eine|nicht|wissenschaft|nachrichten)\b/gi,
  },
  {
    lang: 'pt',
    markers: /[ãõçáéíóú]|\b(não|para|com|uma|sobre|inteligência|tecnologia|notícias)\b/gi,
  },
];

function stripUrlsAndHandles(text: string): string {
  return text
    .replace(/https?:\/\/\S+/g, ' ')
    .replace(/@[A-Za-z0-9_]+/g, ' ')
    .trim();
}

/**
 * Inspects text Unicode script + Latin stopword cues to determine language & checkpoint.
 */
export function routeLanguage(
  rawText: string,
  options: {
    readonly multilingualEnabled?: boolean;
    readonly forcedModel?: ModelPreset;
    readonly langHint?: string;
  } = {},
): RoutingDiagnostics {
  const cleaned = stripUrlsAndHandles(rawText);

  // 1. Check non-Latin Unicode scripts first (fastest & unambiguous)
  let topNonLatin: ScriptProfile | null = null;
  for (const spec of SCRIPT_RANGES) {
    const matches = cleaned.match(spec.regex);
    const count = matches ? matches.length : 0;
    if (count > 0 && (!topNonLatin || count > topNonLatin.count)) {
      topNonLatin = { script: spec.name, defaultLang: spec.lang, count };
    }
  }

  let detectedLang = options.langHint ?? 'en';
  let script = 'Latin';

  if (topNonLatin && topNonLatin.count >= 2) {
    detectedLang = topNonLatin.defaultLang;
    script = topNonLatin.script;
  } else if (!options.langHint && cleaned.length > 0) {
    // Check common non-English Latin languages via diacritics + high-frequency function words
    let bestHits = 0;
    for (const hint of LATIN_LANG_HINTS) {
      const hits = cleaned.match(hint.markers)?.length ?? 0;
      // Require >= 2 markers so English tweets mentioning one loanword stay 'en'
      if (hits >= 2 && hits > bestHits) {
        bestHits = hits;
        detectedLang = hint.lang;
      }
    }
  }

  // 2. Decide checkpoint based on explicit override vs multilingual toggle
  if (options.forcedModel) {
    return {
      detectedLang,
      script,
      selectedCheckpoint: options.forcedModel,
      reason: `Explicit model override (${options.forcedModel})`,
    };
  }

  if (options.multilingualEnabled) {
    if (detectedLang !== 'en') {
      return {
        detectedLang,
        script,
        selectedCheckpoint: 'multilingual',
        reason: `Non-English ${script} (${detectedLang}) routed to mmBERT multilingual checkpoint`,
      };
    }
    return {
      detectedLang: 'en',
      script,
      selectedCheckpoint: 'multilingual',
      reason: 'Multilingual mode active; using unified 100+ language checkpoint',
    };
  }

  return {
    detectedLang,
    script,
    selectedCheckpoint: 'english',
    reason:
      detectedLang === 'en'
        ? 'English input routed to ModernBERT-large checkpoint'
        : `Detected ${detectedLang} (${script}); multilingual toggle is OFF so using English fast checkpoint`,
  };
}
