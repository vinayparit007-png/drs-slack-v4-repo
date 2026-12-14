// Patient intake + human-verified allergy expansion.
//
// Mounted at /api/intake (see index.ts) — a separate prefix from the
// existing /api/patients allergy routes (patients.ts) so the new,
// richer `patient_allergies` flow never collides with the legacy
// `allergies` table routes still used elsewhere in the app.
//
// The backend is the ONLY writer in this flow. The AI service
// (ai-service/src/expand-allergy.ts) is called here, server-side, and its
// response is stored as UNCONFIRMED candidate rows — nothing becomes part
// of the patient's trusted allergy data until a doctor calls POST
// /allergies/:id/confirm.

import { Router } from 'express';
import type { QueryResultRow } from 'pg';
import { query, one, oneRequired } from '../db.js';
import { requireAuth, requirePatientAccess, authUser, patientIdOf } from '../middleware.js';
import { expandAllergy } from '../ai-client.js';
import type { AuthUser, ExpandAllergyResult } from '../types.js';
import {
  createPatientSchema,
  addAllergySchema,
  confirmExpansionSchema,
  finalizeSchema,
  updateIdentitySchema,
  updateDetailsSchema,
  parseOrThrow,
} from './intakeValidation.js';

const router = Router();

interface DiagnosisRow {
  id: number;
  code: string | null;
  label: string;
}

interface MedicationRow {
  id: number;
  name: string;
  dosage: string | null;
  frequency: string | null;
}

interface LabReportRow {
  id: number;
  test_name: string;
  result_value: string | null;
  unit: string | null;
}

interface PatientAllergyRow {
  id: number;
  patient_id: number;
  allergen_name: string | null;
  expansion_status: string;
  [column: string]: unknown;
}

function computeAge(dobString: string): number {
  const dob = new Date(dobString);
  const now = new Date();
  let age = now.getFullYear() - dob.getFullYear();
  const monthDiff = now.getMonth() - dob.getMonth();
  if (monthDiff < 0 || (monthDiff === 0 && now.getDate() < dob.getDate())) age--;
  return Math.max(age, 0);
}

// allergy-id-scoped routes don't have :patientId in the URL, so this mirrors
// requirePatientAccess's care-team check for a patientId resolved from the
// allergy row itself.
async function hasPatientAccess(user: AuthUser, patientId: number): Promise<boolean> {
  if (user.role === 'admin') return true;
  const link = await one(
    'SELECT 1 FROM patient_departments WHERE patient_id = $1 AND department_id = $2',
    [patientId, user.department_id]
  );
  return Boolean(link);
}

// Create a new patient case (Identity step). primary_doctor_id and
// department_id are always the creating doctor's own — not client-supplied —
// consistent with how prescribed_by/recorded_by are derived from req.user
// everywhere else in this backend.
router.post('/patients', requireAuth, async (req, res, next) => {
  try {
    const input = parseOrThrow(createPatientSchema, req.body);
    const age = computeAge(input.dob);

    const mrnRow = await oneRequired<{ n: string }>("SELECT nextval('patients_mrn_seq') AS n");
    const mrn = `MRN-${String(mrnRow.n).padStart(6, '0')}`;

    const patient = await oneRequired<{ id: number }>(
      `INSERT INTO patients
         (external_id, full_name, age, gender, admitted_on, mrn, dob, sex, weight_kg, height_cm,
          contact, primary_doctor_id, department_id, intake_status)
       VALUES ($1,$2,$3,$4,CURRENT_DATE,$5,$6,$7,$8,$9,$10,$11,$12,'draft')
       RETURNING *`,
      [
        mrn,
        input.full_name,
        age,
        input.sex,
        mrn,
        input.dob,
        input.sex,
        input.weight_kg ?? null,
        input.height_cm ?? null,
        input.contact ?? null,
        authUser(req).id,
        authUser(req).department_id,
      ]
    );

    if (authUser(req).department_id) {
      await query(
        `INSERT INTO patient_departments (patient_id, department_id) VALUES ($1,$2)
         ON CONFLICT DO NOTHING`,
        [patient.id, authUser(req).department_id]
      );
    }

    await query(
      `INSERT INTO audit_log (actor_id, patient_id, action, details) VALUES ($1,$2,'patient.intake.created',$3)`,
      [authUser(req).id, patient.id, { full_name: input.full_name, mrn }]
    );

    res.status(201).json({ patient });
  } catch (err) {
    next(err);
  }
});

// Full edit-mode payload for an existing case — the Edit Patient Case flow
// (frontend PatientIntakeOverlay in edit mode) loads this once up front so
// every step can be pre-populated, then edits flow through the PATCH routes
// below. Shapes allergies exactly like the create-flow's AllergiesStep state
// (saved/server_id/drugs) so that component needs zero edit-mode branching.
router.get('/patients/:patientId', requireAuth, requirePatientAccess, async (req, res, next) => {
  try {
    const [patient, allergyRows, diagnosisRows, medicationRows, labRows] = await Promise.all([
      one(
        // dob cast to plain text server-side — otherwise `pg` parses the DATE
        // column into a JS Date at LOCAL midnight, and res.json()'s implicit
        // toISOString() shifts it to UTC, silently corrupting the calendar
        // date by a day in any timezone ahead of UTC.
        `SELECT full_name, to_char(dob, 'YYYY-MM-DD') AS dob, sex, weight_kg, height_cm, contact
         FROM patients WHERE id = $1`,
        [patientIdOf(req)]
      ),
      query(
        `SELECT id, allergen_name, severity, reaction_type, nka, expansion_status
         FROM patient_allergies WHERE patient_id = $1 ORDER BY id`,
        [patientIdOf(req)]
      ),
      query(`SELECT id, code, label FROM diagnoses WHERE patient_id = $1 ORDER BY id`, [patientIdOf(req)]),
      query(`SELECT id, name, dosage, frequency FROM medications WHERE patient_id = $1 ORDER BY id`, [patientIdOf(req)]),
      query(`SELECT id, test_name, result_value, unit FROM lab_reports WHERE patient_id = $1 ORDER BY id`, [patientIdOf(req)]),
    ]);
    if (!patient) return res.status(404).json({ error: 'not_found' });

    const nkaRow = allergyRows.find((a) => a.nka);
    const realAllergies = allergyRows.filter((a) => !a.nka);

    const drugsByAllergy = realAllergies.length
      ? await query(
          `SELECT allergy_id, id, drug_name, drug_class, relationship, reason, confirmed
           FROM allergy_expanded_drugs WHERE allergy_id = ANY($1::int[]) ORDER BY id`,
          [realAllergies.map((a) => a.id)]
        )
      : [];
    const drugsMap = new Map<number, QueryResultRow[]>();
    for (const d of drugsByAllergy) {
      const list = drugsMap.get(d.allergy_id) ?? [];
      list.push(d);
      drugsMap.set(d.allergy_id, list);
    }

    res.json({
      identity: patient,
      nka: Boolean(nkaRow),
      allergies: realAllergies.map((a) => ({
        id: a.id,
        allergen_name: a.allergen_name,
        severity: a.severity,
        reaction_type: a.reaction_type,
        expansion_status: a.expansion_status,
        drugs: drugsMap.get(a.id) || [],
      })),
      diagnoses: diagnosisRows,
      medications: medicationRows,
      lab_reports: labRows,
    });
  } catch (err) {
    next(err);
  }
});

// Update identity fields on an existing case (Edit Patient Case). Partial —
// only fields present in the body are changed — and returns a human-readable
// `changes` list so the caller can fold it into the auto-posted timeline
// entry without re-deriving the diff itself.
router.patch('/patients/:patientId', requireAuth, requirePatientAccess, async (req, res, next) => {
  try {
    const input = parseOrThrow(updateIdentitySchema, req.body);

    const existing = await one(
      `SELECT full_name, to_char(dob, 'YYYY-MM-DD') AS dob, sex, weight_kg, height_cm, contact
       FROM patients WHERE id = $1`,
      [patientIdOf(req)]
    );
    if (!existing) return res.status(404).json({ error: 'not_found' });

    const merged = {
      full_name: input.full_name !== undefined ? input.full_name : existing.full_name,
      dob: input.dob !== undefined ? input.dob : existing.dob,
      sex: input.sex !== undefined ? input.sex : existing.sex,
      weight_kg: input.weight_kg !== undefined ? input.weight_kg : existing.weight_kg,
      height_cm: input.height_cm !== undefined ? input.height_cm : existing.height_cm,
      contact: input.contact !== undefined ? input.contact : existing.contact,
    };
    const age = computeAge(merged.dob);

    const patient = await one(
      `UPDATE patients SET
         full_name = $1, dob = $2, sex = $3, weight_kg = $4, height_cm = $5, contact = $6, age = $7
       WHERE id = $8
       RETURNING *`,
      [merged.full_name, merged.dob, merged.sex, merged.weight_kg, merged.height_cm, merged.contact, age, patientIdOf(req)]
    );

    // NaN !== NaN is always true in JS, so comparing two unset numeric
    // fields via `Number(x ?? NaN)` would falsely report a change every
    // time — normalize null/undefined to `null` on both sides instead.
    function numChanged(a: unknown, b: unknown): boolean {
      const av = a === null || a === undefined ? null : Number(a);
      const bv = b === null || b === undefined ? null : Number(b);
      return av !== bv;
    }

    const changes: string[] = [];
    if (merged.full_name !== existing.full_name) changes.push(`Updated name to ${merged.full_name}`);
    if (String(merged.dob) !== String(existing.dob)) changes.push('Updated date of birth');
    if (merged.sex !== existing.sex) changes.push(`Updated sex to ${merged.sex}`);
    if (numChanged(merged.weight_kg, existing.weight_kg)) {
      changes.push(`Updated weight to ${merged.weight_kg != null ? `${merged.weight_kg}kg` : 'unspecified'}`);
    }
    if (numChanged(merged.height_cm, existing.height_cm)) {
      changes.push(`Updated height to ${merged.height_cm != null ? `${merged.height_cm}cm` : 'unspecified'}`);
    }
    if ((merged.contact || null) !== (existing.contact || null)) changes.push('Updated contact info');

    if (changes.length) {
      await query(
        `INSERT INTO audit_log (actor_id, patient_id, action, details) VALUES ($1,$2,'patient.intake.updated',$3)`,
        [authUser(req).id, patientIdOf(req), { changes }]
      );
    }

    res.json({ patient, changes });
  } catch (err) {
    next(err);
  }
});

// Keyed upsert for the optional intake detail tables (Edit Patient Case).
// Per-row `id` decides update-in-place vs insert — a row with a real,
// resolvable id is UPDATEd; anything else (no id, or an id that doesn't
// resolve to this patient) is INSERTed as new. Rows that already exist in
// the DB but aren't present in this payload are left completely alone —
// deliberately not a delete-then-reinsert of the whole list, so one doctor's
// edit can never wipe out a row another doctor concurrently added.
router.patch('/patients/:patientId/details', requireAuth, requirePatientAccess, async (req, res, next) => {
  try {
    const input = parseOrThrow(updateDetailsSchema, req.body);
    const changes: string[] = [];

    const diagnoses: DiagnosisRow[] = [];
    for (const d of input.diagnoses || []) {
      const existing = d.id
        ? await one<DiagnosisRow>(`SELECT id, code, label FROM diagnoses WHERE id = $1 AND patient_id = $2`, [d.id, patientIdOf(req)])
        : null;
      if (existing) {
        const row = await oneRequired<DiagnosisRow>(
          `UPDATE diagnoses SET code = $1, label = $2 WHERE id = $3 AND patient_id = $4
           RETURNING id, code, label`,
          [d.code ?? null, d.label, d.id, patientIdOf(req)]
        );
        if ((existing.code || null) !== (row.code || null) || existing.label !== row.label) {
          changes.push(`Updated diagnosis: ${row.label}`);
        }
        diagnoses.push(row);
      } else {
        const row = await oneRequired<DiagnosisRow>(
          `INSERT INTO diagnoses (patient_id, code, label, diagnosed_by_doctor_id, diagnosed_at)
           VALUES ($1,$2,$3,$4,CURRENT_DATE) RETURNING id, code, label`,
          [patientIdOf(req), d.code ?? null, d.label, authUser(req).id]
        );
        changes.push(`Added diagnosis: ${row.label}`);
        diagnoses.push(row);
      }
    }

    const medications: MedicationRow[] = [];
    for (const m of input.medications || []) {
      const existing = m.id
        ? await one<MedicationRow>(`SELECT id, name, dosage, frequency FROM medications WHERE id = $1 AND patient_id = $2`, [m.id, patientIdOf(req)])
        : null;
      if (existing) {
        const row = await oneRequired<MedicationRow>(
          `UPDATE medications SET name = $1, dosage = $2, frequency = $3 WHERE id = $4 AND patient_id = $5
           RETURNING id, name, dosage, frequency`,
          [m.name, m.dosage ?? null, m.frequency ?? null, m.id, patientIdOf(req)]
        );
        if (existing.name !== row.name || (existing.dosage || null) !== (row.dosage || null) || (existing.frequency || null) !== (row.frequency || null)) {
          changes.push(`Updated medication: ${row.name}`);
        }
        medications.push(row);
      } else {
        const row = await oneRequired<MedicationRow>(
          `INSERT INTO medications (patient_id, name, dosage, frequency, started_at, prescribed_by_doctor_id)
           VALUES ($1,$2,$3,$4,CURRENT_DATE,$5) RETURNING id, name, dosage, frequency`,
          [patientIdOf(req), m.name, m.dosage ?? null, m.frequency ?? null, authUser(req).id]
        );
        changes.push(`Added medication: ${row.name}`);
        medications.push(row);
      }
    }

    const labReports: LabReportRow[] = [];
    for (const l of input.lab_reports || []) {
      const existing = l.id
        ? await one<LabReportRow>(`SELECT id, test_name, result_value, unit FROM lab_reports WHERE id = $1 AND patient_id = $2`, [l.id, patientIdOf(req)])
        : null;
      if (existing) {
        const row = await oneRequired<LabReportRow>(
          `UPDATE lab_reports SET test_name = $1, result_value = $2, unit = $3 WHERE id = $4 AND patient_id = $5
           RETURNING id, test_name, result_value, unit`,
          [l.test_name, l.result_value ?? null, l.unit ?? null, l.id, patientIdOf(req)]
        );
        if (existing.test_name !== row.test_name || (existing.result_value || null) !== (row.result_value || null) || (existing.unit || null) !== (row.unit || null)) {
          changes.push(`Updated lab result: ${row.test_name}`);
        }
        labReports.push(row);
      } else {
        const row = await oneRequired<LabReportRow>(
          `INSERT INTO lab_reports (patient_id, test_name, result_value, unit, taken_at)
           VALUES ($1,$2,$3,$4,CURRENT_DATE) RETURNING id, test_name, result_value, unit`,
          [patientIdOf(req), l.test_name, l.result_value ?? null, l.unit ?? null]
        );
        changes.push(`Added lab result: ${row.test_name}`);
        labReports.push(row);
      }
    }

    if (changes.length) {
      await query(
        `INSERT INTO audit_log (actor_id, patient_id, action, details) VALUES ($1,$2,'patient.intake.details_updated',$3)`,
        [authUser(req).id, patientIdOf(req), { changes }]
      );
    }

    res.json({ diagnoses, medications, lab_reports: labReports, changes });
  } catch (err) {
    next(err);
  }
});

// Add one allergy (Allergies step). If it's not NKA, kicks off the AI
// expansion server-side and returns the pending candidate list inline.
router.post('/patients/:patientId/allergies', requireAuth, requirePatientAccess, async (req, res, next) => {
  try {
    const input = parseOrThrow(addAllergySchema, req.body);

    const allergy = await oneRequired<PatientAllergyRow>(
      `INSERT INTO patient_allergies
         (patient_id, allergen_name, severity, reaction_type, nka, expansion_status, noted_by_doctor_id)
       VALUES ($1,$2,$3,$4,$5,$6,$7)
       RETURNING *`,
      [
        patientIdOf(req),
        input.nka ? null : input.allergen_name,
        input.nka ? null : input.severity || 'high',
        input.nka ? null : input.reaction_type ?? null,
        input.nka,
        input.nka ? 'none' : 'pending',
        authUser(req).id,
      ]
    );

    await query(
      `INSERT INTO audit_log (actor_id, patient_id, action, details) VALUES ($1,$2,'allergy.intake.recorded',$3)`,
      [authUser(req).id, patientIdOf(req), { allergy_id: allergy.id, allergen_name: allergy.allergen_name, nka: input.nka }]
    );

    if (input.nka) {
      return res.status(201).json({ allergy, expansion: null });
    }

    let expansion: ExpandAllergyResult;
    try {
      // addAllergySchema's refine() guarantees allergen_name whenever !nka.
      expansion = await expandAllergy({ allergen_name: input.allergen_name as string });
    } catch (err) {
      console.error('[intake] allergy expansion call failed:', err instanceof Error ? err.message : err);
      expansion = { drugs: [], degraded: true, reason: 'expansion unavailable' };
    }

    if (expansion.degraded || expansion.drugs.length === 0) {
      return res.status(201).json({
        allergy,
        expansion: {
          status: 'unavailable',
          message: expansion.degraded
            ? 'Expansion unavailable — add related drugs manually.'
            : 'No related drugs found for this allergen.',
          drugs: [],
        },
      });
    }

    const inserted: Record<string, unknown>[] = [];
    for (const d of expansion.drugs) {
      const row = await oneRequired(
        `INSERT INTO allergy_expanded_drugs (allergy_id, drug_id, drug_name, drug_class, relationship, reason)
         VALUES ($1,$2,$3,$4,$5,$6)
         RETURNING *`,
        [allergy.id, d.drug_id ?? null, d.drug_name, d.drug_class, d.relationship, d.reason ?? null]
      );
      inserted.push(row);
    }

    res.status(201).json({
      allergy,
      expansion: { status: 'pending', message: null, drugs: inserted },
    });
  } catch (err) {
    next(err);
  }
});

// Fetch the pending expanded-drug list for a given allergy, for review.
router.get('/allergies/:allergyId/expansion', requireAuth, async (req, res, next) => {
  try {
    const allergyId = Number(req.params.allergyId);
    if (!Number.isFinite(allergyId)) return res.status(400).json({ error: 'bad_allergy_id' });

    const allergy = await one(
      `SELECT id, patient_id, allergen_name, expansion_status FROM patient_allergies WHERE id = $1`,
      [allergyId]
    );
    if (!allergy) return res.status(404).json({ error: 'not_found' });
    if (!(await hasPatientAccess(authUser(req), allergy.patient_id))) {
      return res.status(403).json({ error: 'not_on_care_team' });
    }

    const drugs = await query(
      `SELECT id, drug_id, drug_name, drug_class, relationship, reason, confirmed
       FROM allergy_expanded_drugs
       WHERE allergy_id = $1 AND confirmed = false
       ORDER BY id`,
      [allergyId]
    );

    res.json({
      allergy_id: allergy.id,
      allergen_name: allergy.allergen_name,
      expansion_status: allergy.expansion_status,
      drugs,
    });
  } catch (err) {
    next(err);
  }
});

// Human gate: doctor accepts a subset of the pending expanded drugs. Accepted
// rows are marked confirmed=true (this is the only thing /check-order will
// ever read); everything else pending for this allergy is discarded.
router.post('/allergies/:allergyId/confirm', requireAuth, async (req, res, next) => {
  try {
    const allergyId = Number(req.params.allergyId);
    if (!Number.isFinite(allergyId)) return res.status(400).json({ error: 'bad_allergy_id' });

    const allergy = await one(`SELECT id, patient_id FROM patient_allergies WHERE id = $1`, [allergyId]);
    if (!allergy) return res.status(404).json({ error: 'not_found' });
    if (!(await hasPatientAccess(authUser(req), allergy.patient_id))) {
      return res.status(403).json({ error: 'not_on_care_team' });
    }

    const input = parseOrThrow(confirmExpansionSchema, req.body);

    const confirmed = await query(
      `UPDATE allergy_expanded_drugs SET confirmed = true
       WHERE allergy_id = $1 AND id = ANY($2::int[])
       RETURNING *`,
      [allergyId, input.accepted_ids]
    );
    await query(
      `DELETE FROM allergy_expanded_drugs WHERE allergy_id = $1 AND confirmed = false`,
      [allergyId]
    );
    await query(
      `UPDATE patient_allergies SET expansion_status = 'confirmed' WHERE id = $1`,
      [allergyId]
    );

    await query(
      `INSERT INTO audit_log (actor_id, patient_id, action, details) VALUES ($1,$2,'allergy.expansion.confirmed',$3)`,
      [authUser(req).id, allergy.patient_id, { allergy_id: allergyId, confirmed_drug_names: confirmed.map((c) => c.drug_name) }]
    );

    res.json({ allergy_id: allergyId, expansion_status: 'confirmed', confirmed_drugs: confirmed });
  } catch (err) {
    next(err);
  }
});

// Commit the whole case. Gates: Identity always exists by this point (the
// patient row); Allergies must have at least one entry (an NKA row counts).
// Diagnoses/medications/lab_reports are optional and best-effort inserted
// into the tables created in migration 005 — full CRUD for those steps is a
// later change (see migration comment), this just persists whatever the
// intake wizard collected.
router.post('/patients/:patientId/finalize', requireAuth, requirePatientAccess, async (req, res, next) => {
  try {
    const input = parseOrThrow(finalizeSchema, req.body);

    const allergyCount = await one(
      `SELECT COUNT(*)::int AS n FROM patient_allergies WHERE patient_id = $1`,
      [patientIdOf(req)]
    );
    if (!allergyCount || allergyCount.n === 0) {
      return res.status(400).json({
        error: 'allergies_step_incomplete',
        message: 'Record at least one allergy or mark No Known Allergies before finalizing.',
      });
    }

    for (const d of input.diagnoses || []) {
      await query(
        `INSERT INTO diagnoses (patient_id, code, label, diagnosed_by_doctor_id, diagnosed_at)
         VALUES ($1,$2,$3,$4, CURRENT_DATE)`,
        [patientIdOf(req), d.code ?? null, d.label, authUser(req).id]
      );
    }
    for (const m of input.medications || []) {
      await query(
        `INSERT INTO medications (patient_id, name, dosage, frequency, started_at, prescribed_by_doctor_id)
         VALUES ($1,$2,$3,$4, CURRENT_DATE, $5)`,
        [patientIdOf(req), m.name, m.dosage ?? null, m.frequency ?? null, authUser(req).id]
      );
    }
    for (const l of input.lab_reports || []) {
      await query(
        `INSERT INTO lab_reports (patient_id, test_name, result_value, unit, taken_at)
         VALUES ($1,$2,$3,$4, CURRENT_DATE)`,
        [patientIdOf(req), l.test_name, l.result_value ?? null, l.unit ?? null]
      );
    }

    const patient = await one(
      `UPDATE patients SET intake_status = 'finalized' WHERE id = $1 RETURNING *`,
      [patientIdOf(req)]
    );

    await query(
      `INSERT INTO audit_log (actor_id, patient_id, action, details) VALUES ($1,$2,'patient.intake.finalized',$3)`,
      [authUser(req).id, patientIdOf(req), {}]
    );

    res.json({ patient });
  } catch (err) {
    next(err);
  }
});

export default router;
