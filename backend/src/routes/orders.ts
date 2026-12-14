import { Router } from 'express';
import { query, one, oneRequired } from '../db.js';
import { requireAuth, requirePatientAccess, authUser, patientIdOf, bodyOf } from '../middleware.js';

interface OrderBody {
  medication: string;
  dosage: string;
  reason: string;
  override_reason: string;
}

interface ExpandedAllergyDrugRow {
  drug_name: string;
  drug_class: string | null;
  relationship: 'contains' | 'cross_reactive';
  reason: string | null;
  allergen_name: string | null;
}

/** Ownership columns read before an edit/cancel. */
interface OrderOwnerRow {
  id: number;
  prescribed_by: number;
  status: string;
  medication: string;
}
import { checkOrder } from '../ai-client.js';

const router = Router();

// Confirmed drugs from the human-verified allergy-expansion flow (see
// routes/intake.ts). Only rows a doctor explicitly confirmed are read here —
// see backend/migrations/005_add_patient_intake.sql and
// ai-service/src/check-order.ts section 1b.
function loadExpandedAllergyDrugs(patientId: number): Promise<ExpandedAllergyDrugRow[]> {
  return query<ExpandedAllergyDrugRow>(
    `SELECT aed.drug_name, aed.drug_class, aed.relationship, aed.reason,
            pa.allergen_name
     FROM allergy_expanded_drugs aed
     JOIN patient_allergies pa ON pa.id = aed.allergy_id
     WHERE pa.patient_id = $1 AND aed.confirmed = true`,
    [patientId]
  );
}

// Preview an order — runs the AI check without saving. Frontend calls this
// as the doctor is composing the order, so the alert appears BEFORE they hit
// Confirm. Synchronous by design (see README).
router.post('/:patientId/orders/preview', requireAuth, requirePatientAccess, async (req, res, next) => {
  try {
    const { medication, dosage } = bodyOf<OrderBody>(req);
    if (!medication) return res.status(400).json({ error: 'missing_medication' });

    const allergies = await query(
      `SELECT a.substance, a.reaction, a.severity, a.recorded_at,
              d.full_name AS recorded_by_name, dep.name AS recorded_by_department
       FROM allergies a
       JOIN doctors d ON d.id = a.recorded_by
       LEFT JOIN departments dep ON dep.id = d.department_id
       WHERE a.patient_id = $1`,
      [patientIdOf(req)]
    );
    const currentMedications = await query(
      `SELECT o.medication, o.dosage, d.full_name AS prescribed_by_name, dep.name AS prescribed_by_department
       FROM orders o
       JOIN doctors d ON d.id = o.prescribed_by
       JOIN departments dep ON dep.id = o.department_id
       WHERE o.patient_id = $1 AND o.status = 'active'`,
      [patientIdOf(req)]
    );
    const expandedAllergyDrugs = await loadExpandedAllergyDrugs(patientIdOf(req));

    const aiResult = await checkOrder({
      medication,
      dosage: dosage || '',
      allergies,
      currentMedications,
      expandedAllergyDrugs,
    });

    // Log every AI check for auditability, even when clean.
    await query(
      `INSERT INTO audit_log (actor_id, patient_id, action, details)
       VALUES ($1,$2,'ai.check.preview',$3)`,
      [
        authUser(req).id,
        patientIdOf(req),
        { medication, dosage, severity: aiResult.severity, conflict_count: aiResult.conflicts.length },
      ]
    );

    res.json({ aiCheck: aiResult });
  } catch (err) {
    next(err);
  }
});

// Place the order for real. Re-runs the AI check server-side (don't trust the client)
// and requires override_reason if there are conflicts.
router.post('/:patientId/orders', requireAuth, requirePatientAccess, async (req, res, next) => {
  try {
    const { medication, dosage, reason, override_reason } = bodyOf<OrderBody>(req);
    if (!medication || !dosage) return res.status(400).json({ error: 'missing_fields' });

    const [allergies, currentMedications, expandedAllergyDrugs] = await Promise.all([
      query(
        `SELECT a.substance, a.reaction, a.severity, a.recorded_at,
                d.full_name AS recorded_by_name, dep.name AS recorded_by_department
         FROM allergies a
         JOIN doctors d ON d.id = a.recorded_by
         LEFT JOIN departments dep ON dep.id = d.department_id
         WHERE a.patient_id = $1`,
        [patientIdOf(req)]
      ),
      query(
        `SELECT o.medication, o.dosage, d.full_name AS prescribed_by_name, dep.name AS prescribed_by_department
         FROM orders o
         JOIN doctors d ON d.id = o.prescribed_by
         JOIN departments dep ON dep.id = o.department_id
         WHERE o.patient_id = $1 AND o.status = 'active'`,
        [patientIdOf(req)]
      ),
      loadExpandedAllergyDrugs(patientIdOf(req)),
    ]);

    const aiResult = await checkOrder({
      medication,
      dosage,
      allergies,
      currentMedications,
      expandedAllergyDrugs,
    });

    const hasBlocking =
      aiResult.severity === 'critical' || aiResult.severity === 'high';

    if (hasBlocking && !override_reason) {
      // Log the raised alert; do not save the order.
      await query(
        `INSERT INTO audit_log (actor_id, patient_id, action, details)
         VALUES ($1,$2,'ai.alert.raised',$3)`,
        [
          authUser(req).id,
          patientIdOf(req),
          {
            medication,
            dosage,
            severity: aiResult.severity,
            conflicts: aiResult.conflicts,
          },
        ]
      );
      return res.status(409).json({
        error: 'conflict_requires_override',
        aiCheck: aiResult,
      });
    }

    const order = await oneRequired<{ id: number }>(
      `INSERT INTO orders
         (patient_id, medication, dosage, reason, prescribed_by, department_id,
          ai_check_result, override_reason)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8)
       RETURNING id, medication, dosage, reason, status, created_at, prescribed_by`,
      [
        patientIdOf(req),
        medication,
        dosage,
        reason || null,
        authUser(req).id,
        authUser(req).department_id,
        aiResult,
        override_reason || null,
      ]
    );

    await query(
      `INSERT INTO audit_log (actor_id, patient_id, action, details)
       VALUES ($1,$2,$3,$4)`,
      [
        authUser(req).id,
        patientIdOf(req),
        override_reason ? 'order.override' : 'order.placed',
        {
          order_id: order.id,
          medication,
          dosage,
          severity: aiResult.severity,
          override_reason: override_reason || null,
        },
      ]
    );

    // Escalate an overridden prescription (e.g. prescribed despite a
    // documented allergy): mention the conflicting doctor(s) — whoever
    // recorded the allergy or prescribed the interacting medication — in the
    // Discussion Timeline. Critical-severity conflicts also raise an
    // Emergency Alert via the existing alert_type='emergency' feed;
    // high-severity overrides stay visible via alert_type='critical'
    // without inflating the nav Emergency Alert count.
    if (override_reason && hasBlocking) {
      const conflictingDoctors = [...new Set(
        aiResult.conflicts
          .map((c) => c.source?.recorded_by || c.source?.prescribed_by_name)
          .filter(Boolean)
      )];
      const mention = conflictingDoctors.length ? `Notifying ${conflictingDoctors.join(', ')}. ` : '';
      const conflictLines = aiResult.conflicts.map((c) => `- ${c.message}`).join('\n');

      await query(
        `INSERT INTO notes (patient_id, author_id, department_id, kind, title, body, status, alert_type)
         VALUES ($1,$2,$3,'concern',$4,$5,'Concern',$6)`,
        [
          patientIdOf(req),
          authUser(req).id,
          authUser(req).department_id,
          'Prescription Conflict Override',
          `${mention}"${medication} ${dosage}" was prescribed despite a flagged conflict:\n${conflictLines}\n\nOverride reason: ${override_reason}`,
          aiResult.severity === 'critical' ? 'emergency' : 'critical',
        ]
      );
    }

    res.status(201).json({ order, aiCheck: aiResult });
  } catch (err) {
    next(err);
  }
});

// Edit a prescription. Only dosage and clinical reason are editable — the
// medication itself is immutable here since changing it would bypass the
// allergy/interaction check that runs at order time; that should be a new
// order. Only the prescribing doctor (or an admin) may edit, and only while
// the order is still active.
router.patch('/:patientId/orders/:orderId', requireAuth, requirePatientAccess, async (req, res, next) => {
  try {
    const orderId = Number(req.params.orderId);
    if (!Number.isFinite(orderId)) return res.status(400).json({ error: 'bad_order_id' });

    const existing = await one<OrderOwnerRow>(
      `SELECT id, prescribed_by, status FROM orders WHERE id = $1 AND patient_id = $2`,
      [orderId, patientIdOf(req)]
    );
    if (!existing) return res.status(404).json({ error: 'not_found' });
    if (authUser(req).role !== 'admin' && existing.prescribed_by !== authUser(req).id) {
      return res.status(403).json({ error: 'not_owner', message: 'You can only edit prescriptions you placed.' });
    }
    if (existing.status !== 'active') {
      return res.status(409).json({ error: 'locked', message: 'This prescription has already been cancelled.' });
    }

    const { dosage, reason } = bodyOf<OrderBody>(req);
    const order = await one(
      `UPDATE orders SET
         dosage = COALESCE($1, dosage),
         reason = COALESCE($2, reason)
       WHERE id = $3 AND patient_id = $4
       RETURNING id, medication, dosage, reason, status, created_at, prescribed_by`,
      [dosage ?? null, reason ?? null, orderId, patientIdOf(req)]
    );

    await query(
      `INSERT INTO audit_log (actor_id, patient_id, action, details) VALUES ($1,$2,'order.updated',$3)`,
      [authUser(req).id, patientIdOf(req), { order_id: orderId }]
    );

    res.json({ order });
  } catch (err) {
    next(err);
  }
});

// "Delete" a prescription. Prescriptions are a medical record, so this is a
// soft cancel (reusing the existing active/cancelled status) rather than a
// hard delete — it disappears from the active list the same as a true
// delete would. Only the prescribing doctor (or an admin) may cancel, and
// only while it's still active.
router.delete('/:patientId/orders/:orderId', requireAuth, requirePatientAccess, async (req, res, next) => {
  try {
    const orderId = Number(req.params.orderId);
    if (!Number.isFinite(orderId)) return res.status(400).json({ error: 'bad_order_id' });

    const existing = await one<OrderOwnerRow>(
      `SELECT id, prescribed_by, status, medication FROM orders WHERE id = $1 AND patient_id = $2`,
      [orderId, patientIdOf(req)]
    );
    if (!existing) return res.status(404).json({ error: 'not_found' });
    if (authUser(req).role !== 'admin' && existing.prescribed_by !== authUser(req).id) {
      return res.status(403).json({ error: 'not_owner', message: 'You can only delete prescriptions you placed.' });
    }
    if (existing.status !== 'active') {
      return res.status(409).json({ error: 'locked', message: 'This prescription has already been cancelled.' });
    }

    await query(`UPDATE orders SET status = 'cancelled' WHERE id = $1 AND patient_id = $2`, [orderId, patientIdOf(req)]);
    await query(
      `INSERT INTO audit_log (actor_id, patient_id, action, details) VALUES ($1,$2,'order.cancelled',$3)`,
      [authUser(req).id, patientIdOf(req), { order_id: orderId, medication: existing.medication }]
    );

    res.json({ id: orderId });
  } catch (err) {
    next(err);
  }
});

export default router;
