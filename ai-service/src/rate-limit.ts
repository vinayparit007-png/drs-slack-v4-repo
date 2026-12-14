// Minimal shared rate limiting for every LLM-backed route in this service.
// Nothing like this existed before (see the stale TODO this replaces in
// index.ts) — added now so the new /check-treatment-conflict endpoint
// shares a real cap with /ask, /ask-cases, /summarize-document, and
// /expand-allergy rather than referencing a limiter that didn't exist.

import rateLimit from 'express-rate-limit';

// Global cap across all LLM routes combined.
export const globalLlmLimiter = rateLimit({
  windowMs: 60_000,
  max: 60,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'rate_limited', message: 'Too many AI requests across the service — try again shortly.' },
});

// Per-doctor-session cap. The backend forwards the acting doctor's id as
// `x-doctor-id` on every ai-service call (see backend/src/ai-client.ts);
// falls back to source IP if that header is absent.
export const perSessionLlmLimiter = rateLimit({
  windowMs: 60_000,
  max: 10,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: (req) => req.get('x-doctor-id') || req.ip || 'unknown',
  message: { error: 'rate_limited', message: 'Too many AI requests from this session — try again shortly.' },
});
