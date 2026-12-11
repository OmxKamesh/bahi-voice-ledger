// Cloud Run server: serves the built app and mints short-lived Gemini Live tokens,
// so the API key never reaches the browser. Needs GEMINI_API_KEY in the environment
// (from Secret Manager on Cloud Run). No other dependencies.
import http from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, join, normalize } from 'node:path';
import { GoogleGenAI, Modality } from '@google/genai';
import { SYSTEM, declarations } from '../src/lib/tools.js';

const PORT = process.env.PORT || 8080;
const MODEL = process.env.LIVE_MODEL || 'gemini-4-live';
const DIST = new URL('../dist/', import.meta.url).pathname;
const ai = new GoogleGenAI({ apiKey: process.env.GEMINI_API_KEY, httpOptions: { apiVersion: 'v1alpha' } });
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.json': 'application/json' };
const hits = new Map(); // per-IP token limit: 30 an hour

async function token(req, res) {
  const ip = req.headers['x-forwarded-for']?.split(',')[0] || req.socket.remoteAddress;
  const h = (hits.get(ip) || []).filter((t) => Date.now() - t < 3600e3);
  if (h.length >= 30) { res.writeHead(429).end(); return; }
  hits.set(ip, [...h, Date.now()]);
  const t = await ai.authTokens.create({
    config: {
      uses: 1,
      expireTime: new Date(Date.now() + 30 * 60e3).toISOString(),
      newSessionExpireTime: new Date(Date.now() + 60e3).toISOString(),
      // Lock the model and the guardrail prompt and tools so a token can't be reused for anything else.
      liveConnectConstraints: { model: MODEL, config: { responseModalities: [Modality.AUDIO], systemInstruction: SYSTEM, tools: [{ functionDeclarations: declarations }] } },
      lockAdditionalFields: [],
    },
  });
  res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' }).end(JSON.stringify({ token: t.name, model: MODEL }));
}

http.createServer(async (req, res) => {
  try {
    if (req.method === 'POST' && req.url === '/api/token') return await token(req, res);
    const path = normalize(decodeURIComponent(req.url.split('?')[0])).replace(/^(\.\.[/\\])+/, '');
    const file = join(DIST, path.endsWith('/') ? 'index.html' : path);
    const body = await readFile(file).catch(() => readFile(join(DIST, 'index.html')));
    res.writeHead(200, { 'content-type': TYPES[extname(file)] || 'text/html' }).end(body);
  } catch (e) {
    console.error(e); res.writeHead(500).end('error');
  }
}).listen(PORT, () => console.log('Bahi on :' + PORT));
