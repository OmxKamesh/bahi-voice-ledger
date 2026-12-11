// Offline demo brain: a small Hinglish rule parser that drives the same tools,
// so the read-back and undo flow can be shown without a Gemini key.
// The real product uses Gemini Live (see live.js); this is only a fallback.

const WORDS = { ek: 1, do: 2, teen: 3, char: 4, chaar: 4, paanch: 5, panch: 5, chhe: 6, che: 6, saat: 7, aath: 8, nau: 9, das: 10, bees: 20, pachas: 50, pachaas: 50, sau: 100, hazaar: 1000, hazar: 1000 };

export function toNumber(text) {
  const t = text.toLowerCase().replace(/,/g, '');
  if (/dedh\s*sau/.test(t)) return 150;
  if (/dhai\s*sau/.test(t)) return 250;
  if (/dedh\s*hazaa?r/.test(t)) return 1500;
  if (/dhai\s*hazaa?r/.test(t)) return 2500;
  const d = t.match(/(\d+(?:\.\d+)?)\s*(hazaa?r|k\b)?/);
  if (d) return Number(d[1]) * (d[2] ? 1000 : 1);
  let total = 0, cur = 0, found = false;
  for (const w of t.split(/\s+/)) {
    const v = WORDS[w];
    if (v == null) continue;
    found = true;
    if (v === 100 || v === 1000) { cur = (cur || 1) * v; if (v === 1000) { total += cur; cur = 0; } }
    else cur += v;
  }
  return found ? total + cur : null;
}

const YES = /^(haan|han|ha|haa|ji haan|sahi|sahi hai|theek|thik|theek hai|yes|ok|okay|hyan|hya|thik ache|bilkul)\b/i;
const NO = /^(nahi|nahin|na|no|galat|mat|cancel)\b/i;
const UNIT = '(carton|cartoon|packet|pack|bottle|botal|kg|kilo|piece|pcs|box|peti|bori|dabba|litre|liter)';

// Browser speech recognition in hi-IN returns Devanagari; map the keywords the parser needs.
const DEV = [['को','ko'],['से','se'],['ने','ne'],['का','ka'],['की','ki'],['के','ke'],['उधार','udhaar'],['आए','aaye'],['आये','aaye'],['आया','aaya'],['बिके','bike'],['बिका','bika'],['हाँ','haan'],['हां','haan'],['नहीं','nahi'],['रुपये','rupaye'],['रुपए','rupaye'],['वापस','wapas'],['मिले','mile'],['जमा','jama'],['सौ','sau'],['हज़ार','hazaar'],['हजार','hazaar'],['डेढ़','dedh'],['ढाई','dhai'],['बाकी','baaki'],['बाक़ी','baaki'],['किसका','kiska'],['कितना','kitna'],['पैसा','paisa'],['पिछला','pichla'],['हटाओ','hatao'],['कार्टन','carton'],['पैकेट','packet'],['बोतल','bottle'],['सामान','saman'],['दिया','diya'],['सही','sahi'],['है','hai'],['ठीक','theek'],['गलत','galat'],['ग़लत','galat']];
export function latinize(text) {
  let t = text.replace(/[०-९]/g, (d) => String('०१२३४५६७८९'.indexOf(d)));
  for (const [a, b] of DEV) t = t.replace(new RegExp(`(^|\\s)${a}(?=\\s|$|[?.!,])`, 'g'), `$1${b}`);
  return t;
}

export function parse(raw) {
  const t = latinize(raw.trim()).toLowerCase();
  if (!t) return null;
  if (/(undo|pichla|pichhla|last wala).*(hatao|hata|cancel|delete|galat)|^undo/.test(t)) return { tool: 'undo_last' };
  if (YES.test(t)) return { reply: 'yes' };
  if (NO.test(t)) return { reply: 'no' };
  if (/(brief|briefing|aaj ka hisaab|subah ka|morning)/.test(t)) return { tool: 'morning_brief' };
  if (/(kiska|kis ka|kaun).*(baaki|baki|udhaar|udhar)|sab.*(baaki|baki)/.test(t)) return { tool: 'list_dues' };
  if (/(sabse zyada|sabse jyada|top).*(bika|bik)/.test(t)) return { tool: 'stock_status' , topSellers: true };
  let m = t.match(/^(.+?)\s+(?:ka|ki|ke)\s+(?:kitna|kitne)\s+(?:baaki|baki|paisa)/);
  if (m) return { tool: 'get_balance', args: { name: m[1] } };
  m = t.match(/^(.+?)\s+(?:ka|ki|ke)\s+stock|^stock\s+(.+)/);
  if (m) return { tool: 'stock_status', args: { item: (m[1] || m[2]).trim() } };

  const amount = toNumber(t);
  m = t.match(/^(.+?)\s+(?:se|ne)\s+/);
  if (m && /(mile|mila|wapas|vapas|jama|diye|de diye|chukaye|paid|payment)/.test(t) && amount)
    return { tool: 'propose_entry', args: { type: 'payment', name: m[1], amount } };
  m = t.match(/^(.+?)\s+ko\s+/);
  if (m && /(udhaar|udhar|credit|baaki|khate)/.test(t) && amount) {
    const item = (t.match(/(?:rupaye|rupay|rs|₹)?\s*(?:ka|ki|ke)\s+(.+?)\s+(?:udhaar|udhar)/) || [])[1];
    return { tool: 'propose_entry', args: { type: 'credit', name: m[1], amount, item: item && !/^\d/.test(item) ? item : undefined } };
  }
  m = t.match(new RegExp(`^(.+?)\\s+(?:ke|ka|ki)\\s+(\\S+)\\s*${UNIT}?\\s*(aaye|aaya|aye|aa gaye|aa gaya|aaye hain|received|in)\\b`));
  if (m) return { tool: 'propose_entry', args: { type: 'stock_in', item: m[1], qty: toNumber(m[2]), unit: m[3] } };
  m = t.match(new RegExp(`^(.+?)\\s+(?:ke|ka|ki)\\s+(\\S+)\\s*${UNIT}?\\s*(bike|bika|bik gaye|bech|becha|beche|sold)\\b`));
  if (m) return { tool: 'propose_entry', args: { type: 'sale', item: m[1], qty: toNumber(m[2]), unit: m[3] } };
  return { reply: 'unknown' };
}

export function speak(text, lang = 'hi-IN') {
  if (!('speechSynthesis' in window)) return;
  window.speechSynthesis.cancel();
  const u = new SpeechSynthesisUtterance(text);
  u.lang = lang; u.rate = 1.05;
  const v = window.speechSynthesis.getVoices().find((x) => x.lang === lang);
  if (v) u.voice = v;
  window.speechSynthesis.speak(u);
}

export function listenOnce(lang = 'hi-IN') {
  const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
  if (!SR) return Promise.reject(new Error('This browser has no speech recognition. Type instead.'));
  return new Promise((resolve, reject) => {
    const r = new SR(); r.lang = lang; r.interimResults = false; r.maxAlternatives = 1;
    r.onresult = (e) => resolve(e.results[0][0].transcript);
    r.onerror = (e) => reject(new Error(e.error)); r.onend = () => resolve('');
    r.start();
  });
}
