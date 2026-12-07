'use strict';

const aiModel = require('../ai-model');

const TARGET_LANGUAGES = {
  zh: '简体中文',
  en: 'English',
  ja: '日本語',
  ko: '한국어',
  es: 'Español',
  fr: 'Français',
  de: 'Deutsch',
};

function languageLabel(code) {
  return TARGET_LANGUAGES[code] || TARGET_LANGUAGES.en;
}

/* Batch-translate an array of text segments using the user's configured AI model.
 * Preserves 1-to-1 array alignment via JSON array output with clean fallback parsing. */
async function translateSegments(modelOrFn, segments, targetLang, { allowPrivate = true, kind = 'text' } = {}) {
  const list = (segments || []).map(s => String(s || '').trim());
  if (!list.length) return [];
  const langName = languageLabel(targetLang);
  const system = kind === 'podcast'
    ? `You are a precise bilingual podcast subtitle translator. Translate each numbered subtitle cue into natural, concise ${langName}. Return ONLY a valid JSON array of strings with the exact same length and order as the input array. Do not add markdown fences or extra commentary.`
    : `You are a literary translator for language learners. Translate each paragraph into natural, accurate, idiomatic ${langName} suitable for reading alongside the original text. Return ONLY a valid JSON array of strings with the exact same length and order as the input array. Do not add markdown fences or extra commentary.`;

  const prompt = JSON.stringify(list);
  const messages = [
    { role: 'system', content: system },
    { role: 'user', content: prompt },
  ];
  const res = typeof modelOrFn === 'function'
    ? await modelOrFn(messages, 3072)
    : await aiModel.complete(modelOrFn, messages, { allowPrivate, maxTokens: 3072, timeoutMs: 60000 });

  const raw = String((res && (res.text ?? res.content)) || '').trim();
  const parsed = extractJsonArray(raw);
  if (Array.isArray(parsed) && parsed.length === list.length) {
    return parsed.map(x => String(x == null ? '' : x).trim());
  }
  // Auto-split retry if a large batch got truncated or returned fewer items than requested
  if (list.length >= 6) {
    const mid = Math.ceil(list.length / 2);
    const left = await translateSegments(modelOrFn, list.slice(0, mid), targetLang, { allowPrivate, kind });
    const right = await translateSegments(modelOrFn, list.slice(mid), targetLang, { allowPrivate, kind });
    return left.concat(right);
  }
  if (Array.isArray(parsed) && parsed.length > 0) {
    return list.map((_, idx) => String(parsed[idx] == null ? '' : parsed[idx]).trim());
  }
  // Fallback: split lines if single item or line-aligned output
  if (list.length === 1 && raw) return [raw.replace(/^```[\s\S]*?\n|```$/g, '').trim()];
  const lines = raw.replace(/^```(?:json)?\s*|\s*```$/g, '').split(/\n+/).map(s => s.replace(/^\d+[\.\)]\s*/, '').trim()).filter(Boolean);
  if (lines.length === list.length) return lines;
  throw Object.assign(new Error('翻译结果解析失败，请稍后重试。'), { code: 'translate_parse_failed', status: 502 });
}

function extractJsonArray(raw) {
  const cleaned = String(raw || '').replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/i, '').trim();
  try {
    const val = JSON.parse(cleaned);
    if (Array.isArray(val)) return val;
  } catch {}
  const first = cleaned.indexOf('[');
  const last = cleaned.lastIndexOf(']');
  if (first >= 0 && last > first) {
    try {
      const val = JSON.parse(cleaned.slice(first, last + 1));
      if (Array.isArray(val)) return val;
    } catch {}
  }
  return null;
}

module.exports = {
  TARGET_LANGUAGES,
  languageLabel,
  translateSegments,
  extractJsonArray,
};
