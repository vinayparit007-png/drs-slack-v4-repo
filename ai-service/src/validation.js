// Minimal hand-rolled validation. Deliberately not pulling in a schema
// library (zod/joi/etc.) for three small endpoints — these checks are
// simple enough to read at a glance, which matters for a safety-critical
// service.

export class ValidationError extends Error {
  constructor(message) {
    super(message);
    this.name = 'ValidationError';
    this.status = 400;
  }
}

function isNonEmptyString(v) {
  return typeof v === 'string' && v.trim().length > 0;
}
function isArrayOrUndefined(v) {
  return v === undefined || v === null || Array.isArray(v);
}

export function validateCheckOrderBody(body) {
  const { medication, dosage, allergies, currentMedications, expandedAllergyDrugs } = body || {};
  if (!isNonEmptyString(medication)) {
    throw new ValidationError('medication is required and must be a non-empty string');
  }
  if (dosage !== undefined && dosage !== null && typeof dosage !== 'string') {
    throw new ValidationError('dosage must be a string if provided');
  }
  if (!isArrayOrUndefined(allergies)) {
    throw new ValidationError('allergies must be an array if provided');
  }
  if (!isArrayOrUndefined(currentMedications)) {
    throw new ValidationError('currentMedications must be an array if provided');
  }
  if (!isArrayOrUndefined(expandedAllergyDrugs)) {
    throw new ValidationError('expandedAllergyDrugs must be an array if provided');
  }
  // Each allergy needs at least a substance to be checkable.
  for (const a of allergies || []) {
    if (!a || !isNonEmptyString(a.substance)) {
      throw new ValidationError('each allergy entry requires a non-empty substance field');
    }
  }
  for (const m of currentMedications || []) {
    if (!m || !isNonEmptyString(m.medication)) {
      throw new ValidationError('each currentMedications entry requires a non-empty medication field');
    }
  }
  for (const d of expandedAllergyDrugs || []) {
    if (!d || !isNonEmptyString(d.drug_name) || (d.relationship !== 'contains' && d.relationship !== 'cross_reactive')) {
      throw new ValidationError(
        'each expandedAllergyDrugs entry requires a non-empty drug_name and relationship of "contains" or "cross_reactive"'
      );
    }
  }
  return {
    medication,
    dosage: dosage || '',
    allergies: allergies || [],
    currentMedications: currentMedications || [],
    expandedAllergyDrugs: expandedAllergyDrugs || [],
  };
}

export function validateAskBody(body) {
  const { question, patientRecord } = body || {};
  if (!isNonEmptyString(question)) {
    throw new ValidationError('question is required and must be a non-empty string');
  }
  if (!patientRecord || typeof patientRecord !== 'object') {
    throw new ValidationError('patientRecord is required and must be an object');
  }
  const { patient, allergies, medications, notes } = patientRecord;
  if (!patient || typeof patient !== 'object') {
    throw new ValidationError('patientRecord.patient is required and must be an object');
  }
  if (!isArrayOrUndefined(allergies) || !isArrayOrUndefined(medications) || !isArrayOrUndefined(notes)) {
    throw new ValidationError('patientRecord.allergies/medications/notes must be arrays if provided');
  }
  return {
    question,
    patientRecord: {
      patient,
      allergies: allergies || [],
      medications: medications || [],
      notes: notes || [],
    },
  };
}

export function validateAskCasesBody(body) {
  const { question, cases } = body || {};
  if (!isNonEmptyString(question)) {
    throw new ValidationError('question is required and must be a non-empty string');
  }
  if (!Array.isArray(cases)) {
    throw new ValidationError('cases is required and must be an array');
  }
  for (const c of cases) {
    if (!c || typeof c !== 'object' || !c.patient || typeof c.patient !== 'object') {
      throw new ValidationError('each case entry requires a patient object');
    }
    if (!isArrayOrUndefined(c.allergies) || !isArrayOrUndefined(c.medications) || !isArrayOrUndefined(c.notes)) {
      throw new ValidationError('each case allergies/medications/notes must be arrays if provided');
    }
  }
  return {
    question,
    cases: cases.map((c) => ({
      patient: c.patient,
      allergies: c.allergies || [],
      medications: c.medications || [],
      notes: c.notes || [],
    })),
  };
}

const CHAT_ROLES = new Set(['user', 'assistant', 'system']);

export function validateChatBody(body) {
  const { messages, conversationId } = body || {};
  if (!Array.isArray(messages) || messages.length === 0) {
    throw new ValidationError('messages is required and must be a non-empty array');
  }
  for (const m of messages) {
    if (!m || !CHAT_ROLES.has(m.role) || !isNonEmptyString(m.content)) {
      throw new ValidationError('each message requires a role of "user"|"assistant"|"system" and non-empty content');
    }
  }
  if (conversationId !== undefined && conversationId !== null && typeof conversationId !== 'string') {
    throw new ValidationError('conversationId must be a string if provided');
  }
  return {
    messages: messages.map((m) => ({ role: m.role, content: m.content })),
    conversationId: conversationId || null,
  };
}

// Every context array item must carry a stable, string `id` — the grounding
// filter in conflict-check.js cites these back in `triggering_items`, and an
// item with no id can never be legitimately cited.
function requireId(entry, label) {
  if (!entry || !isNonEmptyString(entry.id)) {
    throw new ValidationError(`each ${label} entry requires a non-empty string id field`);
  }
}

export function validateFullConflictCheckBody(body) {
  const { patientId, proposedTreatment, context } = body || {};
  if (patientId === undefined || patientId === null || patientId === '') {
    throw new ValidationError('patientId is required');
  }
  if (!proposedTreatment || typeof proposedTreatment !== 'object') {
    throw new ValidationError('proposedTreatment is required and must be an object');
  }
  if (!isNonEmptyString(proposedTreatment.treatment_name)) {
    throw new ValidationError('proposedTreatment.treatment_name is required and must be a non-empty string');
  }
  if (!context || typeof context !== 'object') {
    throw new ValidationError('context is required and must be an object');
  }
  const {
    allergies,
    activeMedications,
    activeDiagnoses,
    labs,
    reports,
    existingTreatments,
    expandedAllergyDrugs,
  } = context;
  for (const [arr, label] of [
    [allergies, 'context.allergies'],
    [activeMedications, 'context.activeMedications'],
    [activeDiagnoses, 'context.activeDiagnoses'],
    [labs, 'context.labs'],
    [reports, 'context.reports'],
    [existingTreatments, 'context.existingTreatments'],
    [expandedAllergyDrugs, 'context.expandedAllergyDrugs'],
  ]) {
    if (!isArrayOrUndefined(arr)) {
      throw new ValidationError(`${label} must be an array if provided`);
    }
    for (const entry of arr || []) {
      requireId(entry, label);
    }
  }
  return {
    patientId,
    proposedTreatment,
    context: {
      allergies: allergies || [],
      activeMedications: activeMedications || [],
      activeDiagnoses: activeDiagnoses || [],
      labs: labs || [],
      reports: reports || [],
      existingTreatments: existingTreatments || [],
      expandedAllergyDrugs: expandedAllergyDrugs || [],
    },
  };
}

export function validateExpandAllergyBody(body) {
  const { allergen_name, drug_class_hint } = body || {};
  if (!isNonEmptyString(allergen_name)) {
    throw new ValidationError('allergen_name is required and must be a non-empty string');
  }
  if (drug_class_hint !== undefined && drug_class_hint !== null && typeof drug_class_hint !== 'string') {
    throw new ValidationError('drug_class_hint must be a string if provided');
  }
  return {
    allergen_name: allergen_name.trim(),
    drug_class_hint: drug_class_hint || null,
  };
}

export function validateSummarizeBody(body) {
  const { text } = body || {};
  if (!isNonEmptyString(text)) {
    throw new ValidationError('text is required and must be a non-empty string');
  }
  if (text.length > 50_000) {
    throw new ValidationError('text exceeds the 50,000 character limit for a single summarization request');
  }
  return { text };
}
