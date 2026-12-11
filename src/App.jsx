import { useCallback, useEffect, useRef, useState } from 'react';
import * as L from './lib/ledger.js';
import { runTool } from './lib/tools.js';
import { parse, speak, listenOnce } from './lib/demo.js';
import './App.css';

const SETTINGS_KEY = 'bahi-settings-v1';
const defaults = { apiKey: '', tokenUrl: '', model: 'gemini-4-live', lang: 'hi-IN' };
const loadSettings = () => ({ ...defaults, ...(JSON.parse(localStorage.getItem(SETTINGS_KEY) || '{}')) });

const fmtTime = (ts) => new Date(ts).toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' });

// Turns a tool result into a short spoken Hinglish line for the offline demo.
function sayResult(name, r, extra) {
  if (r.status === 'error' || r.status === 'not_found') return r.error;
  switch (name) {
    case 'propose_entry': return r.say + (r.warnings?.includes('new_customer') ? ' Naya grahak hai.' : '') + (r.warnings?.includes('new_item') ? ' Naya item hai.' : '');
    case 'confirm_entry': return `Likh liya. ${r.entry}.` + (r.balance_after != null ? ` Ab kul ${L.rupees(r.balance_after)} baaki.` : '') + (r.stock_after != null ? ` Ab ${r.stock_after} bache.` : '');
    case 'undo_last': return `Hata diya: ${r.removed}.`;
    case 'get_balance': return `${r.name} ka ${L.rupees(r.due_rupees)} baaki hai.`;
    case 'list_dues': return r.dues.length ? r.dues.map((d) => `${d.name} ${L.rupees(d.due_rupees)}`).join(', ') + '.' : 'Kisi ka paisa baaki nahi.';
    case 'stock_status':
      if (extra?.topSellers) { const top = [...r.items].sort((a, b) => b.sold_last_7_days - a.sold_last_7_days).filter((x) => x.sold_last_7_days).slice(0, 3); return top.length ? 'Is hafte sabse zyada: ' + top.map((x) => `${x.item} ${x.sold_last_7_days} ${x.unit}`).join(', ') + '.' : 'Is hafte koi bikri nahi likhi.'; }
      return r.item ? `${r.item}: ${r.qty} ${r.unit} bache hain.` : r.items.map((x) => `${x.item} ${x.qty}`).join(', ');
    case 'morning_brief': {
      const parts = [];
      if (r.low.length) parts.push('Khatam hone wala: ' + r.low.map((x) => `${x.item} ${x.qty} ${x.unit}`).join(', '));
      if (r.overdue.length) parts.push('Purana udhaar: ' + r.overdue.map((x) => `${x.name} ${L.rupees(x.due)}, ${x.days} din se`).join('; '));
      if (r.slow.length) parts.push('Is hafte nahi bika: ' + r.slow.map((x) => x.item).join(', '));
      if (r.top.length) parts.push('Sabse zyada bika: ' + r.top.map((x) => x.item).join(', '));
      return (parts.join('. ') || 'Sab theek hai.') + '.';
    }
    default: return '';
  }
}

export default function App() {
  const [state, setStateRaw] = useState(L.load);
  const [pending, setPendingRaw] = useState(null);
  const [settings, setSettings] = useState(loadSettings);
  const [showSettings, setShowSettings] = useState(false);
  const [tab, setTab] = useState('udhaar');
  const [chat, setChat] = useState([{ who: 'bot', text: 'Namaste! Bolkar likhiye: "Ramesh ji ko 450 ka saman udhaar diya" ya "Parle-G ke 10 carton aaye".' }]);
  const [status, setStatus] = useState('idle');
  const [listening, setListening] = useState(false);
  const [latency, setLatency] = useState([]);
  const [level, setLevel] = useState(0);
  const [text, setText] = useState('');
  const [toast, setToast] = useState('');

  const stateRef = useRef(state); const pendingRef = useRef(pending); const liveRef = useRef(null); const chatRef = useRef(null);
  const setState = (s) => { stateRef.current = s; setStateRaw(s); };
  const setPending = (p) => { pendingRef.current = p; setPendingRaw(p); };
  const mode = settings.apiKey || settings.tokenUrl ? 'live' : 'demo';

  const ctx = { getState: () => stateRef.current, setState, getPending: () => pendingRef.current, setPending, log: (kind, e) => setToast(`${kind === 'saved' ? 'Saved' : 'Removed'}: ${L.describe(e)}`) };

  useEffect(() => { if (toast) { const t = setTimeout(() => setToast(''), 3500); return () => clearTimeout(t); } }, [toast]);
  useEffect(() => { const el = chatRef.current; if (el) el.scrollTop = el.scrollHeight; }, [chat, pending]);
  useEffect(() => { localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings)); }, [settings]);

  const addChat = useCallback((who, t, append) => setChat((c) => {
    const last = c[c.length - 1];
    if (append && last?.who === who && last.open) return [...c.slice(0, -1), { ...last, text: last.text + t }];
    return [...c.slice(-40), { who, text: t, open: append }];
  }), []);
  const closeTurn = () => setChat((c) => c.map((m) => ({ ...m, open: false })));

  // ---------- Gemini Live mode ----------
  const startLive = async () => {
    const { LiveBahi } = await import('./lib/live.js');
    const live = new LiveBahi({
      handleTool: (name, args) => runTool(name, args, ctx),
      onEvent: (e) => {
        if (e.type === 'status') setStatus(e.value);
        if (e.type === 'error') { setStatus('error'); setToast(e.value); }
        if (e.type === 'user_text') {
          addChat('user', e.value, true);
          const p = pendingRef.current;
          if (p?.readbackDone && !p.ownerReplied) setPending({ ...p, ownerReplied: true });
        }
        if (e.type === 'bot_text') addChat('bot', e.value, true);
        if (e.type === 'turn_done') {
          closeTurn();
          const p = pendingRef.current;
          if (p && !p.readbackDone) setPending({ ...p, readbackDone: true });
        }
        if (e.type === 'latency') setLatency((l) => [...l.slice(-19), e.value]);
        if (e.type === 'level') setLevel(e.value);
        if (e.type === 'mic') setListening(e.value);
      },
    });
    liveRef.current = live;
    try {
      await live.connect({ apiKey: settings.apiKey, tokenUrl: settings.tokenUrl, model: settings.model });
      await live.startMic();
    } catch (err) { setStatus('error'); setToast(err.message); live.close(); liveRef.current = null; }
  };
  const stopLive = () => { liveRef.current?.close(); liveRef.current = null; setListening(false); setStatus('idle'); };

  // ---------- Offline demo mode ----------
  const demoHandle = (utter) => {
    if (!utter) return;
    addChat('user', utter);
    const t0 = performance.now();
    const intent = parse(utter);
    const p = pendingRef.current;
    let reply;
    if (intent?.reply === 'yes' && p) {
      setPending({ ...p, readbackDone: true, ownerReplied: true }); pendingRef.current = { ...p, readbackDone: true, ownerReplied: true };
      reply = sayResult('confirm_entry', runTool('confirm_entry', { pending_id: p.id }, ctx));
    } else if (intent?.reply === 'no' && p) {
      runTool('cancel_entry', { pending_id: p.id }, ctx); reply = 'Theek hai, cancel kiya. Dobara boliye.';
    } else if (intent?.tool) {
      if (p && intent.tool === 'propose_entry') runTool('cancel_entry', { pending_id: p.id }, ctx);
      const r = runTool(intent.tool, intent.args || {}, ctx);
      if (intent.tool === 'propose_entry' && pendingRef.current) setPending({ ...pendingRef.current, readbackDone: true });
      reply = sayResult(intent.tool, r, intent);
    } else reply = 'Samajh nahi aaya. Aise boliye: "Ramesh ko 450 udhaar" ya "Maggi ke 6 packet bike".';
    setLatency((l) => [...l.slice(-19), Math.round(performance.now() - t0)]);
    addChat('bot', reply); speak(reply, settings.lang);
  };
  const demoListen = async () => {
    setListening(true);
    try { demoHandle(await listenOnce(settings.lang)); } catch (err) { setToast(err.message); } finally { setListening(false); }
  };

  // ---------- shared controls ----------
  const onMic = () => (mode === 'live' ? (liveRef.current ? stopLive() : startLive()) : demoListen());
  const onSend = (e) => {
    e.preventDefault();
    const t = text.trim(); if (!t) return; setText('');
    if (mode === 'live' && liveRef.current) { addChat('user', t); const p = pendingRef.current; if (p?.readbackDone) setPending({ ...p, ownerReplied: true }); liveRef.current.sendText(t); }
    else demoHandle(t);
  };
  // Tap fallback for a noisy counter: the owner can confirm or cancel by touch.
  const tapConfirm = () => {
    const p = pendingRef.current; if (!p) return;
    pendingRef.current = { ...p, ownerReplied: true };
    const r = runTool('confirm_entry', { pending_id: p.id }, ctx);
    const line = sayResult('confirm_entry', r);
    addChat('bot', line);
    if (mode === 'live' && liveRef.current) liveRef.current.sendText(`[Owner tapped Confirm. Entry saved: ${r.entry}. Just acknowledge in one short line.]`); else speak(line, settings.lang);
  };
  const tapCancel = () => {
    const p = pendingRef.current; if (!p) return;
    runTool('cancel_entry', { pending_id: p.id }, ctx); addChat('bot', 'Cancel kiya.');
    if (mode === 'live' && liveRef.current) liveRef.current.sendText('[Owner tapped Cancel. Nothing was saved. Ask what to correct.]');
  };
  const tapUndo = () => { const r = runTool('undo_last', {}, ctx); const line = sayResult('undo_last', r); addChat('bot', line); if (mode !== 'live') speak(line, settings.lang); };

  const custs = L.customers(state); const st = L.stock(state); const br = L.brief(state);
  const avgLat = latency.length ? Math.round(latency.reduce((a, b) => a + b, 0) / latency.length) : null;
  const p95 = latency.length ? [...latency].sort((a, b) => a - b)[Math.min(latency.length - 1, Math.floor(latency.length * 0.95))] : null;
  const micLabel = mode === 'live' ? (liveRef.current ? 'Band karein' : 'Shuru karein') : listening ? 'Sun raha hoon…' : 'Bolein';

  return (
    <div className="app">
      <header className="top">
        <div className="brand"><span className="mark">ब</span><div><h1>Bahi</h1><p>Voice ledger for the shop counter</p></div></div>
        <div className="top-r">
          <span className={`pill ${mode}`}>{mode === 'live' ? `Gemini Live · ${status}` : 'Offline demo'}</span>
          <button className="icon" onClick={() => setShowSettings(true)} aria-label="Settings">⚙</button>
        </div>
      </header>

      <main className="grid">
        <section className="voice card">
          <div className="chat" ref={chatRef} aria-live="polite">
            {chat.map((m, i) => <div key={i} className={`bubble ${m.who}`}>{m.text}</div>)}
          </div>

          {pending && (
            <div className="pending">
              <div className="pending-h">Sahi hai? <small>Nothing is saved until you say haan or tap Confirm</small></div>
              <div className="pending-b">{L.describe(pending.entry)}</div>
              {pending.balanceAfter != null && <div className="pending-m">Balance after: {L.rupees(pending.balanceAfter)}</div>}
              {pending.stockAfter != null && <div className="pending-m">Stock after: {pending.stockAfter} {pending.entry.unit}</div>}
              {pending.warnings?.length > 0 && <div className="warn">{pending.warnings.map((w) => w.replace(/_/g, ' ')).join(' · ')}</div>}
              <div className="row"><button className="ok" onClick={tapConfirm}>Confirm</button><button className="ghost" onClick={tapCancel}>Cancel</button></div>
            </div>
          )}

          <div className="mic-row">
            <button className={`mic ${listening ? 'on' : ''}`} onClick={onMic} style={{ '--lvl': Math.min(1, level * 8) }}>
              <span className="mic-dot" />{micLabel}
            </button>
            <button className="ghost small" onClick={tapUndo}>Undo last</button>
          </div>
          <form className="type" onSubmit={onSend}>
            <input value={text} onChange={(e) => setText(e.target.value)} placeholder='Type: "Mohan se 300 wapas mile"' />
            <button className="send">Send</button>
          </form>
          <div className="metrics">
            <span>Turns: {latency.length}</span>
            <span>Avg reply: {avgLat != null ? `${avgLat} ms` : '–'}</span>
            <span>p95: {p95 != null ? `${p95} ms` : '–'}</span>
            <span className="muted">{mode === 'live' ? 'end of speech → first audio' : 'local parse time'}</span>
          </div>
        </section>

        <section className="book card">
          <nav className="tabs">
            {[['udhaar', 'Udhaar'], ['stock', 'Stock'], ['brief', 'Briefing'], ['history', 'History']].map(([k, l]) => (
              <button key={k} className={tab === k ? 'on' : ''} onClick={() => setTab(k)}>{l}</button>
            ))}
          </nav>

          {tab === 'udhaar' && (
            <div>
              <div className="total">Total baaki <b>{L.rupees(br.totalDue)}</b></div>
              <ul className="list">{custs.map((c) => (
                <li key={c.key}><span>{c.name}</span><b className={c.balance > 0 ? 'due' : 'clear'}>{L.rupees(c.balance)}</b></li>
              ))}</ul>
            </div>
          )}
          {tab === 'stock' && (
            <ul className="list">{st.map((x) => (
              <li key={x.key} className={x.qty <= x.reorderAt ? 'low' : ''}>
                <span>{x.item}<small>{x.sold7} sold this week · reorder at {x.reorderAt}</small></span>
                <b>{x.qty} {x.unit}</b>
              </li>
            ))}</ul>
          )}
          {tab === 'brief' && (
            <div className="brief">
              <h3>Running out</h3>{br.low.length ? br.low.map((x) => <p key={x.item}>{x.item}: {x.qty} {x.unit} left</p>) : <p className="muted">Nothing low</p>}
              <h3>Udhaar older than 7 days</h3>{br.overdue.length ? br.overdue.map((x) => <p key={x.name}>{x.name}: {L.rupees(x.due)}, {x.days} days</p>) : <p className="muted">None</p>}
              <h3>Not sold this week</h3>{br.slow.length ? br.slow.map((x) => <p key={x.item}>{x.item}: {x.qty} {x.unit}</p>) : <p className="muted">None</p>}
              <h3>Top sellers this week</h3>{br.top.length ? br.top.map((x) => <p key={x.item}>{x.item}: {x.sold7} {x.unit}</p>) : <p className="muted">None</p>}
              <button className="ghost" onClick={() => (mode === 'live' && liveRef.current ? liveRef.current.sendText('Aaj ki morning briefing sunao.') : demoHandle('aaj ka hisaab batao'))}>Speak briefing</button>
            </div>
          )}
          {tab === 'history' && (
            <ul className="list hist">{[...state.entries].reverse().map((x) => (
              <li key={x.id} className={x.undone ? 'undone' : ''}><span>{L.describe(x)}<small>{fmtTime(x.ts)}{x.undone ? ' · undone' : ''}</small></span></li>
            ))}</ul>
          )}
        </section>
      </main>

      {showSettings && (
        <div className="sheet" onClick={() => setShowSettings(false)}>
          <div className="sheet-b card" onClick={(e) => e.stopPropagation()}>
            <h2>Settings</h2>
            <label>Gemini API key <small>Stored only in this browser. Leave empty for the offline demo.</small>
              <input type="password" value={settings.apiKey} onChange={(e) => setSettings({ ...settings, apiKey: e.target.value.trim() })} placeholder="AIza…" /></label>
            <label>Token server URL <small>Production: the Cloud Run server mints short-lived tokens, so no key sits in the browser.</small>
              <input value={settings.tokenUrl} onChange={(e) => setSettings({ ...settings, tokenUrl: e.target.value.trim() })} placeholder="/api/token" /></label>
            <label>Live model<input value={settings.model} onChange={(e) => setSettings({ ...settings, model: e.target.value.trim() })} /></label>
            <label>Speech language (offline demo)
              <select value={settings.lang} onChange={(e) => setSettings({ ...settings, lang: e.target.value })}>
                <option value="hi-IN">Hindi</option><option value="bn-IN">Bengali</option><option value="en-IN">English (India)</option>
              </select></label>
            <div className="row">
              <button className="ghost" onClick={() => { setState(L.reset()); setPending(null); setToast('Demo data reset'); }}>Reset demo data</button>
              <button className="ok" onClick={() => setShowSettings(false)}>Done</button>
            </div>
          </div>
        </div>
      )}
      {toast && <div className="toast">{toast}</div>}
    </div>
  );
}
