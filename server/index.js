import 'dotenv/config';
import http from 'node:http';
import { createPool, migrate } from './db.js';
import { createApp } from './app.js';

const PORT = Number(process.env.PORT) || 3000;

async function main() {
  const pool = createPool();
  await migrate(pool);

  const app = createApp({ pool });
  const server = http.createServer(app);
  server.listen(PORT, () => console.log(`Speech-to-text API running on http://localhost:${PORT}`));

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
