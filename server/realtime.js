import { WebSocketServer } from 'ws';

/**
 * WebSocket endpoint  /ws/transcribe?lang=auto|hi-IN|en-IN
 *
 * Protocol
 *   browser -> server : binary frames = raw PCM16 mono 16 kHz audio (~100 ms each)
 *                       text frame   = {"type":"stop"}  (user pressed Stop)
 *   server -> browser : {"type":"ready"}                 speech service connected, start talking
 *                       {"type":"interim","text":"..."}  live partial text (replace)
 *                       {"type":"final","text":"..."}    finished utterance (append)
 *                       {"type":"error","message":"..."}
 *                       {"type":"done"}                  everything flushed, socket will close
 */
const LANG_CODE = /^[a-z]{2,3}(-[A-Z]{2})?$/;
const FLUSH_WAIT_MS = 2500;
const MAX_BUFFERED_CHUNKS = 60; // ~6 s of audio buffered while the upstream session opens

export function parseLanguageCodes(lang) {
  if (!lang || lang === 'auto') return [];
  return lang.split(',').map((c) => c.trim()).filter((c) => LANG_CODE.test(c)).slice(0, 3);
}

export function attachRealtime(httpServer, { transcriber }) {
  const wss = new WebSocketServer({ server: httpServer, path: '/ws/transcribe', maxPayload: 256 * 1024 });

  wss.on('connection', async (ws, req) => {
    const send = (msg) => { if (ws.readyState === ws.OPEN) ws.send(JSON.stringify(msg)); };

    if (!transcriber) {
      send({ type: 'error', message: 'Server-side transcription is not configured (GEMINI_API_KEY missing). Use the Browser engine instead.' });
      ws.close(1011, 'not configured');
      return;
    }

    const languageCodes = parseLanguageCodes(new URL(req.url, 'http://localhost').searchParams.get('lang'));
    let session = null;
    let clientGone = false;
    let stopping = false;
    const buffered = [];

    const finish = () => {
      send({ type: 'done' });
      session?.close();
      if (ws.readyState === ws.OPEN) ws.close(1000, 'done');
    };

    ws.on('message', (data, isBinary) => {
      if (isBinary) {
        if (stopping) return;
        if (session) session.sendAudio(data);
        else if (buffered.length < MAX_BUFFERED_CHUNKS) buffered.push(data);
        return;
      }
      let msg;
      try { msg = JSON.parse(data.toString()); } catch { return; }
      if (msg.type === 'stop' && !stopping) {
        stopping = true;
        session?.end();
        // Give the model a moment to emit the final transcription of the last utterance.
        setTimeout(finish, session ? FLUSH_WAIT_MS : 0);
      }
    });

    ws.on('close', () => {
      clientGone = true;
      session?.close();
    });

    try {
      session = await transcriber({
        languageCodes,
        onInterim: (text) => send({ type: 'interim', text }),
        onFinal: (text) => send({ type: 'final', text }),
        onError: (message) => send({ type: 'error', message }),
        onClose: (reason) => {
          // Upstream closed on its own (e.g. 10-minute session limit) while the user was still talking.
          if (!clientGone && !stopping) {
            send({ type: 'error', message: `Speech service closed the session${reason ? `: ${reason}` : ''}` });
            finish();
          }
        },
      });
    } catch (err) {
      console.error('[realtime] could not open speech session:', err.message);
      send({ type: 'error', message: `Could not connect to speech service: ${err.message}` });
      ws.close(1011, 'upstream failed');
      return;
    }

    if (clientGone) { session.close(); return; }
    for (const chunk of buffered.splice(0)) session.sendAudio(chunk);
    if (stopping) session.end();
    send({ type: 'ready' });
  });

  return wss;
}
