import { useEffect, useMemo, useState } from 'react';
import Layout from '../components/Layout';
import EventModal from '../components/EventModal';
import { useToast } from '../components/Toast';
import { listEvents } from '../lib/events';
import { errorMessage } from '../lib/api';
import type { CalendarEvent } from '../types';

type CalendarView = 'week' | 'month';

interface GridProps {
  days: Date[];
  today: Date;
  events: CalendarEvent[];
  onDayClick: (day: Date) => void;
  onEventClick: (event: CalendarEvent) => void;
}

const WEEKDAY_LABELS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];

function pad(n: number): string {
  return String(n).padStart(2, '0');
}
function dateKey(d: Date): string {
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}
function isSameDay(a: Date, b: Date): boolean {
  return dateKey(a) === dateKey(b);
}
function addDays(d: Date, n: number): Date {
  const r = new Date(d);
  r.setDate(r.getDate() + n);
  return r;
}
function startOfWeek(d: Date): Date {
  const day = (d.getDay() + 6) % 7; // Monday = 0
  const s = new Date(d);
  s.setDate(d.getDate() - day);
  s.setHours(0, 0, 0, 0);
  return s;
}
function startOfMonth(d: Date): Date {
  return new Date(d.getFullYear(), d.getMonth(), 1);
}
function eventOccursOnDay(event: CalendarEvent, day: Date): boolean {
  const dayStr = dateKey(day);
  const startStr = dateKey(new Date(event.start_ts));
  const endStr = dateKey(new Date(event.end_ts));
  return dayStr >= startStr && dayStr <= endStr;
}
function fmtTime(iso: string): string {
  return new Date(iso).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
}

export default function CalendarPage() {
  const { showToast } = useToast();
  const [view, setView] = useState<CalendarView>('month');
  const [viewDate, setViewDate] = useState(() => new Date());
  const [events, setEvents] = useState<CalendarEvent[]>([]);
  const [loading, setLoading] = useState(false);
  const [modal, setModal] = useState<{ initial: CalendarEvent | Date } | null>(null);

  const gridStart = useMemo(
    () => (view === 'month' ? startOfWeek(startOfMonth(viewDate)) : startOfWeek(viewDate)),
    [view, viewDate]
  );
  const gridDays = view === 'month' ? 42 : 7;
  const rangeEnd = useMemo(() => addDays(gridStart, gridDays), [gridStart, gridDays]);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    listEvents(gridStart, rangeEnd)
      .then((r) => { if (!cancelled) setEvents(r.events); })
      .catch((e) => { if (!cancelled) showToast(`Couldn't load events: ${errorMessage(e)}`, 'error'); })
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [gridStart.getTime(), rangeEnd.getTime()]);

  const days = useMemo(
    () => Array.from({ length: gridDays }, (_, i) => addDays(gridStart, i)),
    [gridStart, gridDays]
  );

  const monthLabel = viewDate.toLocaleDateString(undefined, { month: 'long', year: 'numeric' });
  const today = new Date();

  function navigate(delta: number) {
    setViewDate((d) => (view === 'month' ? new Date(d.getFullYear(), d.getMonth() + delta, 1) : addDays(d, 7 * delta)));
  }

  function upsertEvent(saved: CalendarEvent) {
    setEvents((es) => {
      const exists = es.some((e) => e.id === saved.id);
      return exists ? es.map((e) => (e.id === saved.id ? saved : e)) : [...es, saved];
    });
    showToast('Event saved.', 'success');
  }

  function removeEvent(id: string) {
    setEvents((es) => es.filter((e) => e.id !== id));
    showToast('Event deleted.', 'success');
  }

  const upcoming = useMemo(() => {
    const now = new Date();
    return events
      .filter((e) => new Date(e.end_ts) >= now)
      .sort((a, b) => new Date(a.start_ts).getTime() - new Date(b.start_ts).getTime())
      .slice(0, 6);
  }, [events]);

  return (
    <Layout>
      <div className="flex-1 overflow-hidden px-6 md:px-8 pb-8 flex gap-6">
        {/* Calendar view */}
        <div className="flex-1 flex flex-col rounded-[24px] bg-white shadow-[0_4px_30px_rgba(0,0,0,0.05)] border border-slate-100 overflow-hidden">
          <div className="flex justify-between items-center p-4 border-b border-slate-100">
            <div className="flex items-center gap-3">
              <button
                type="button"
                onClick={() => navigate(-1)}
                className="p-2 rounded-full hover:bg-slate-100 text-slate-500 transition-colors"
              >
                <span className="material-symbols-outlined">chevron_left</span>
              </button>
              <h2 className="text-lg font-bold text-[#0F172A]">{monthLabel}</h2>
              <button
                type="button"
                onClick={() => navigate(1)}
                className="p-2 rounded-full hover:bg-slate-100 text-slate-500 transition-colors"
              >
                <span className="material-symbols-outlined">chevron_right</span>
              </button>
              <button
                type="button"
                onClick={() => setViewDate(new Date())}
                className="text-xs font-semibold text-[#2304CF] hover:bg-[#E0E0FF]/60 rounded-lg px-3 py-1.5 transition-colors"
              >
                Today
              </button>
            </div>
            <div className="flex gap-3">
              <div className="bg-slate-100 rounded-lg flex p-1 border border-slate-200">
                {(['week', 'month'] as const).map((v) => (
                  <button
                    key={v}
                    type="button"
                    onClick={() => setView(v)}
                    className={
                      view === v
                        ? 'px-4 py-1.5 rounded-md text-sm font-semibold bg-white text-[#0F172A] shadow-sm capitalize'
                        : 'px-4 py-1.5 rounded-md text-sm font-semibold text-slate-500 hover:text-slate-900 transition-colors capitalize'
                    }
                  >
                    {v}
                  </button>
                ))}
              </div>
              <button
                type="button"
                onClick={() => setModal({ initial: new Date() })}
                className="bg-[#2304CF] text-white hover:bg-[#1c00a6] text-sm font-semibold px-4 py-2 rounded-lg flex items-center gap-2 shadow-sm transition-colors"
              >
                <span className="material-symbols-outlined text-[18px]">add</span>
                Add Event
              </button>
            </div>
          </div>

          {view === 'month' ? (
            <MonthGrid
              days={days}
              viewDate={viewDate}
              today={today}
              events={events}
              onDayClick={(d) => setModal({ initial: d })}
              onEventClick={(e) => setModal({ initial: e })}
            />
          ) : (
            <WeekGrid
              days={days}
              today={today}
              events={events}
              onDayClick={(d) => setModal({ initial: d })}
              onEventClick={(e) => setModal({ initial: e })}
            />
          )}
        </div>

        {/* Upcoming panel */}
        <aside className="w-80 shrink-0 hidden lg:flex flex-col rounded-[24px] bg-white shadow-[0_4px_30px_rgba(0,0,0,0.05)] border border-slate-100 p-5">
          <div className="flex items-center gap-3 mb-5">
            <span className="material-symbols-outlined text-[#2304CF]">schedule</span>
            <h3 className="text-base font-bold text-[#0F172A]">Upcoming</h3>
          </div>
          <div className="flex flex-col gap-3 overflow-y-auto custom-scrollbar pr-1">
            {loading && <p className="text-sm text-slate-400">Loading…</p>}
            {!loading && upcoming.length === 0 && (
              <p className="text-sm text-slate-400">No upcoming events in view.</p>
            )}
            {upcoming.map((e) => (
              <button
                key={e.id}
                type="button"
                onClick={() => setModal({ initial: e })}
                className="text-left bg-slate-50 rounded-lg p-3 border border-slate-100 hover:border-slate-300 transition-colors group relative overflow-hidden"
              >
                <div className="absolute top-0 left-0 bottom-0 w-1" style={{ backgroundColor: e.color }}></div>
                <div className="flex justify-between items-start pl-2">
                  <div className="flex flex-col">
                    <span className="text-xs font-bold" style={{ color: e.color }}>
                      {e.all_day ? 'All day' : `${fmtTime(e.start_ts)} - ${fmtTime(e.end_ts)}`}
                    </span>
                    <span className="text-sm text-[#0F172A] mt-1">{e.title}</span>
                    {e.description && <span className="text-xs text-slate-500 line-clamp-1">{e.description}</span>}
                  </div>
                  <span className="material-symbols-outlined text-slate-400 group-hover:text-slate-700 transition-colors">
                    chevron_right
                  </span>
                </div>
              </button>
            ))}
          </div>
        </aside>
      </div>

      {modal && (
        <EventModal
          initial={modal.initial}
          onClose={() => setModal(null)}
          onSaved={upsertEvent}
          onDeleted={removeEvent}
        />
      )}
    </Layout>
  );
}

function MonthGrid({ days, viewDate, today, events, onDayClick, onEventClick }: GridProps & { viewDate: Date }) {
  return (
    <div className="flex-1 flex flex-col overflow-auto custom-scrollbar">
      <div className="grid grid-cols-7 border-b border-slate-100 sticky top-0 bg-white/95 backdrop-blur z-10">
        {WEEKDAY_LABELS.map((l) => (
          <div key={l} className="text-center text-xs font-semibold uppercase tracking-wide text-slate-400 py-2">
            {l}
          </div>
        ))}
      </div>
      <div className="grid grid-cols-7 flex-1 auto-rows-fr">
        {days.map((d) => {
          const inMonth = d.getMonth() === viewDate.getMonth();
          const isToday = isSameDay(d, today);
          const dayEvents = events.filter((e) => eventOccursOnDay(e, d));
          const shown = dayEvents.slice(0, 3);
          const overflow = dayEvents.length - shown.length;
          return (
            <div
              key={dateKey(d)}
              onClick={() => onDayClick(d)}
              className={`min-h-[6.5rem] border-b border-r border-slate-50 p-1.5 flex flex-col gap-1 cursor-pointer transition-colors hover:bg-slate-50/70 ${
                inMonth ? '' : 'bg-slate-50/40'
              }`}
            >
              <span
                className={`text-xs font-semibold w-6 h-6 flex items-center justify-center rounded-full ${
                  isToday ? 'bg-[#2304CF] text-white' : inMonth ? 'text-[#0F172A]' : 'text-slate-300'
                }`}
              >
                {d.getDate()}
              </span>
              <div className="flex flex-col gap-0.5">
                {shown.map((e) => (
                  <button
                    key={e.id}
                    type="button"
                    onClick={(ev) => { ev.stopPropagation(); onEventClick(e); }}
                    style={{ backgroundColor: `${e.color}1a`, color: e.color, borderLeft: `3px solid ${e.color}` }}
                    className="text-left text-[11px] font-medium truncate rounded px-1.5 py-0.5 hover:opacity-80 transition-opacity"
                  >
                    {e.all_day ? '' : `${fmtTime(e.start_ts)} `}{e.title}
                  </button>
                ))}
                {overflow > 0 && <span className="text-[10px] text-slate-400 px-1.5">+{overflow} more</span>}
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}

function WeekGrid({ days, today, events, onDayClick, onEventClick }: GridProps) {
  return (
    <div className="flex-1 overflow-auto custom-scrollbar">
      <div className="grid grid-cols-7 min-w-[50rem] h-full">
        {days.map((d) => {
          const isToday = isSameDay(d, today);
          const dayEvents = events
            .filter((e) => eventOccursOnDay(e, d))
            .sort((a, b) => new Date(a.start_ts).getTime() - new Date(b.start_ts).getTime());
          return (
            <div key={dateKey(d)} className="border-r border-slate-100 last:border-r-0 flex flex-col">
              <div className="sticky top-0 bg-white/95 backdrop-blur z-10 border-b border-slate-100 py-2 flex flex-col items-center">
                <span className={`text-xs font-semibold uppercase tracking-wide ${isToday ? 'text-[#2304CF]' : 'text-slate-400'}`}>
                  {WEEKDAY_LABELS[(d.getDay() + 6) % 7]}
                </span>
                <span
                  className={`text-sm font-bold mt-0.5 w-7 h-7 flex items-center justify-center rounded-full ${
                    isToday ? 'bg-[#2304CF] text-white' : 'text-[#0F172A]'
                  }`}
                >
                  {d.getDate()}
                </span>
              </div>
              <div
                onClick={() => onDayClick(d)}
                className="flex-1 p-2 flex flex-col gap-1.5 cursor-pointer hover:bg-slate-50/70 transition-colors min-h-[20rem]"
              >
                {dayEvents.length === 0 && <span className="text-[11px] text-slate-300 text-center mt-4">No events</span>}
                {dayEvents.map((e) => (
                  <button
                    key={e.id}
                    type="button"
                    onClick={(ev) => { ev.stopPropagation(); onEventClick(e); }}
                    style={{ backgroundColor: `${e.color}1a`, borderLeft: `3px solid ${e.color}` }}
                    className="text-left rounded-lg px-2 py-1.5 hover:opacity-80 transition-opacity"
                  >
                    <p className="text-[11px] font-bold" style={{ color: e.color }}>
                      {e.all_day ? 'All day' : `${fmtTime(e.start_ts)} - ${fmtTime(e.end_ts)}`}
                    </p>
                    <p className="text-xs text-slate-800 truncate">{e.title}</p>
                  </button>
                ))}
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}
