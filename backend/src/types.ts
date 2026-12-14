// Shared backend types: the authenticated doctor attached by requireAuth,
// the ai-service response shapes the backend consumes, and the Express
// Request augmentation for the fields our middleware sets.

export type Role = 'doctor' | 'admin';

/** The acting doctor, decoded from the Bearer JWT by requireAuth. */
export interface AuthUser {
  id: number;
  email: string;
  role: Role;
  department_id: number | null;
}

/** Claims carried in the signed JWT (see auth.ts signToken). */
export interface TokenPayload {
  sub: number;
  email: string;
  role: Role;
  department_id: number | null;
}

/** An error carrying an HTTP status/code for the top-level error handler. */
export interface HttpError extends Error {
  status?: number;
  code?: string;
}

// ---------------------------------------------------------------------------
// ai-service response shapes (see ai-service/src/types.ts and
// ai-service/src/conflict-check.ts for the producing side).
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
  conflicts: ReportConflict[];
  missing_information: MissingItem[];
  degraded_mode?: boolean;
}

export type OrderCheckSeverity = 'none' | 'low' | 'medium' | 'high' | 'critical';

export interface OrderCheckResult {
  severity: OrderCheckSeverity;
  conflicts: Array<{ type: string; severity: OrderCheckSeverity; message: string; source: Record<string, unknown> }>;
  alternatives: Array<{ medication: string; note: string }>;
}

export interface AskResult {
  answer: string;
  citations: Array<{ note_id: number }>;
  degraded: boolean;
}

export interface SummarizeResult {
  summary: string;
  degraded: boolean;
}

export interface ExpandedDrugSuggestion {
  drug_id: number;
  drug_name: string;
  drug_class: string;
  relationship: 'contains' | 'cross_reactive';
  reason: string;
  confidence: number;
}

export interface ExpandAllergyResult {
  drugs: ExpandedDrugSuggestion[];
  degraded: boolean;
  reason: string | null;
}

// ---------------------------------------------------------------------------
// Express augmentation — set by requireAuth / requirePatientAccess. Optional
// because they only exist after those middlewares run; read them through
// authUser(req) / patientIdOf(req) in middleware.ts, which fail loudly if a
// route forgot to mount the middleware.
// ---------------------------------------------------------------------------

declare global {
  namespace Express {
    interface Request {
      user?: AuthUser;
      patientId?: number;
    }
  }
}
