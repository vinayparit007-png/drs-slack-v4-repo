// Adds three more fully-populated demo patients alongside Rishikesh, each
// built around a different genuine drug-allergy / drug-drug conflict so the
// "Add Treatment" and "New Order" (prescription) flows have real material to
// flag when a doctor tries to add a conflicting entry:
//
//   - Ananya Sharma  — Sulfa allergy. Prescribing Bactrim/Sulfamethoxazole
//     trips the allergy check.
//   - David Chen     — NSAID allergy, already on Warfarin. Prescribing
//     Ibuprofen/Aspirin/Naproxen trips BOTH the allergy check and the
//     anticoagulant+NSAID bleeding-risk interaction.
//   - Fatima Khan    — Penicillin allergy (cross-reacts with cephalosporins,
//     e.g. Ceftriaxone), and her existing Lisinopril + Spironolactone orders
//     are already an active ACE-inhibitor/K-sparing-diuretic interaction —
//     matches her elevated potassium lab.
//
// Purely additive: looks up the existing departments/doctors seed.ts already
// created (by name/email) rather than re-inserting them, so it's safe to run
// against a database that's already been seeded once.
//
// Exports seedConflictDemoPatients(client) so both this CLI entrypoint and
// the demo-reset endpoint (src/resetDemo.ts) can run the exact same seeding
// logic against an already-open client, instead of duplicating it.
//
// Run with: npx tsx scripts/seed-conflict-demo-patients.ts
import 'dotenv/config';
import pg from 'pg';
import type { QueryResultRow } from 'pg';
import type { Queryable } from '../src/db.js';
import { pathToFileURL } from 'node:url';

interface SeedPatientSpec {
  external_id: string;
  full_name: string;
  age: number;
  gender: string;
  blood_group: string;
  admitted_on: string;
  risk_level: string;
  diagnoses: Array<{ code: string; label: string }>;
  vitals: Record<string, string>;
  labs: Array<{ name: string; value: string; unit: string; trend: string; flag: string }>;
  careTeam: string[];
}

export async function seedConflictDemoPatients(client: Queryable): Promise<void> {
  async function q<R extends QueryResultRow = { id: number }>(text: string, params?: unknown[]): Promise<R[]> {
    const r = await client.query<R>(text, params);
    return r.rows;
  }

  console.log('Seeding conflict-demo patients…');

  const depRows = await q<{ id: number; name: string }>('SELECT id, name FROM departments');
  const departments: Record<string, number> = Object.fromEntries(depRows.map((d) => [d.name, d.id]));

  const docRows = await q<{ id: number; email: string }>('SELECT id, email FROM doctors');
  const doctorsByEmail: Record<string, number | undefined> = Object.fromEntries(docRows.map((d) => [d.email, d.id]));
  const smith = doctorsByEmail['sarah.smith@drslack.demo'];
  const wilson = doctorsByEmail['james.wilson@drslack.demo'];
  const davis = doctorsByEmail['emily.davis@drslack.demo'];
  const brown = doctorsByEmail['michael.brown@drslack.demo'];
  const lee = doctorsByEmail['anna.lee@drslack.demo'];

  if (!smith || !wilson || !davis || !brown || !lee || Object.keys(departments).length < 5) {
    throw new Error('Expected seed.ts to have already run — departments/doctors not found.');
  }

  const AVATAR = 'https://www.gstatic.com/labs-code/stitch/stitch-placeholder-300x300.svg';

  async function seedOrder(
    patientId: number,
    doctorId: number,
    dep: string,
    med: string,
    dose: string,
    daysAgo = 1
  ): Promise<void> {
    await q(
      `INSERT INTO orders (patient_id, medication, dosage, prescribed_by, department_id,
                           ai_check_result, created_at)
       VALUES ($1,$2,$3,$4,$5,'{"severity":"none","conflicts":[],"alternatives":[]}',
               NOW() - ($6 || ' days')::interval)`,
      [patientId, med, dose, doctorId, departments[dep], daysAgo]
    );
  }

  async function seedNote(
    patientId: number,
    doctorId: number,
    dep: string,
    kind: string,
    title: string,
    body: string,
    status: string,
    hoursAgo: number,
    replyCount = 0,
    likeCount = 0
  ): Promise<void> {
    await q(
      `INSERT INTO notes (patient_id, author_id, department_id, kind, title, body, status,
                          reply_count, like_count, created_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9, NOW() - ($10 || ' hours')::interval)`,
      [patientId, doctorId, departments[dep], kind, title, body, status, replyCount, likeCount, hoursAgo]
    );
  }

  async function seedTreatment(
    patientId: number,
    doctorId: number,
    dep: string,
    name: string,
    status: string,
    notesText: string,
    daysAgo: number
  ): Promise<void> {
    await q(
      `INSERT INTO treatments (patient_id, department_id, treatment_name, assigned_doctor_id,
                               start_date, status, notes, created_by, created_at, updated_at)
       VALUES ($1,$2,$3,$4, (NOW() - ($5 || ' days')::interval)::date, $6, $7, $4,
               NOW() - ($5 || ' days')::interval, NOW() - ($5 || ' days')::interval)`,
      [patientId, departments[dep], name, doctorId, daysAgo, status, notesText]
    );
  }

  async function seedAllergy(
    patientId: number,
    doctorId: number,
    substance: string,
    reaction: string,
    severity: string,
    daysAgo = 2
  ): Promise<void> {
    await q(
      `INSERT INTO allergies (patient_id, substance, reaction, severity, recorded_by, recorded_at)
       VALUES ($1,$2,$3,$4,$5, NOW() - ($6 || ' days')::interval)`,
      [patientId, substance, reaction, severity, doctorId, daysAgo]
    );
  }

  async function seedPatient({
    external_id,
    full_name,
    age,
    gender,
    blood_group,
    admitted_on,
    risk_level,
    diagnoses,
    vitals,
    labs,
    careTeam,
  }: SeedPatientSpec): Promise<number> {
    const [row] = await q(
      `INSERT INTO patients (external_id, full_name, age, gender, blood_group, admitted_on,
                             risk_level, avatar_url, diagnoses, vitals, labs)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)
       RETURNING id`,
      [external_id, full_name, age, gender, blood_group, admitted_on, risk_level, AVATAR,
       JSON.stringify(diagnoses), JSON.stringify(vitals), JSON.stringify(labs)]
    );
    for (const dep of careTeam) {
      await q(`INSERT INTO patient_departments (patient_id, department_id) VALUES ($1,$2)`, [row.id, departments[dep]]);
    }
    return row.id;
  }

  // --- Patient: Ananya Sharma — Sulfa allergy -------------------------------
  const ananyaId = await seedPatient({
    external_id: 'PT-2024-00201',
    full_name: 'Ananya Sharma',
    age: 52,
    gender: 'Female',
    blood_group: 'B+',
    admitted_on: '2024-04-02',
    risk_level: 'high',
    diagnoses: [
      { code: 'N18.4', label: 'CKD Stage 4' },
      { code: 'E11', label: 'Type 2 Diabetes' },
      { code: 'I10', label: 'Hypertension' },
    ],
    vitals: { bp: '145/92 mmHg', hr: '82 bpm', rr: '20 /min', spo2: '95 %', temp: '99.1 °F', measured_ago: '1h ago' },
    labs: [
      { name: 'Creatinine', value: '3.0', unit: 'mg/dL', trend: 'up', flag: 'high' },
      { name: 'eGFR', value: '22', unit: 'mL/min', trend: 'down', flag: 'high' },
      { name: 'HbA1c', value: '7.8', unit: '%', trend: 'up', flag: 'medium' },
    ],
    careTeam: ['Nephrology', 'Cardiology', 'Dermatology'],
  });
  await seedAllergy(ananyaId, wilson, 'Sulfa Drugs', 'Hives, facial swelling', 'critical');
  await seedOrder(ananyaId, wilson, 'Nephrology', 'Lisinopril', '10mg OD');
  await seedOrder(ananyaId, davis, 'Dermatology', 'Metformin', '500mg BD');
  await seedNote(ananyaId, wilson, 'Nephrology', 'concern', 'Nephrology Concern',
    'CKD Stage 4 progressing — eGFR down to 22. Avoid nephrotoxic agents and dose-adjust renally cleared drugs.',
    'Concern', 6, 4, 3);
  await seedNote(ananyaId, smith, 'Cardiology', 'update', 'Cardiology Update',
    'Blood pressure remains elevated despite current ACE inhibitor dose. Will reassess at next review.',
    'Update', 3, 1, 1);
  await seedTreatment(ananyaId, wilson, 'Nephrology', 'CKD Stage 4 Management', 'ongoing',
    'Renal diet counseling and close monitoring given declining eGFR.', 5);
  await seedTreatment(ananyaId, smith, 'Cardiology', 'Hypertension Control', 'ongoing',
    'Titrating antihypertensives while watching renal function.', 3);

  // --- Patient: David Chen — NSAID allergy + on Warfarin --------------------
  const davidId = await seedPatient({
    external_id: 'PT-2024-00202',
    full_name: 'David Chen',
    age: 61,
    gender: 'Male',
    blood_group: 'O-',
    admitted_on: '2024-04-05',
    risk_level: 'high',
    diagnoses: [
      { code: 'I48.91', label: 'Atrial Fibrillation' },
      { code: 'I25.10', label: 'Coronary Artery Disease' },
      { code: 'E78.5', label: 'Hyperlipidemia' },
    ],
    vitals: { bp: '128/80 mmHg', hr: '88 bpm (irregular)', rr: '16 /min', spo2: '97 %', temp: '98.4 °F', measured_ago: '3h ago' },
    labs: [
      { name: 'INR', value: '2.3', unit: '', trend: 'up', flag: 'medium' },
      { name: 'LDL', value: '142', unit: 'mg/dL', trend: 'up', flag: 'medium' },
    ],
    careTeam: ['Cardiology', 'Neurology', 'Radiology'],
  });
  await seedAllergy(davidId, smith, 'NSAIDs', 'GI bleeding history', 'high');
  await seedOrder(davidId, smith, 'Cardiology', 'Warfarin', '5mg OD');
  await seedOrder(davidId, smith, 'Cardiology', 'Atorvastatin', '20mg OD');
  await seedNote(davidId, smith, 'Cardiology', 'concern', 'Cardiology Concern',
    'INR trending up at 2.3 — hold any new bleeding-risk agents and recheck in 48h.',
    'Concern', 5, 2, 2);
  await seedNote(davidId, lee, 'Neurology', 'note', 'Neurology Note',
    'No focal deficits on exam. Continuing stroke-risk monitoring given AFib + anticoagulation.',
    'Note', 2, 0, 0);
  await seedTreatment(davidId, smith, 'Cardiology', 'Anticoagulation Therapy', 'ongoing',
    'Warfarin for stroke prophylaxis in AFib; INR monitored weekly.', 6);
  await seedTreatment(davidId, smith, 'Cardiology', 'Rate Control Management', 'ongoing',
    'Monitoring resting heart rate and rhythm.', 4);

  // --- Patient: Fatima Khan — Penicillin allergy + existing ACE+K-sparing --
  const fatimaId = await seedPatient({
    external_id: 'PT-2024-00203',
    full_name: 'Fatima Khan',
    age: 68,
    gender: 'Female',
    blood_group: 'AB+',
    admitted_on: '2024-04-08',
    risk_level: 'high',
    diagnoses: [
      { code: 'I50.9', label: 'Heart Failure' },
      { code: 'N18.3', label: 'CKD Stage 3' },
      { code: 'I10', label: 'Hypertension' },
    ],
    vitals: { bp: '150/95 mmHg', hr: '74 bpm', rr: '19 /min', spo2: '94 %', temp: '99.5 °F', measured_ago: '2h ago' },
    labs: [
      { name: 'Potassium', value: '5.6', unit: 'mmol/L', trend: 'up', flag: 'high' },
      { name: 'Creatinine', value: '1.9', unit: 'mg/dL', trend: 'up', flag: 'high' },
      { name: 'CRP', value: '42', unit: 'mg/L', trend: 'up', flag: 'high' },
    ],
    careTeam: ['Nephrology', 'Cardiology', 'Dermatology'],
  });
  await seedAllergy(fatimaId, wilson, 'Penicillin', 'Anaphylaxis', 'critical');
  await seedOrder(fatimaId, wilson, 'Nephrology', 'Lisinopril', '10mg OD');
  await seedOrder(fatimaId, wilson, 'Nephrology', 'Spironolactone', '25mg OD');
  await seedNote(fatimaId, wilson, 'Nephrology', 'concern', 'Nephrology Concern',
    'Potassium up to 5.6 on Lisinopril + Spironolactone — additive hyperkalemia risk. Recommend recheck and consider dose adjustment.',
    'Concern', 4, 5, 3);
  await seedNote(fatimaId, davis, 'Dermatology', 'update', 'Dermatology Update',
    'Elevated CRP with low-grade fever — evaluating for a cellulitis source. Will advise on antibiotic choice given penicillin allergy.',
    'Update', 2, 1, 0);
  await seedTreatment(fatimaId, smith, 'Cardiology', 'Heart Failure Management', 'ongoing',
    'Guideline-directed medical therapy, monitoring volume status.', 5);
  await seedTreatment(fatimaId, wilson, 'Nephrology', 'Potassium Management', 'ongoing',
    'Addressing hyperkalemia from combined ACE inhibitor + potassium-sparing diuretic use.', 1);

  console.log('Seeded 3 conflict-demo patients:');
  console.log(`  Ananya Sharma (id ${ananyaId}) — Sulfa allergy; try prescribing Bactrim/Sulfamethoxazole.`);
  console.log(`  David Chen (id ${davidId}) — NSAID allergy + on Warfarin; try prescribing Ibuprofen/Aspirin/Naproxen.`);
  console.log(`  Fatima Khan (id ${fatimaId}) — Penicillin allergy + existing ACE+K-sparing interaction; try prescribing Ceftriaxone.`);
}

// --- CLI entrypoint (npx tsx scripts/seed-conflict-demo-patients.ts) — not run when imported ---
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const client = new pg.Client({ connectionString: process.env.DATABASE_URL });
  await client.connect();
  await seedConflictDemoPatients(client);
  await client.end();
}
