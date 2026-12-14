// Direct client for the ai-service AI copilot chat endpoint. Unlike every
// other AI feature in this app (routed through the backend at /api/ai/*),
// /chat is called straight from the browser — see the architecture note in
// ai-service/src/index.ts for why this is the one route with CORS enabled.
// The backend is never in this call path and never sees the reply; the
// frontend is responsible for persisting each turn via lib/conversations.ts.

import { ApiError } from './api';
import type { ChatRole, CopilotReply } from '../types';

const AI_SERVICE_BASE = import.meta.env.VITE_AI_SERVICE_URL || 'http://localhost:4100';

export interface CopilotRequest {
  messages: { role: ChatRole; content: string }[];
  conversationId?: string | null;
  doctorId?: number | null;
}

export async function chatWithCopilot({ messages, conversationId, doctorId }: CopilotRequest): Promise<CopilotReply> {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (doctorId) headers['x-doctor-id'] = String(doctorId);

  const res = await fetch(`${AI_SERVICE_BASE}/chat`, {
    method: 'POST',
    headers,
    body: JSON.stringify({ messages, conversationId: conversationId || null }),
  });

  const text = await res.text();
  let data: (Partial<CopilotReply> & { message?: string }) | null = null;
  if (text) {
    try {
      data = JSON.parse(text);
    } catch {
      data = null;
    }
  }

  if (!res.ok) {
    throw new ApiError(data?.message || `ai-service /chat ${res.status}`, res.status, null);
  }
  return data as CopilotReply; // { role: 'assistant', content, degraded }
}
