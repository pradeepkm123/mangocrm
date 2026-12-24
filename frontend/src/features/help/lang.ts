/**
 * Which language a sentence is in, from its own words, so Mango answers each sentence in the
 * language it was said in: a Tamil sentence after an English one is answered in Tamil. Tamil and
 * Hindi in their own script, and as people type or say them in English letters ("evvalavu sales
 * irukku", "aaj kitna collection hua"). A sentence with nothing to go on ("yes", "5000") keeps the
 * language of the conversation so far.
 *
 * Also the wake phrases: "Hey Mango" and its Tamil and Hindi forms. Pure functions, no imports.
 */
export type Lang = 'en' | 'ta' | 'hi'

// Common Tamil and Hindi words in English letters that are not English words.
const TA = new Set(('enna enga enge eppo eppadi epdi evvalavu evlo yevlo ethana ethanai irukku iruku irukka irukkanga irukkaa sollu sollunga solla ' +
  'kaattu kaatu kaattunga enakku ennoda namma nammoda inniki innaikku indru naalai nethu vanakkam illa illai aama aamam panna pannu pannunga ' +
  'venum vendum vaanga ponga kitta odaya sari theriyuma therila mudinjudha mudiyuma kodu kudu paaru paarunga yaaruku yaarukku evlavu romba konjam').split(' '))
const HI = new Set(('hai hain kya kitna kitni kitne kaun kahan kab kaise kyun aaj batao bataiye bataao dikhao dikhaiye karo kijiye mera meri mere hamara ' +
  'hamari humara nahi nahin haan chahiye wala wali abhi kuch bhai hua hui hue tha thi raha rahi gaya gayi aur lekin ka ki ke ko mein se jaldi').split(' '))
const TA_SCRIPT = /[\u0B80-\u0BFF]/g
const HI_SCRIPT = /[\u0900-\u097F]/g

export function sentenceLang(text: string, previous: Lang = 'en'): Lang {
  const s = String(text || '')
  const ta = (s.match(TA_SCRIPT) || []).length
  const hi = (s.match(HI_SCRIPT) || []).length
  if (ta >= 2 && ta >= hi) return 'ta'
  if (hi >= 2) return 'hi'
  const words = s.toLowerCase().match(/[a-z]+/g) || []
  const t = words.filter((w) => TA.has(w)).length
  const h = words.filter((w) => HI.has(w)).length
  const top = Math.max(t, h)
  if (top >= 2 || (top === 1 && words.length <= 4 && words.length > 0)) return t > h ? 'ta' : h > t ? 'hi' : previous
  // Plain English words: English. Nothing to go on: the conversation's language.
  return words.filter((w) => w.length > 1).length >= 2 ? 'en' : previous
}

/** The BCP 47 tag the browser's speech recognition and voices use for a language. */
export const SPEECH_TAG: Record<Lang, string> = { en: 'en-IN', ta: 'ta-IN', hi: 'hi-IN' }

// "Hey Mango", "OK Mango", "Vanakkam Mango", "Namaste Mango", and the same in Tamil and Hindi script.
const LATIN_WAKE = String.raw`\b(?:hey|hi|hello|ok|okay|vanakkam|namaste|namaskar)[\s,]+mango\b`
const TA_WAKE = '(?:ஹே|ஹாய்|ஓகே|வணக்கம்)[\\s,]*(?:மேங்கோ|மாங்கோ|மேங்கோவ்)'
const HI_WAKE = '(?:हे|हाय|ओके|नमस्ते|नमस्कार)[\\s,]*(?:मैंगो|मेंगो|मंगो|मैंगों)'
export const WAKE = new RegExp(`(?:${LATIN_WAKE}|${TA_WAKE}|${HI_WAKE})[\\s,.!:।-]*(.*)$`, 'iu')
const LEADING_WAKE = new RegExp(`^\\s*(?:(?:hey|hi|hello|ok|okay|vanakkam|namaste|namaskar)?[\\s,]*mango\\b|${TA_WAKE}|${HI_WAKE}|(?:மேங்கோ|मैंगो))[\\s,.!:।-]*`, 'iu')

/** The words after the wake phrase, or the whole sentence when there is none. */
export const unwake = (q: string) => q.replace(LEADING_WAKE, '').trim() || q.trim()
