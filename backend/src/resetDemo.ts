// Wipes every doctor-mutable table and reseeds the baseline demo dataset.
// This is a public demo app — the login screen hands out working credentials
// — so any visitor can create/edit/delete data. resetDemoData() is called on
// every frontend page load (see frontend/src/main.tsx) to put everything back
// the way it started. `drugs` (the allergy-expansion grounding table) is
// deliberately excluded: it's static reference data, never written by the
// app, so there's nothing on it to reset.
//
// TRUNCATE ... CASCADE on the three root tables empties every table that has
// a foreign key back to them (directly or transitively) in one statement —
// see the migrations under backend/migrations for the full dependency chain.
import { pool } from './db.js';
import { seedCore } from '../seed.js';
import { seedConflictDemoPatients } from '../scripts/seed-conflict-demo-patients.js';

// Collapses concurrent reset requests (e.g. two visitors loading the page at
// the same moment) into a single run, so a second TRUNCATE never races the
// first seed insert and trips a unique-constraint error.
let resetPromise: Promise<void> | null = null;

export function resetDemoData(): Promise<void> {
  if (!resetPromise) {
    resetPromise = runReset().finally(() => {
      resetPromise = null;
    });
  }
  return resetPromise;
}

async function runReset(): Promise<void> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query('TRUNCATE departments, doctors, patients RESTART IDENTITY CASCADE');
    await seedCore(client);
    await seedConflictDemoPatients(client);
    await client.query('COMMIT');
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}
