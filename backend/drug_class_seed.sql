-- Grounding data for the allergy-expansion LLM call (ai-service/src/expand-allergy.js).
--
-- Transcribed from the same curated, reviewed drug->family table already
-- used by the deterministic engine (ai-service/src/drug-rules.js
-- DRUG_ALLERGEN_FAMILIES), so there is one reviewed source of truth for
-- which drugs belong to which family — not a second, inconsistent list.
-- Each drug is seeded with its primary/most-specific family as drug_class.
--
-- The LLM is instructed to select ONLY from rows in this table; anything it
-- proposes that isn't a real row here is dropped by the grounding filter in
-- expand-allergy.js before a doctor ever sees it.
--
-- Run with: psql $DATABASE_URL -f backend/drug_class_seed.sql
-- (Run backend/migrations/005_add_patient_intake.sql first — it creates the
-- `drugs` table this seeds.)

INSERT INTO drugs (name, drug_class) VALUES
  ('Penicillin', 'penicillin'),
  ('Amoxicillin', 'penicillin'),
  ('Ampicillin', 'penicillin'),
  ('Augmentin', 'penicillin'),
  ('Piperacillin', 'penicillin'),
  ('Flucloxacillin', 'penicillin'),
  ('Cephalexin', 'cephalosporin'),
  ('Ceftriaxone', 'cephalosporin'),
  ('Cefuroxime', 'cephalosporin'),
  ('Sulfamethoxazole', 'sulfa'),
  ('Trimethoprim-Sulfamethoxazole', 'sulfa'),
  ('Bactrim', 'sulfa'),
  ('Ibuprofen', 'nsaid'),
  ('Naproxen', 'nsaid'),
  ('Aspirin', 'nsaid'),
  ('Atorvastatin', 'statin'),
  ('Simvastatin', 'statin'),
  ('Rosuvastatin', 'statin'),
  ('Lisinopril', 'ace-inhibitor'),
  ('Enalapril', 'ace-inhibitor'),
  ('Ramipril', 'ace-inhibitor'),
  ('Losartan', 'arb'),
  ('Valsartan', 'arb'),
  ('Spironolactone', 'k-sparing-diuretic'),
  ('Eplerenone', 'k-sparing-diuretic'),
  ('Amiloride', 'k-sparing-diuretic'),
  ('Furosemide', 'loop-diuretic'),
  ('Bumetanide', 'loop-diuretic'),
  ('Metformin', 'biguanide'),
  ('Azithromycin', 'macrolide'),
  ('Clarithromycin', 'macrolide'),
  ('Erythromycin', 'macrolide'),
  ('Doxycycline', 'tetracycline'),
  ('Tetracycline', 'tetracycline'),
  ('Metoprolol', 'beta-blocker'),
  ('Atenolol', 'beta-blocker'),
  ('Carvedilol', 'beta-blocker'),
  ('Bisoprolol', 'beta-blocker'),
  ('Diltiazem', 'ccb-non-dhp'),
  ('Verapamil', 'ccb-non-dhp'),
  ('Amlodipine', 'ccb-dhp'),
  ('Nifedipine', 'ccb-dhp'),
  ('Warfarin', 'anticoagulant'),
  ('Apixaban', 'anticoagulant'),
  ('Rivaroxaban', 'anticoagulant'),
  ('Clopidogrel', 'antiplatelet'),
  ('Glipizide', 'sulfonylurea'),
  ('Glyburide', 'sulfonylurea'),
  ('Glimepiride', 'sulfonylurea'),
  ('Insulin', 'insulin'),
  ('Digoxin', 'cardiac-glycoside'),
  ('Oxycodone', 'opioid'),
  ('Morphine', 'opioid'),
  ('Tramadol', 'opioid'),
  ('Omeprazole', 'ppi'),
  ('Pantoprazole', 'ppi')
ON CONFLICT (name) DO UPDATE SET drug_class = EXCLUDED.drug_class;
