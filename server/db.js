import pg from 'pg';

const { Pool } = pg;

/**
 * Creates a PostgreSQL connection pool.
 * DATABASE_URL example: postgres://user:password@localhost:5432/stt
 * Set PGSSL=true for hosted databases that need SSL without a full CA chain
 * (or put ?sslmode=require in the URL itself).
 */
export function createPool(connectionString = process.env.DATABASE_URL) {
  if (!connectionString) {
    throw new Error('DATABASE_URL is not set. Copy .env.example to .env and fill it in.');
  }
  const ssl = process.env.PGSSL === 'true' ? { rejectUnauthorized: false } : undefined;
  return new Pool({ connectionString, ssl, max: 10 });
}

/** Creates the schema if it does not exist (idempotent, runs on every boot). */
export async function migrate(pool) {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS transcriptions (
      id               SERIAL PRIMARY KEY,
      title            VARCHAR(200) NOT NULL,
      text             TEXT         NOT NULL,
      language         VARCHAR(40)  NOT NULL DEFAULT 'auto',
      engine           VARCHAR(30)  NOT NULL DEFAULT 'manual',
      duration_seconds INTEGER      NOT NULL DEFAULT 0 CHECK (duration_seconds >= 0),
      created_at       TIMESTAMPTZ  NOT NULL DEFAULT NOW(),
      updated_at       TIMESTAMPTZ  NOT NULL DEFAULT NOW()
    );
    CREATE INDEX IF NOT EXISTS idx_transcriptions_created_at ON transcriptions (created_at DESC);
  `);
}
