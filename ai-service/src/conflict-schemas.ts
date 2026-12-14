// Zod schemas for the synchronous, multi-specialty conflict check.
// Strict OpenAI structured-output mode requires every object property to be
// required (no z.optional()) and additionalProperties:false (which
// .withStructuredOutput enforces automatically) — genuinely optional fields
// are modeled as nullable instead of omitted.

import { z } from 'zod';

export const ConflictSchema = z.object({
  severity: z.enum(['critical', 'high', 'moderate', 'low']),
  category: z.enum(['drug-allergy', 'drug-drug', 'drug-disease', 'drug-lab', 'duplicate', 'dose']),
  summary: z.string(),
  mechanism: z.string(),
  triggering_items: z.array(z.string()),
  clinical_consequence: z.string(),
  recommendation: z.string(),
  confidence: z.enum(['high', 'moderate', 'low']),
});

export const MissingItemSchema = z.object({
  item: z.string(),
  why_needed: z.string(),
  fetch_attempted: z.boolean(),
  needs_doctor_input: z.boolean(),
  question_for_doctor: z.string().nullable(),
});

export const ConflictReportSchema = z.object({
  overall_risk: z.enum(['critical', 'high', 'moderate', 'low', 'none']),
  safe_to_proceed: z.boolean(),
  conflicts: z.array(ConflictSchema),
  missing_information: z.array(MissingItemSchema),
});
