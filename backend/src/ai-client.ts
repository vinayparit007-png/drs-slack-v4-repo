// Thin wrapper around the AI service HTTP API.
// The backend is the only thing that talks to ai-service; the frontend never does.

import type {
  AskResult,
  ConflictReport,
  ExpandAllergyResult,
  OrderCheckResult,
  SummarizeResult,
} from './types.js';

/**
 * Context items sent to /check-treatment-conflict. Every item carries a
 * stable string `id` the AI service cites back in `triggering_items`.
 */
export interface ContextItem {
  id: string;
  [field: string]: unknown;
}

export interface TreatmentConflictContext {
  allergies: ContextItem[];
  activeMedications: ContextItem[];
  activeDiagnoses: ContextItem[];
  labs: ContextItem[];
  reports: ContextItem[];
  existingTreatments: ContextItem[];
  expandedAllergyDrugs: ContextItem[];
}

const BASE = process.env.AI_SERVICE_URL || 'http://localhost:4100';

async function post<T>(path: string, body: unknown, actorDoctorId?: number | string): Promise<T> {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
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
  return res.json() as Promise<T>;
}

export interface CheckOrderRequest {
  medication: string;
  dosage?: string | null;
  allergies: unknown[];
  currentMedications: unknown[];
  expandedAllergyDrugs?: unknown[];
}

export function checkOrder({
  medication,
  dosage,
  allergies,
  currentMedications,
  expandedAllergyDrugs,
}: CheckOrderRequest): Promise<OrderCheckResult> {
  return post<OrderCheckResult>('/check-order', { medication, dosage, allergies, currentMedications, expandedAllergyDrugs });
}

// Synchronous, multi-specialty, tool-augmented conflict check — replaces the
// old deterministic-only call. `context` carries stable per-item IDs so the
// AI service's grounding filter can verify citations against real data.
// `actorDoctorId` is forwarded as `x-doctor-id` so ai-service's per-session
// rate limiter can key on the acting doctor rather than just source IP.
export interface TreatmentConflictRequest {
  patientId: number;
  proposedTreatment: { treatment_name: string; [key: string]: unknown };
  context: TreatmentConflictContext;
  actorDoctorId: number;
}

export function checkTreatmentConflict({
  patientId,
  proposedTreatment,
  context,
  actorDoctorId,
}: TreatmentConflictRequest): Promise<ConflictReport> {
  return post<ConflictReport>('/check-treatment-conflict', { patientId, proposedTreatment, context }, actorDoctorId);
}

export interface PatientRecordPayload {
  patient: unknown;
  allergies: unknown[];
  medications: unknown[];
  notes: unknown[];
}

export function askAboutPatient({
  question,
  patientRecord,
}: {
  question: string;
  patientRecord: PatientRecordPayload;
}): Promise<AskResult> {
  return post<AskResult>('/ask', { question, patientRecord });
}

export function askAboutCases({
  question,
  cases,
}: {
  question: string;
  cases: PatientRecordPayload[];
}): Promise<AskResult> {
  return post<AskResult>('/ask-cases', { question, cases });
}

export function summarizeDocument({ text }: { text: string }): Promise<SummarizeResult> {
  return post<SummarizeResult>('/summarize-document', { text });
}

// Allergy-expansion chain (patient intake). Distinct from checkOrder above —
// this one only ever runs at intake time, never on the prescribe-time path.
export function expandAllergy({
  allergen_name,
  drug_class_hint,
}: {
  allergen_name: string;
  drug_class_hint?: string | null;
}): Promise<ExpandAllergyResult> {
  return post<ExpandAllergyResult>('/expand-allergy', { allergen_name, drug_class_hint });
}
