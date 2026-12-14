// Shared domain types for ai-service.
//
// These describe the JSON shapes that cross this service's HTTP boundary
// (validated in validation.ts) and the result shapes the deterministic
// engines and the LLM pipelines return. Optional / nullable fields mirror
// what the backend actually sends: most attribution fields can be missing.

// ---------------------------------------------------------------------------
// Severities
// ---------------------------------------------------------------------------

/** Severity scale used by the deterministic engines (check-order, treatment rules). */
export type Severity = 'none' | 'low' | 'medium' | 'high' | 'critical';

/** Severity scale used by the conflict-report schema (LLM + merged output). */
export type ReportSeverity = 'critical' | 'high' | 'moderate' | 'low';

export type ExpandedRelationship = 'contains' | 'cross_reactive';

// ---------------------------------------------------------------------------
// /check-order inputs
// ---------------------------------------------------------------------------

export interface AllergyInput {
  substance: string;
  severity?: string | null;
  reaction?: string | null;
  recorded_by_name?: string | null;
  recorded_by_department?: string | null;
  recorded_at?: string | null;
}

export interface CurrentMedicationInput {
  medication: string;
  dosage?: string | null;
  prescribed_by_name?: string | null;
  prescribed_by_department?: string | null;
}

export interface ExpandedAllergyDrugInput {
  drug_name: string;
  relationship: ExpandedRelationship;
  drug_class?: string | null;
  reason?: string | null;
  allergen_name?: string | null;
  confirmed_by_name?: string | null;
}

export interface CheckOrderInput {
  medication: string;
  dosage: string;
  allergies?: AllergyInput[];
  currentMedications?: CurrentMedicationInput[];
  expandedAllergyDrugs?: ExpandedAllergyDrugInput[];
}

// ---------------------------------------------------------------------------
// /check-order results
// ---------------------------------------------------------------------------

export interface OrderAllergySource {
  kind: 'allergy';
  recorded_by: string;
  recorded_by_department: string | null;
  recorded_at: string | null;
  original_severity: string | null | undefined;
  reaction: string | null;
}

export interface OrderExpandedAllergySource {
  kind: 'expanded_allergy';
  allergen_name: string | null;
  relationship: ExpandedRelationship;
  confirmed_by: string | null;
}

export interface OrderActiveMedicationSource {
  kind: 'active_medication';
  medication: string | null;
  dosage: string | null | undefined;
  prescribed_by_name: string | null;
  prescribed_by_department: string | null;
}

interface OrderConflictBase {
  severity: Severity;
  message: string;
}

export type OrderConflict =
  | (OrderConflictBase & { type: 'drug_allergy'; source: OrderAllergySource })
  | (OrderConflictBase & { type: 'drug_allergy_expanded'; source: OrderExpandedAllergySource })
  | (OrderConflictBase & { type: 'drug_drug'; source: OrderActiveMedicationSource })
  | (OrderConflictBase & { type: 'duplicate_therapy'; source: OrderActiveMedicationSource });

export interface Alternative {
  medication: string;
  note: string;
}

export interface CheckOrderResult {
  severity: Severity;
  conflicts: OrderConflict[];
  alternatives: Alternative[];
}

// ---------------------------------------------------------------------------
// Deterministic treatment-conflict check
// ---------------------------------------------------------------------------

export interface DiagnosisInput {
  label?: string | null;
  code?: string | null;
}

export interface ExistingTreatmentInput {
  id: string | number;
  treatment_name: string;
  assigned_doctor_name?: string | null;
  department_name?: string | null;
}

export interface TreatmentCheckInput {
  treatmentName: string;
  existingTreatments?: ExistingTreatmentInput[];
  allergies?: AllergyInput[];
  diagnoses?: DiagnosisInput[];
}

export interface TreatmentAllergySource {
  kind: 'allergy';
  substance: string;
  recorded_by: string | null;
  recorded_by_department: string | null;
  reaction: string | null;
}

export interface TreatmentDiagnosisSource {
  kind: 'diagnosis';
  label: string | null | undefined;
  code: string | null;
}

export interface TreatmentTreatmentSource {
  kind: 'treatment';
  treatment_id: string | number;
  treatment_name: string;
  doctor_name: string | null | undefined;
  department_name: string | null | undefined;
}

export type TreatmentConflict =
  | (OrderConflictBase & { type: 'allergy'; source: TreatmentAllergySource })
  | (OrderConflictBase & { type: 'diagnosis_contraindication'; source: TreatmentDiagnosisSource })
  | (OrderConflictBase & { type: 'treatment_interaction'; source: TreatmentTreatmentSource });

export interface TreatmentCheckResult {
  severity: Severity;
  conflicts: TreatmentConflict[];
}

// ---------------------------------------------------------------------------
// /check-treatment-conflict (full, LLM-augmented check)
// ---------------------------------------------------------------------------

export interface ContextAllergy extends AllergyInput {
  id: string;
}
export interface ContextMedication extends CurrentMedicationInput {
  id: string;
}
export interface ContextDiagnosis {
  id: string;
  label: string;
  code?: string | null;
}
export interface ContextExistingTreatment extends ExistingTreatmentInput {
  id: string;
}
export interface ContextExpandedAllergyDrug extends ExpandedAllergyDrugInput {
  id: string;
}
/** Labs and reports are passed through to the model as-is. */
export interface ContextItem {
  id: string;
  [key: string]: unknown;
}

export interface ConflictCheckContext {
  allergies: ContextAllergy[];
  activeMedications: ContextMedication[];
  activeDiagnoses: ContextDiagnosis[];
  labs: ContextItem[];
  reports: ContextItem[];
  existingTreatments: ContextExistingTreatment[];
  expandedAllergyDrugs: ContextExpandedAllergyDrug[];
}

export interface ProposedTreatment {
  treatment_name: string;
  [key: string]: unknown;
}

export interface FullConflictCheckInput {
  patientId: string | number;
  proposedTreatment: ProposedTreatment;
  context: ConflictCheckContext;
}

// ---------------------------------------------------------------------------
// /ask and /ask-cases
// ---------------------------------------------------------------------------

export interface RecordDiagnosis {
  label: string;
  code: string;
}

export interface RecordPatient {
  full_name: string;
  age?: number | string | null;
  gender?: string | null;
  blood_group?: string | null;
  external_id?: string | null;
  admitted_on?: string | null;
  risk_level?: string | null;
  status?: string | null;
  diagnoses?: RecordDiagnosis[] | null;
}

export interface RecordAllergy {
  substance: string;
  reaction?: string | null;
  severity?: string | null;
  recorded_by_name?: string | null;
  recorded_by_department?: string | null;
  recorded_at?: string | null;
}

export interface RecordMedication {
  medication: string;
  dosage?: string | null;
  prescribed_by_name?: string | null;
  department_name?: string | null;
}

export interface RecordNote {
  id: number | string;
  created_at: string;
  department_name?: string | null;
  author_name?: string | null;
  title: string;
  body: string;
  status?: string | null;
}

export interface PatientRecord {
  patient: RecordPatient;
  allergies: RecordAllergy[];
  medications: RecordMedication[];
  notes: RecordNote[];
}

export interface AskInput {
  question: string;
  patientRecord: PatientRecord;
}

export interface AskCasesInput {
  question: string;
  cases: PatientRecord[];
}

export interface Citation {
  note_id: number;
}

export interface AskResult {
  answer: string;
  citations: Citation[];
  degraded: boolean;
}

// ---------------------------------------------------------------------------
// /chat, /summarize-document, /expand-allergy
// ---------------------------------------------------------------------------

export type ChatRole = 'user' | 'assistant' | 'system';

export interface ChatMessageInput {
  role: ChatRole;
  content: string;
}

export interface ChatInput {
  messages: ChatMessageInput[];
  conversationId: string | null;
}

export interface ChatResult {
  role: 'assistant';
  content: string;
  degraded: boolean;
}

export interface SummarizeInput {
  text: string;
}

export interface SummarizeResult {
  summary: string;
  degraded: boolean;
}

export interface ExpandAllergyInput {
  allergen_name: string;
  drug_class_hint: string | null;
}

export interface GroundedExpandedDrug {
  drug_id: number | string;
  drug_name: string;
  drug_class: string;
  relationship: ExpandedRelationship;
  reason: string;
  confidence: number;
}

export interface ExpandAllergyResult {
  drugs: GroundedExpandedDrug[];
  degraded: boolean;
  reason: string | null;
}
