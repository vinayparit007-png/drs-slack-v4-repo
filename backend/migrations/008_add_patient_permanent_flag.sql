-- Marks foundational demo/seed patients as permanent: they can be edited
-- freely but never deleted, regardless of role (including admin).
--
-- Patients created through the doctor-authored New Patient Case wizard
-- always have primary_doctor_id set (see routes/intake.js POST /patients)
-- and default to is_permanent = false, so only those ever get delete
-- capability from the Active Cases right-click menu. Foundational seed
-- patients (seed.js, scripts/seed-conflict-demo-patients.js) never set
-- primary_doctor_id, so the backfill below marks exactly those as
-- permanent without needing to touch either seed script.
--
-- Run with: psql $DATABASE_URL -f backend/migrations/008_add_patient_permanent_flag.sql
ALTER TABLE patients ADD COLUMN IF NOT EXISTS is_permanent BOOLEAN NOT NULL DEFAULT false;
UPDATE patients SET is_permanent = true WHERE primary_doctor_id IS NULL;
