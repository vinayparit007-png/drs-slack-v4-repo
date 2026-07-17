-- AI-assisted (LLM) cross-department conflict analysis, run asynchronously
-- after a treatment is saved. Separate from the deterministic conflict_*
-- columns from migration 003 — those still hold the synchronous rule-based
-- result. These new columns hold the advisory LLM review.
ALTER TABLE treatments ADD COLUMN IF NOT EXISTS ai_conflict_status TEXT;
ALTER TABLE treatments ADD COLUMN IF NOT EXISTS ai_conflict_result JSONB;
ALTER TABLE treatments ADD COLUMN IF NOT EXISTS ai_conflict_checked_at TIMESTAMPTZ;
