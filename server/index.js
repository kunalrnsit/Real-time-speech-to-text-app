import 'dotenv/config';
import express from 'express';
import { createPool, migrate } from './db.js';

const PORT = Number(process.env.PORT) || 3000;

async function main() {
  const pool = createPool();
  await migrate(pool);

  const app = express();
  app.get('/api/health', async (_req, res) => {
    await pool.query('SELECT 1');
    res.json({ status: 'ok', database: 'up' });
  });

  app.listen(PORT, () => console.log(`Server running on http://localhost:${PORT}`));
}

main().catch((err) => {
  console.error('Failed to start:', err.message);
  process.exit(1);
});
