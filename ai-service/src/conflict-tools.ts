// Read-only patient-data lookup tool for the conflict-check draft reasoner.
// Built on the EXISTING queryReadonly (src/db.ts) — the same ai_readonly
// Postgres role already used by expand-allergy.ts, which has no
// INSERT/UPDATE/DELETE grant on anything. "Never writes" is enforced by
// Postgres, not by this file's discipline.

import { tool } from '@langchain/core/tools';
import { z } from 'zod';
import { queryReadonly } from './db.js';

export type PatientDataType = 'allergy' | 'medication' | 'diagnosis' | 'lab' | 'report';

/** A fetched row — every table queried here has an `id` primary key. */
export interface FetchedRow {
  id: string | number;
  [column: string]: unknown;
}

/** Signature of the read-only query function (injectable for tests). */
export type ReadonlyQuery = (text: string, params: unknown[]) => Promise<FetchedRow[]>;

type DataTypeQuery = (patientId: string | number, specifier: string | null) => Promise<FetchedRow[]>;

function buildDataTypeQueries(runQuery: ReadonlyQuery): Record<PatientDataType, DataTypeQuery> {
  return {
    allergy: (patientId, specifier) =>
      runQuery(
        `SELECT pa.id, pa.allergen_name, pa.severity, pa.reaction_type,
                aed.drug_name, aed.drug_class, aed.relationship
         FROM patient_allergies pa
         LEFT JOIN allergy_expanded_drugs aed ON aed.allergy_id = pa.id AND aed.confirmed = true
         WHERE pa.patient_id = $1 AND pa.nka = false
           AND ($2::text IS NULL OR pa.allergen_name ILIKE '%' || $2 || '%')`,
        [patientId, specifier || null]
      ),
    medication: (patientId, specifier) =>
      runQuery(
        `SELECT id, name, dosage, frequency, started_at FROM medications
         WHERE patient_id = $1 AND ($2::text IS NULL OR name ILIKE '%' || $2 || '%')`,
        [patientId, specifier || null]
      ),
    diagnosis: (patientId, specifier) =>
      runQuery(
        `SELECT id, code, label, diagnosed_at FROM diagnoses
         WHERE patient_id = $1 AND ($2::text IS NULL OR label ILIKE '%' || $2 || '%' OR code ILIKE '%' || $2 || '%')`,
        [patientId, specifier || null]
      ),
    lab: (patientId, specifier) =>
      runQuery(
        `SELECT id, test_name, result_value, unit, reference_range, taken_at FROM lab_reports
         WHERE patient_id = $1 AND ($2::text IS NULL OR test_name ILIKE '%' || $2 || '%')`,
        [patientId, specifier || null]
      ),
    report: (patientId, specifier) =>
      runQuery(
        `SELECT id, file_name, uploaded_at FROM documents
         WHERE patient_id = $1 AND ($2::text IS NULL OR file_name ILIKE '%' || $2 || '%')`,
        [patientId, specifier || null]
      ),
  };
}

// Factory so tests can inject a fake query function instead of hitting a
// real ai_readonly Postgres connection. Production code uses the default
// export below, which is built on the real queryReadonly.
export function createFetchPatientDataTool(runQuery: ReadonlyQuery = queryReadonly<FetchedRow>) {
  const dataTypeQueries = buildDataTypeQueries(runQuery);
  return tool(
    async ({ patient_id, data_type, specifier }) => {
      const runner = dataTypeQueries[data_type];
      if (!runner) {
        return JSON.stringify({ found: false, data: null, error: `unknown data_type: ${data_type}` });
      }
      try {
        const rows = await runner(patient_id, specifier || null);
        // Prefix ids so they're self-describing and never collide with the
        // stable context ids already assigned by the backend payload assembler.
        const data = rows.map((r) => ({ ...r, id: `fetched-${data_type}-${r.id}` }));
        return JSON.stringify({ found: data.length > 0, data });
      } catch (err) {
        console.error('[fetchPatientData] query failed:', err instanceof Error ? err.message : err);
        return JSON.stringify({ found: false, data: null, error: 'lookup failed' });
      }
    },
    {
      name: 'fetchPatientData',
      description:
        'Read-only lookup of additional patient clinical data NOT already included in the data provided ' +
        'to you upfront. Use this when assessing a real risk requires a specific allergy, medication, ' +
        'diagnosis, lab result, or report for this patient that you were not given. Never writes data — ' +
        'this is a lookup only. Returns {found: boolean, data: array of matching rows}.',
      schema: z.object({
        patient_id: z.union([z.string(), z.number()]).describe('The patient ID to look up data for.'),
        data_type: z.enum(['allergy', 'medication', 'diagnosis', 'lab', 'report']),
        specifier: z
          .string()
          .nullable()
          .describe(
            'A search term to narrow the lookup, e.g. a drug name, ICD code, or test name substring. Pass null to return all rows of that type for the patient.'
          ),
      }),
    }
  );
}

export const fetchPatientDataTool = createFetchPatientDataTool(queryReadonly);
