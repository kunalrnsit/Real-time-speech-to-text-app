# Bolo — Real-time Speech to Text (Hindi + English / Hinglish)

A full-stack web app where you speak, in Hindi, English or a mix of both, and see your words **transcribed live as you talk**. Transcriptions are saved in **PostgreSQL**, and a dashboard lets you **create, read, search, update and delete** them.

> Built for the Procucev AI Full Stack Developer assignment (Assignment 1: Real-time Transcription).

**Live demo:** `<your-deployed-url>` · **Stack:** Node.js · Express · WebSocket · PostgreSQL · Gemini Live API · Vanilla JS

---

## Features

| Requirement | How it's met |
|---|---|
| Real-time speech to text | Audio streams every ~100 ms over a WebSocket; partial text appears while you speak and is finalized at each pause |
| Multilingual (Hindi + English mix) | Gemini Live **automatic language detection with code-switching** (`languageCodes: []`), or pin `hi-IN` / `en-IN` |
| Store in a relational DB | PostgreSQL table `transcriptions`, created automatically on startup |
| History dashboard with CRUD | Create (Save), Read (list, search, pagination, expand), Update (edit dialog), Delete (confirm dialog) |
| Text to speech (optional note) | "Read aloud" on every saved item, using the browser's built-in `speechSynthesis` (picks a Hindi or English voice automatically) |
| Deployable | Dockerfile, `docker-compose.yml`, and a one-click Render Blueprint (`render.yaml`) |

Extra: two speech engines (Gemini Live on the server, plus the browser's own speech recognition as a no-key fallback), a mic level meter, edit-before-save, "continue speaking" to extend a transcript, a dark mode, integration tests and a GitHub Actions CI workflow.

---

## Architecture

```
 Browser                                   Node.js server                       Google
┌────────────────────────────┐   WS     ┌──────────────────────────┐   WS    ┌──────────────────┐
│ Mic → AudioWorklet         │ binary   │ /ws/transcribe            │ base64  │ Gemini Live API  │
│ (48 kHz float → 16 kHz     │ ───────► │  • buffers audio until    │ ──────► │ gemini-3.5-      │
│  16-bit PCM, 100 ms chunks)│          │    upstream is ready      │         │ transcribe-live  │
│                            │ ◄─────── │  • relays interim / final │ ◄────── │                  │
│ Live transcript view       │  JSON    │    text                   │         └──────────────────┘
│                            │          │                           │
│ Dashboard (CRUD)           │  REST    │ /api/transcriptions       │   SQL   ┌──────────────────┐
│                            │ ◄──────► │  Express + validation     │ ◄─────► │ PostgreSQL       │
└────────────────────────────┘          └──────────────────────────┘         └──────────────────┘
```

**Why the server sits in the middle:** the Gemini API key stays on the server and is never sent to the browser.

---

## How it works, step by step

### 1. Capturing audio in the browser (`public/pcm-worklet.js`)
- `getUserMedia` opens the microphone, with echo cancellation and noise suppression turned on.
- An **AudioWorklet** runs on the audio thread. It averages and downsamples the mic's 44.1/48 kHz float samples to **16 kHz, 16-bit little-endian mono PCM**, the format Gemini Live expects.
- Every 1,600 samples (**100 ms**) it posts a chunk to the main thread, which sends it as a **binary WebSocket frame**.

### 2. Streaming to the speech engine (`server/realtime.js`, `server/transcriber/gemini.js`)
- The browser connects to `ws(s)://<host>/ws/transcribe?lang=auto`.
- The server opens a **Gemini Live** session with `inputAudioTranscription: { languageCodes: [] }`. The empty list turns on automatic language detection, including switching between Hindi and English mid-sentence.
- Audio that arrives before the upstream session is ready is **buffered** (up to about 6 s), so the first words are never lost.
- Each chunk is forwarded with `session.sendRealtimeInput({ audio: { data, mimeType: 'audio/pcm;rate=16000' } })`.

### 3. Showing text in real time (`public/app.js`)
Gemini sends two kinds of events, and the server relays each one as JSON:
- `interim`: a partial guess for the sentence in progress. It **replaces** the grey text.
- `final`: the finished text for a completed utterance. It is **appended** to the black text.

When you press **Stop**, the browser sends `{"type":"stop"}`. The server sends `audioStreamEnd` so Gemini flushes the last sentence, waits for it, replies `{"type":"done"}` and closes. Any interim text left over is kept, so nothing gets lost.

### 4. Saving and managing history (`server/app.js`, `server/repository.js`)
- After stopping, the transcript becomes an editable textarea so you can fix words, then press **Save**, which sends `POST /api/transcriptions`.
- The title is optional. If you leave it blank, the first 8 words are used.
- The dashboard loads `GET /api/transcriptions` with search (`ILIKE` on title and text) and pagination.
- **Edit** sends `PUT /api/transcriptions/:id` as a partial update and sets `updated_at`. **Delete** sends `DELETE /api/transcriptions/:id` after a confirmation dialog.
- Every SQL statement is **parameterised**, so SQL injection isn't possible. Every input is validated (`server/validation.js`), and errors come back as clear 400/404 JSON.

### 5. Fallback engine: browser speech recognition
If no `GEMINI_API_KEY` is set, or you prefer it, the **Browser** engine uses the Web Speech API built into Chrome and Edge (`hi-IN` handles Hinglish well). It needs no key or server work, and it restarts automatically after pauses.

---

## Database schema

```sql
CREATE TABLE transcriptions (
  id               SERIAL PRIMARY KEY,
  title            VARCHAR(200) NOT NULL,
  text             TEXT         NOT NULL,
  language         VARCHAR(40)  NOT NULL DEFAULT 'auto',    -- auto | hi-IN | en-IN
  engine           VARCHAR(30)  NOT NULL DEFAULT 'manual',  -- gemini-live | web-speech | manual
  duration_seconds INTEGER      NOT NULL DEFAULT 0,
  created_at       TIMESTAMPTZ  NOT NULL DEFAULT NOW(),
  updated_at       TIMESTAMPTZ  NOT NULL DEFAULT NOW()
);
```

## REST API

| Method | Endpoint | Description |
|---|---|---|
| GET | `/api/transcriptions?search=&limit=20&offset=0` | List, newest first, with search and pagination → `{ items, total, limit, offset }` |
| GET | `/api/transcriptions/:id` | Get one |
| POST | `/api/transcriptions` | Create. Body: `{ text*, title?, language?, engine?, duration_seconds? }` → `201` |
| PUT | `/api/transcriptions/:id` | Partial update of any of the fields above |
| DELETE | `/api/transcriptions/:id` | Delete → `204` |
| GET | `/api/health` | Server and database health check |
| GET | `/api/config` | Whether the Gemini Live engine is configured |
| WS | `/ws/transcribe?lang=auto\|hi-IN\|en-IN` | Real-time transcription stream (protocol documented in `server/realtime.js`) |

Example:
```bash
curl -X POST http://localhost:3000/api/transcriptions \
  -H 'Content-Type: application/json' \
  -d '{"text":"Kal meeting hai at 10 AM","language":"auto","engine":"manual"}'
```

---

## Project structure

```
├── server/
│   ├── index.js              # entry point: env, DB migration, HTTP + WebSocket server
│   ├── app.js                # Express app: REST CRUD routes, security headers, error handling
│   ├── realtime.js           # WebSocket endpoint relaying audio ↔ speech engine
│   ├── transcriber/gemini.js # Gemini Live API streaming client
│   ├── repository.js         # all SQL (parameterised)
│   ├── validation.js         # request validation
│   └── db.js                 # pg pool + schema migration
├── public/
│   ├── index.html            # dashboard UI
│   ├── app.js                # recorder, engines, CRUD UI, text-to-speech
│   ├── pcm-worklet.js        # mic → 16 kHz PCM16 converter (AudioWorklet)
│   └── styles.css
├── test/api.test.js          # integration tests (real Postgres, HTTP and WebSocket)
├── Dockerfile · docker-compose.yml · render.yaml · .github/workflows/ci.yml
└── .env.example
```

---

## Run locally

**Option A: Docker (easiest)**
```bash
cp .env.example .env            # add your GEMINI_API_KEY (optional)
docker compose up --build       # → http://localhost:3000
```

**Option B: Node + your own Postgres**
```bash
npm install
cp .env.example .env            # set DATABASE_URL and GEMINI_API_KEY
npm run dev                     # → http://localhost:3000
```
Get a free Gemini API key at <https://aistudio.google.com/apikey>.
Microphone access needs `localhost` or HTTPS.

## Tests
```bash
TEST_DATABASE_URL=postgres://postgres:postgres@localhost:5432/stt_test npm test
```
These cover the full CRUD lifecycle with Hinglish text, search and pagination, validation, SQL-injection safety, language parsing, and the complete WebSocket protocol (audio in → interim/final out → flush → done), using a fake speech engine. CI runs them on every push.

## Deploy (Render, free tier)
1. Push this repo to GitHub.
2. In Render: **New → Blueprint**, then select the repo. `render.yaml` creates the web service and a PostgreSQL database.
3. When asked, paste your `GEMINI_API_KEY`.
4. Open the `https://…onrender.com` URL. HTTPS is automatic, which the microphone needs, and WebSockets work out of the box.

Any Docker host works too (Railway, Fly.io, Google Cloud Run, a VM). Set `DATABASE_URL` and `GEMINI_API_KEY`.

---

## Design decisions and trade-offs
- **Server-side relay, not browser → Gemini directly:** keeps the API key secret and leaves room for auth and rate limiting later.
- **Vanilla JS frontend:** no build step, one deployable service, fast to load. The logic is split into small engine classes so it could move to React easily.
- **Two engines behind one interface** (`start` / `stop` / `onInterim` / `onFinal`): adding a self-hosted model such as Whisper or faster-whisper would be one more class on the server side.
- **Schema auto-migration on boot:** zero manual DB setup when deploying.

## Possible improvements
- Self-hosted open-source engine (faster-whisper / Vosk) as a third option
- User accounts so each person sees only their own history
- Automatic reconnect across Gemini's 10-minute session limit (the app currently stops cleanly at 9.5 minutes)
- Export history (TXT / SRT / PDF)
