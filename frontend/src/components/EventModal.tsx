import { useState, type SyntheticEvent } from 'react';
import type { CalendarEvent, CalendarEventInput } from '../types';
import { createEvent, updateEvent, deleteEvent } from '../lib/events';
import { errorMessage } from '../lib/api';

const COLORS = [
  { name: 'Indigo', value: '#2304CF' },
  { name: 'Rose', value: '#BA1A1A' },
  { name: 'Blue', value: '#2563EB' },
  { name: 'Emerald', value: '#059669' },
  { name: 'Amber', value: '#D97706' },
];

function pad(n: number): string {
  return String(n).padStart(2, '0');
}
function toLocalDateStr(d: Date): string {
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}
function toLocalTimeStr(d: Date): string {
  return `${pad(d.getHours())}:${pad(d.getMinutes())}`;
}
function combineLocal(dateStr: string, timeStr: string): Date {
  return new Date(`${dateStr}T${timeStr || '00:00'}:00`);
}

// `initial` is either an existing event (edit mode) or a plain Date to
// prefill a new event's start (create mode, e.g. from clicking a day cell).
interface EventModalProps {
  initial: CalendarEvent | Date | null;
  onClose: () => void;
  onSaved: (event: CalendarEvent) => void;
  onDeleted: (id: string) => void;
}

export default function EventModal({ initial, onClose, onSaved, onDeleted }: EventModalProps) {
  const existing: CalendarEvent | null = initial && !(initial instanceof Date) && initial.id ? initial : null;
  const isEdit = Boolean(existing);
  const startSeed = existing ? new Date(existing.start_ts) : initial instanceof Date ? initial : new Date();
  const endSeed = existing ? new Date(existing.end_ts) : new Date(startSeed.getTime() + 60 * 60 * 1000);

  const [title, setTitle] = useState(existing?.title || '');
  const [description, setDescription] = useState(existing?.description || '');
  const [allDay, setAllDay] = useState(existing?.all_day || false);
  const [startDate, setStartDate] = useState(toLocalDateStr(startSeed));
  const [startTime, setStartTime] = useState(toLocalTimeStr(startSeed));
  const [endDate, setEndDate] = useState(toLocalDateStr(endSeed));
  const [endTime, setEndTime] = useState(toLocalTimeStr(endSeed));
  const [color, setColor] = useState(existing?.color || COLORS[0].value);
  const [submitting, setSubmitting] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  async function submit(e?: SyntheticEvent) {
    e?.preventDefault?.();
    if (!title.trim()) {
      setErr('Title is required.');
      return;
    }
    const start_ts = combineLocal(startDate, allDay ? '00:00' : startTime);
    const end_ts = combineLocal(endDate, allDay ? '23:59' : endTime);
    if (end_ts < start_ts) {
      setErr('End must be after start.');
      return;
    }

    setSubmitting(true);
    setErr(null);
    try {
      const payload: CalendarEventInput = {
        title: title.trim(),
        description: description.trim() || null,
        all_day: allDay,
        start_ts: start_ts.toISOString(),
        end_ts: end_ts.toISOString(),
        color,
      };
      const r = existing ? await updateEvent(existing.id, payload) : await createEvent(payload);
      onSaved(r.event);
      onClose();
    } catch (e2) {
      setErr(errorMessage(e2));
    } finally {
      setSubmitting(false);
    }
  }

  async function remove() {
    if (!existing || !window.confirm('Delete this event?')) return;
    setSubmitting(true);
    try {
      await deleteEvent(existing.id);
      onDeleted(existing.id);
      onClose();
    } catch (e2) {
      setErr(errorMessage(e2));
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
          <h2 className="text-xl font-bold text-slate-900">{isEdit ? 'Edit Event' : 'New Event'}</h2>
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
            <label className="block text-xs font-bold text-slate-600 uppercase tracking-wide mb-1">Title</label>
            <input
              type="text"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder="e.g. Ward rounds"
              className="w-full px-3 py-2 bg-slate-50 border border-slate-200 rounded-lg text-sm focus:outline-none focus:border-[#2304CF] focus:ring-1 focus:ring-[#2304CF]"
              autoFocus
              required
            />
          </div>

          <div>
            <label className="block text-xs font-bold text-slate-600 uppercase tracking-wide mb-1">Description (optional)</label>
            <textarea
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              rows={2}
              className="w-full px-3 py-2 bg-slate-50 border border-slate-200 rounded-lg text-sm focus:outline-none focus:border-[#2304CF] focus:ring-1 focus:ring-[#2304CF]"
            />
          </div>

          <label className="flex items-center gap-2 text-sm text-slate-700 cursor-pointer">
            <input
              type="checkbox"
              checked={allDay}
              onChange={(e) => setAllDay(e.target.checked)}
              className="w-4 h-4 rounded border-slate-300 text-[#2304CF] focus:ring-[#2304CF]"
            />
            All day
          </label>

          <div className="grid grid-cols-2 gap-4">
            <div>
              <label className="block text-xs font-bold text-slate-600 uppercase tracking-wide mb-1">Start</label>
              <div className="flex gap-2">
                <input
                  type="date"
                  value={startDate}
                  onChange={(e) => setStartDate(e.target.value)}
                  className="w-full px-2 py-2 bg-slate-50 border border-slate-200 rounded-lg text-sm focus:outline-none focus:border-[#2304CF] focus:ring-1 focus:ring-[#2304CF]"
                  required
                />
                {!allDay && (
                  <input
                    type="time"
                    value={startTime}
                    onChange={(e) => setStartTime(e.target.value)}
                    className="w-28 px-2 py-2 bg-slate-50 border border-slate-200 rounded-lg text-sm focus:outline-none focus:border-[#2304CF] focus:ring-1 focus:ring-[#2304CF]"
                    required
                  />
                )}
              </div>
            </div>
            <div>
              <label className="block text-xs font-bold text-slate-600 uppercase tracking-wide mb-1">End</label>
              <div className="flex gap-2">
                <input
                  type="date"
                  value={endDate}
                  onChange={(e) => setEndDate(e.target.value)}
                  className="w-full px-2 py-2 bg-slate-50 border border-slate-200 rounded-lg text-sm focus:outline-none focus:border-[#2304CF] focus:ring-1 focus:ring-[#2304CF]"
                  required
                />
                {!allDay && (
                  <input
                    type="time"
                    value={endTime}
                    onChange={(e) => setEndTime(e.target.value)}
                    className="w-28 px-2 py-2 bg-slate-50 border border-slate-200 rounded-lg text-sm focus:outline-none focus:border-[#2304CF] focus:ring-1 focus:ring-[#2304CF]"
                    required
                  />
                )}
              </div>
            </div>
          </div>

          <div>
            <label className="block text-xs font-bold text-slate-600 uppercase tracking-wide mb-2">Color</label>
            <div className="flex gap-2">
              {COLORS.map((c) => (
                <button
                  key={c.value}
                  type="button"
                  title={c.name}
                  onClick={() => setColor(c.value)}
                  className={`w-7 h-7 rounded-full border-2 transition-transform ${
                    color === c.value ? 'border-slate-900 scale-110' : 'border-transparent'
                  }`}
                  style={{ backgroundColor: c.value }}
                />
              ))}
            </div>
          </div>

          {err && (
            <div className="text-sm text-[#BA1A1A] bg-[#FFDAD6] border border-[#BA1A1A]/20 rounded-lg px-3 py-2">
              {err}
            </div>
          )}
        </form>

        <div className="px-6 py-4 border-t border-slate-100 flex items-center justify-between shrink-0 bg-slate-50/50">
          {isEdit ? (
            <button
              type="button"
              onClick={remove}
              disabled={submitting}
              className="px-4 py-2 rounded-lg text-sm font-semibold text-[#BA1A1A] hover:bg-[#FFDAD6] transition-colors disabled:opacity-60"
            >
              Delete
            </button>
          ) : <span />}
          <div className="flex items-center gap-3">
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
              {submitting ? 'Saving…' : isEdit ? 'Save changes' : 'Create event'}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
