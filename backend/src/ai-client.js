// Thin wrapper around the AI service HTTP API.
// The backend is the only thing that talks to ai-service; the frontend never does.

const BASE = process.env.AI_SERVICE_URL || 'http://localhost:4100';

async function post(path, body, actorDoctorId) {
  const headers = { 'Content-Type': 'application/json' };
  if (actorDoctorId) headers['x-doctor-id'] = String(actorDoctorId);
  const res = await fetch(`${BASE}${path}`, {
    method: 'POST',
    headers,
    body: JSON.stringify(body),
  });
  if (!res.ok) {
    const text = await res.text();
    throw new Error(`ai-service ${path} ${res.status}: ${text}`);
  }
  return res.json();
}

export function checkOrder({ medication, dosage, allergies, currentMedications, expandedAllergyDrugs }) {
  return post('/check-order', { medication, dosage, allergies, currentMedications, expandedAllergyDrugs });
}

// Synchronous, multi-specialty, tool-augmented conflict check — replaces the
// old deterministic-only call. `context` carries stable per-item IDs so the
// AI service's grounding filter can verify citations against real data.
// `actorDoctorId` is forwarded as `x-doctor-id` so ai-service's per-session
// rate limiter can key on the acting doctor rather than just source IP.
export function checkTreatmentConflict({ patientId, proposedTreatment, context, actorDoctorId }) {
  return post('/check-treatment-conflict', { patientId, proposedTreatment, context }, actorDoctorId);
}

export function askAboutPatient({ question, patientRecord }) {
  return post('/ask', { question, patientRecord });
}

export function askAboutCases({ question, cases }) {
  return post('/ask-cases', { question, cases });
}

export function summarizeDocument({ text }) {
  return post('/summarize-document', { text });
}

// Allergy-expansion chain (patient intake). Distinct from checkOrder above —
// this one only ever runs at intake time, never on the prescribe-time path.
export function expandAllergy({ allergen_name, drug_class_hint }) {
  return post('/expand-allergy', { allergen_name, drug_class_hint });
}
