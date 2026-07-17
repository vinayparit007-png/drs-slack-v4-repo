-- Removes the async LLM "advisory" feature's storage (migration 004).
-- That feature (POST /analyze-treatment-conflict, runAiReview, the
-- ai-preview route) has been replaced by the synchronous, multi-specialty
-- conflict check, whose findings live in conflict_severity/conflict_details
-- (migration 003, still in use) and in audit_log — not on this table.
ALTER TABLE treatments DROP COLUMN IF EXISTS ai_conflict_status;
ALTER TABLE treatments DROP COLUMN IF EXISTS ai_conflict_result;
ALTER TABLE treatments DROP COLUMN IF EXISTS ai_conflict_checked_at;
