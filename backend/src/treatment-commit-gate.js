// Pure gate logic for committing a treatment to the timeline: a treatment
// cannot be saved unless the conflict report says it's safe to proceed, or
// the doctor has logged an override reason. Extracted from
// routes/patients.js so it's unit-testable without a live Postgres/Express
// instance (the deterministic engines it sits behind — check-order.js,
// check-treatment-conflict.js — already follow this "pure function" testing
// convention in ai-service).
export function evaluateCommitGate(report, overrideReason) {
  const hasBlocking = !report?.safe_to_proceed;
  const trimmedReason = typeof overrideReason === 'string' ? overrideReason.trim() : '';
  const isOverride = hasBlocking && Boolean(trimmedReason);
  const requiresOverride = hasBlocking && !trimmedReason;
  return { hasBlocking, isOverride, requiresOverride };
}
