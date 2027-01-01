// Multilingual EN / HI (Devanagari) / Hinglish (hi-Latn) segmentation and voice compatibility.
// Preserves original script verbatim for captions while emitting language-span metadata.

const DEVANAGARI_RE = /[\u0900-\u097F]/;
const LATIN_WORD_RE = /[A-Za-z]/;

// Common romanized Hindi function words (high precision, zero false English matches)
const HINGLISH_MARKERS = new Set([
  'agar', 'kyunki', 'kyun', 'toh', 'hai', 'hain', 'hoti', 'hota', 'hote', 'nahi', 'nahin',
  'neeche', 'upar', 'paani', 'pani', 'aur', 'ka', 'ki', 'ke', 'se', 'pe', 'par', 'mein',
  'ye', 'yeh', 'woh', 'wo', 'kya', 'kaise', 'abhi', 'phir', 'fir', 'matlab', 'lekin',
  'isliye', 'hone', 'baad', 'badhta', 'kam', 'rehti', 'rehta', 'seedha', 'agla', 'dikhti',
  'jaati', 'jaata', 'karo', 'karta', 'karti', 'wale', 'bhi', 'ek', 'sab', 'bahut', 'arre', 'beta'
]);

export function detectSegmentLanguage(text) {
  const input = String(text || '').trim();
  if (!input) return { language: 'en', script: 'latin', codeSwitched: false, devanagariRatio: 0, hinglishHits: 0 };
  let devChars = 0;
  let latChars = 0;
  for (const ch of input) {
    if (DEVANAGARI_RE.test(ch)) devChars += 1;
    else if (LATIN_WORD_RE.test(ch)) latChars += 1;
  }
  const totalAlpha = devChars + latChars;
  const devRatio = totalAlpha > 0 ? devChars / totalAlpha : 0;
  const words = input.toLowerCase().match(/[a-z]+/g) || [];
  let hinglishHits = 0;
  for (const w of words) if (HINGLISH_MARKERS.has(w)) hinglishHits += 1;

  if (devRatio > 0.15 && latChars > 0) {
    return { language: 'hi-IN', script: 'mixed', codeSwitched: true, devanagariRatio: Number(devRatio.toFixed(3)), hinglishHits };
  }
  if (devRatio >= 0.7) {
    return { language: 'hi-IN', script: 'devanagari', codeSwitched: false, devanagariRatio: Number(devRatio.toFixed(3)), hinglishHits };
  }
  if (hinglishHits >= 2 || (words.length > 0 && hinglishHits / words.length >= 0.25)) {
    return { language: 'hi-Latn', script: 'latin', codeSwitched: true, devanagariRatio: Number(devRatio.toFixed(3)), hinglishHits };
  }
  return { language: 'en', script: 'latin', codeSwitched: false, devanagariRatio: Number(devRatio.toFixed(3)), hinglishHits };
}

export function segmentByLanguage(text) {
  const raw = String(text || '').trim();
  if (!raw) return [];
  // Split at sentence punctuation while keeping code-switching phrases intact.
  const sentences = raw.split(/(?<=[.!?।…])\s+/u).map(s => s.trim()).filter(Boolean);
  return sentences.map((sentence, index) => ({
    index,
    text: sentence,
    ...detectSegmentLanguage(sentence)
  }));
}

export function isVoiceCompatibleWithLanguage(voice, targetLanguage) {
  const target = String(targetLanguage || '').trim().toLowerCase();
  if (!target) return true;
  const targetBase = target.split('-')[0];
  const langs = Array.isArray(voice?.languages) ? voice.languages.map(l => String(l).toLowerCase()) : [];
  if (!langs.length) return false;
  if (target === 'hi-latn') {
    return langs.some(l => l === 'hi-latn' || l === 'hi' || l.startsWith('hi-') || l === 'en-in');
  }
  return langs.some(l => l === target || l === targetBase || l.startsWith(targetBase + '-'));
}
