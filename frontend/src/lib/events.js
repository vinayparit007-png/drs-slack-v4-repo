// Calendar events — plain backend CRUD, no AI involvement.
import { api } from './api.js';

export function listEvents(from, to) {
  const params = new URLSearchParams({ from: from.toISOString(), to: to.toISOString() });
  return api.get(`/events?${params.toString()}`);
}

export function createEvent(event) {
  return api.post('/events', event);
}

export function updateEvent(id, patch) {
  return api.patch(`/events/${id}`, patch);
}

export function deleteEvent(id) {
  return api.delete(`/events/${id}`);
}
