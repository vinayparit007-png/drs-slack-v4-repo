import { useState, type SyntheticEvent } from 'react';
import { api, ApiError, errorMessage } from '../lib/api';
import type { CareTeamMember, ConflictReport, ReportSeverity, Treatment } from '../types';

/** Fields the edit form can change on an existing treatment. */
export interface TreatmentPatch {
  treatment_name: string;
  start_date: string;
  status: string;
  notes: string | null;
}

interface TreatmentModalProps {
  patientId: number | string;
  careTeam: CareTeamMember[];
  onClose: () => void;
  onTreatmentAdded?: (treatment: Treatment) => void;
  /** An existing treatment switches the modal into edit mode. */
  initial?: Treatment | null;
  onTreatmentSaved?: (patch: TreatmentPatch) => Promise<void> | void;
}

const SEV_STYLES: Record<ReportSeverity, { chip: string; border: string; header: string }> = {
  critical: { chip: 'bg-[#93000a] text-white',            border: 'border-[#BA1A1A]', header: 'bg-[#FFDAD6] text-[#BA1A1A]' },
  high:     { chip: 'bg-[#FFDAD6] text-[#BA1A1A] border border-[#BA1A1A]/30', border: 'border-[#BA1A1A]', header: 'bg-[#FFDAD6] text-[#BA1A1A]' },
  moderate: { chip: 'bg-amber-50 text-amber-700 border border-amber-200',    border: 'border-amber-300', header: 'bg-amber-50 text-amber-700' },
  low:      { chip: 'bg-slate-100 text-slate-600',        border: 'border-slate-300', header: 'bg-slate-50 text-slate-700' },
};

export default function TreatmentModal({
  patientId,
  careTeam,
  onClose,
  onTreatmentAdded,
  initial,
  onTreatmentSaved,
}: TreatmentModalProps) {
  if (initial) {
    return <EditTreatmentForm treatment={initial} onClose={onClose} onSave={onTreatmentSaved ?? (() => {})} />;
  }
  return <CreateTreatmentForm patientId={patientId} careTeam={careTeam} onClose={onClose} onTreatmentAdded={onTreatmentAdded} />;
}

function CreateTreatmentForm({
  patientId,
  careTeam,
  onClose,
  onTreatmentAdded,
}: Pick<TreatmentModalProps, 'patientId' | 'careTeam' | 'onClose' | 'onTreatmentAdded'>) {
  const departments = [...new Set(careTeam.map((d) => d.department_name))];
  const [department, setDepartment] = useState(departments[0] || '');
  const [treatmentName, setTreatmentName] = useState('');
  const [doctorId, setDoctorId] = useState<number | string>(
    careTeam.find((d) => d.department_name === departments[0])?.id || ''
  );
  const [startDate, setStartDate] = useState(new Date().toISOString().slice(0, 10));
  const [status, setStatus] = useState('ongoing');
  const [notes, setNotes] = useState('');
  const [conflictReport, setConflictReport] = useState<ConflictReport | null>(null);
  const [overrideReason, setOverrideReason] = useState('');
  const [doctorAnswers, setDoctorAnswers] = useState<Record<string, string>>({}); // question_for_doctor -> answer text
  const [checking, setChecking] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  const doctorsInDept = careTeam.filter((d) => d.department_name === department);
  const blocking = conflictReport ? !conflictReport.safe_to_proceed : false;
  const missingQuestions = (conflictReport?.missing_information || []).filter((m) => m.needs_doctor_input);

  function buildNotesForApi(): string | null {
    const base = notes.trim();
    const answered = Object.entries(doctorAnswers).filter(([, v]) => v && v.trim());
    if (!answered.length) return base || null;
    const answersText = answered.map(([q, a]) => `Q: ${q}\nA: ${a.trim()}`).join('\n\n');
    return [base, answersText].filter(Boolean).join('\n\n');
  }

  function handleDepartmentChange(name: string) {
    setDepartment(name);
    const firstDoc = careTeam.find((d) => d.department_name === name);
    setDoctorId(firstDoc?.id || '');
    // Department change invalidates the prior conflict check (different comparison set).
    setConflictReport(null);
    setOverrideReason('');
  }

  async function runConflictCheck() {
    if (!treatmentName.trim()) return;
    const dep = careTeam.find((d) => d.id === Number(doctorId));
    setChecking(true);
    setErr(null);
    try {
      const r = await api.post<{ conflictReport: ConflictReport }>(`/patients/${patientId}/treatments/conflict-check`, {
        treatment_name: treatmentName.trim(),
        department_id: dep?.department_id || null,
        notes: buildNotesForApi(),
      });
      setConflictReport(r.conflictReport);
    } catch (e) {
      setErr(errorMessage(e));
    } finally {
      setChecking(false);
    }
  }

  async function submit(e?: SyntheticEvent) {
    e?.preventDefault?.();
    if (!department || !treatmentName.trim() || !doctorId || !startDate) {
      setErr('Please fill in department, treatment name, doctor, and start date.');
      return;
    }
    if (blocking && !overrideReason.trim()) {
      setErr('An override reason is required to proceed with a flagged treatment.');
      return;
    }
    const dep = careTeam.find((d) => d.id === Number(doctorId));
    setSubmitting(true);
    setErr(null);
    try {
      const r = await api.post<{ treatment: Treatment; conflictReport: ConflictReport }>(`/patients/${patientId}/treatments`, {
        department_id: dep?.department_id,
        treatment_name: treatmentName.trim(),
        assigned_doctor_id: Number(doctorId),
        start_date: startDate,
        status,
        notes: buildNotesForApi(),
        override_reason: blocking ? overrideReason.trim() : null,
      });
      onTreatmentAdded?.(r.treatment);
      onClose();
    } catch (e2) {
      if (e2 instanceof ApiError && e2.status === 409 && e2.data?.conflictReport) {
        setConflictReport(e2.data.conflictReport as ConflictReport);
        setErr('This treatment may conflict with existing care. Review below and provide an override reason if you still want to proceed.');
      } else {
        setErr(errorMessage(e2));
      }
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/40 backdrop-blur-sm p-4"
      onClick={(e) => { if (e.target === e.currentTarget) onClose(); }}
    >
      <div className="w-full max-w-lg bg-white rounded-[24px] shadow-2xl border border-slate-100 overflow-hidden max-h-[90vh] flex flex-col">
        <div className="px-6 py-4 border-b border-slate-100 flex items-center justify-between shrink-0">
          <div>
            <h2 className="text-xl font-bold text-slate-900">Add Treatment</h2>
            <p className="text-xs text-slate-500 mt-0.5">
              Checks against allergies, active medications, diagnoses, and other departments' treatments before saving.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="w-8 h-8 rounded-full hover:bg-slate-100 text-slate-500 flex items-center justify-center"
          >
            <span className="material-symbols-outlined text-[20px]">close</span>
          </button>
        </div>

        <form onSubmit={submit} className="flex-1 overflow-y-auto custom-scrollbar p-6 space-y-4">
          <div className="grid grid-cols-2 gap-4">
            <div>
              <label className="block text-xs font-bold text-slate-600 uppercase tracking-wide mb-1">
                Department
              </label>
              <select
                value={department}
                onChange={(e) => handleDepartmentChange(e.target.value)}
                className="w-full px-3 py-2 bg-slate-50 border border-slate-200 rounded-lg text-sm focus:outline-none focus:border-[#2304CF] focus:ring-1 focus:ring-[#2304CF]"
              >
                {departments.map((d) => (
                  <option key={d} value={d}>{d}</option>
                ))}
              </select>
            </div>
            <div>
              <label className="block text-xs font-bold text-slate-600 uppercase tracking-wide mb-1">
                Assigned doctor
              </label>
              <select
                value={doctorId}
                onChange={(e) => setDoctorId(e.target.value)}
                className="w-full px-3 py-2 bg-slate-50 border border-slate-200 rounded-lg text-sm focus:outline-none focus:border-[#2304CF] focus:ring-1 focus:ring-[#2304CF]"
              >
                {doctorsInDept.map((d) => (
                  <option key={d.id} value={d.id}>{d.full_name}</option>
                ))}
              </select>
            </div>
          </div>

          <div>
            <label className="block text-xs font-bold text-slate-600 uppercase tracking-wide mb-1">
              Treatment name / type
            </label>
            <input
              type="text"
              value={treatmentName}
              onChange={(e) => {
                setTreatmentName(e.target.value);
                setConflictReport(null);
                setOverrideReason('');
              }}
              onBlur={runConflictCheck}
              placeholder="e.g. Beta Blocker Therapy"
              className="w-full px-3 py-2 bg-slate-50 border border-slate-200 rounded-lg text-sm focus:outline-none focus:border-[#2304CF] focus:ring-1 focus:ring-[#2304CF]"
              required
            />
          </div>

          <div className="grid grid-cols-2 gap-4">
            <div>
              <label className="block text-xs font-bold text-slate-600 uppercase tracking-wide mb-1">
                Start date
              </label>
              <input
                type="date"
                value={startDate}
                onChange={(e) => setStartDate(e.target.value)}
                className="w-full px-3 py-2 bg-slate-50 border border-slate-200 rounded-lg text-sm focus:outline-none focus:border-[#2304CF] focus:ring-1 focus:ring-[#2304CF]"
                required
              />
            </div>
            <div>
              <label className="block text-xs font-bold text-slate-600 uppercase tracking-wide mb-1">
                Status
              </label>
              <select
                value={status}
                onChange={(e) => setStatus(e.target.value)}
                className="w-full px-3 py-2 bg-slate-50 border border-slate-200 rounded-lg text-sm focus:outline-none focus:border-[#2304CF] focus:ring-1 focus:ring-[#2304CF]"
              >
                <option value="ongoing">Ongoing</option>
                <option value="completed">Completed</option>
                <option value="paused">Paused</option>
              </select>
            </div>
          </div>

          <div>
            <label className="block text-xs font-bold text-slate-600 uppercase tracking-wide mb-1">
              Notes / description
            </label>
            <textarea
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              rows={3}
              placeholder="Short notes about this treatment…"
              className="w-full px-3 py-2 bg-slate-50 border border-slate-200 rounded-lg text-sm focus:outline-none focus:border-[#2304CF] focus:ring-1 focus:ring-[#2304CF]"
            />
          </div>

          <button
            type="button"
            onClick={runConflictCheck}
            disabled={checking || !treatmentName.trim()}
            className="text-xs font-semibold text-[#2304CF] hover:underline disabled:opacity-50"
          >
            {checking ? 'Checking…' : 'Re-run conflict check'}
          </button>

          {conflictReport?.degraded_mode && (
            <div className="rounded-lg border border-amber-200 bg-amber-50/60 p-3 text-xs text-amber-800">
              AI review unavailable — deterministic checks only.
            </div>
          )}

          {conflictReport && <ConflictCheckResult report={conflictReport} />}

          {missingQuestions.length > 0 && (
            <div className="rounded-lg border border-sky-200 bg-sky-50/60 p-4 space-y-3">
              <p className="text-xs font-bold text-sky-800 uppercase tracking-wide">
                The review needs more information
              </p>
              {missingQuestions.map((m, i) => (
                <div key={i}>
                  <p className="text-xs text-slate-700 mb-1">{m.question_for_doctor || `Details needed: ${m.item}`}</p>
                  <input
                    type="text"
                    value={doctorAnswers[String(m.question_for_doctor)] || ''}
                    onChange={(e) =>
                      setDoctorAnswers((prev) => ({ ...prev, [String(m.question_for_doctor)]: e.target.value }))
                    }
                    placeholder="Your answer…"
                    className="w-full px-3 py-2 bg-white border border-slate-200 rounded-lg text-sm focus:outline-none focus:border-sky-500 focus:ring-1 focus:ring-sky-500"
                  />
                </div>
              ))}
              <button
                type="button"
                onClick={runConflictCheck}
                disabled={checking}
                className="text-xs font-semibold text-[#2304CF] hover:underline disabled:opacity-50"
              >
                {checking ? 'Checking…' : 'Re-run with these answers'}
              </button>
            </div>
          )}

          {blocking && (
            <div className="rounded-lg border-2 border-[#BA1A1A]/40 bg-[#FFDAD6]/30 p-4">
              <label className="block text-xs font-bold text-[#BA1A1A] uppercase tracking-wide mb-1">
                Override reason (required)
              </label>
              <p className="text-xs text-slate-600 mb-2">
                To proceed despite the high-risk flag, document your reasoning. This
                treatment will be tagged "High Risk / Conflict Override" and the
                conflicting doctor(s) will be notified.
              </p>
              <textarea
                value={overrideReason}
                onChange={(e) => setOverrideReason(e.target.value)}
                rows={2}
                placeholder="e.g. Discussed with cardiology; short course only; renal function to be monitored."
                className="w-full px-3 py-2 bg-white border border-slate-200 rounded-lg text-sm focus:outline-none focus:border-[#BA1A1A] focus:ring-1 focus:ring-[#BA1A1A]"
              />
            </div>
          )}

          {err && (
            <div className="text-sm text-[#BA1A1A] bg-[#FFDAD6] border border-[#BA1A1A]/20 rounded-lg px-3 py-2">
              {err}
            </div>
          )}
        </form>

        <div className="px-6 py-4 border-t border-slate-100 flex items-center justify-end gap-3 shrink-0 bg-slate-50/50">
          <button
            type="button"
            onClick={onClose}
            className="px-4 py-2 rounded-lg text-sm font-semibold text-slate-600 hover:bg-slate-100 transition-colors"
          >
            Cancel
          </button>
          <button
            type="button"
            onClick={submit}
            disabled={submitting}
            className={`px-5 py-2 rounded-lg text-sm font-semibold text-white shadow-md transition-colors disabled:opacity-60 ${
              blocking
                ? 'bg-[#BA1A1A] hover:bg-[#8f1414]'
                : 'bg-[#2304CF] hover:bg-[#1c03a6]'
            }`}
          >
            {submitting
              ? 'Adding…'
              : blocking
                ? 'Proceed anyway & add treatment'
                : 'Add treatment'}
          </button>
        </div>
      </div>
    </div>
  );
}

interface EditTreatmentFormProps {
  treatment: Treatment;
  onClose: () => void;
  onSave: (patch: TreatmentPatch) => Promise<void> | void;
}

function EditTreatmentForm({ treatment, onClose, onSave }: EditTreatmentFormProps) {
  const [treatmentName, setTreatmentName] = useState(treatment.treatment_name);
  const [startDate, setStartDate] = useState((treatment.start_date || '').slice(0, 10));
  const [status, setStatus] = useState(treatment.status);
  const [notes, setNotes] = useState(treatment.notes || '');
  const [submitting, setSubmitting] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  async function submit(e?: SyntheticEvent) {
    e?.preventDefault?.();
    if (!treatmentName.trim() || !startDate) {
      setErr('Treatment name and start date are required.');
      return;
    }
    setSubmitting(true);
    setErr(null);
    try {
      await onSave({
        treatment_name: treatmentName.trim(),
        start_date: startDate,
        status,
        notes: notes.trim() || null,
      });
    } catch (e2) {
      setErr(errorMessage(e2));
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/40 backdrop-blur-sm p-4"
      onClick={(e) => { if (e.target === e.currentTarget) onClose(); }}
    >
      <div className="w-full max-w-lg bg-white rounded-[24px] shadow-2xl border border-slate-100 overflow-hidden max-h-[90vh] flex flex-col">
        <div className="px-6 py-4 border-b border-slate-100 flex items-center justify-between shrink-0">
          <div>
            <h2 className="text-xl font-bold text-slate-900">Edit Treatment</h2>
            <p className="text-xs text-slate-500 mt-0.5">
              {treatment.department_name} · {treatment.assigned_doctor_name}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="w-8 h-8 rounded-full hover:bg-slate-100 text-slate-500 flex items-center justify-center"
          >
            <span className="material-symbols-outlined text-[20px]">close</span>
          </button>
        </div>

        <form onSubmit={submit} className="flex-1 overflow-y-auto custom-scrollbar p-6 space-y-4">
          <div>
            <label className="block text-xs font-bold text-slate-600 uppercase tracking-wide mb-1">
              Treatment name / type
            </label>
            <input
              type="text"
              value={treatmentName}
              onChange={(e) => setTreatmentName(e.target.value)}
              className="w-full px-3 py-2 bg-slate-50 border border-slate-200 rounded-lg text-sm focus:outline-none focus:border-[#2304CF] focus:ring-1 focus:ring-[#2304CF]"
              required
            />
          </div>

          <div className="grid grid-cols-2 gap-4">
            <div>
              <label className="block text-xs font-bold text-slate-600 uppercase tracking-wide mb-1">
                Start date
              </label>
              <input
                type="date"
                value={startDate}
                onChange={(e) => setStartDate(e.target.value)}
                className="w-full px-3 py-2 bg-slate-50 border border-slate-200 rounded-lg text-sm focus:outline-none focus:border-[#2304CF] focus:ring-1 focus:ring-[#2304CF]"
                required
              />
            </div>
            <div>
              <label className="block text-xs font-bold text-slate-600 uppercase tracking-wide mb-1">
                Status
              </label>
              <select
                value={status}
                onChange={(e) => setStatus(e.target.value)}
                className="w-full px-3 py-2 bg-slate-50 border border-slate-200 rounded-lg text-sm focus:outline-none focus:border-[#2304CF] focus:ring-1 focus:ring-[#2304CF]"
              >
                <option value="ongoing">Ongoing</option>
                <option value="completed">Completed</option>
                <option value="paused">Paused</option>
              </select>
            </div>
          </div>

          <div>
            <label className="block text-xs font-bold text-slate-600 uppercase tracking-wide mb-1">
              Notes / description
            </label>
            <textarea
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              rows={3}
              className="w-full px-3 py-2 bg-slate-50 border border-slate-200 rounded-lg text-sm focus:outline-none focus:border-[#2304CF] focus:ring-1 focus:ring-[#2304CF]"
            />
          </div>

          {err && (
            <div className="text-sm text-[#BA1A1A] bg-[#FFDAD6] border border-[#BA1A1A]/20 rounded-lg px-3 py-2">
              {err}
            </div>
          )}
        </form>

        <div className="px-6 py-4 border-t border-slate-100 flex items-center justify-end gap-3 shrink-0 bg-slate-50/50">
          <button
            type="button"
            onClick={onClose}
            className="px-4 py-2 rounded-lg text-sm font-semibold text-slate-600 hover:bg-slate-100 transition-colors"
          >
            Cancel
          </button>
          <button
            type="button"
            onClick={submit}
            disabled={submitting}
            className="px-5 py-2 rounded-lg text-sm font-semibold text-white shadow-md transition-colors disabled:opacity-60 bg-[#2304CF] hover:bg-[#1c03a6]"
          >
            {submitting ? 'Saving…' : 'Save changes'}
          </button>
        </div>
      </div>
    </div>
  );
}

// Merged conflict-report alert — same shell/styling as the deterministic
// alert this replaces (header bar + severity chip + white body), extended to
// render one card per conflict (already sorted critical -> low by the
// backend) instead of a single top-level severity.
function ConflictCheckResult({ report }: { report: ConflictReport }) {
  const conflicts = report.conflicts || [];
  if (conflicts.length === 0) {
    return (
      <div className="rounded-lg border border-emerald-200 bg-emerald-50/60 p-3 flex items-center gap-2">
        <span className="material-symbols-outlined text-emerald-600 text-[20px]">check_circle</span>
        <p className="text-sm text-emerald-800 font-medium">
          No conflicts found across active medications, allergies, diagnoses, labs, or other departments' treatments.
        </p>
      </div>
    );
  }

  const topSeverity = conflicts[0]?.severity || 'low';
  const style = SEV_STYLES[topSeverity] || SEV_STYLES.low;

  return (
    <div className={`rounded-lg border-2 ${style.border} overflow-hidden`}>
      <div className={`px-4 py-2 flex items-center justify-between ${style.header}`}>
        <div className="flex items-center gap-2">
          <span className="material-symbols-outlined text-[20px]">warning</span>
          <span className="font-bold text-sm">High risk warning</span>
        </div>
        <span className={`px-2 py-0.5 rounded-full text-[11px] font-bold uppercase ${style.chip}`}>
          {topSeverity}
        </span>
      </div>
      <div className="p-4 space-y-3 bg-white divide-y divide-slate-100">
        {conflicts.map((c, i) => {
          const cStyle = SEV_STYLES[c.severity] || SEV_STYLES.low;
          const labels = c.triggering_items_labels?.length ? c.triggering_items_labels : c.triggering_items;
          return (
            <div key={i} className={i > 0 ? 'pt-3' : ''}>
              <div className="flex items-center gap-2 mb-1">
                <span className={`px-2 py-0.5 rounded-full text-[10px] font-bold uppercase ${cStyle.chip}`}>
                  {c.severity}
                </span>
                <span className="text-[10px] font-semibold text-slate-500 uppercase tracking-wide">
                  {(c.category || '').replace('-', ' ')}
                </span>
              </div>
              <p className="text-sm text-slate-800">{c.summary}</p>
              {labels?.length > 0 && (
                <p className="text-xs text-slate-500 mt-1">Based on: {labels.join(', ')}</p>
              )}
              <p className="text-xs text-slate-600 mt-1">
                <span className="font-semibold">Recommendation:</span> {c.recommendation}
              </p>
            </div>
          );
        })}
      </div>
    </div>
  );
}
