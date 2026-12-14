import pg from 'pg';
import type { QueryResultRow } from 'pg';

export const pool = new pg.Pool({
  connectionString: process.env.DATABASE_URL,
});

/** Anything with a `query` method: the shared pool or a checked-out client. */
export type Queryable = Pick<pg.PoolClient, 'query'>;

export async function query<R extends QueryResultRow = QueryResultRow>(
  text: string,
  params?: unknown[]
): Promise<R[]> {
  const res = await pool.query<R>(text, params);
  return res.rows;
}

export async function one<R extends QueryResultRow = QueryResultRow>(
  text: string,
  params?: unknown[]
): Promise<R | null> {
  const rows = await query<R>(text, params);
  return rows[0] || null;
}

/**
 * Like one(), but for statements that always yield a row — e.g.
 * `INSERT ... RETURNING`. Throws (-> 500) if Postgres returned nothing,
 * instead of handing callers a `null` they'd crash on anyway.
 */
export async function oneRequired<R extends QueryResultRow = QueryResultRow>(
  text: string,
  params?: unknown[]
): Promise<R> {
  const row = await one<R>(text, params);
  if (!row) throw new Error('Query unexpectedly returned no rows');
  return row;
}
