// Real doctor-to-doctor messaging — DM threads + department channels,
// backed by the backend under /api/messages. Same trust boundary as
// everything else under /api (see conversations.ts for the AI copilot
// equivalent of this wrapper).
import { api } from './api';
import type { Channel, ChannelMessage, DirectMessage, DirectoryDoctor, DmThread } from '../types';

export function listDoctorDirectory() {
  return api.get<{ doctors: DirectoryDoctor[] }>('/messages/directory');
}

export function listDmThreads() {
  return api.get<{ threads: DmThread[] }>('/messages/dm');
}

export function getDmMessages(doctorId: number) {
  return api.get<{ messages: DirectMessage[] }>(`/messages/dm/${doctorId}`);
}

export function sendDm(doctorId: number, content: string) {
  return api.post<{ message: DirectMessage }>(`/messages/dm/${doctorId}`, { content });
}

export function editDm(messageId: string, content: string) {
  return api.patch<{ message: DirectMessage }>(`/messages/dm/message/${messageId}`, { content });
}

export function deleteDm(messageId: string) {
  return api.delete<{ id: string }>(`/messages/dm/message/${messageId}`);
}

export function listChannels() {
  return api.get<{ channels: Channel[] }>('/messages/channels');
}

export function getChannelMessages(departmentId: number) {
  return api.get<{ department: { id: number; name: string; icon_key: string | null }; messages: ChannelMessage[] }>(
    `/messages/channels/${departmentId}`
  );
}

export function sendChannelMessage(departmentId: number, content: string) {
  return api.post<{ message: ChannelMessage }>(`/messages/channels/${departmentId}`, { content });
}

export function editChannelMessage(messageId: string, content: string) {
  return api.patch<{ message: ChannelMessage }>(`/messages/channels/message/${messageId}`, { content });
}

export function deleteChannelMessage(messageId: string) {
  return api.delete<{ id: string }>(`/messages/channels/message/${messageId}`);
}
