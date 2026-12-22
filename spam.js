'use strict';
// Chat spam filter: links, phone numbers, contact handles, "add me on…" and copy-pasted ads.
// Works for English, Georgian and Russian, and catches common tricks like "t . me", "insta: x_12", "(dot) com".

const TLDS = 'com|net|org|ge|ru|ua|io|me|ly|gg|xyz|tv|app|link|site|online|live|club|info|biz|co|us|uk|de|fr|top|shop|store|pro|cc|to|chat|fun|vip|bio|page|cam|sex|xxx|onl|lol|su|by|kz|am|az|tr';

const RULES = [
  // full links and bare domains (incl. "example (dot) com", "example . com")
  ['link', /\b(?:https?:\/\/|www\.)\S+/i],
  ['link', new RegExp(`\\b[a-z0-9-]{2,}\\s*(?:\\.|\\(dot\\)|\\[dot\\]|\\sdot\\s)\\s*(?:${TLDS})\\b`, 'i')],
  ['link', /\bt\s*\.\s*me\b|\bwa\s*\.\s*me\b|\bdiscord\s*\.\s*gg\b/i],
  // phone numbers: 8+ digits in one run, allowing spaces / dashes / dots / brackets between them
  ['phone', /(?:\+?\d[\s\-.()/]{0,2}){8,}/],
];

const PLATFORM = /(insta(?:gram)?|\binst\b|\big\b|snap(?:chat)?|\bsc\b|tele(?:gram)?|\btg\b|whats\s?app|\bwa\b|viber|discord|\bkik\b|only\s?fans|\bof\b|tik\s?tok|facebook|\bfb\b|ინსტა|ინსტაგრამ|ინსტ|ტელეგრამ|ტელეგა|ვაიბერ|ფეისბუქ|სნაპ|ვოთსაპ|ვაცაპ|ტიკტოკ|инст|инстаграм|телег|телеграм|\bтг\b|ватсап|вотсап|вайбер|снап|дискорд|тикток)/i;
const ASK = /(add me|link in (?:my )?bio|check (?:my )?bio|follow me|dm me|text me|write me|hit me up|message me|my (?:insta|ig|snap|sc|tg|telegram|number|page|account|acc)|join my|check my|subscribe|დამამატე|დამაემატე|მომწერე|გამომყევი|გამოიწერე|ჩემი (?:ინსტა|ნომერი|გვერდი)|добавь|добавляй|пиши мне|напиши мне|подпишись|мой (?:инст|тг|номер))/i;
const HANDLE = /@[\p{L}\p{N}_.]{3,}|\b[a-z][a-z0-9_.]*\d[a-z0-9_.]*\b|\b[a-z0-9]+[_.][a-z0-9_.]+\b/iu;

function normalize(text) {
  return String(text)
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[\u200b-\u200f\u2060\ufeff]/g, '') // zero-width tricks
    .replace(/\(\s*at\s*\)|\[\s*at\s*\]|\s+at\s+(?=[a-z0-9_.]+\b)/g, '@')
    .replace(/\s+/g, ' ')
    .trim();
}

/** Returns null if the message is fine, or a reason string if it should be blocked. */
function checkMessage(text) {
  const t = normalize(text);
  for (const [reason, re] of RULES) if (re.test(t)) return reason;
  const platform = PLATFORM.test(t);
  const ask = ASK.test(t);
  const handle = HANDLE.test(t);
  if ((platform && (handle || ask)) || (ask && handle)) return 'contact';
  return null;
}

/** Tracks the same long message being sent to many different strangers (copy-paste ads). */
class RepeatTracker {
  constructor({ minLength = 15, partners = 3, windowMs = 30 * 60e3 } = {}) {
    Object.assign(this, { minLength, partners, windowMs });
    this.byIp = new Map(); // ip -> Map(text -> { first, partners:Set })
  }
  isRepeatedAd(ip, text, partnerId) {
    const t = normalize(text);
    if (t.length < this.minLength) return false;
    const now = Date.now();
    let m = this.byIp.get(ip);
    if (!m) { m = new Map(); this.byIp.set(ip, m); }
    let e = m.get(t);
    if (!e || now - e.first > this.windowMs) { e = { first: now, partners: new Set() }; m.set(t, e); }
    e.partners.add(partnerId);
    if (m.size > 50) m.delete(m.keys().next().value);
    return e.partners.size >= this.partners;
  }
  sweep() {
    const now = Date.now();
    for (const [ip, m] of this.byIp) {
      for (const [t, e] of m) if (now - e.first > this.windowMs) m.delete(t);
      if (!m.size) this.byIp.delete(ip);
    }
  }
}

module.exports = { checkMessage, RepeatTracker, normalize };
