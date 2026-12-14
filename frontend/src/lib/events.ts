// Calendar events — plain backend CRUD, no AI involvement.
import { api } from './api';
import type { CalendarEvent, CalendarEventInput } from '../types';

export function listEvents(from: Date, to: Date) {
  const params = new URLSearchParams({ from: from.toISOString(), to: to.toISOString() });
  return api.get<{ events: CalendarEvent[] }>(`/events?${params.toString()}`);
}

export function createEvent(event: CalendarEventInput) {
  return api.post<{ event: CalendarEvent }>('/events', event);
}

export function updateEvent(id: string, patch: CalendarEventInput) {
  return api.patch<{ event: CalendarEvent }>(`/events/${id}`, patch);
}

export function deleteEvent(id: string) {
  return api.delete<{ id: string }>(`/events/${id}`);
}
