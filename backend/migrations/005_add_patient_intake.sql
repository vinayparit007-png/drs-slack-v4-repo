-- Patient intake + human-verified allergy expansion.
--
-- Adds intake fields to `patients` and three new tables, without dropping
-- existing data. Safe to run repeatedly (idempotent via IF NOT EXISTS).
--
-- Flow this supports:
--   doctor records an allergen (patient_allergies, expansion_status='pending')
--   -> ai-service expands it into a candidate drug family (grounded against
--      the `drugs` table, never written here)
--   -> doctor reviews and accepts/rejects each candidate
--   -> accepted rows are marked confirmed=true in allergy_expanded_drugs
--   -> /check-order (ai-service/src/check-order.js) reads the CONFIRMED rows
--      as additional data, alongside the existing `allergies` table. The
--      family-matching algorithm in check-order.js is untouched by this
--      migration — only the data available to it grows.
--
-- Run with: psql $DATABASE_URL -f backend/migrations/005_add_patient_intake.sql
-- Then (optional but needed for the expansion demo to find real drugs):
--   psql $DATABASE_URL -f backend/drug_class_seed.sql

-- --- Extend patients for the new intake form -------------------------------
-- age/gender/admitted_on/external_id stay NOT NULL and are populated by the
-- backend from dob/sex/mrn at intake time (see routes/intake.js), so every
-- existing page that reads those columns keeps working unmodified.
CREATE SEQUENCE IF NOT EXISTS patients_mrn_seq;

ALTER TABLE patients ADD COLUMN IF NOT EXISTS mrn TEXT UNIQUE;
ALTER TABLE patients ADD COLUMN IF NOT EXISTS dob DATE;
ALTER TABLE patients ADD COLUMN IF NOT EXISTS sex TEXT; -- male | female | other | unspecified
ALTER TABLE patients ADD COLUMN IF NOT EXISTS weight_kg NUMERIC;
ALTER TABLE patients ADD COLUMN IF NOT EXISTS height_cm NUMERIC;
ALTER TABLE patients ADD COLUMN IF NOT EXISTS contact TEXT;
ALTER TABLE patients ADD COLUMN IF NOT EXISTS primary_doctor_id INTEGER REFERENCES doctors(id);
ALTER TABLE patients ADD COLUMN IF NOT EXISTS department_id INTEGER REFERENCES departments(id);
ALTER TABLE patients ADD COLUMN IF NOT EXISTS intake_status TEXT NOT NULL DEFAULT 'finalized'; -- draft | finalized
-- Existing (pre-intake-feature) rows are treated as already-finalized cases.

-- --- Grounding source for the allergy-expansion LLM call -------------------
-- A small, structured drug->class table the LLM must SELECT from — it never
-- free-generates a drug name. Populated by backend/drug_class_seed.sql
-- (derived from the same curated families already reviewed in
-- ai-service/src/drug-rules.js, so there's one reviewed source of truth for
-- which drugs belong to which family).
CREATE TABLE IF NOT EXISTS drugs (
  id          SERIAL PRIMARY KEY,
  name        TEXT NOT NULL UNIQUE,
  drug_class  TEXT NOT NULL,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_drugs_class ON drugs(drug_class);

-- --- New intake allergy record ---------------------------------------------
-- Distinct from the legacy `allergies` table (still used by the existing
-- Risk Centre / order-check flow) — this one carries the richer intake
-- fields (structured severity, NKA flag, expansion lifecycle) needed for the
-- human-verified expansion review.
CREATE TABLE IF NOT EXISTS patient_allergies (
  id                  SERIAL PRIMARY KEY,
  patient_id          INTEGER NOT NULL REFERENCES patients(id) ON DELETE CASCADE,
  allergen_name       TEXT,                          -- null when nka = true
  severity            TEXT,                           -- low | moderate | high | critical
  reaction_type       TEXT,
  nka                 BOOLEAN NOT NULL DEFAULT false,  -- "No Known Allergies" — distinct from an empty list
  expansion_status    TEXT NOT NULL DEFAULT 'pending', -- pending | confirmed | none
  noted_by_doctor_id  INTEGER NOT NULL REFERENCES doctors(id),
  created_at          TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_patient_allergies_patient ON patient_allergies(patient_id);

-- --- LLM-suggested, human-confirmed expanded drug set ----------------------
-- Rows land here as confirmed=false candidates when the AI service responds.
-- Nothing here is trusted by /check-order until a doctor flips confirmed to
-- true via POST /api/intake/allergies/:id/confirm.
CREATE TABLE IF NOT EXISTS allergy_expanded_drugs (
  id           SERIAL PRIMARY KEY,
  allergy_id   INTEGER NOT NULL REFERENCES patient_allergies(id) ON DELETE CASCADE,
  drug_id      INTEGER REFERENCES drugs(id),   -- null only if the grounded drug was later removed from `drugs`
  drug_name    TEXT NOT NULL,
  drug_class   TEXT,
  relationship TEXT NOT NULL,                   -- contains | cross_reactive
  reason       TEXT,
  confirmed    BOOLEAN NOT NULL DEFAULT false,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_allergy_expanded_drugs_allergy ON allergy_expanded_drugs(allergy_id);
CREATE INDEX IF NOT EXISTS idx_allergy_expanded_drugs_confirmed ON allergy_expanded_drugs(allergy_id) WHERE confirmed = true;

-- --- Optional intake tables — created now, wired up in a later change ------
CREATE TABLE IF NOT EXISTS diagnoses (
  id                  SERIAL PRIMARY KEY,
  patient_id          INTEGER NOT NULL REFERENCES patients(id) ON DELETE CASCADE,
  code                TEXT,
  label               TEXT NOT NULL,
  diagnosed_by_doctor_id INTEGER REFERENCES doctors(id),
  diagnosed_at        DATE,
  created_at          TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_diagnoses_patient ON diagnoses(patient_id);

CREATE TABLE IF NOT EXISTS medications (
  id                    SERIAL PRIMARY KEY,
  patient_id            INTEGER NOT NULL REFERENCES patients(id) ON DELETE CASCADE,
  name                  TEXT NOT NULL,
  dosage                TEXT,
  frequency             TEXT,
  started_at            DATE,
  prescribed_by_doctor_id INTEGER REFERENCES doctors(id),
  created_at            TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_medications_patient ON medications(patient_id);

CREATE TABLE IF NOT EXISTS lab_reports (
  id              SERIAL PRIMARY KEY,
  patient_id      INTEGER NOT NULL REFERENCES patients(id) ON DELETE CASCADE,
  test_name       TEXT NOT NULL,
  result_value    TEXT,
  unit            TEXT,
  reference_range TEXT,
  taken_at        DATE,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_lab_reports_patient ON lab_reports(patient_id);

CREATE TABLE IF NOT EXISTS documents (
  id                SERIAL PRIMARY KEY,
  patient_id        INTEGER NOT NULL REFERENCES patients(id) ON DELETE CASCADE,
  file_name         TEXT NOT NULL,
  file_url          TEXT NOT NULL,
  uploaded_by_doctor_id INTEGER REFERENCES doctors(id),
  uploaded_at       TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  created_at        TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_documents_patient ON documents(patient_id);

-- --- Read-only role for the AI service --------------------------------------
-- The AI service (ai-service/src/db.js) connects as this role to read the
-- `drugs` grounding table. It has no INSERT/UPDATE/DELETE grant on anything,
-- enforcing "AI service never writes" at the database level, not just in
-- application code.
--
-- IMPORTANT: change this password before using outside local dev, and set
-- ai-service/.env AI_DATABASE_URL to match.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'ai_readonly') THEN
    CREATE ROLE ai_readonly LOGIN PASSWORD 'change-me-ai-readonly';
  END IF;
END
$$;

GRANT CONNECT ON DATABASE drslack TO ai_readonly;
GRANT USAGE ON SCHEMA public TO ai_readonly;
GRANT SELECT ON
  patients, patient_allergies, allergy_expanded_drugs, drugs,
  diagnoses, medications, lab_reports, documents
TO ai_readonly;
