// AI copilot conversation history — persisted in the backend DB (4000),
// same trust boundary and auth as everything else under /api.
import { api } from './api';
import type { ChatRole, Conversation, ConversationMessage } from '../types';

export function listConversations() {
  return api.get<{ conversations: Conversation[] }>('/conversations');
}

export function createConversation(title?: string) {
  return api.post<{ conversation: Conversation }>('/conversations', title ? { title } : {});
}

export function getConversationMessages(id: string) {
  return api.get<{ messages: ConversationMessage[] }>(`/conversations/${id}/messages`);
}

export function appendConversationMessage(id: string, { role, content }: { role: ChatRole; content: string }) {
  return api.post<{ message: ConversationMessage }>(`/conversations/${id}/messages`, { role, content });
}

export function renameConversation(id: string, title: string) {
  return api.patch<{ conversation: Conversation }>(`/conversations/${id}`, { title });
}

export function deleteConversation(id: string) {
  return api.delete<{ id: string }>(`/conversations/${id}`);
}
