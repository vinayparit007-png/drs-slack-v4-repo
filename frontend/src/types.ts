// Shapes of the JSON the backend (and the ai-service /chat route) return.
// Dates arrive as ISO strings over JSON. Ids that can come from two source
// tables (legacy + intake) are prefixed strings server-side, hence
// `number | string` on those.

export type Id = number | string;

// ---------------------------------------------------------------------------
// Auth / people
// ---------------------------------------------------------------------------

export type Role = 'doctor' | 'admin';

export interface User {
  id: number;
  email: string;
  full_name: string;
  title: string | null;
  role: Role;
  avatar_url: string | null;
  department_id: number | null;
  department_name: string | null;
}

export interface CareTeamMember {
  id: number;
  full_name: string;
  title: string | null;
  avatar_url: string | null;
  department_id: number;
  department_name: string;
  icon_key: string | null;
}

// ---------------------------------------------------------------------------
// Patients
// ---------------------------------------------------------------------------

export type RiskLevel = 'low' | 'medium' | 'high' | 'critical' | string;

/** Row from GET /patients. */
export interface PatientSummary {
  id: number;
  external_id: string;
  full_name: string;
  age: number;
  gender: string;
  risk_level: RiskLevel;
  status: string;
  avatar_url: string | null;
  admitted_on: string;
  primary_doctor_id: number | null;
  is_permanent: boolean;
  last_activity: string | null;
}

export interface Diagnosis {
  id: string;
  code: string | null;
  label: string;
}

export interface Lab {
  id: string;
  name: string;
  value: string | null;
  unit: string | null;
  flag: string | null;
  trend: string | null;
}

export interface Vitals {
  bp?: string;
  hr?: string;
  rr?: string;
  spo2?: string;
  temp?: string;
  measured_ago?: string;
  [key: string]: string | undefined;
}

export interface Patient {
  id: number;
  external_id: string;
  full_name: string;
  age: number;
  gender: string;
  blood_group: string | null;
  admitted_on: string;
  risk_level: RiskLevel;
  status: string;
  avatar_url: string | null;
  diagnoses: Diagnosis[];
  vitals: Vitals;
  labs: Lab[];
}

export type RecordSource = 'legacy' | 'intake';

export interface Allergy {
  id: Id;
  substance: string;
  reaction: string | null;
  severity: string;
  recorded_at: string;
  recorded_by: number;
  recorded_by_name: string;
  recorded_by_department: string | null;
  source: RecordSource;
}

export interface Medication {
  id: Id;
  medication: string;
  /** Orders store it NOT NULL; intake rows are joined into one string server-side. */
  dosage: string;
  reason?: string | null;
  status: string;
  created_at: string;
  prescribed_by: number | null;
  prescribed_by_name: string | null;
  department_name: string | null;
  source: RecordSource;
}

export interface Note {
  id: number;
  kind: string;
  title: string;
  body: string;
  status: string;
  alert_type: string | null;
  reply_count: number;
  like_count: number;
  created_at: string;
  resolved_at: string | null;
  resolved_by: number | null;
  resolved_by_name: string | null;
  author_id: number;
  author_name: string;
  department_name: string;
  icon_key: string | null;
}

export type TreatmentStatus = 'ongoing' | 'completed' | 'paused' | string;

export interface Treatment {
  id: number;
  treatment_name: string;
  start_date: string;
  status: TreatmentStatus;
  notes: string | null;
  created_at: string;
  updated_at: string;
  conflict_severity: string | null;
  /** JSONB column — node-postgres parses it into the array. */
  conflict_details: DisplayConflict[] | null;
  override_reason: string | null;
  is_override: boolean;
  created_by: number;
  assigned_doctor_id: number;
  department_name: string;
  assigned_doctor_name: string;
}

/** GET /patients/:id */
export interface PatientBundle {
  patient: Patient;
  allergies: Allergy[];
  medications: Medication[];
  careTeam: CareTeamMember[];
  notes: Note[];
  treatments: Treatment[];
}

// ---------------------------------------------------------------------------
// Conflict checks
// ---------------------------------------------------------------------------

export type ReportSeverity = 'critical' | 'high' | 'moderate' | 'low';

export interface ReportConflict {
  severity: ReportSeverity;
  category: 'drug-allergy' | 'drug-drug' | 'drug-disease' | 'drug-lab' | 'duplicate' | 'dose';
  summary: string;
  mechanism: string;
  triggering_items: string[];
  clinical_consequence: string;
  recommendation: string;
  confidence: 'high' | 'moderate' | 'low';
}

export interface DisplayConflict extends ReportConflict {
  triggering_items_labels?: string[];
  /** Older rows stored the deterministic engine's `message` instead of `summary`. */
  message?: string;
}

export interface MissingItem {
  item: string;
  why_needed: string;
  fetch_attempted: boolean;
  needs_doctor_input: boolean;
  question_for_doctor: string | null;
}

export interface ConflictReport {
  overall_risk: ReportSeverity | 'none';
  safe_to_proceed: boolean;
  conflicts: DisplayConflict[];
  missing_information: MissingItem[];
  degraded_mode?: boolean;
}

export type OrderCheckSeverity = 'none' | 'low' | 'medium' | 'high' | 'critical';

/** Where an order-check finding came from (mirrors ai-service check-order). */
export type OrderCheckSource =
  | {
      kind: 'allergy';
      recorded_by: string;
      recorded_by_department: string | null;
      recorded_at: string | null;
      original_severity: string | null;
      reaction: string | null;
    }
  | { kind: 'expanded_allergy'; allergen_name: string | null; relationship: string; confirmed_by: string | null }
  | {
      kind: 'active_medication';
      medication: string | null;
      dosage: string | null;
      prescribed_by_name: string | null;
      prescribed_by_department: string | null;
    };

export interface OrderCheckConflict {
  type: string;
  severity: OrderCheckSeverity;
  message: string;
  source: OrderCheckSource;
}

export interface Alternative {
  medication: string;
  note: string;
}

export interface OrderCheck {
  severity: OrderCheckSeverity;
  conflicts: OrderCheckConflict[];
  alternatives: Alternative[];
}

// ---------------------------------------------------------------------------
// Alerts, calendar, AI copilot, messaging
// ---------------------------------------------------------------------------

export interface Emergency {
  id: number;
  body: string;
  created_at: string;
  patient_id: number;
  patient_external_id: string;
  patient_name: string;
  flagged_by_name: string;
}

export interface CalendarEvent {
  id: string; // UUID
  title: string;
  description: string | null;
  start_ts: string;
  end_ts: string;
  all_day: boolean;
  color: string;
  created_at: string;
}

/** Fields sent when creating/updating an event. */
export interface CalendarEventInput {
  title?: string;
  description?: string | null;
  start_ts?: string;
  end_ts?: string;
  all_day?: boolean;
  color?: string;
}

export interface Conversation {
  id: string; // UUID
  title: string;
  updated_at: string;
  created_at?: string;
}

export type ChatRole = 'user' | 'assistant' | 'system';

export interface ConversationMessage {
  id: string; // UUID
  role: ChatRole;
  content: string;
  created_at: string;
}

export interface CopilotReply {
  role: 'assistant';
  content: string;
  degraded: boolean;
}

export interface DirectoryDoctor {
  id: number;
  full_name: string;
  title: string | null;
  avatar_url: string | null;
  department_id: number | null;
  department_name: string | null;
}

export interface DmThread {
  id: number;
  full_name: string;
  title: string | null;
  avatar_url: string | null;
  department_name: string | null;
  last_content: string;
  last_created_at: string;
  last_sender_id: number;
  unread_count: number;
}

export interface DirectMessage {
  id: string; // UUID
  sender_id: number;
  recipient_id: number;
  content: string;
  created_at: string;
  read_at: string | null;
}

export interface Channel {
  id: number;
  name: string;
  icon_key: string | null;
  last_content: string | null;
  last_created_at: string | null;
  last_author_name: string | null;
}

export interface ChannelMessage {
  id: string; // UUID
  author_id: number;
  author_name: string | null;
  author_avatar_url: string | null;
  content: string;
  created_at: string;
  department_id?: number;
}

// ---------------------------------------------------------------------------
// Patient intake / Edit Patient Case
// ---------------------------------------------------------------------------

export type Sex = 'male' | 'female' | 'other' | 'unspecified';

export interface IntakeIdentity {
  full_name: string;
  dob: string;
  sex: Sex;
  /** Postgres NUMERIC — node-postgres returns these as strings. */
  weight_kg: string | number | null;
  height_cm: string | number | null;
  contact: string | null;
}

export interface ExpandedDrug {
  id: number;
  allergy_id?: number;
  drug_name: string;
  drug_class: string;
  relationship: 'contains' | 'cross_reactive';
  reason: string | null;
  confirmed?: boolean;
}

export interface IntakeAllergy {
  id: number;
  allergen_name: string | null;
  severity: string | null;
  reaction_type: string | null;
  expansion_status: string;
  drugs: ExpandedDrug[];
}

export interface IntakeDiagnosis {
  id?: number;
  code: string | null;
  label: string;
}

export interface IntakeMedication {
  id?: number;
  name: string;
  dosage: string | null;
  frequency: string | null;
}

export interface IntakeLabReport {
  id?: number;
  test_name: string;
  result_value: string | null;
  unit: string | null;
}

/** GET /intake/patients/:id — the Edit Patient Case payload. */
export interface EditCaseData {
  identity: IntakeIdentity;
  nka: boolean;
  allergies: IntakeAllergy[];
  diagnoses: IntakeDiagnosis[];
  medications: IntakeMedication[];
  lab_reports: IntakeLabReport[];
}

// ---------------------------------------------------------------------------
// UI helpers
// ---------------------------------------------------------------------------

export type ToastTone = 'success' | 'error' | 'info' | string;
export type ShowToast = (message: string, tone?: ToastTone) => void;
