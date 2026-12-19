/**
 * Messages that need no AI call (pure functions, no database), checked before any analysis:
 * a blocked contact, a channel that is switched off, or a short "ok, thanks" after our own message.
 */

/**
 * Short replies that only say "received, thank you". Write them in lower case, without punctuation.
 * A message counts when it is made ONLY of these, in any order: "Ok, thank you so much sir 🙏".
 * "extra" words are allowed beside the others but mean nothing alone ("sir").
 * Do not add words that can be an answer by themselves, such as "yes", "sure" or "tomorrow".
 */
export const ACKNOWLEDGEMENTS = {
  english: [
    'ok', 'okk', 'okay', 'okey', 'okie', 'oki', 'kk', 'okok', 'thanks', 'thank you', 'thank u', 'thankyou', 'thanx', 'thx', 'tnx', 'tks', 'ty',
    'many thanks', 'cheers', 'great', 'perfect', 'noted', 'got it', 'understood', 'alright', 'all right', 'cool', 'nice', 'super',
  ],
  german: [
    'danke', 'danke schön', 'dankeschön', 'danke dir', 'danke euch', 'danke sehr', 'vielen dank', 'vielen lieben dank', 'lieben dank', 'besten dank', 'herzlichen dank', 'tausend dank',
    'alles klar', 'perfekt', 'prima', 'klasse', 'toll', 'verstanden', 'in ordnung',
  ],
  singlish: [
    'hari', 'ela', 'elakiri', 'hondai', 'hodai', 'hondayi', 'niyamai',
    'sthuthi', 'sthuthiy', 'sthutiy', 'stuti', 'stuthi', 'isthuthi', 'istuti', 'isthuti', 'bohoma sthuthi', 'bohoma stuti', 'bohoma isthuthi', 'bohoma istuti',
  ],
  sinhala: [
    'හරි', 'හොඳයි', 'හොදයි', 'එළ', 'එලකිරි', 'එළකිරි', 'නියමයි', 'ඔකේ', 'ඕකේ', 'තෑන්ක්ස්', 'තැන්ක්ස්', 'තෑන්ක් යූ',
    'ස්තූතියි', 'ස්තුතියි', 'ඉස්තූතියි', 'ඉස්තුතියි', 'බොහොම ස්තූතියි', 'බොහොම ස්තුතියි', 'ගොඩක් ස්තූතියි', 'ගොඩක් ස්තුතියි',
  ],
  tamil: [
    'சரி', 'சரிங்க', 'நன்றி', 'நன்றிங்க', 'நன்றிகள்', 'மிக்க நன்றி', 'ரொம்ப நன்றி', 'ரொம்ப நன்றிங்க', 'நல்லது', 'சூப்பர்', 'ஓகே', 'ஓகேங்க', 'தேங்க்ஸ்', 'தேங்க் யூ',
    'nandri', 'nanri', 'mikka nandri', 'romba nandri', 'romba nanri', 'sari', 'seri',
  ],
  emoji: ['👍', '🙏', '👌', '❤', '🤝', '✅', '🙌', '👏', '🤙', '😊', '🙂', '😀', '😃', '😄', '😁', '😍', '🤗', '💯'],
  extra: [
    'very much', 'so much', 'a lot', 'again', 'sir', 'madam', 'miss', 'dear', 'bro', 'brother', 'boss',
    'machan', 'malli', 'ayya', 'aiya', 'akka', 'nangi', 'මචන්', 'මල්ලි', 'අයියා', 'අක්කා', 'නංගි', 'සර්', 'மிஸ்', 'சார்', 'அண்ணா', 'அக்கா',
  ],
};

const MAX_LENGTH = 80;

/** Lower case, emoji as separate words, no punctuation, skin tones or invisible joiners; "okkkk" -> "ok". */
const tidy = (text) => String(text).normalize('NFC').toLowerCase()
  .replace(/[\u{1F3FB}-\u{1F3FF}\uFE0F\u200B-\u200D\u2060]/gu, '')
  .replace(/(\p{L})\1{2,}/gu, '$1')
  .replace(/\p{Extended_Pictographic}/gu, ' $& ')
  .replace(/[\p{P}\p{Z}\p{C}\s]+/gu, ' ')
  .trim();

const { extra, ...meaningful } = ACKNOWLEDGEMENTS;
const PHRASES = new Map([
  ...extra.map((p) => [tidy(p), false]),
  ...Object.values(meaningful).flat().map((p) => [tidy(p), true]),
]);
const LONGEST = Math.max(...[...PHRASES.keys()].map((p) => p.split(' ').length));

/** True when the message is only a short acknowledgement. A question, a sad face or any other word makes it false. */
export function isAcknowledgement(text) {
  const raw = String(text || '').trim();
  if (!raw || raw.length > MAX_LENGTH || /[?？؟]/.test(raw) || /[:;=]['’]?-?[([/\\]/.test(raw)) return false;
  const words = tidy(raw).split(' ');
  let found = false;
  for (let i = 0; i < words.length;) {
    let size = Math.min(LONGEST, words.length - i);
    while (size && !PHRASES.has(words.slice(i, i + size).join(' '))) size -= 1;
    if (!size) return false;
    found ||= PHRASES.get(words.slice(i, i + size).join(' '));
    i += size;
  }
  return found;
}

/** Did our message ask for an answer? Then "ok" is that answer, not just a thank you. A "?" inside a link does not count. */
export function asksForAnswer(text) {
  const t = String(text || '').replace(/https?:\/\/\S+/gi, ' ');
  return /[?？؟]/.test(t) || /\bplease (confirm|reply|choose|select)\b|\bbitte (bestätige|antworte|wähle|gib|sag|teile?|schreib|schicke?|nenne?)(?!\p{L})|තහවුරු කරන්න|உறுதிப்படுத்தவும்|உறுதிப்படுத்துங்கள்/iu.test(t);
}

/**
 * Why a message needs no AI call, or null when it does. Returns { kind: 'off' | 'acknowledgement', reason }.
 * previous: the last message of the conversation the customer wrote or received, before this one.
 */
export function skipReason({ text, channel, contact, settings, needsHuman, previous }) {
  if (contact?.blocked) return { kind: 'off', reason: 'Contact is on the block list: no AI was used.' };
  if (settings?.channelModes?.[channel] === 'off') return { kind: 'off', reason: `Channel ${channel} is set to Off (read and tag only): no AI was used.` };
  if (!needsHuman && previous?.direction === 'outbound' && isAcknowledgement(text) && !asksForAnswer(previous.body)) {
    return { kind: 'acknowledgement', reason: 'The customer only said ok or thank you: no reply is needed.' };
  }
  return null;
}
