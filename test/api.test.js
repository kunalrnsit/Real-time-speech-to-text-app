// Integration tests: real PostgreSQL + real HTTP.
// Run:  TEST_DATABASE_URL=postgres://postgres@localhost:5432/stt_test npm test
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import request from 'supertest';
import { createPool, migrate } from '../server/db.js';
import { createApp } from '../server/app.js';

const DB_URL = process.env.TEST_DATABASE_URL;
let pool, app;

before(async () => {
  if (!DB_URL) throw new Error('Set TEST_DATABASE_URL to run the tests');
  pool = createPool(DB_URL);
  await migrate(pool);
  await pool.query('TRUNCATE transcriptions RESTART IDENTITY');
  app = createApp({ pool });
});

after(async () => {
  await pool.end();
});

test('health and config', async () => {
  await request(app).get('/api/health').expect(200, { status: 'ok', database: 'up' });
  const { body } = await request(app).get('/api/config').expect(200);
  assert.equal(body.geminiLive, false);
});

test('full CRUD lifecycle with Hinglish text', async () => {
  // CREATE
  const text = 'Kal meeting hai at 10 AM, please सबको inform कर देना';
  const created = await request(app).post('/api/transcriptions')
    .send({ text, language: 'auto', engine: 'gemini-live', duration_seconds: 7 })
    .expect(201);
  assert.equal(created.body.text, text);
  assert.equal(created.body.title, 'Kal meeting hai at 10 AM, please सबको…');
  assert.equal(created.headers.location, `/api/transcriptions/${created.body.id}`);
  const id = created.body.id;

  // READ one + list
  const one = await request(app).get(`/api/transcriptions/${id}`).expect(200);
  assert.equal(one.body.engine, 'gemini-live');
  const list = await request(app).get('/api/transcriptions').expect(200);
  assert.equal(list.body.total, 1);

  // UPDATE (partial)
  const updated = await request(app).put(`/api/transcriptions/${id}`).send({ title: 'Team reminder' }).expect(200);
  assert.equal(updated.body.title, 'Team reminder');
  assert.equal(updated.body.text, text, 'text untouched by partial update');
  assert.ok(new Date(updated.body.updated_at) >= new Date(updated.body.created_at));

  // DELETE
  await request(app).delete(`/api/transcriptions/${id}`).expect(204);
  await request(app).get(`/api/transcriptions/${id}`).expect(404);
  await request(app).delete(`/api/transcriptions/${id}`).expect(404);
});

test('search and pagination', async () => {
  for (const t of ['Aaj mausam accha hai', 'Order pizza tonight', 'मुझे pizza पसंद है']) {
    await request(app).post('/api/transcriptions').send({ text: t }).expect(201);
  }
  const pizza = await request(app).get('/api/transcriptions?search=pizza').expect(200);
  assert.equal(pizza.body.total, 2);
  const page = await request(app).get('/api/transcriptions?limit=2&offset=0').expect(200);
  assert.equal(page.body.items.length, 2);
  assert.equal(page.body.total, 3);
  assert.equal(page.body.items[0].text, 'मुझे pizza पसंद है', 'newest first');
});

test('validation and error handling', async () => {
  await request(app).post('/api/transcriptions').send({ text: '   ' }).expect(400);
  await request(app).post('/api/transcriptions').send({ text: 'ok', engine: 'nope' }).expect(400);
  await request(app).post('/api/transcriptions').send({ text: 'ok', duration_seconds: -1 }).expect(400);
  await request(app).put('/api/transcriptions/1').send({}).expect(400);
  await request(app).get('/api/transcriptions/abc').expect(400);
  await request(app).post('/api/transcriptions').set('Content-Type', 'application/json').send('{bad json').expect(400);
  // SQL injection attempt is treated as plain search text
  const inj = await request(app).get(`/api/transcriptions?search=${encodeURIComponent("'; DROP TABLE transcriptions; --")}`).expect(200);
  assert.equal(inj.body.total, 0);
  await request(app).get('/api/transcriptions').expect(200);
});
