// Minimal hand-rolled validation. Deliberately not pulling in a schema
// library (zod/joi/etc.) for three small endpoints — these checks are
// simple enough to read at a glance, which matters for a safety-critical
// service.

import type {
  AllergyInput,
  AskCasesInput,
  AskInput,
  ChatInput,
  ChatRole,
  CheckOrderInput,
  ConflictCheckContext,
  CurrentMedicationInput,
  ExpandAllergyInput,
  ExpandedAllergyDrugInput,
  FullConflictCheckInput,
  PatientRecord,
  ProposedTreatment,
  RecordPatient,
  SummarizeInput,
} from './types.js';

/** A parsed-JSON object whose fields haven't been checked yet. */
type UnknownRecord = Record<string, unknown>;

export class ValidationError extends Error {
  readonly status: number;

  constructor(message: string) {
    super(message);
    this.name = 'ValidationError';
    this.status = 400;
  }
}

function isNonEmptyString(v: unknown): v is string {
  return typeof v === 'string' && v.trim().length > 0;
}
function isArrayOrUndefined(v: unknown): v is unknown[] | undefined | null {
  return v === undefined || v === null || Array.isArray(v);
}
function isRecord(v: unknown): v is UnknownRecord {
  return Boolean(v) && typeof v === 'object';
}
/** Treat a missing/non-object body as `{}`, matching the original `body || {}`. */
function asRecord(body: unknown): UnknownRecord {
  return isRecord(body) ? body : {};
}

export function validateCheckOrderBody(body: unknown): Required<CheckOrderInput> {
  const { medication, dosage, allergies, currentMedications, expandedAllergyDrugs } = asRecord(body);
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
    if (!isRecord(a) || !isNonEmptyString(a.substance)) {
      throw new ValidationError('each allergy entry requires a non-empty substance field');
    }
  }
  for (const m of currentMedications || []) {
    if (!isRecord(m) || !isNonEmptyString(m.medication)) {
      throw new ValidationError('each currentMedications entry requires a non-empty medication field');
    }
  }
  for (const d of expandedAllergyDrugs || []) {
    if (
      !isRecord(d) ||
      !isNonEmptyString(d.drug_name) ||
      (d.relationship !== 'contains' && d.relationship !== 'cross_reactive')
    ) {
      throw new ValidationError(
        'each expandedAllergyDrugs entry requires a non-empty drug_name and relationship of "contains" or "cross_reactive"'
      );
    }
  }
  // The loops above checked the fields the engine depends on; remaining
  // attribution fields are optional and passed through as-is.
  return {
    medication,
    dosage: dosage || '',
    allergies: (allergies || []) as AllergyInput[],
    currentMedications: (currentMedications || []) as CurrentMedicationInput[],
    expandedAllergyDrugs: (expandedAllergyDrugs || []) as ExpandedAllergyDrugInput[],
  };
}

export function validateAskBody(body: unknown): AskInput {
  const { question, patientRecord } = asRecord(body);
  if (!isNonEmptyString(question)) {
    throw new ValidationError('question is required and must be a non-empty string');
  }
  if (!isRecord(patientRecord)) {
    throw new ValidationError('patientRecord is required and must be an object');
  }
  const { patient, allergies, medications, notes } = patientRecord;
  if (!isRecord(patient)) {
    throw new ValidationError('patientRecord.patient is required and must be an object');
  }
  if (!isArrayOrUndefined(allergies) || !isArrayOrUndefined(medications) || !isArrayOrUndefined(notes)) {
    throw new ValidationError('patientRecord.allergies/medications/notes must be arrays if provided');
  }
  return {
    question,
    patientRecord: {
      patient: patient as unknown as RecordPatient,
      allergies: (allergies || []) as PatientRecord['allergies'],
      medications: (medications || []) as PatientRecord['medications'],
      notes: (notes || []) as PatientRecord['notes'],
    },
  };
}

export function validateAskCasesBody(body: unknown): AskCasesInput {
  const { question, cases } = asRecord(body);
  if (!isNonEmptyString(question)) {
    throw new ValidationError('question is required and must be a non-empty string');
  }
  if (!Array.isArray(cases)) {
    throw new ValidationError('cases is required and must be an array');
  }
  const checked: UnknownRecord[] = [];
  for (const c of cases as unknown[]) {
    if (!isRecord(c) || !isRecord(c.patient)) {
      throw new ValidationError('each case entry requires a patient object');
    }
    if (!isArrayOrUndefined(c.allergies) || !isArrayOrUndefined(c.medications) || !isArrayOrUndefined(c.notes)) {
      throw new ValidationError('each case allergies/medications/notes must be arrays if provided');
    }
    checked.push(c);
  }
  return {
    question,
    cases: checked.map((c) => ({
      patient: c.patient as RecordPatient,
      allergies: (c.allergies || []) as PatientRecord['allergies'],
      medications: (c.medications || []) as PatientRecord['medications'],
      notes: (c.notes || []) as PatientRecord['notes'],
    })),
  };
}

const CHAT_ROLES: ReadonlySet<unknown> = new Set<ChatRole>(['user', 'assistant', 'system']);

export function validateChatBody(body: unknown): ChatInput {
  const { messages, conversationId } = asRecord(body);
  if (!Array.isArray(messages) || messages.length === 0) {
    throw new ValidationError('messages is required and must be a non-empty array');
  }
  const checked: { role: ChatRole; content: string }[] = [];
  for (const m of messages as unknown[]) {
    if (!isRecord(m) || !CHAT_ROLES.has(m.role) || !isNonEmptyString(m.content)) {
      throw new ValidationError('each message requires a role of "user"|"assistant"|"system" and non-empty content');
    }
    checked.push({ role: m.role as ChatRole, content: m.content });
  }
  if (conversationId !== undefined && conversationId !== null && typeof conversationId !== 'string') {
    throw new ValidationError('conversationId must be a string if provided');
  }
  return {
    messages: checked,
    conversationId: conversationId || null,
  };
}

// Every context array item must carry a stable, string `id` — the grounding
// filter in conflict-check.ts cites these back in `triggering_items`, and an
// item with no id can never be legitimately cited.
function requireId(entry: unknown, label: string): void {
  if (!isRecord(entry) || !isNonEmptyString(entry.id)) {
    throw new ValidationError(`each ${label} entry requires a non-empty string id field`);
  }
}

export function validateFullConflictCheckBody(body: unknown): FullConflictCheckInput {
  const { patientId, proposedTreatment, context } = asRecord(body);
  if (patientId === undefined || patientId === null || patientId === '') {
    throw new ValidationError('patientId is required');
  }
  if (typeof patientId !== 'string' && typeof patientId !== 'number') {
    throw new ValidationError('patientId must be a string or number');
  }
  if (!isRecord(proposedTreatment)) {
    throw new ValidationError('proposedTreatment is required and must be an object');
  }
  if (!isNonEmptyString(proposedTreatment.treatment_name)) {
    throw new ValidationError('proposedTreatment.treatment_name is required and must be a non-empty string');
  }
  if (!isRecord(context)) {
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
  const entries: [unknown, string][] = [
    [allergies, 'context.allergies'],
    [activeMedications, 'context.activeMedications'],
    [activeDiagnoses, 'context.activeDiagnoses'],
    [labs, 'context.labs'],
    [reports, 'context.reports'],
    [existingTreatments, 'context.existingTreatments'],
    [expandedAllergyDrugs, 'context.expandedAllergyDrugs'],
  ];
  for (const [arr, label] of entries) {
    if (!isArrayOrUndefined(arr)) {
      throw new ValidationError(`${label} must be an array if provided`);
    }
    for (const entry of arr || []) {
      requireId(entry, label);
    }
  }
  // Every entry is now known to carry a string id; the remaining clinical
  // fields are passed through to the engines and the model as-is.
  const orEmpty = <T>(v: unknown): T[] => (v || []) as T[];
  const checkedContext: ConflictCheckContext = {
    allergies: orEmpty(allergies),
    activeMedications: orEmpty(activeMedications),
    activeDiagnoses: orEmpty(activeDiagnoses),
    labs: orEmpty(labs),
    reports: orEmpty(reports),
    existingTreatments: orEmpty(existingTreatments),
    expandedAllergyDrugs: orEmpty(expandedAllergyDrugs),
  };
  return {
    patientId,
    proposedTreatment: proposedTreatment as ProposedTreatment,
    context: checkedContext,
  };
}

export function validateExpandAllergyBody(body: unknown): ExpandAllergyInput {
  const { allergen_name, drug_class_hint } = asRecord(body);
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

export function validateSummarizeBody(body: unknown): SummarizeInput {
  const { text } = asRecord(body);
  if (!isNonEmptyString(text)) {
    throw new ValidationError('text is required and must be a non-empty string');
  }
  if (text.length > 50_000) {
    throw new ValidationError('text exceeds the 50,000 character limit for a single summarization request');
  }
  return { text };
}
