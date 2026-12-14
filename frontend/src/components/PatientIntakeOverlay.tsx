import { useRef, useState, type Dispatch, type SetStateAction } from 'react';
import { useNavigate } from 'react-router-dom';
import { api, errorMessage } from '../lib/api';
import { useAuth } from '../lib/auth';
import { useToast, type ToastContextValue } from './Toast';
import type {
  EditCaseData,
  ExpandedDrug,
  IntakeDiagnosis,
  IntakeLabReport,
  IntakeMedication,
} from '../types';

/** Identity form state — every field is a string while being edited. */
interface IdentityForm {
  full_name: string;
  dob: string;
  sex: string;
  weight_kg: string;
  height_cm: string;
  contact: string;
}

/** An allergy row in the overlay: either an unsaved draft or a saved server row. */
interface AllergyEntry {
  _localId: string | number;
  saved: boolean;
  server_id?: number;
  allergen_name: string | null;
  severity: string | null;
  reaction_type: string | null;
  expansion_status?: string;
  expansionMessage?: string | null;
  drugs?: ExpandedDrug[];
}

interface AllergyDraft {
  allergen_name: string;
  severity: string;
  reaction_type: string;
}

/** POST /intake/patients/:id/allergies */
interface AddAllergyResponse {
  allergy: {
    id: number;
    allergen_name: string | null;
    severity: string | null;
    reaction_type: string | null;
    expansion_status: string;
  };
  expansion: { status: string; message: string | null; drugs: ExpandedDrug[] } | null;
}

/** PATCH /intake/patients/:id/details */
interface UpdateDetailsResponse {
  diagnoses: IntakeDiagnosis[];
  medications: IntakeMedication[];
  lab_reports: IntakeLabReport[];
  changes: string[];
}

interface PatientIntakeOverlayProps {
  onClose: () => void;
  /** Present (with `initial`) in edit mode. */
  patientId?: number | string | null;
  initial?: EditCaseData | null;
  onSaved?: () => void;
}

const STEPS = ['Identity', 'Allergies', 'Diagnoses', 'Medications', 'Labs/Docs'];

// Controlled list — the allergen field is structured, not free text (per the
// non-negotiable: safety-critical fields are coded/controlled, never raw
// free text the LLM would have to interpret from scratch).
const ALLERGEN_OPTIONS = [
  'Penicillin', 'Amoxicillin', 'Sulfa Drugs', 'NSAIDs', 'Aspirin', 'Latex',
  'Peanuts', 'Shellfish', 'Iodine / Contrast Dye', 'Codeine', 'Eggs', 'Soy',
];

const SEVERITY_STYLES: Record<string, string> = {
  low:      'bg-slate-100 text-slate-600 border-slate-200',
  moderate: 'bg-amber-100 text-amber-800 border-amber-200',
  high:     'bg-[#FFDAD6] text-[#BA1A1A] border-[#BA1A1A]/30',
  critical: 'bg-[#BA1A1A] text-white border-[#BA1A1A]',
};

const QUICK_FILL_IDENTITY: IdentityForm = {
  full_name: 'John Doe',
  dob: '1985-06-15',
  sex: 'male',
  weight_kg: '78',
  height_cm: '178',
  contact: '555-0123',
};
const QUICK_FILL_ALLERGY: AllergyDraft = { allergen_name: 'Penicillin', severity: 'critical', reaction_type: 'Anaphylaxis' };

function fieldClass() {
  return 'w-full px-3 py-2 bg-slate-50 border border-slate-200 rounded-lg text-sm focus:outline-none focus:border-[#2304CF] focus:ring-1 focus:ring-[#2304CF]';
}
function labelClass() {
  return 'block text-xs font-bold text-slate-600 uppercase tracking-wide mb-1';
}

// `initial` (present) switches the whole overlay into edit mode: the case
// already exists, so Identity/Allergies pre-populate from it instead of
// starting blank, the AI-expansion allergy flow and the SimpleListStep form
// component are reused completely unchanged, and Save posts a timeline entry
// summarizing what changed instead of finalizing a brand-new case.
export default function PatientIntakeOverlay({
  onClose,
  patientId: editPatientId = null,
  initial = null,
  onSaved,
}: PatientIntakeOverlayProps) {
  const isEdit = Boolean(initial);
  const nav = useNavigate();
  const toast = useToast();
  const { user } = useAuth();
  const [step, setStep] = useState(0);
  const [patientId, setPatientId] = useState<number | string | null>(isEdit ? editPatientId : null);
  const [saving, setSaving] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  const [identity, setIdentity] = useState<IdentityForm>(() => initial
    ? {
        full_name: initial.identity.full_name || '',
        dob: initial.identity.dob ? String(initial.identity.dob).slice(0, 10) : '',
        sex: initial.identity.sex || 'unspecified',
        weight_kg: initial.identity.weight_kg != null ? String(initial.identity.weight_kg) : '',
        height_cm: initial.identity.height_cm != null ? String(initial.identity.height_cm) : '',
        contact: initial.identity.contact || '',
      }
    : { full_name: '', dob: '', sex: 'unspecified', weight_kg: '', height_cm: '', contact: '' });
  const [nka, setNka] = useState(initial ? initial.nka : false);
  const [nkaSaved, setNkaSaved] = useState(initial ? initial.nka : false);
  // confirmed/pending rows from the server
  const [allergies, setAllergies] = useState<AllergyEntry[]>(() => initial
    ? initial.allergies.map((a) => ({
        _localId: `srv-${a.id}`,
        saved: true,
        server_id: a.id,
        allergen_name: a.allergen_name,
        severity: a.severity,
        reaction_type: a.reaction_type,
        expansion_status: a.expansion_status,
        drugs: a.drugs || [],
      }))
    : []);
  // Snapshot of which allergy ids already existed when the overlay opened, so
  // saveChanges() can tell which ones were newly added this session for the
  // timeline summary — without this, an edit to an existing allergy would be
  // indistinguishable from a brand-new one once both are `saved: true`.
  const initialAllergyIds = useRef(new Set<number>(initial ? initial.allergies.map((a) => a.id) : []));
  const [quickFillAllergyDraft, setQuickFillAllergyDraft] = useState<AllergyDraft | null>(null);

  const [diagnoses, setDiagnoses] = useState<IntakeDiagnosis[]>(initial ? initial.diagnoses : []);
  const [medications, setMedications] = useState<IntakeMedication[]>(initial ? initial.medications : []);
  const [labReports, setLabReports] = useState<IntakeLabReport[]>(initial ? initial.lab_reports : []);
  const [description, setDescription] = useState('');

  const allergiesComplete = nkaSaved || allergies.length > 0;
  const canCreateCase = Boolean(patientId) && allergiesComplete;

  function quickFill() {
    setIdentity(QUICK_FILL_IDENTITY);
    setQuickFillAllergyDraft(QUICK_FILL_ALLERGY);
    toast?.showToast('Quick-filled John Doe demo data.', 'success');
  }

  // Identity step also acts as the autosave point: as soon as it's valid and
  // the doctor moves on, the case exists in the DB with intake_status=draft
  // and can be resumed via its patientId even if the overlay is closed.
  async function ensurePatientCreated(): Promise<number | string | null> {
    if (patientId) return patientId;
    if (!identity.full_name.trim() || !identity.dob) {
      setErr('Full name and date of birth are required.');
      return null;
    }
    setSaving(true);
    setErr(null);
    try {
      const r = await api.post<{ patient: { id: number } }>('/intake/patients', {
        full_name: identity.full_name.trim(),
        dob: identity.dob,
        sex: identity.sex,
        weight_kg: identity.weight_kg ? Number(identity.weight_kg) : null,
        height_cm: identity.height_cm ? Number(identity.height_cm) : null,
        contact: identity.contact.trim() || null,
      });
      setPatientId(r.patient.id);
      return r.patient.id;
    } catch (e) {
      setErr(errorMessage(e));
      return null;
    } finally {
      setSaving(false);
    }
  }

  async function goNext() {
    if (step === 0) {
      const id = await ensurePatientCreated();
      if (!id) return;
    }
    setStep((s) => Math.min(s + 1, STEPS.length - 1));
  }

  async function saveDraft() {
    const id = await ensurePatientCreated();
    if (!id) return;
    toast?.showToast('Draft saved — resume this case anytime from the patient list.', 'success');
    onClose();
  }

  async function createCase() {
    if (!canCreateCase) return;
    setSaving(true);
    setErr(null);
    try {
      await api.post(`/intake/patients/${patientId}/finalize`, {
        diagnoses: diagnoses.filter((d) => d.label?.trim()).map((d) => ({ code: d.code || null, label: d.label })),
        medications: medications.filter((m) => m.name?.trim()).map((m) => ({ name: m.name, dosage: m.dosage || null, frequency: m.frequency || null })),
        lab_reports: labReports.filter((l) => l.test_name?.trim()).map((l) => ({ test_name: l.test_name, result_value: l.result_value || null, unit: l.unit || null })),
      });
      toast?.showToast('Patient case created.', 'success');
      onClose();
      nav(`/patients/${patientId}`);
    } catch (e) {
      setErr(errorMessage(e));
    } finally {
      setSaving(false);
    }
  }

  // Edit Patient Case save: PATCHes identity + the keyed detail tables (each
  // existing row updates in place by id, new rows append — see
  // routes/intake.ts), then folds every backend-reported change together with
  // any newly confirmed allergies into one auto-posted Discussion Timeline
  // entry, reusing the exact same POST .../notes endpoint the composer uses.
  async function saveChanges() {
    setSaving(true);
    setErr(null);
    try {
      const identityResult = await api.patch<{ changes: string[] }>(`/intake/patients/${patientId}`, {
        full_name: identity.full_name.trim(),
        dob: identity.dob,
        sex: identity.sex,
        weight_kg: identity.weight_kg ? Number(identity.weight_kg) : null,
        height_cm: identity.height_cm ? Number(identity.height_cm) : null,
        contact: identity.contact.trim() || null,
      });

      const detailsResult = await api.patch<UpdateDetailsResponse>(`/intake/patients/${patientId}/details`, {
        diagnoses: diagnoses.filter((d) => d.label?.trim()).map((d) => ({ id: d.id, code: d.code || null, label: d.label })),
        medications: medications.filter((m) => m.name?.trim()).map((m) => ({ id: m.id, name: m.name, dosage: m.dosage || null, frequency: m.frequency || null })),
        lab_reports: labReports.filter((l) => l.test_name?.trim()).map((l) => ({ id: l.id, test_name: l.test_name, result_value: l.result_value || null, unit: l.unit || null })),
      });
      // Adopt server-assigned ids for anything just inserted so that if the
      // timeline post below fails and the doctor retries, this step re-runs
      // as an update-in-place instead of inserting duplicates.
      setDiagnoses(detailsResult.diagnoses);
      setMedications(detailsResult.medications);
      setLabReports(detailsResult.lab_reports);

      const newAllergyLines = allergies
        .filter((a) => a.saved && a.server_id && !initialAllergyIds.current.has(a.server_id))
        .map((a) => `Added allergy: ${a.allergen_name} (${a.severity})`);

      const allChanges = [...identityResult.changes, ...detailsResult.changes, ...newAllergyLines];
      const desc = description.trim();

      if (desc || allChanges.length > 0) {
        const bodyParts: string[] = [];
        if (desc) bodyParts.push(desc);
        if (allChanges.length > 0) bodyParts.push(`Changes:\n${allChanges.map((c) => `- ${c}`).join('\n')}`);
        await api.post(`/patients/${patientId}/notes`, {
          title: `${user?.department_name} Case Update`,
          body: bodyParts.join('\n\n'),
          kind: 'note',
          status: 'Update',
        });
      }

      toast?.showToast('Patient case updated.', 'success');
      onSaved?.();
      onClose();
    } catch (e) {
      setErr(errorMessage(e));
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="fixed inset-0 z-[100] bg-[#F8FAFC] flex flex-col">
      <div className="px-6 md:px-10 py-4 border-b border-slate-200 bg-white flex items-center justify-between shrink-0">
        <div>
          <h1 className="text-xl font-bold text-slate-900">{isEdit ? 'Edit Patient Case' : 'New Patient Case'}</h1>
          <p className="text-xs text-slate-500 mt-0.5">
            {isEdit
              ? "Update this patient's information — changes are posted to the discussion timeline."
              : 'Identity and Allergies are required to create the case.'}
          </p>
        </div>
        <div className="flex items-center gap-3">
          {!isEdit && (
            <button
              type="button"
              onClick={quickFill}
              className="hidden sm:flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold text-[#2304CF] bg-[#E0E0FF] hover:bg-[#d3d3ff] transition-colors"
            >
              <span className="material-symbols-outlined text-[16px]">auto_fix_high</span>
              Quick fill (John Doe demo)
            </button>
          )}
          <button
            type="button"
            onClick={onClose}
            className="w-9 h-9 rounded-full hover:bg-slate-100 text-slate-500 flex items-center justify-center"
          >
            <span className="material-symbols-outlined text-[22px]">close</span>
          </button>
        </div>
      </div>

      <Stepper steps={STEPS} current={step} onJump={(i) => (i === 0 || patientId) && setStep(i)} allergiesComplete={allergiesComplete} />

      {isEdit && (
        <div className="px-6 md:px-10 pt-4 shrink-0">
          <div className="max-w-2xl mx-auto">
            <label className={labelClass()}>Description of changes (posted to the discussion timeline)</label>
            <textarea
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              rows={2}
              placeholder="e.g. Patient reports improved symptoms after dose adjustment; added new diagnosis following morning rounds…"
              className={`${fieldClass()} resize-none`}
            />
          </div>
        </div>
      )}

      <div className="flex-1 overflow-y-auto custom-scrollbar">
        <div className="max-w-2xl mx-auto px-6 py-8">
          {step === 0 && <IdentityStep identity={identity} setIdentity={setIdentity} />}
          {step === 1 && (
            <AllergiesStep
              patientId={patientId}
              nka={nka}
              setNka={setNka}
              nkaSaved={nkaSaved}
              setNkaSaved={setNkaSaved}
              allergies={allergies}
              setAllergies={setAllergies}
              quickFillDraft={quickFillAllergyDraft}
              consumeQuickFillDraft={() => setQuickFillAllergyDraft(null)}
              toast={toast}
            />
          )}
          {step === 2 && (
            <SimpleListStep
              title="Diagnoses"
              rows={diagnoses}
              setRows={setDiagnoses}
              fields={[
                { key: 'label', label: 'Diagnosis', placeholder: 'e.g. Type 2 Diabetes Mellitus' },
                { key: 'code', label: 'Code (optional)', placeholder: 'e.g. E11.9' },
              ]}
              addLabel="+ Add Diagnosis"
              emptyText="No diagnoses recorded yet. This step is optional."
              isEdit={isEdit}
            />
          )}
          {step === 3 && (
            <SimpleListStep
              title="Medications"
              rows={medications}
              setRows={setMedications}
              fields={[
                { key: 'name', label: 'Medication', placeholder: 'e.g. Metformin' },
                { key: 'dosage', label: 'Dosage', placeholder: 'e.g. 500mg' },
                { key: 'frequency', label: 'Frequency', placeholder: 'e.g. BD' },
              ]}
              addLabel="+ Add Medication"
              emptyText="No current medications recorded yet. This step is optional."
              isEdit={isEdit}
            />
          )}
          {step === 4 && (
            <div className="space-y-6">
              <SimpleListStep
                title="Lab Reports"
                rows={labReports}
                setRows={setLabReports}
                fields={[
                  { key: 'test_name', label: 'Test', placeholder: 'e.g. HbA1c' },
                  { key: 'result_value', label: 'Result', placeholder: 'e.g. 7.2' },
                  { key: 'unit', label: 'Unit', placeholder: 'e.g. %' },
                ]}
                addLabel="+ Add Lab Result"
                emptyText="No lab results recorded yet. This step is optional."
                isEdit={isEdit}
              />
              <div className="rounded-lg border border-dashed border-slate-300 bg-slate-50 p-4 text-xs text-slate-500">
                Document upload isn't wired up yet — the `documents` table exists for a future change.
              </div>
            </div>
          )}
        </div>
      </div>

      {err && (
        <div className="px-6 md:px-10 py-2 bg-[#FFDAD6] border-t border-[#BA1A1A]/20">
          <p className="max-w-2xl mx-auto text-sm text-[#BA1A1A]">{err}</p>
        </div>
      )}

      <div className="px-6 md:px-10 py-4 border-t border-slate-200 bg-white flex items-center justify-between shrink-0">
        <div className="flex items-center gap-3">
          {step > 0 && (
            <button
              type="button"
              onClick={() => setStep((s) => Math.max(s - 1, 0))}
              className="px-4 py-2 rounded-lg text-sm font-semibold text-slate-600 hover:bg-slate-100 transition-colors"
            >
              Back
            </button>
          )}
          {!isEdit && (
            <button
              type="button"
              onClick={saveDraft}
              disabled={saving}
              className="px-4 py-2 rounded-lg text-sm font-semibold text-slate-600 hover:bg-slate-100 transition-colors disabled:opacity-50"
            >
              Save draft
            </button>
          )}
        </div>
        {isEdit ? (
          <div className="flex items-center gap-3">
            {step < STEPS.length - 1 && (
              <button
                type="button"
                onClick={goNext}
                disabled={saving}
                className="px-4 py-2 rounded-lg text-sm font-semibold text-slate-600 hover:bg-slate-100 transition-colors"
              >
                Next
              </button>
            )}
            <button
              type="button"
              onClick={saveChanges}
              disabled={saving}
              className="px-5 py-2 rounded-lg text-sm font-semibold text-white shadow-md transition-colors disabled:opacity-60 bg-[#2304CF] hover:bg-[#1c03a6]"
            >
              {saving ? 'Saving…' : 'Save Changes'}
            </button>
          </div>
        ) : step < STEPS.length - 1 ? (
          <button
            type="button"
            onClick={goNext}
            disabled={saving}
            className="px-5 py-2 rounded-lg text-sm font-semibold text-white shadow-md transition-colors disabled:opacity-60 bg-[#2304CF] hover:bg-[#1c03a6]"
          >
            {saving ? 'Saving…' : 'Next'}
          </button>
        ) : (
          <button
            type="button"
            onClick={createCase}
            disabled={!canCreateCase || saving}
            title={!canCreateCase ? 'Complete Identity and Allergies first' : undefined}
            className="px-5 py-2 rounded-lg text-sm font-semibold text-white shadow-md transition-colors disabled:opacity-40 bg-[#2304CF] hover:bg-[#1c03a6]"
          >
            {saving ? 'Creating…' : 'Create Case'}
          </button>
        )}
      </div>
    </div>
  );
}

interface StepperProps {
  steps: string[];
  current: number;
  onJump: (index: number) => void;
  allergiesComplete: boolean;
}

function Stepper({ steps, current, onJump, allergiesComplete }: StepperProps) {
  return (
    <div className="px-6 md:px-10 py-3 bg-white border-b border-slate-100 flex items-center gap-2 overflow-x-auto shrink-0">
      {steps.map((label, i) => {
        const active = i === current;
        const done = i < current || (i === 1 && allergiesComplete && current > 1);
        return (
          <button
            key={label}
            type="button"
            onClick={() => onJump(i)}
            className={`flex items-center gap-2 px-3 py-1.5 rounded-full text-xs font-semibold whitespace-nowrap transition-colors ${
              active
                ? 'bg-[#E0E0FF] text-[#00006E]'
                : done
                  ? 'text-emerald-700 hover:bg-slate-100'
                  : 'text-slate-400 hover:bg-slate-100'
            }`}
          >
            <span
              className={`w-5 h-5 rounded-full flex items-center justify-center text-[10px] font-bold ${
                active ? 'bg-[#2304CF] text-white' : done ? 'bg-emerald-500 text-white' : 'bg-slate-200 text-slate-500'
              }`}
            >
              {done ? '✓' : i + 1}
            </span>
            {label}
            {(i === 0 || i === 1) && <span className="text-[9px] font-bold text-slate-400 uppercase">required</span>}
          </button>
        );
      })}
    </div>
  );
}

interface IdentityStepProps {
  identity: IdentityForm;
  setIdentity: Dispatch<SetStateAction<IdentityForm>>;
}

function IdentityStep({ identity, setIdentity }: IdentityStepProps) {
  function set(key: keyof IdentityForm, value: string) {
    setIdentity((cur) => ({ ...cur, [key]: value }));
  }
  return (
    <div className="space-y-4">
      <h2 className="text-sm font-bold text-slate-900">Identity</h2>
      <div>
        <label className={labelClass()}>Full name</label>
        <input
          type="text"
          value={identity.full_name}
          onChange={(e) => set('full_name', e.target.value)}
          placeholder="e.g. John Doe"
          className={fieldClass()}
        />
      </div>
      <div className="grid grid-cols-2 gap-4">
        <div>
          <label className={labelClass()}>Date of birth</label>
          <input type="date" value={identity.dob} onChange={(e) => set('dob', e.target.value)} className={fieldClass()} />
        </div>
        <div>
          <label className={labelClass()}>Sex</label>
          <select value={identity.sex} onChange={(e) => set('sex', e.target.value)} className={fieldClass()}>
            <option value="unspecified">Unspecified</option>
            <option value="male">Male</option>
            <option value="female">Female</option>
            <option value="other">Other</option>
          </select>
        </div>
      </div>
      <div className="grid grid-cols-2 gap-4">
        <div>
          <label className={labelClass()}>Weight (kg)</label>
          <input type="number" min="0" value={identity.weight_kg} onChange={(e) => set('weight_kg', e.target.value)} className={fieldClass()} />
        </div>
        <div>
          <label className={labelClass()}>Height (cm)</label>
          <input type="number" min="0" value={identity.height_cm} onChange={(e) => set('height_cm', e.target.value)} className={fieldClass()} />
        </div>
      </div>
      <div>
        <label className={labelClass()}>Contact</label>
        <input type="text" value={identity.contact} onChange={(e) => set('contact', e.target.value)} placeholder="Phone or email" className={fieldClass()} />
      </div>
    </div>
  );
}

interface AllergiesStepProps {
  patientId: number | string | null;
  nka: boolean;
  setNka: (nka: boolean) => void;
  nkaSaved: boolean;
  setNkaSaved: (saved: boolean) => void;
  allergies: AllergyEntry[];
  setAllergies: Dispatch<SetStateAction<AllergyEntry[]>>;
  quickFillDraft: AllergyDraft | null;
  consumeQuickFillDraft: () => void;
  toast: ToastContextValue | null;
}

function AllergiesStep({
  patientId,
  nka,
  setNka,
  setNkaSaved,
  allergies,
  setAllergies,
  quickFillDraft,
  consumeQuickFillDraft,
  toast,
}: AllergiesStepProps) {
  const [saving, setSaving] = useState(false);
  const [rowErr, setRowErr] = useState<string | null>(null);

  async function toggleNka(next: boolean) {
    setNka(next);
    if (!next) return;
    if (!patientId) return;
    setSaving(true);
    setRowErr(null);
    try {
      await api.post(`/intake/patients/${patientId}/allergies`, { nka: true });
      setNkaSaved(true);
      toast?.showToast('No Known Allergies recorded.', 'success');
    } catch (e) {
      setRowErr(errorMessage(e));
    } finally {
      setSaving(false);
    }
  }

  if (!patientId) {
    return <p className="text-sm text-slate-500">Save the Identity step first to record allergies.</p>;
  }

  return (
    <div className="space-y-5">
      <h2 className="text-sm font-bold text-slate-900">Allergies</h2>

      <label className="flex items-center gap-3 p-3 rounded-lg border border-slate-200 bg-white cursor-pointer">
        <input type="checkbox" checked={nka} disabled={saving} onChange={(e) => toggleNka(e.target.checked)} className="w-4 h-4 accent-[#2304CF]" />
        <div>
          <p className="text-sm font-semibold text-slate-800">No Known Allergies (NKA)</p>
          <p className="text-xs text-slate-500">Distinct from leaving this step empty — confirms the doctor actively checked.</p>
        </div>
      </label>

      {rowErr && <p className="text-sm text-[#BA1A1A]">{rowErr}</p>}

      {!nka && (
        <div className="space-y-3">
          {allergies.map((a) => (
            <ConfirmedAllergyOrDraft
              key={a._localId}
              patientId={patientId}
              allergy={a}
              onUpdate={(next) => setAllergies((list) => list.map((x) => (x._localId === a._localId ? next : x)))}
              onRemoveDraft={() => setAllergies((list) => list.filter((x) => x._localId !== a._localId))}
              toast={toast}
            />
          ))}

          <button
            type="button"
            onClick={() => {
              const draft = quickFillDraft;
              if (draft) consumeQuickFillDraft();
              setAllergies((list) => [
                ...list,
                {
                  _localId: Date.now() + Math.random(),
                  saved: false,
                  allergen_name: draft?.allergen_name || '',
                  severity: draft?.severity || 'high',
                  reaction_type: draft?.reaction_type || '',
                },
              ]);
            }}
            className="w-full flex items-center justify-center gap-2 py-2.5 rounded-lg border-2 border-dashed border-[#2304CF]/40 text-[#2304CF] text-sm font-semibold hover:bg-[#E0E0FF]/40 transition-colors"
          >
            + Add New Allergy
          </button>
        </div>
      )}
    </div>
  );
}

interface AllergyRowBaseProps {
  patientId: number | string;
  allergy: AllergyEntry;
  onUpdate: (next: AllergyEntry) => void;
  onRemoveDraft: () => void;
  toast: ToastContextValue | null;
}

function ConfirmedAllergyOrDraft({ patientId, allergy, onUpdate, onRemoveDraft, toast }: AllergyRowBaseProps) {
  const [collapsed, setCollapsed] = useState(allergy.expansion_status === 'confirmed');

  if (allergy.saved && collapsed) {
    const confirmedCount = (allergy.drugs || []).filter((d) => d.confirmed).length;
    return (
      <button
        type="button"
        onClick={() => setCollapsed(false)}
        className="w-full text-left flex items-center justify-between p-3 rounded-lg border border-emerald-200 bg-emerald-50/60 hover:bg-emerald-50 transition-colors"
      >
        <span className="text-sm text-slate-800">
          <span className="font-bold">{allergy.allergen_name}</span> · {allergy.reaction_type || 'reaction unspecified'} ·{' '}
          {confirmedCount > 0 ? `${confirmedCount} related drug${confirmedCount === 1 ? '' : 's'} confirmed` : 'no related drugs confirmed'}
        </span>
        <span className="material-symbols-outlined text-[18px] text-slate-400">expand_more</span>
      </button>
    );
  }

  return (
    <AllergyRow
      patientId={patientId}
      allergy={allergy}
      onUpdate={onUpdate}
      onRemoveDraft={onRemoveDraft}
      onCollapse={() => setCollapsed(true)}
      toast={toast}
    />
  );
}

function AllergyRow({
  patientId,
  allergy,
  onUpdate,
  onRemoveDraft,
  onCollapse,
  toast,
}: AllergyRowBaseProps & { onCollapse: () => void }) {
  const [allergenName, setAllergenName] = useState(allergy.allergen_name || '');
  const [severity, setSeverity] = useState(allergy.severity || 'high');
  const [reactionType, setReactionType] = useState(allergy.reaction_type || '');
  const [submitting, setSubmitting] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [accepted, setAccepted] = useState(() => new Set<number>((allergy.drugs || []).filter((d) => !allergy.saved || d.confirmed).map((d) => d.id)));
  const [confirming, setConfirming] = useState(false);

  const isPendingReview = allergy.saved && allergy.expansion_status !== 'confirmed';

  async function confirmAllergen() {
    if (!allergenName.trim()) {
      setErr('Choose an allergen from the list.');
      return;
    }
    setSubmitting(true);
    setErr(null);
    try {
      const r = await api.post<AddAllergyResponse>(`/intake/patients/${patientId}/allergies`, {
        allergen_name: allergenName.trim(),
        severity,
        reaction_type: reactionType.trim() || null,
      });
      const drugs = r.expansion?.drugs || [];
      setAccepted(new Set(drugs.map((d) => d.id)));
      onUpdate({
        ...allergy,
        saved: true,
        server_id: r.allergy.id,
        allergen_name: r.allergy.allergen_name,
        severity: r.allergy.severity,
        reaction_type: r.allergy.reaction_type,
        expansion_status: r.allergy.expansion_status,
        expansionMessage: r.expansion?.message || null,
        drugs,
      });
    } catch (e) {
      setErr(errorMessage(e));
    } finally {
      setSubmitting(false);
    }
  }

  async function confirmExpansion() {
    setConfirming(true);
    setErr(null);
    try {
      const r = await api.post<{ confirmed_drugs: ExpandedDrug[] }>(`/intake/allergies/${allergy.server_id}/confirm`, {
        accepted_ids: Array.from(accepted),
      });
      onUpdate({
        ...allergy,
        expansion_status: 'confirmed',
        drugs: (allergy.drugs || []).map((d) => ({ ...d, confirmed: accepted.has(d.id) })).filter((d) => d.confirmed),
      });
      toast?.showToast(`${allergy.allergen_name} confirmed — ${r.confirmed_drugs.length} related drug(s) flagged for future prescriptions.`, 'success');
      onCollapse();
    } catch (e) {
      setErr(errorMessage(e));
    } finally {
      setConfirming(false);
    }
  }

  function toggleAccept(id: number) {
    setAccepted((cur) => {
      const next = new Set(cur);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  return (
    <div className={`rounded-lg border-2 overflow-hidden ${SEVERITY_STYLES[severity]?.includes('BA1A1A') ? 'border-[#BA1A1A]/40' : 'border-slate-200'}`}>
      <div className="p-4 bg-white space-y-3">
        {!allergy.saved && (
          <>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className={labelClass()}>Allergen</label>
                <input
                  list="allergen-options"
                  value={allergenName}
                  onChange={(e) => setAllergenName(e.target.value)}
                  placeholder="Select or type an allergen"
                  className={fieldClass()}
                />
                <datalist id="allergen-options">
                  {ALLERGEN_OPTIONS.map((a) => (
                    <option key={a} value={a} />
                  ))}
                </datalist>
              </div>
              <div>
                <label className={labelClass()}>Severity</label>
                <select value={severity} onChange={(e) => setSeverity(e.target.value)} className={fieldClass()}>
                  <option value="low">Low</option>
                  <option value="moderate">Moderate</option>
                  <option value="high">High</option>
                  <option value="critical">Critical</option>
                </select>
              </div>
            </div>
            <div>
              <label className={labelClass()}>Reaction</label>
              <input type="text" value={reactionType} onChange={(e) => setReactionType(e.target.value)} placeholder="e.g. Anaphylaxis, hives" className={fieldClass()} />
            </div>
            {err && <p className="text-sm text-[#BA1A1A]">{err}</p>}
            <div className="flex items-center justify-between">
              <button type="button" onClick={onRemoveDraft} className="text-xs font-semibold text-slate-400 hover:text-slate-600">
                Remove
              </button>
              <button
                type="button"
                onClick={confirmAllergen}
                disabled={submitting}
                className="px-4 py-1.5 rounded-lg text-sm font-semibold text-white bg-[#2304CF] hover:bg-[#1c03a6] disabled:opacity-60"
              >
                {submitting ? 'Checking…' : 'Confirm allergen'}
              </button>
            </div>
          </>
        )}

        {allergy.saved && (
          <>
            <div className="flex items-center gap-2">
              <span className={`px-2 py-0.5 rounded-full text-[11px] font-bold uppercase border ${SEVERITY_STYLES[allergy.severity ?? ''] || SEVERITY_STYLES.high}`}>
                {allergy.severity}
              </span>
              <span className="font-bold text-slate-900 text-sm">{allergy.allergen_name}</span>
              <span className="text-xs text-slate-500">{allergy.reaction_type || 'reaction unspecified'}</span>
            </div>

            {allergy.expansionMessage && (
              <p className="text-xs text-amber-700 bg-amber-50 border border-amber-200 rounded-lg px-3 py-2">
                {allergy.expansionMessage}
              </p>
            )}

            {(allergy.drugs || []).length > 0 && isPendingReview && (
              <div className="space-y-2">
                <p className="text-xs font-bold text-slate-500 uppercase tracking-wide">
                  AI-suggested related drugs — review before confirming
                </p>
                {(allergy.drugs || []).map((d) => (
                  <label key={d.id} className="flex items-start gap-3 p-3 rounded-lg border border-slate-200 hover:bg-slate-50 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={accepted.has(d.id)}
                      onChange={() => toggleAccept(d.id)}
                      className="mt-0.5 w-4 h-4 accent-[#2304CF]"
                    />
                    <div className="flex-1">
                      <div className="flex items-center gap-2 flex-wrap">
                        <span className="font-semibold text-sm text-slate-900">{d.drug_name}</span>
                        <span
                          className={`px-2 py-0.5 rounded-full text-[10px] font-bold uppercase ${
                            d.relationship === 'contains' ? 'bg-[#FFDAD6] text-[#BA1A1A]' : 'bg-amber-100 text-amber-800'
                          }`}
                        >
                          {d.relationship === 'contains' ? 'Contains' : 'Cross-reactive'}
                        </span>
                        <span className="text-[11px] text-slate-400">{d.drug_class}</span>
                      </div>
                      <p className="text-xs text-slate-500 mt-0.5">{d.reason}</p>
                    </div>
                  </label>
                ))}
                {err && <p className="text-sm text-[#BA1A1A]">{err}</p>}
                <div className="flex justify-end">
                  <button
                    type="button"
                    onClick={confirmExpansion}
                    disabled={confirming}
                    className="px-4 py-1.5 rounded-lg text-sm font-semibold text-white bg-[#2304CF] hover:bg-[#1c03a6] disabled:opacity-60"
                  >
                    {confirming ? 'Confirming…' : `Confirm ${accepted.size} drug(s)`}
                  </button>
                </div>
              </div>
            )}

            {isPendingReview && (allergy.drugs || []).length === 0 && (
              <div className="flex justify-end">
                <button
                  type="button"
                  onClick={confirmExpansion}
                  disabled={confirming}
                  className="px-4 py-1.5 rounded-lg text-sm font-semibold text-white bg-[#2304CF] hover:bg-[#1c03a6] disabled:opacity-60"
                >
                  {confirming ? 'Saving…' : 'Acknowledge & continue'}
                </button>
              </div>
            )}
          </>
        )}
      </div>
    </div>
  );
}

/** Keys of R whose values are (nullable) strings — the editable text columns. */
type TextKey<R> = { [K in keyof R]: R[K] extends string | null | undefined ? K : never }[keyof R] & string;

interface SimpleListStepProps<R extends { id?: number }> {
  title: string;
  rows: R[];
  setRows: Dispatch<SetStateAction<R[]>>;
  fields: { key: TextKey<R>; label: string; placeholder: string }[];
  addLabel: string;
  emptyText: string;
  isEdit: boolean;
}

function SimpleListStep<R extends { id?: number }>({
  title,
  rows,
  setRows,
  fields,
  addLabel,
  emptyText,
  isEdit,
}: SimpleListStepProps<R>) {
  function updateRow(i: number, key: TextKey<R>, value: string) {
    setRows((cur) => cur.map((r, idx) => (idx === i ? { ...r, [key]: value } : r)));
  }
  function addRow() {
    const blank: Record<string, string> = {};
    for (const f of fields) blank[f.key] = '';
    // A new row starts with every editable column blank and no server id.
    setRows((cur) => [...cur, blank as unknown as R]);
  }
  function removeRow(i: number) {
    setRows((cur) => cur.filter((_, idx) => idx !== i));
  }

  return (
    <div className="space-y-3">
      <h2 className="text-sm font-bold text-slate-900">{title}</h2>
      {rows.length === 0 && <p className="text-sm text-slate-500">{emptyText}</p>}
      {rows.map((row, i) => (
        <div key={i} className="rounded-lg border border-slate-200 bg-white p-3 flex items-end gap-3">
          {fields.map((f) => (
            <div key={f.key} className="flex-1">
              <label className={labelClass()}>{f.label}</label>
              <input
                type="text"
                value={(row[f.key] as string | null | undefined) || ''}
                onChange={(e) => updateRow(i, f.key, e.target.value)}
                placeholder={f.placeholder}
                className={fieldClass()}
              />
            </div>
          ))}
          {(!isEdit || !row.id) && (
            <button type="button" onClick={() => removeRow(i)} className="mb-1.5 text-slate-400 hover:text-[#BA1A1A]">
              <span className="material-symbols-outlined text-[20px]">close</span>
            </button>
          )}
        </div>
      ))}
      <button
        type="button"
        onClick={addRow}
        className="w-full flex items-center justify-center gap-2 py-2.5 rounded-lg border-2 border-dashed border-[#2304CF]/40 text-[#2304CF] text-sm font-semibold hover:bg-[#E0E0FF]/40 transition-colors"
      >
        {addLabel}
      </button>
    </div>
  );
}
