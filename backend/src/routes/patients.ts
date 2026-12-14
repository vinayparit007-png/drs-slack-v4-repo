import { Router } from 'express';
import { query, one, oneRequired } from '../db.js';
import { requireAuth, requirePatientAccess, authUser, patientIdOf, bodyOf } from '../middleware.js';
import { checkTreatmentConflict, type ContextItem, type TreatmentConflictContext } from '../ai-client.js';
import type { ReportConflict, ReportSeverity } from '../types.js';
import { evaluateCommitGate } from '../treatment-commit-gate.js';

const router = Router();

/** Legacy JSONB shapes stored on the patients row (see schema.sql). */
interface LegacyDiagnosis {
  code?: string | null;
  label?: string;
}
interface LegacyLab {
  name: string;
  value: string;
  unit: string;
  flag?: string | null;
  trend?: string | null;
}

interface TreatmentBody {
  treatment_name: string;
  department_id: number;
  assigned_doctor_id: number;
  start_date: string;
  status: string;
  notes: string;
  override_reason: string;
}

interface AllergyBody {
  substance: string;
  reaction: string;
  severity: string;
}

/** Ownership columns read before a treatment edit/delete. */
interface TreatmentOwnerRow {
  id: number;
  created_by: number;
  assigned_doctor_id: number;
  status: string;
  treatment_name: string;
}

/** A conflict enriched with display labels for the frontend. */
type DisplayConflict = ReportConflict & { triggering_items_labels: string[] };

// Everything the synchronous, multi-specialty conflict check needs to
// evaluate a proposed treatment: active meds, allergies, active diagnoses,
// relevant labs, and reports, each tagged with a stable string id so the AI
// service can cite exact source items in `triggering_items` and the
// grounding filter can verify those citations. Unions the legacy bootstrap
// schema (allergies, patients.diagnoses/labs JSONB) with the richer intake
// tables from migration 005 (patient_allergies, diagnoses, medications,
// lab_reports, documents) since this app has both generations of data.
async function loadTreatmentConflictContext(patientId: number): Promise<TreatmentConflictContext> {
  const [
    legacyAllergies,
    intakeAllergies,
    orderMeds,
    intakeMeds,
    patientRow,
    diagnosisRows,
    labReportRows,
    documentRows,
    existingTreatmentRows,
    expandedAllergyDrugRows,
  ] = await Promise.all([
    query(
      `SELECT a.id, a.substance, a.reaction, a.severity,
              d.full_name AS recorded_by_name, dep.name AS recorded_by_department
       FROM allergies a
       JOIN doctors d ON d.id = a.recorded_by
       LEFT JOIN departments dep ON dep.id = d.department_id
       WHERE a.patient_id = $1`,
      [patientId]
    ),
    query(
      `SELECT pa.id, pa.allergen_name AS substance, pa.reaction_type AS reaction, pa.severity,
              d.full_name AS recorded_by_name, dep.name AS recorded_by_department
       FROM patient_allergies pa
       JOIN doctors d ON d.id = pa.noted_by_doctor_id
       LEFT JOIN departments dep ON dep.id = d.department_id
       WHERE pa.patient_id = $1 AND pa.nka = false AND pa.allergen_name IS NOT NULL`,
      [patientId]
    ),
    query(
      `SELECT o.id, o.medication, o.dosage, d.full_name AS prescribed_by_name, dep.name AS prescribed_by_department
       FROM orders o
       JOIN doctors d ON d.id = o.prescribed_by
       JOIN departments dep ON dep.id = o.department_id
       WHERE o.patient_id = $1 AND o.status = 'active'`,
      [patientId]
    ),
    query(
      `SELECT m.id, m.name AS medication, m.dosage, m.frequency, d.full_name AS prescribed_by_name
       FROM medications m
       LEFT JOIN doctors d ON d.id = m.prescribed_by_doctor_id
       WHERE m.patient_id = $1`,
      [patientId]
    ),
    one<{ diagnoses: unknown; labs: unknown }>(`SELECT diagnoses, labs FROM patients WHERE id = $1`, [patientId]),
    query(
      `SELECT dg.id, dg.code, dg.label, d.full_name AS diagnosed_by_name
       FROM diagnoses dg
       LEFT JOIN doctors d ON d.id = dg.diagnosed_by_doctor_id
       WHERE dg.patient_id = $1`,
      [patientId]
    ),
    query(
      `SELECT id, test_name, result_value, unit, reference_range, taken_at
       FROM lab_reports WHERE patient_id = $1`,
      [patientId]
    ),
    query(`SELECT id, file_name, uploaded_at FROM documents WHERE patient_id = $1`, [patientId]),
    query(
      `SELECT t.id, t.treatment_name, doc.full_name AS assigned_doctor_name, dep.name AS department_name
       FROM treatments t
       JOIN doctors doc ON doc.id = t.assigned_doctor_id
       JOIN departments dep ON dep.id = t.department_id
       WHERE t.patient_id = $1 AND t.status = 'ongoing'`,
      [patientId]
    ),
    query(
      `SELECT aed.drug_name, aed.drug_class, aed.relationship, aed.reason, pa.allergen_name,
              d.full_name AS confirmed_by_name
       FROM allergy_expanded_drugs aed
       JOIN patient_allergies pa ON pa.id = aed.allergy_id
       LEFT JOIN doctors d ON d.id = pa.noted_by_doctor_id
       WHERE pa.patient_id = $1 AND aed.confirmed = true`,
      [patientId]
    ),
  ]);

  const legacyDiagnoses: LegacyDiagnosis[] = Array.isArray(patientRow?.diagnoses) ? patientRow.diagnoses : [];
  const legacyLabs: LegacyLab[] = Array.isArray(patientRow?.labs) ? patientRow.labs : [];

  return {
    allergies: [
      ...legacyAllergies.map((a) => ({
        id: `alg-${a.id}`, substance: a.substance, reaction: a.reaction, severity: a.severity,
        recorded_by_name: a.recorded_by_name, recorded_by_department: a.recorded_by_department,
      })),
      ...intakeAllergies.map((a) => ({
        id: `alg-intake-${a.id}`, substance: a.substance, reaction: a.reaction, severity: a.severity,
        recorded_by_name: a.recorded_by_name, recorded_by_department: a.recorded_by_department,
      })),
    ],
    activeMedications: [
      ...orderMeds.map((m) => ({
        id: `med-order-${m.id}`, medication: m.medication, dosage: m.dosage,
        prescribed_by_name: m.prescribed_by_name, prescribed_by_department: m.prescribed_by_department,
      })),
      ...intakeMeds.map((m) => ({
        id: `med-intake-${m.id}`, medication: m.medication, dosage: m.dosage, frequency: m.frequency,
        prescribed_by_name: m.prescribed_by_name,
      })),
    ],
    activeDiagnoses: [
      ...legacyDiagnoses.map((d, i) => ({ id: `dx-legacy-${i}`, label: d.label || String(d), code: d.code || null })),
      ...diagnosisRows.map((d) => ({ id: `dx-${d.id}`, label: d.label, code: d.code, diagnosed_by_name: d.diagnosed_by_name })),
    ],
    labs: [
      ...legacyLabs.map((l, i) => ({
        id: `lab-legacy-${i}`, test_name: l.name, result_value: l.value, unit: l.unit, reference_range: l.flag || null,
      })),
      ...labReportRows.map((l) => ({
        id: `lab-${l.id}`, test_name: l.test_name, result_value: l.result_value, unit: l.unit,
        reference_range: l.reference_range, taken_at: l.taken_at,
      })),
    ],
    reports: documentRows.map((d) => ({ id: `doc-${d.id}`, file_name: d.file_name, uploaded_at: d.uploaded_at })),
    existingTreatments: existingTreatmentRows.map((t) => ({
      id: `tx-${t.id}`, treatment_name: t.treatment_name,
      assigned_doctor_name: t.assigned_doctor_name, department_name: t.department_name,
    })),
    expandedAllergyDrugs: expandedAllergyDrugRows.map((d, i) => ({
      id: `xad-${i}`, drug_name: d.drug_name, drug_class: d.drug_class, relationship: d.relationship,
      reason: d.reason, allergen_name: d.allergen_name, confirmed_by_name: d.confirmed_by_name,
    })),
  };
}

// Resolves triggering_items IDs from a ConflictReport back to their source
// context rows, e.g. to find which doctor to notify when a conflict cites an
// existing cross-department treatment.
function resolveTriggeringItems(ids: string[] | null | undefined, context: TreatmentConflictContext): ContextItem[] {
  const byId = new Map<string, ContextItem>(
    [
      ...context.allergies, ...context.activeMedications, ...context.activeDiagnoses,
      ...context.labs, ...context.reports, ...context.existingTreatments, ...context.expandedAllergyDrugs,
    ].map((item) => [item.id, item])
  );
  return (ids || []).map((id) => byId.get(id)).filter((item): item is ContextItem => Boolean(item));
}

// The merged ConflictReport uses 'moderate'; the treatments.conflict_severity
// column predates this feature and uses 'medium' (see PatientDetail.tsx's
// CONFLICT_BADGE_STYLE) — normalize so existing consumers keep working.
function normalizeSeverityForColumn(
  overallRisk: ReportSeverity | 'none' | null | undefined
): Exclude<ReportSeverity, 'moderate'> | 'medium' | null {
  if (!overallRisk || overallRisk === 'none') return null;
  return overallRisk === 'moderate' ? 'medium' : overallRisk;
}

// Human-readable label for a context item, keyed by which context array it
// came from — used to enrich triggering_items (raw ids) for display.
function describeItem(item: ContextItem): string | null {
  if ('substance' in item) return `Allergy: ${item.substance}`;
  if ('medication' in item) return `Medication: ${item.medication}${item.dosage ? ` ${item.dosage}` : ''}`;
  if ('label' in item) return `Diagnosis: ${item.label}${item.code ? ` (${item.code})` : ''}`;
  if ('test_name' in item) return `Lab: ${item.test_name}${item.result_value ? ` ${item.result_value}${item.unit || ''}` : ''}`;
  if ('file_name' in item) return `Report: ${item.file_name}`;
  if ('treatment_name' in item) return `Treatment: ${item.treatment_name}${item.department_name ? ` (${item.department_name})` : ''}`;
  if ('drug_name' in item) return `${item.drug_name}${item.allergen_name ? ` (cross-reactive with ${item.allergen_name})` : ''}`;
  return null;
}

// Attaches human-readable labels alongside each conflict's raw triggering_item
// ids, for the frontend to display without needing the backend's context shape.
function enrichConflictsForDisplay(
  conflicts: ReportConflict[],
  context: TreatmentConflictContext
): DisplayConflict[] {
  return conflicts.map((c) => ({
    ...c,
    triggering_items_labels: resolveTriggeringItems(c.triggering_items, context)
      .map(describeItem)
      .filter((label): label is string => Boolean(label)),
  }));
}

// List patients this doctor has access to via their department.
// Admin sees everyone.
router.get('/', requireAuth, async (req, res, next) => {
  try {
    let rows;
    if (authUser(req).role === 'admin') {
      rows = await query(
        `SELECT p.id, p.external_id, p.full_name, p.age, p.gender, p.risk_level,
                p.status, p.avatar_url, p.admitted_on, p.primary_doctor_id, p.is_permanent,
                (SELECT MAX(created_at) FROM notes WHERE patient_id = p.id) AS last_activity
         FROM patients p ORDER BY p.id`
      );
    } else {
      rows = await query(
        `SELECT DISTINCT p.id, p.external_id, p.full_name, p.age, p.gender, p.risk_level,
                p.status, p.avatar_url, p.admitted_on, p.primary_doctor_id, p.is_permanent,
                (SELECT MAX(created_at) FROM notes WHERE patient_id = p.id) AS last_activity
         FROM patients p
         JOIN patient_departments pd ON pd.patient_id = p.id
         WHERE pd.department_id = $1 ORDER BY p.id`,
        [authUser(req).department_id]
      );
    }
    res.json({ patients: rows });
  } catch (err) {
    next(err);
  }
});

// Full patient bundle: patient + allergies + meds + care team + notes.
//
// Allergies/diagnoses/medications/labs each have two source tables — the
// original legacy columns/tables and the richer intake ones added for
// patient-intake + Edit Patient Case (see migration 005). Every panel that
// reads these needs to see BOTH, merged, or intake-recorded data silently
// never shows up on the record. Intake-sourced rows are tagged
// `source: 'intake'` (allergies/medications) so the UI can point their
// Edit/Delete actions at the richer flow instead of the legacy-only PATCH/
// DELETE routes further down this file; ids are prefixed to avoid colliding
// with legacy rows' own auto-increment ids.
router.get('/:patientId', requireAuth, requirePatientAccess, async (req, res, next) => {
  try {
    const patient = await one<{ diagnoses: LegacyDiagnosis[] | null; labs: LegacyLab[] | null }>(
      `SELECT id, external_id, full_name, age, gender, blood_group, admitted_on,
              risk_level, status, avatar_url, diagnoses, vitals, labs
       FROM patients WHERE id = $1`,
      [patientIdOf(req)]
    );
    if (!patient) return res.status(404).json({ error: 'not_found' });

    const [
      legacyAllergies, intakeAllergies, orderMeds, intakeMeds, careTeam, notes, treatments,
      intakeDiagnoses, intakeLabs,
    ] = await Promise.all([
      query(
        `SELECT a.id, a.substance, a.reaction, a.severity, a.recorded_at, a.recorded_by,
                d.full_name AS recorded_by_name, dep.name AS recorded_by_department
         FROM allergies a
         JOIN doctors d ON d.id = a.recorded_by
         LEFT JOIN departments dep ON dep.id = d.department_id
         WHERE a.patient_id = $1 ORDER BY a.recorded_at DESC`,
        [patientIdOf(req)]
      ),
      query(
        `SELECT pa.id, pa.allergen_name AS substance, pa.reaction_type AS reaction, pa.severity,
                pa.created_at AS recorded_at, pa.noted_by_doctor_id AS recorded_by,
                d.full_name AS recorded_by_name, dep.name AS recorded_by_department
         FROM patient_allergies pa
         JOIN doctors d ON d.id = pa.noted_by_doctor_id
         LEFT JOIN departments dep ON dep.id = d.department_id
         WHERE pa.patient_id = $1 AND pa.nka = false AND pa.allergen_name IS NOT NULL
         ORDER BY pa.created_at DESC`,
        [patientIdOf(req)]
      ),
      query(
        `SELECT o.id, o.medication, o.dosage, o.reason, o.status, o.created_at, o.prescribed_by,
                d.full_name AS prescribed_by_name, dep.name AS department_name
         FROM orders o
         JOIN doctors d ON d.id = o.prescribed_by
         JOIN departments dep ON dep.id = o.department_id
         WHERE o.patient_id = $1 AND o.status = 'active'
         ORDER BY o.created_at DESC`,
        [patientIdOf(req)]
      ),
      query(
        `SELECT m.id, m.name, m.dosage, m.frequency, m.started_at, m.prescribed_by_doctor_id,
                d.full_name AS prescribed_by_name
         FROM medications m
         LEFT JOIN doctors d ON d.id = m.prescribed_by_doctor_id
         WHERE m.patient_id = $1 ORDER BY m.id`,
        [patientIdOf(req)]
      ),
      query(
        `SELECT d.id, d.full_name, d.title, d.avatar_url, dep.id AS department_id, dep.name AS department_name, dep.icon_key
         FROM patient_departments pd
         JOIN departments dep ON dep.id = pd.department_id
         JOIN doctors d ON d.department_id = dep.id AND d.role = 'doctor'
         WHERE pd.patient_id = $1 ORDER BY dep.name, d.full_name`,
        [patientIdOf(req)]
      ),
      query(
        `SELECT n.id, n.kind, n.title, n.body, n.status, n.alert_type, n.reply_count, n.like_count, n.created_at,
                n.resolved_at, n.resolved_by, n.author_id, rd.full_name AS resolved_by_name,
                d.full_name AS author_name, dep.name AS department_name, dep.icon_key
         FROM notes n
         JOIN doctors d ON d.id = n.author_id
         JOIN departments dep ON dep.id = n.department_id
         LEFT JOIN doctors rd ON rd.id = n.resolved_by
         WHERE n.patient_id = $1 AND ($2::text IS NULL OR n.alert_type = $2)
         ORDER BY n.created_at ASC`,
        [patientIdOf(req), req.query.alert_type || null]
      ),
      query(
        `SELECT t.id, t.treatment_name, t.start_date, t.status, t.notes, t.created_at, t.updated_at,
                t.conflict_severity, t.conflict_details, t.override_reason, t.is_override,
                t.created_by, t.assigned_doctor_id,
                dep.name AS department_name,
                doc.full_name AS assigned_doctor_name
         FROM treatments t
         JOIN departments dep ON dep.id = t.department_id
         JOIN doctors doc ON doc.id = t.assigned_doctor_id
         WHERE t.patient_id = $1
         ORDER BY t.updated_at DESC`,
        [patientIdOf(req)]
      ),
      query(`SELECT id, code, label FROM diagnoses WHERE patient_id = $1 ORDER BY id`, [patientIdOf(req)]),
      query(`SELECT id, test_name, result_value, unit FROM lab_reports WHERE patient_id = $1 ORDER BY id`, [patientIdOf(req)]),
    ]);

    const allergies = [
      ...legacyAllergies.map((a) => ({ ...a, source: 'legacy' })),
      ...intakeAllergies.map((a) => ({ ...a, id: `intake-${a.id}`, source: 'intake' })),
    ];

    const medications = [
      ...orderMeds.map((m) => ({ ...m, source: 'legacy' })),
      ...intakeMeds.map((m) => ({
        id: `intake-${m.id}`,
        source: 'intake',
        medication: m.name,
        dosage: [m.dosage, m.frequency].filter(Boolean).join(' '),
        prescribed_by: m.prescribed_by_doctor_id,
        prescribed_by_name: m.prescribed_by_name,
        department_name: null,
        status: 'active',
        created_at: m.started_at,
      })),
    ];

    const diagnoses = [
      ...(patient.diagnoses || []).map((d, i) => ({ id: `legacy-dx-${i}`, code: d.code || null, label: d.label })),
      ...intakeDiagnoses.map((d) => ({ id: `intake-dx-${d.id}`, code: d.code, label: d.label })),
    ];

    const labs = [
      ...(patient.labs || []).map((l, i) => ({
        id: `legacy-lab-${i}`, name: l.name, value: l.value, unit: l.unit, flag: l.flag, trend: l.trend,
      })),
      ...intakeLabs.map((l) => ({
        id: `intake-lab-${l.id}`, name: l.test_name, value: l.result_value, unit: l.unit, flag: null, trend: null,
      })),
    ];

    res.json({ patient: { ...patient, diagnoses, labs }, allergies, medications, careTeam, notes, treatments });
  } catch (err) {
    next(err);
  }
});

// Record a new allergy (must be a doctor on the care team).
router.post('/:patientId/allergies', requireAuth, requirePatientAccess, async (req, res, next) => {
  try {
    const { substance, reaction, severity = 'high' } = bodyOf<AllergyBody>(req);
    if (!substance) return res.status(400).json({ error: 'missing_substance' });

    const row = await one(
      `INSERT INTO allergies (patient_id, substance, reaction, severity, recorded_by)
       VALUES ($1,$2,$3,$4,$5) RETURNING *`,
      [patientIdOf(req), substance, reaction || null, severity, authUser(req).id]
    );
    await query(
      `INSERT INTO audit_log (actor_id, patient_id, action, details) VALUES ($1,$2,'allergy.recorded',$3)`,
      [authUser(req).id, patientIdOf(req), { substance, severity }]
    );
    res.status(201).json({ allergy: row });
  } catch (err) {
    next(err);
  }
});

// Run the synchronous, multi-specialty conflict check WITHOUT saving.
// Frontend calls this as the doctor is composing the treatment (and via
// "Re-run conflict check") so the report appears before they hit Add.
router.post('/:patientId/treatments/conflict-check', requireAuth, requirePatientAccess, async (req, res, next) => {
  try {
    const { treatment_name, department_id, notes } = bodyOf<TreatmentBody>(req);
    if (!treatment_name) return res.status(400).json({ error: 'missing_treatment_name' });

    const context = await loadTreatmentConflictContext(patientIdOf(req));
    const dep = department_id ? await one('SELECT name FROM departments WHERE id = $1', [department_id]) : null;

    const report = await checkTreatmentConflict({
      patientId: patientIdOf(req),
      proposedTreatment: {
        treatment_name,
        department_id: department_id || null,
        department_name: dep?.name || null,
        notes: notes || null,
      },
      context,
      actorDoctorId: authUser(req).id,
    });

    await query(
      `INSERT INTO audit_log (actor_id, patient_id, action, details)
       VALUES ($1,$2,'ai.treatment_check.preview',$3)`,
      [
        authUser(req).id,
        patientIdOf(req),
        {
          treatment_name,
          overall_risk: report.overall_risk,
          conflict_count: report.conflicts.length,
          degraded_mode: report.degraded_mode || false,
        },
      ]
    );

    res.json({ conflictReport: { ...report, conflicts: enrichConflictsForDisplay(report.conflicts, context) } });
  } catch (err) {
    next(err);
  }
});

// Commit a treatment to the patient's timeline. Re-runs the conflict check
// server-side (don't trust a client-supplied conflictReport) and requires
// either safe_to_proceed or a logged override_reason. Writes the merged
// report into an immutable audit_log record alongside the treatment row.
router.post('/:patientId/treatments', requireAuth, requirePatientAccess, async (req, res, next) => {
  try {
    const {
      department_id,
      treatment_name,
      assigned_doctor_id,
      start_date,
      status,
      notes,
      override_reason,
    } = bodyOf<TreatmentBody>(req);
    if (!department_id || !treatment_name || !assigned_doctor_id || !start_date) {
      return res.status(400).json({ error: 'missing_fields' });
    }

    const context = await loadTreatmentConflictContext(patientIdOf(req));
    const dep = await one('SELECT name FROM departments WHERE id = $1', [department_id]);

    const report = await checkTreatmentConflict({
      patientId: patientIdOf(req),
      proposedTreatment: { treatment_name, department_id, department_name: dep?.name || null, notes: notes || null },
      context,
      actorDoctorId: authUser(req).id,
    });

    const { isOverride, requiresOverride } = evaluateCommitGate(report, override_reason);
    const enrichedConflicts = enrichConflictsForDisplay(report.conflicts, context);

    if (requiresOverride) {
      await query(
        `INSERT INTO audit_log (actor_id, patient_id, action, details)
         VALUES ($1,$2,'ai.treatment_conflict.raised',$3)`,
        [authUser(req).id, patientIdOf(req), { treatment_name, overall_risk: report.overall_risk, conflicts: report.conflicts }]
      );
      return res.status(409).json({
        error: 'conflict_requires_override',
        conflictReport: { ...report, conflicts: enrichedConflicts },
      });
    }

    const conflictSeverity = normalizeSeverityForColumn(report.overall_risk);
    const conflictDetails = enrichedConflicts.length ? JSON.stringify(enrichedConflicts) : null;

    const row = await oneRequired<{ id: number; status: string }>(
      `INSERT INTO treatments
         (patient_id, department_id, treatment_name, assigned_doctor_id, start_date, status, notes, created_by,
          conflict_severity, conflict_details, override_reason, is_override)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)
       RETURNING id, treatment_name, start_date, status, notes, created_at, updated_at,
                 conflict_severity, conflict_details, override_reason, is_override`,
      [
        patientIdOf(req),
        department_id,
        treatment_name,
        assigned_doctor_id,
        start_date,
        status || 'ongoing',
        notes || null,
        authUser(req).id,
        conflictSeverity,
        conflictDetails,
        isOverride ? override_reason : null,
        isOverride,
      ]
    );
    const doc = await one('SELECT full_name FROM doctors WHERE id = $1', [assigned_doctor_id]);

    // Immutable audit record: both passes, findings, override reason, actor,
    // timestamp (created_at on the row) — constraint 3's audit requirement,
    // reusing the existing generic audit_log table.
    await query(
      `INSERT INTO audit_log (actor_id, patient_id, action, details) VALUES ($1,$2,$3,$4)`,
      [
        authUser(req).id,
        patientIdOf(req),
        isOverride ? 'treatment.conflict.override' : 'treatment.added',
        {
          treatment_id: row.id,
          treatment_name,
          department_id,
          status: row.status,
          overall_risk: report.overall_risk,
          conflicts: report.conflicts,
          missing_information: report.missing_information,
          degraded_mode: report.degraded_mode || false,
          override_reason: isOverride ? override_reason : null,
        },
      ]
    );

    // Escalate a flagged-and-overridden treatment: mention the conflicting
    // doctor(s) in the Discussion Timeline. Critical conflicts also raise an
    // Emergency Alert via the existing alert_type='emergency' feed —
    // moderate/low conflicts stay visible via alert_type='critical' without
    // inflating the nav Emergency Alert count.
    if (conflictSeverity) {
      const resolvedItems = report.conflicts.flatMap((c) => resolveTriggeringItems(c.triggering_items, context));
      const conflictingDoctors = [...new Set(resolvedItems.map((it) => it.assigned_doctor_name).filter(Boolean))];
      const mention = conflictingDoctors.length ? `Notifying ${conflictingDoctors.join(', ')}. ` : '';
      const conflictLines = report.conflicts
        .map((c) => `- [${c.severity.toUpperCase()}] ${c.summary} — ${c.recommendation}`)
        .join('\n');
      const overrideLine = isOverride ? `\n\nOverride reason: ${override_reason}` : '';

      await query(
        `INSERT INTO notes (patient_id, author_id, department_id, kind, title, body, status, alert_type)
         VALUES ($1,$2,$3,'concern',$4,$5,'Concern',$6)`,
        [
          patientIdOf(req),
          authUser(req).id,
          department_id,
          'Treatment Conflict Check',
          `${mention}"${treatment_name}" conflicts with existing care:\n${conflictLines}${overrideLine}`,
          report.overall_risk === 'critical' ? 'emergency' : 'critical',
        ]
      );
    }

    res.status(201).json({
      treatment: {
        ...row,
        created_by: authUser(req).id,
        assigned_doctor_id,
        department_name: dep?.name,
        assigned_doctor_name: doc?.full_name,
      },
      conflictReport: { ...report, conflicts: enrichedConflicts },
    });
  } catch (err) {
    next(err);
  }
});

// Edit a treatment. Only the doctor who created it, the assigned doctor, or
// an admin may edit — and only while it's not yet completed. A completed
// treatment is a finalized record.
router.patch('/:patientId/treatments/:treatmentId', requireAuth, requirePatientAccess, async (req, res, next) => {
  try {
    const treatmentId = Number(req.params.treatmentId);
    if (!Number.isFinite(treatmentId)) return res.status(400).json({ error: 'bad_treatment_id' });

    const existing = await one<TreatmentOwnerRow>(
      `SELECT id, created_by, assigned_doctor_id, status FROM treatments WHERE id = $1 AND patient_id = $2`,
      [treatmentId, patientIdOf(req)]
    );
    if (!existing) return res.status(404).json({ error: 'not_found' });
    const isOwner = existing.created_by === authUser(req).id || existing.assigned_doctor_id === authUser(req).id;
    if (authUser(req).role !== 'admin' && !isOwner) {
      return res.status(403).json({ error: 'not_owner', message: 'You can only edit treatments you created or are assigned to.' });
    }
    if (existing.status === 'completed') {
      return res.status(409).json({ error: 'locked', message: 'Completed treatments are locked.' });
    }

    const { treatment_name, start_date, status, notes } = bodyOf<TreatmentBody>(req);
    const row = await oneRequired<{ assigned_doctor_id: number }>(
      `UPDATE treatments SET
         treatment_name = COALESCE($1, treatment_name),
         start_date = COALESCE($2, start_date),
         status = COALESCE($3, status),
         notes = COALESCE($4, notes),
         updated_at = NOW()
       WHERE id = $5 AND patient_id = $6
       RETURNING id, treatment_name, start_date, status, notes, created_at, updated_at,
                 conflict_severity, conflict_details, override_reason, is_override,
                 created_by, assigned_doctor_id`,
      [treatment_name ?? null, start_date ?? null, status ?? null, notes ?? null, treatmentId, patientIdOf(req)]
    );

    await query(
      `INSERT INTO audit_log (actor_id, patient_id, action, details) VALUES ($1,$2,'treatment.updated',$3)`,
      [authUser(req).id, patientIdOf(req), { treatment_id: treatmentId }]
    );

    const [dep, doc] = await Promise.all([
      one('SELECT name FROM departments WHERE id = (SELECT department_id FROM treatments WHERE id = $1)', [treatmentId]),
      one('SELECT full_name FROM doctors WHERE id = $1', [row.assigned_doctor_id]),
    ]);

    res.json({ treatment: { ...row, department_name: dep?.name, assigned_doctor_name: doc?.full_name } });
  } catch (err) {
    next(err);
  }
});

// Delete a treatment. Same ownership + completed-lock rules as edit.
router.delete('/:patientId/treatments/:treatmentId', requireAuth, requirePatientAccess, async (req, res, next) => {
  try {
    const treatmentId = Number(req.params.treatmentId);
    if (!Number.isFinite(treatmentId)) return res.status(400).json({ error: 'bad_treatment_id' });

    const existing = await one<TreatmentOwnerRow>(
      `SELECT id, created_by, assigned_doctor_id, status, treatment_name FROM treatments WHERE id = $1 AND patient_id = $2`,
      [treatmentId, patientIdOf(req)]
    );
    if (!existing) return res.status(404).json({ error: 'not_found' });
    const isOwner = existing.created_by === authUser(req).id || existing.assigned_doctor_id === authUser(req).id;
    if (authUser(req).role !== 'admin' && !isOwner) {
      return res.status(403).json({ error: 'not_owner', message: 'You can only delete treatments you created or are assigned to.' });
    }
    if (existing.status === 'completed') {
      return res.status(409).json({ error: 'locked', message: 'Completed treatments are locked.' });
    }

    await query(
      `INSERT INTO audit_log (actor_id, patient_id, action, details) VALUES ($1,$2,'treatment.deleted',$3)`,
      [authUser(req).id, patientIdOf(req), { treatment_id: treatmentId, treatment_name: existing.treatment_name }]
    );
    await query(`DELETE FROM treatments WHERE id = $1 AND patient_id = $2`, [treatmentId, patientIdOf(req)]);

    res.json({ id: treatmentId });
  } catch (err) {
    next(err);
  }
});

// Edit an allergy (a Risk Centre entry). Only the recording doctor or an
// admin may edit.
router.patch('/:patientId/allergies/:allergyId', requireAuth, requirePatientAccess, async (req, res, next) => {
  try {
    const allergyId = Number(req.params.allergyId);
    if (!Number.isFinite(allergyId)) return res.status(400).json({ error: 'bad_allergy_id' });

    const existing = await one<{ id: number; recorded_by: number; substance?: string }>(
      `SELECT id, recorded_by FROM allergies WHERE id = $1 AND patient_id = $2`,
      [allergyId, patientIdOf(req)]
    );
    if (!existing) return res.status(404).json({ error: 'not_found' });
    if (authUser(req).role !== 'admin' && existing.recorded_by !== authUser(req).id) {
      return res.status(403).json({ error: 'not_owner', message: 'You can only edit allergies you recorded.' });
    }

    const { substance, reaction, severity } = bodyOf<AllergyBody>(req);
    const row = await one(
      `UPDATE allergies SET
         substance = COALESCE($1, substance),
         reaction = COALESCE($2, reaction),
         severity = COALESCE($3, severity)
       WHERE id = $4 AND patient_id = $5
       RETURNING *`,
      [substance ?? null, reaction ?? null, severity ?? null, allergyId, patientIdOf(req)]
    );

    await query(
      `INSERT INTO audit_log (actor_id, patient_id, action, details) VALUES ($1,$2,'allergy.updated',$3)`,
      [authUser(req).id, patientIdOf(req), { allergy_id: allergyId }]
    );

    res.json({ allergy: row });
  } catch (err) {
    next(err);
  }
});

// Delete an allergy. Same ownership rule as edit.
router.delete('/:patientId/allergies/:allergyId', requireAuth, requirePatientAccess, async (req, res, next) => {
  try {
    const allergyId = Number(req.params.allergyId);
    if (!Number.isFinite(allergyId)) return res.status(400).json({ error: 'bad_allergy_id' });

    const existing = await one<{ id: number; recorded_by: number; substance?: string }>(
      `SELECT id, recorded_by, substance FROM allergies WHERE id = $1 AND patient_id = $2`,
      [allergyId, patientIdOf(req)]
    );
    if (!existing) return res.status(404).json({ error: 'not_found' });
    if (authUser(req).role !== 'admin' && existing.recorded_by !== authUser(req).id) {
      return res.status(403).json({ error: 'not_owner', message: 'You can only delete allergies you recorded.' });
    }

    await query(
      `INSERT INTO audit_log (actor_id, patient_id, action, details) VALUES ($1,$2,'allergy.deleted',$3)`,
      [authUser(req).id, patientIdOf(req), { allergy_id: allergyId, substance: existing.substance }]
    );
    await query(`DELETE FROM allergies WHERE id = $1 AND patient_id = $2`, [allergyId, patientIdOf(req)]);

    res.json({ id: allergyId });
  } catch (err) {
    next(err);
  }
});

// Permanently delete an entire patient case — every note, treatment, order,
// legacy allergy, and intake record (patient_allergies + its expanded drugs,
// diagnoses, medications, lab_reports, documents, patient_departments)
// cascades via each table's ON DELETE CASCADE FK back to patients(id).
// audit_log.patient_id is deliberately NOT cascaded (audit rows are meant to
// outlive the records they describe), so those rows are nulled out instead
// of deleted, preserving the historical trail without violating the FK.
// Restricted to the case's primary doctor or an admin — far more destructive
// than editing a single note/order/treatment, so care-team department
// access alone isn't enough here. Permanent (foundational demo) cases are
// blocked outright, even for admins — see migration 008.
router.delete('/:patientId', requireAuth, requirePatientAccess, async (req, res, next) => {
  try {
    const patient = await one(
      `SELECT id, full_name, external_id, mrn, primary_doctor_id, is_permanent FROM patients WHERE id = $1`,
      [patientIdOf(req)]
    );
    if (!patient) return res.status(404).json({ error: 'not_found' });

    if (patient.is_permanent) {
      return res.status(403).json({
        error: 'permanent_case',
        message: 'This is a permanent case and cannot be deleted.',
      });
    }

    const isOwner = authUser(req).role === 'admin' || patient.primary_doctor_id === authUser(req).id;
    if (!isOwner) {
      return res.status(403).json({
        error: 'not_owner',
        message: 'Only the primary doctor or an admin can delete this case.',
      });
    }

    await query(`UPDATE audit_log SET patient_id = NULL WHERE patient_id = $1`, [patientIdOf(req)]);
    await query(`DELETE FROM patients WHERE id = $1`, [patientIdOf(req)]);

    await query(
      `INSERT INTO audit_log (actor_id, patient_id, action, details) VALUES ($1,$2,'patient.deleted',$3)`,
      [
        authUser(req).id,
        null,
        { deleted_patient_id: patient.id, full_name: patient.full_name, external_id: patient.external_id, mrn: patient.mrn },
      ]
    );

    res.json({ id: patient.id });
  } catch (err) {
    next(err);
  }
});

export default router;
