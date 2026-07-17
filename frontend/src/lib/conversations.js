// AI copilot conversation history — persisted in the backend DB (4000),
// same trust boundary and auth as everything else under /api.
import { api } from './api.js';

export function listConversations() {
  return api.get('/conversations');
}

export function createConversation(title) {
  return api.post('/conversations', title ? { title } : {});
}

export function getConversationMessages(id) {
  return api.get(`/conversations/${id}/messages`);
}

export function appendConversationMessage(id, { role, content }) {
  return api.post(`/conversations/${id}/messages`, { role, content });
}

export function renameConversation(id, title) {
  return api.patch(`/conversations/${id}`, { title });
}

export function deleteConversation(id) {
  return api.delete(`/conversations/${id}`);
}
