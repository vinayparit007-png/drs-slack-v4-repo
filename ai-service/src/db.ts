// Read-only Postgres access for the allergy-expansion grounding source.
//
// This is the ONLY place in ai-service that talks to the database, and it
// only ever SELECTs. It connects as the `ai_readonly` role (created by
// backend/migrations/005_add_patient_intake.sql), which has no
// INSERT/UPDATE/DELETE grant on anything — so "the AI service never writes"
// is enforced by Postgres, not just by this file's discipline.

import pg from 'pg';
import type { QueryResultRow } from 'pg';

export const readonlyPool = new pg.Pool({
  connectionString: process.env.AI_DATABASE_URL,
});

export async function queryReadonly<R extends QueryResultRow = QueryResultRow>(
  text: string,
  params?: unknown[]
): Promise<R[]> {
  const res = await readonlyPool.query<R>(text, params);
  return res.rows;
}
