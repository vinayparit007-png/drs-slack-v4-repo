// Zod validation for the patient-intake API (routes/intake.ts). The rest of
// the backend hand-rolls validation (see ai-service/src/validation.ts for
// why), but this feature's request shapes are complex enough — nested
// arrays, conditional requiredness for NKA — that a schema library earns
// its keep here.

import { z } from 'zod';
import type { HttpError } from '../types.js';

export const createPatientSchema = z.object({
  full_name: z.string().trim().min(1, 'full_name is required'),
  dob: z.string().refine((v) => !Number.isNaN(Date.parse(v)), 'dob must be a valid date'),
  sex: z.enum(['male', 'female', 'other', 'unspecified']),
  weight_kg: z.number().positive().optional().nullable(),
  height_cm: z.number().positive().optional().nullable(),
  contact: z.string().trim().optional().nullable(),
});

export const addAllergySchema = z
  .object({
    allergen_name: z.string().trim().min(1).optional().nullable(),
    severity: z.enum(['low', 'moderate', 'high', 'critical']).optional(),
    reaction_type: z.string().trim().optional().nullable(),
    nka: z.boolean().optional().default(false),
  })
  .refine((d) => d.nka || (d.allergen_name && d.allergen_name.length > 0), {
    message: 'allergen_name is required unless nka is true',
    path: ['allergen_name'],
  });

export const confirmExpansionSchema = z.object({
  accepted_ids: z.array(z.number().int().positive()),
});

// Partial identity update (Edit Patient Case). Every field is optional so the
// caller can send only what changed — but this specific frontend form always
// resends the full, pre-populated set, so "sent" vs "omitted" rarely diverges
// in practice. Nullable on weight/height/contact so a doctor can deliberately
// clear one of those.
export const updateIdentitySchema = z.object({
  full_name: z.string().trim().min(1, 'full_name is required').optional(),
  dob: z.string().refine((v) => !Number.isNaN(Date.parse(v)), 'dob must be a valid date').optional(),
  sex: z.enum(['male', 'female', 'other', 'unspecified']).optional(),
  weight_kg: z.number().positive().optional().nullable(),
  height_cm: z.number().positive().optional().nullable(),
  contact: z.string().trim().optional().nullable(),
});

// Keyed upsert for the optional intake detail tables (Edit Patient Case).
// Each row carries its own `id` when it refers to an existing row — present
// id -> UPDATE that row; absent id -> INSERT a new one. Never a wholesale
// array replace: rows that exist server-side but aren't in the payload are
// left untouched, not deleted (see routes/intake.ts PATCH .../details).
export const updateDetailsSchema = z.object({
  diagnoses: z
    .array(z.object({
      id: z.number().int().positive().optional(),
      code: z.string().trim().optional().nullable(),
      label: z.string().trim().min(1),
    }))
    .optional(),
  medications: z
    .array(z.object({
      id: z.number().int().positive().optional(),
      name: z.string().trim().min(1),
      dosage: z.string().trim().optional().nullable(),
      frequency: z.string().trim().optional().nullable(),
    }))
    .optional(),
  lab_reports: z
    .array(z.object({
      id: z.number().int().positive().optional(),
      test_name: z.string().trim().min(1),
      result_value: z.string().trim().optional().nullable(),
      unit: z.string().trim().optional().nullable(),
    }))
    .optional(),
});

export const finalizeSchema = z.object({
  diagnoses: z
    .array(z.object({ code: z.string().trim().optional().nullable(), label: z.string().trim().min(1) }))
    .optional(),
  medications: z
    .array(
      z.object({
        name: z.string().trim().min(1),
        dosage: z.string().trim().optional().nullable(),
        frequency: z.string().trim().optional().nullable(),
      })
    )
    .optional(),
  lab_reports: z
    .array(
      z.object({
        test_name: z.string().trim().min(1),
        result_value: z.string().trim().optional().nullable(),
        unit: z.string().trim().optional().nullable(),
      })
    )
    .optional(),
});

// Wraps a Zod parse in the same "throw a clean 400" shape the rest of the
// backend's route handlers expect (they all `catch (err) { next(err) }` and
// the top-level error handler doesn't special-case ZodError).
export function parseOrThrow<S extends z.ZodTypeAny>(schema: S, body: unknown): z.output<S> {
  const result = schema.safeParse(body || {});
  if (!result.success) {
    const message = result.error.issues.map((i) => `${i.path.join('.') || 'body'}: ${i.message}`).join('; ');
    const err: HttpError = new Error(message);
    err.status = 400;
    err.code = 'validation_error';
    throw err;
  }
  return result.data as z.output<S>;
}
