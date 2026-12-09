import 'dotenv/config';
import http from 'node:http';
import { createPool, migrate } from './db.js';
import { createApp } from './app.js';
import { attachRealtime } from './realtime.js';
import { createGeminiTranscriber } from './transcriber/gemini.js';

const PORT = Number(process.env.PORT) || 3000;
const GEMINI_MODEL = process.env.GEMINI_MODEL || 'gemini-3.5-transcribe-live';

async function main() {
  const pool = createPool();
  await migrate(pool);

  const transcriber = process.env.GEMINI_API_KEY
    ? createGeminiTranscriber({ apiKey: process.env.GEMINI_API_KEY, model: GEMINI_MODEL })
    : null;
  if (!transcriber) console.warn('[stt] GEMINI_API_KEY not set — only the in-browser speech engine will be available.');

  const app = createApp({ pool, sttAvailable: Boolean(transcriber), sttModel: GEMINI_MODEL });
  const server = http.createServer(app);
  attachRealtime(server, { transcriber });

  server.listen(PORT, () => console.log(`Speech-to-text app running on http://localhost:${PORT}`));

  const shutdown = () => {
    console.log('Shutting down…');
    server.close(() => pool.end().then(() => process.exit(0)));
    setTimeout(() => process.exit(0), 5000).unref();
  };
  process.on('SIGTERM', shutdown);
  process.on('SIGINT', shutdown);
}

main().catch((err) => {
  console.error('Failed to start:', err.message);
  process.exit(1);
});
