// Real doctor-to-doctor messaging — DM threads + department channels,
// backed by the backend under /api/messages. Same trust boundary as
// everything else under /api (see conversations.js for the AI copilot
// equivalent of this wrapper).
import { api } from './api.js';

export function listDoctorDirectory() {
  return api.get('/messages/directory');
}

export function listDmThreads() {
  return api.get('/messages/dm');
}

export function getDmMessages(doctorId) {
  return api.get(`/messages/dm/${doctorId}`);
}

export function sendDm(doctorId, content) {
  return api.post(`/messages/dm/${doctorId}`, { content });
}

export function editDm(messageId, content) {
  return api.patch(`/messages/dm/message/${messageId}`, { content });
}

export function deleteDm(messageId) {
  return api.delete(`/messages/dm/message/${messageId}`);
}

export function listChannels() {
  return api.get('/messages/channels');
}

export function getChannelMessages(departmentId) {
  return api.get(`/messages/channels/${departmentId}`);
}

export function sendChannelMessage(departmentId, content) {
  return api.post(`/messages/channels/${departmentId}`, { content });
}

export function editChannelMessage(messageId, content) {
  return api.patch(`/messages/channels/message/${messageId}`, { content });
}

export function deleteChannelMessage(messageId) {
  return api.delete(`/messages/channels/message/${messageId}`);
}
