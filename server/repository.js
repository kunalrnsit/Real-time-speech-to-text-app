// Data-access layer: every SQL statement for the transcriptions table lives here.
// All queries are parameterised ($1, $2 ...) so user input can never inject SQL.

const COLUMNS = 'id, title, text, language, engine, duration_seconds, created_at, updated_at';

export function createTranscriptionRepository(pool) {
  return {
    async list({ search = '', limit = 20, offset = 0 } = {}) {
      const params = [];
      let where = '';
      if (search) {
        params.push(`%${search}%`);
        where = `WHERE title ILIKE $1 OR text ILIKE $1`;
      }
      const countResult = await pool.query(`SELECT COUNT(*)::int AS total FROM transcriptions ${where}`, params);
      params.push(limit, offset);
      const { rows } = await pool.query(
        `SELECT ${COLUMNS} FROM transcriptions ${where}
         ORDER BY created_at DESC, id DESC
         LIMIT $${params.length - 1} OFFSET $${params.length}`,
        params
      );
      return { items: rows, total: countResult.rows[0].total };
    },

    async get(id) {
      const { rows } = await pool.query(`SELECT ${COLUMNS} FROM transcriptions WHERE id = $1`, [id]);
      return rows[0] || null;
    },

    async create({ title, text, language, engine, duration_seconds }) {
      const { rows } = await pool.query(
        `INSERT INTO transcriptions (title, text, language, engine, duration_seconds)
         VALUES ($1, $2, $3, $4, $5) RETURNING ${COLUMNS}`,
        [title, text, language, engine, duration_seconds]
      );
      return rows[0];
    },

    /** Partial update: only the fields present in `fields` are changed. */
    async update(id, fields) {
      const keys = Object.keys(fields);
      if (keys.length === 0) return this.get(id);
      const sets = keys.map((k, i) => `${k} = $${i + 1}`);
      const { rows } = await pool.query(
        `UPDATE transcriptions SET ${sets.join(', ')}, updated_at = NOW()
         WHERE id = $${keys.length + 1} RETURNING ${COLUMNS}`,
        [...keys.map((k) => fields[k]), id]
      );
      return rows[0] || null;
    },

    async remove(id) {
      const { rowCount } = await pool.query('DELETE FROM transcriptions WHERE id = $1', [id]);
      return rowCount > 0;
    },
  };
}
