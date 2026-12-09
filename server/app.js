import express from 'express';
import helmet from 'helmet';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createTranscriptionRepository } from './repository.js';
import { validateTranscription, parseId } from './validation.js';

const publicDir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'public');

/**
 * Builds the Express app (REST API + static dashboard).
 * Kept separate from index.js so tests can create it with a test database.
 */
export function createApp({ pool, sttAvailable = false, sttModel = null }) {
  const repo = createTranscriptionRepository(pool);
  const app = express();

  app.disable('x-powered-by');
  app.use(helmet({
    contentSecurityPolicy: {
      directives: {
        defaultSrc: ["'self'"],
        connectSrc: ["'self'", 'ws:', 'wss:'],
        mediaSrc: ["'self'", 'blob:'],
      },
    },
  }));
  app.use(express.json({ limit: '256kb' }));
  app.use(express.static(publicDir));

  // ---- meta ---------------------------------------------------------------
  app.get('/api/health', async (_req, res) => {
    await pool.query('SELECT 1');
    res.json({ status: 'ok', database: 'up' });
  });

  app.get('/api/config', (_req, res) => {
    res.json({ geminiLive: sttAvailable, model: sttAvailable ? sttModel : null });
  });

  // ---- CRUD: /api/transcriptions -----------------------------------------
  // READ (list + search + pagination)
  app.get('/api/transcriptions', async (req, res) => {
    const limit = Math.min(Math.max(parseInt(req.query.limit, 10) || 20, 1), 100);
    const offset = Math.max(parseInt(req.query.offset, 10) || 0, 0);
    const search = typeof req.query.search === 'string' ? req.query.search.trim().slice(0, 200) : '';
    const { items, total } = await repo.list({ search, limit, offset });
    res.json({ items, total, limit, offset });
  });

  // READ (one)
  app.get('/api/transcriptions/:id', async (req, res) => {
    const id = parseId(req.params.id);
    if (!id) return res.status(400).json({ error: 'invalid id' });
    const row = await repo.get(id);
    if (!row) return res.status(404).json({ error: 'transcription not found' });
    res.json(row);
  });

  // CREATE
  app.post('/api/transcriptions', async (req, res) => {
    const { value, errors } = validateTranscription(req.body);
    if (errors.length) return res.status(400).json({ error: 'validation failed', details: errors });
    const row = await repo.create(value);
    res.status(201).location(`/api/transcriptions/${row.id}`).json(row);
  });

  // UPDATE (partial — send only the fields you want to change)
  app.put('/api/transcriptions/:id', async (req, res) => {
    const id = parseId(req.params.id);
    if (!id) return res.status(400).json({ error: 'invalid id' });
    const { value, errors } = validateTranscription(req.body, { partial: true });
    if (errors.length) return res.status(400).json({ error: 'validation failed', details: errors });
    const row = await repo.update(id, value);
    if (!row) return res.status(404).json({ error: 'transcription not found' });
    res.json(row);
  });

  // DELETE
  app.delete('/api/transcriptions/:id', async (req, res) => {
    const id = parseId(req.params.id);
    if (!id) return res.status(400).json({ error: 'invalid id' });
    const deleted = await repo.remove(id);
    if (!deleted) return res.status(404).json({ error: 'transcription not found' });
    res.status(204).end();
  });

  app.use('/api', (_req, res) => res.status(404).json({ error: 'not found' }));

  // Central error handler (Express 5 forwards rejected async handlers here).
  app.use((err, _req, res, _next) => {
    if (err.type === 'entity.parse.failed') return res.status(400).json({ error: 'invalid JSON body' });
    if (err.type === 'entity.too.large') return res.status(413).json({ error: 'request body too large' });
    console.error('[api]', err);
    res.status(500).json({ error: 'internal server error' });
  });

  return app;
}
