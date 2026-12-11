# Bahi: a voice ledger for the shop counter

Built for **Build with Google Gemini** (Problem statement 02, Voice-Driven Agentic Workflow Automation) by OMX Digital.

A kirana, hardware, medical or garment shop owner speaks one sentence in Hindi, Bengali, English or a mix:

> "Ramesh ji ko 450 rupaye ka saman udhaar diya" · "Parle-G ke 10 carton aaye" · "Kiska paisa baaki hai?"

Gemini Live understands the sentence, calls a ledger tool, **reads the entry back aloud and saves it only after the owner says "haan"**. A wrong entry is removed with one word: "pichla hatao". Every answer about money or stock comes from the shop's own ledger through a tool, never from the model's memory.

## What works in this prototype

| Feature | How |
|---|---|
| Speak an entry: udhaar, payment, stock in, sale | Gemini Live API, native audio in and out, function calling |
| Spoken read-back before every save | `propose_entry` stages; `confirm_entry` saves. The app refuses `confirm_entry` until the owner has spoken after the read-back (guardrail enforced in code, not only in the prompt) |
| Undo | "galat / pichla hatao / undo" calls `undo_last`; entries are append-only and marked undone, never deleted |
| Questions | `get_balance`, `list_dues`, `stock_status`, `morning_brief` read the ledger |
| Morning briefing | Items about to run out, udhaar older than 7 days, stock not sold this week, top sellers |
| Noisy counter fallback | Confirm / Cancel / Undo buttons and a text box beside the mic |
| Sanity checks | Missing amount or name is asked again; amounts above ₹2,00,000 rejected; new customer, new item, payment above due and sale above stock are flagged in the read-back |
| Live latency meter | End of owner's speech to first audio byte, average and p95, shown under the mic |
| Offline demo | Without a key, a small Hinglish parser drives the same tools, so the flow can be shown anywhere |
| Phone and laptop | One responsive layout |

## Architecture

```mermaid
flowchart LR
  subgraph Phone["Owner's phone or counter laptop (browser)"]
    MIC["Mic, 16 kHz PCM<br/>voiced audio only"] --> WS
    UI["Bahi app (React)<br/>pending card, Confirm, Undo"]
    TOOLS["Ledger tools<br/>propose, confirm, cancel, undo,<br/>balance, dues, stock, brief"]
    STORE[("Ledger<br/>append-only entries")]
    TOOLS <--> STORE
    UI <--> TOOLS
  end
  WS["Gemini Live session<br/>WebSocket"] <--> GEM["Gemini Live API<br/>speech in, reasoning, speech out,<br/>function calls"]
  GEM -- "function call" --> TOOLS
  TOOLS -- "function response" --> GEM
  GEM -- "24 kHz audio read-back" --> SPK["Speaker"]
  subgraph GCP["Google Cloud"]
    RUN["Cloud Run<br/>serves app, mints 1-use<br/>ephemeral Live tokens"]
    SM["Secret Manager<br/>Gemini API key"]
    FS[("Firestore (next step)<br/>per-shop ledger sync")]
  end
  UI -- "POST /api/token" --> RUN
  SM --> RUN
  STORE -. "sync when online" .-> FS
```

**Why the guardrail sits in code:** a model can call `confirm_entry` on its own. The app only accepts it after (1) the read-back turn has finished and (2) a new owner utterance arrived, or the owner tapped Confirm. Tested in `test/flow.test.mjs`.

**Why tokens:** the browser never holds the Gemini key. Cloud Run mints a single-use token that expires in 30 minutes and locks the model, the system prompt and the tool list, so a token cannot be reused for anything else.

**Cost guard:** the Live API bills every second of audio sent. The app sends only voiced audio, with 320 ms of pre-roll and about 1 s of trailing audio so Gemini's own voice detection still sees the pause.

## Latency targets

| Step | Target | How it is measured |
|---|---|---|
| End of owner's speech to first audio of read-back | under 800 ms median, under 1.5 s p95 | Live meter in the app (mic level drop to first audio chunk) |
| "Haan" to entry saved | under 300 ms after the confirm call arrives | Local write, no network |
| Undo | under 1 s end to end | Same path as a question |
| Morning briefing starts speaking | under 1.5 s | Same meter |

## Unit economics (per shop, per month)

Gemini Live (`gemini-4-live`) paid tier, from Google's pricing page: audio input **$0.005 per minute**, audio output **$0.018 per minute**.

Usage assumptions (to be checked against real shops in the pilot):

| Item | Per day | Audio in | Audio out |
|---|---|---|---|
| Entries (speak, read-back, "haan") | 40 | 10 s each | 5 s each |
| Questions ("kiska baaki hai") | 5 | 4 s each | 8 s each |
| Morning briefing | 1 | none | 30 s |
| **Total** | | **7.0 min** | **4.5 min** |

Daily model cost = 7.0 × $0.005 + 4.5 × $0.018 = **$0.116**. Over 30 days, **$3.48**, about **₹306** at an assumed ₹88 per US dollar. With a 20% margin for prompt and tool tokens, plan for **about ₹370 per shop per month** in model cost. Cloud Run, Secret Manager and Firestore stay inside free tiers at pilot scale.

So any monthly fee comfortably above ₹370 covers the model cost per shop; the remaining cost is support and onboarding.

## Demo plan (1 to 2 minute video)

1. **0:00 to 0:10** Problem: a paper khata and a busy counter.
2. **0:10 to 0:35** "Ramesh ji ko 450 ka saman udhaar diya". Bahi reads back "Ramesh ko ₹450 udhaar, saman. Sahi hai?" Owner: "haan". Udhaar tab shows the new balance.
3. **0:35 to 0:50** Guardrail: "Mohan ko 300 udhaar" then "nahi, 350". Bahi cancels and reads back ₹350.
4. **0:50 to 1:05** Undo: "pichla hatao". History shows the entry struck out.
5. **1:05 to 1:20** Stock: "Parle-G ke 10 carton aaye", then "Maggi ke 6 packet bike".
6. **1:20 to 1:40** "Kiska paisa baaki hai?" and the morning briefing.
7. **1:40 to 1:55** Latency meter on screen, then the architecture slide.

## Run it

```bash
npm install
npm run dev          # open the printed address; add a Gemini API key in Settings, or use the offline demo
npm test             # guardrail and ledger tests
```

## Deploy to Cloud Run

```bash
gcloud services enable run.googleapis.com secretmanager.googleapis.com cloudbuild.googleapis.com
printf '%s' "YOUR_GEMINI_API_KEY" | gcloud secrets create gemini-api-key --data-file=-
gcloud run deploy bahi --source . --region asia-south1 --allow-unauthenticated \
  --set-secrets GEMINI_API_KEY=gemini-api-key:latest --set-env-vars LIVE_MODEL=gemini-4-live
```

Then open the service address, go to Settings and set Token server URL to `/api/token`.

## Files

- `src/lib/ledger.js` append-only ledger, balances, stock, briefing
- `src/lib/tools.js` Gemini function declarations, system prompt, guardrails
- `src/lib/live.js` Gemini Live session, mic streaming, audio playback, latency meter
- `src/lib/demo.js` offline Hinglish parser and browser speech for the no-key demo
- `server/index.mjs` Cloud Run server: static app and ephemeral tokens
- `test/flow.test.mjs` guardrail tests
