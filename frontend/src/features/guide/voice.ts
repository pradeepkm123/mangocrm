import { greetName } from '@/lib/utils'
import type { GuideItem, GuideLang, GuideToday } from './data'

/**
 * MangoFlo Guide — voice. Speaking uses the browser's own speech (no server, nothing recorded) and is
 * off until the person turns it on. Tamil and Hindi lines are built from each item's own fields
 * (`kind` + `params`), so names, numbers and amounts are the record's real ones.
 */

export const LANG_TAG: Record<GuideLang, string> = { en: 'en-IN', ta: 'ta-IN', hi: 'hi-IN' }
export const LANG_NAME: Record<GuideLang, string> = { en: 'English', ta: 'தமிழ் (Tamil)', hi: 'हिन्दी (Hindi)' }

export const canSpeak = () => typeof window !== 'undefined' && 'speechSynthesis' in window && typeof SpeechSynthesisUtterance !== 'undefined'

/** Is a voice for this language installed on this device? (English always falls back to the default voice.) */
export function hasVoice(lang: GuideLang) {
  if (!canSpeak()) return false
  if (lang === 'en') return true
  const tag = LANG_TAG[lang].toLowerCase()
  return window.speechSynthesis.getVoices().some((v) => v.lang.toLowerCase().replace('_', '-').startsWith(tag.slice(0, 2)))
}

/** The language Mango can really speak here: Tamil or Hindi only when this device has that voice. */
export const effectiveLang = (lang: GuideLang): GuideLang => (hasVoice(lang) ? lang : 'en')

let speaking: SpeechSynthesisUtterance | null = null

/** Says the text; resolves when it ends (or at once when speech is unavailable). */
export function speak(text: string, lang: GuideLang = 'en', onState?: (on: boolean) => void): Promise<void> {
  if (!canSpeak() || !text.trim()) return Promise.resolve()
  const synth = window.speechSynthesis
  synth.cancel()
  return new Promise((resolve) => {
    const u = new SpeechSynthesisUtterance(text)
    u.lang = LANG_TAG[lang]
    const tag = LANG_TAG[lang].toLowerCase()
    const voice = synth.getVoices().find((v) => v.lang.toLowerCase().replace('_', '-') === tag) || synth.getVoices().find((v) => v.lang.toLowerCase().startsWith(tag.slice(0, 2)))
    if (voice) u.voice = voice
    u.rate = lang === 'en' ? 1 : 0.95
    const end = () => {
      if (speaking === u) speaking = null
      onState?.(false)
      resolve()
    }
    u.onend = end
    u.onerror = end
    speaking = u
    onState?.(true)
    synth.speak(u)
  })
}

export function stopSpeaking() {
  if (canSpeak()) window.speechSynthesis.cancel()
  speaking = null
}

// ---------- What to say ----------

type P = GuideItem['params']
type Line = (p: P, i: GuideItem) => string
const s = (v: unknown) => (v == null ? '' : String(v))

const TA: Record<string, Line> = {
  checkin: () => 'இன்னும் வருகைப் பதிவு செய்யவில்லை. முதலில் செக்-இன் செய்யுங்கள்.',
  checkout: () => 'உங்கள் ஷிஃப்ட் முடிந்தது. செக்-அவுட் செய்ய மறக்காதீர்கள்.',
  task: (p) => `செய்ய வேண்டியது: ${s(p.title)}.${p.by ? ` ${s(p.by)} ஒதுக்கியது.` : ''}`,
  followup: (p, i) => `${s(p.name)} அவர்களுக்கு ஃபாலோ-அப் செய்ய வேண்டும்.${i.overdueDays ? ` ${i.overdueDays} நாள் தாமதம்.` : ''}`,
  'lead-new': (p) => `புதிய விசாரணை: ${s(p.name)}. முதல் அழைப்பைச் செய்யுங்கள்.`,
  'team-followups': (p) => `உங்கள் குழுவில் ${s(p.n)} ஃபாலோ-அப்கள் தாமதமாக உள்ளன.`,
  'leads-unassigned': (p) => `${s(p.n)} லீட்கள் யாருக்கும் ஒதுக்கப்படவில்லை.`,
  'calls-waiting': (p) => `${s(p.n)} அழைப்புகள் உங்கள் முடிவுக்காகக் காத்திருக்கின்றன.`,
  'calls-missed': (p) => `${s(p.n)} தவறிய அழைப்புகளுக்குத் திரும்ப அழையுங்கள்.`,
  'calls-ignore': (p) => `அழைப்புகளை விட்டுவிடும் ${s(p.n)} கோரிக்கைகள் உங்கள் முடிவுக்காகக் காத்திருக்கின்றன.`,
  'quote-convert': (p) => `மேற்கோள் ${s(p.number)} ஒப்புதல் பெற்றது. அதை விலைப்பட்டியலாக மாற்றுங்கள்.`,
  'quote-draft': (p) => `${s(p.customer)} அவர்களுக்கான மேற்கோள் வரைவாக உள்ளது. அதை அனுப்புங்கள்.`,
  'quote-followup': (p) => `${s(p.customer)} அவர்களுக்கு அனுப்பிய மேற்கோளுக்குப் பதில் இல்லை. ஒருமுறை அழைத்துக் கேளுங்கள்.`,
  'invoice-overdue': (p) => `${s(p.customer)} அவர்களிடம் ${s(p.balance)} நிலுவை உள்ளது.`,
  'ticket-assign': (p) => `டிக்கெட் ${s(p.ticketNo)} க்கு டெக்னீஷியனை ஒதுக்குங்கள்.`,
  'discount-decide': (p) => `டிக்கெட் ${s(p.ticketNo)} இல் ${s(p.amount)} தள்ளுபடி கோரிக்கை உள்ளது.`,
  'ticket-bill': (p) => `டிக்கெட் ${s(p.ticketNo)} முடிந்தது. பில் போடுங்கள்.`,
  'job-start': (p) => `${s(p.customer)} அவர்களின் டிக்கெட் ${s(p.ticketNo)} வேலையைத் தொடங்குங்கள்.`,
  'job-finish': (p) => `டிக்கெட் ${s(p.ticketNo)} வேலையை முடியுங்கள்.`,
  'job-pending': (p) => `நிறுத்தி வைக்கப்பட்ட டிக்கெட் ${s(p.ticketNo)} வேலையைத் தொடருங்கள்.`,
  'job-collect': (p) => `டிக்கெட் ${s(p.ticketNo)} க்கு ${s(p.amount)} வசூலிக்க வேண்டும்.`,
  'parts-issue': (p) => `டிக்கெட் ${s(p.ticketNo)} க்கு உதிரிபாகம் வழங்க வேண்டும்.`,
  'issue-explain': (p) => `டிக்கெட் ${s(p.ticketNo)} இன் ${s(p.name)} பற்றி விளக்கம் தேவை.`,
  'issue-decide': (p) => `காணாமல் போன ${s(p.name)} பற்றி முடிவு செய்யுங்கள்.`,
  'warranty-overdue': (p) => `வாரண்டி கேஸ் ${s(p.caseNo)} தாமதமாகிறது.`,
  'warranty-ready': (p) => `வாரண்டி கேஸ் ${s(p.caseNo)} வாடிக்கையாளரிடம் ஒப்படைக்கத் தயார்.`,
  'leave-decide': (p) => `${s(p.name)} அவர்களின் விடுப்புக் கோரிக்கைக்கு முடிவு செய்யுங்கள்.`,
  'leave-cancel': (p) => `${s(p.name)} விடுப்பை ரத்து செய்யக் கேட்கிறார்.`,
  'field-visit': (p) => `இன்று ${s(p.name)} அவர்களைச் சந்திக்கத் திட்டமிட்டுள்ளீர்கள்.`,
  'project-task': (p) => `திட்டப் பணி: ${s(p.title)}.`,
  payroll: (p) => `${s(p.label)} சம்பளப் பட்டியலை இறுதி செய்யுங்கள்.`,
}

const HI: Record<string, Line> = {
  checkin: () => 'आपने अभी तक चेक-इन नहीं किया है। पहले चेक-इन कर लीजिए।',
  checkout: () => 'आपकी शिफ्ट खत्म हो गई है। चेक-आउट करना न भूलें।',
  task: (p) => `काम: ${s(p.title)}।${p.by ? ` यह ${s(p.by)} ने दिया है।` : ''}`,
  followup: (p, i) => `${s(p.name)} को फ़ॉलो-अप करना है।${i.overdueDays ? ` ${i.overdueDays} दिन की देरी है।` : ''}`,
  'lead-new': (p) => `नई पूछताछ: ${s(p.name)}। पहली कॉल कीजिए।`,
  'team-followups': (p) => `आपकी टीम के ${s(p.n)} फ़ॉलो-अप में देरी है।`,
  'leads-unassigned': (p) => `${s(p.n)} लीड अभी किसी को नहीं दी गई हैं।`,
  'calls-waiting': (p) => `${s(p.n)} कॉल आपके फ़ैसले का इंतज़ार कर रही हैं।`,
  'calls-missed': (p) => `${s(p.n)} मिस्ड कॉल पर वापस कॉल कीजिए।`,
  'calls-ignore': (p) => `कॉल छोड़ने के ${s(p.n)} अनुरोध आपके फ़ैसले का इंतज़ार कर रहे हैं।`,
  'quote-convert': (p) => `कोटेशन ${s(p.number)} मंज़ूर हो गया है। इसका इनवॉइस बनाइए।`,
  'quote-draft': (p) => `${s(p.customer)} का कोटेशन ड्राफ़्ट में है। उसे भेजिए।`,
  'quote-followup': (p) => `${s(p.customer)} को भेजे कोटेशन का जवाब नहीं आया। एक बार फ़ोन करके पूछिए।`,
  'invoice-overdue': (p) => `${s(p.customer)} से ${s(p.balance)} बकाया है।`,
  'ticket-assign': (p) => `टिकट ${s(p.ticketNo)} के लिए टेक्नीशियन तय कीजिए।`,
  'discount-decide': (p) => `टिकट ${s(p.ticketNo)} पर ${s(p.amount)} की छूट का अनुरोध है।`,
  'ticket-bill': (p) => `टिकट ${s(p.ticketNo)} पूरा हो गया है। बिल बनाइए।`,
  'job-start': (p) => `${s(p.customer)} के टिकट ${s(p.ticketNo)} का काम शुरू कीजिए।`,
  'job-finish': (p) => `टिकट ${s(p.ticketNo)} का काम पूरा कीजिए।`,
  'job-pending': (p) => `रुका हुआ टिकट ${s(p.ticketNo)} फिर से शुरू कीजिए।`,
  'job-collect': (p) => `टिकट ${s(p.ticketNo)} के ${s(p.amount)} वसूलने हैं।`,
  'parts-issue': (p) => `टिकट ${s(p.ticketNo)} के लिए पार्ट देना है।`,
  'issue-explain': (p) => `टिकट ${s(p.ticketNo)} के ${s(p.name)} के बारे में बताइए।`,
  'issue-decide': (p) => `गुम हुए ${s(p.name)} पर फ़ैसला कीजिए।`,
  'warranty-overdue': (p) => `वारंटी केस ${s(p.caseNo)} में देरी हो रही है।`,
  'warranty-ready': (p) => `वारंटी केस ${s(p.caseNo)} ग्राहक को लौटाने के लिए तैयार है।`,
  'leave-decide': (p) => `${s(p.name)} की छुट्टी की अर्ज़ी पर फ़ैसला कीजिए।`,
  'leave-cancel': (p) => `${s(p.name)} छुट्टी रद्द करना चाहते हैं।`,
  'field-visit': (p) => `आज ${s(p.name)} से मिलने जाना है।`,
  'project-task': (p) => `प्रोजेक्ट का काम: ${s(p.title)}।`,
  payroll: (p) => `${s(p.label)} की सैलरी फ़ाइनल कीजिए।`,
}

/** One recommendation as a spoken line in the chosen language (English: its own title). */
export function sayItem(i: GuideItem, lang: GuideLang) {
  const t = lang === 'ta' ? TA[i.kind] : lang === 'hi' ? HI[i.kind] : null
  return t ? t(i.params || {}, i) : `${i.title}.`
}

const GREET: Record<GuideLang, [string, string, string]> = {
  en: ['Good morning', 'Good afternoon', 'Good evening'],
  ta: ['காலை வணக்கம்', 'மதிய வணக்கம்', 'மாலை வணக்கம்'],
  hi: ['सुप्रभात', 'नमस्कार', 'शुभ संध्या'],
}

/** The "Start my day" briefing: greeting, the real counts, then the first thing to do. */
export function sayBriefing(g: GuideToday, lang: GuideLang) {
  const h = Number(g.time.slice(0, 2))
  const greet = GREET[lang][h < 12 ? 0 : h < 17 ? 1 : 2]
  const first = greetName(g.user.name)
  const { critical, high } = g.counts
  const next = g.next && g.next.priority !== 'upcoming' ? g.next : null
  if (lang === 'ta') {
    const counts = critical || high ? `இன்று உங்களுக்கு ${critical} அவசரப் பணிகளும், ${high} இன்றைய பணிகளும் உள்ளன.` : 'இப்போது எதுவும் காத்திருக்கவில்லை.'
    return `${greet} ${first}. ${counts}${next ? ` முதலில்: ${sayItem(next, lang)}` : ''}${g.progress.done ? ` இன்று ${g.progress.done} பணிகளை முடித்துள்ளீர்கள்.` : ''}`
  }
  if (lang === 'hi') {
    const counts = critical || high ? `आज आपके ${critical} ज़रूरी काम और ${high} आज के काम हैं।` : 'अभी कुछ भी बाकी नहीं है।'
    return `${greet} ${first}। ${counts}${next ? ` सबसे पहले: ${sayItem(next, lang)}` : ''}${g.progress.done ? ` आज आपने ${g.progress.done} काम पूरे किए हैं।` : ''}`
  }
  const counts = critical || high ? `You have ${critical} urgent ${critical === 1 ? 'item' : 'items'} and ${high} due today.` : 'Nothing is waiting for you right now.'
  return `${greet}, ${first}. ${counts}${next ? ` Start with: ${next.title}.` : ''}${g.progress.done ? ` You have finished ${g.progress.done} so far.` : ''}`
}

/** The end-of-day line. */
export function sayWrapUp(done: number, open: number, lang: GuideLang) {
  if (lang === 'ta') return `இன்று ${done} பணிகளை முடித்தீர்கள்.${open ? ` ${open} பணிகள் இன்னும் மீதம் உள்ளன.` : ' எல்லாம் முடிந்தது, நல்ல வேலை!'}`
  if (lang === 'hi') return `आज आपने ${done} काम पूरे किए।${open ? ` ${open} काम अभी बाकी हैं।` : ' सब पूरा हो गया, बहुत बढ़िया!'}`
  return `Today you finished ${done} ${done === 1 ? 'item' : 'items'}.${open ? ` ${open} ${open === 1 ? 'is' : 'are'} still open.` : ' Everything is done. Well done!'}`
}
