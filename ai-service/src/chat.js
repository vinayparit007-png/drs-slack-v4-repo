// Multi-turn AI copilot chat (message-section sidebar). Distinct from
// ask.js's single-shot /ask and /ask-cases: this is a running conversation
// with no server-side grounding of its own — the frontend supplies the full
// message history each turn, and the backend (4000) is what persists it.
// Advisory only; on any failure this resolves to a degraded response rather
// than throwing, so a doctor mid-shift never sees a raw 500 in the chat UI.

import { ChatOpenAI } from '@langchain/openai';
import { HumanMessage, AIMessage, SystemMessage } from '@langchain/core/messages';

const API_KEY = process.env.OPENAI_API_KEY || '';
const MODEL = process.env.OPENAI_MODEL || 'gpt-5.6-terra';

const SYSTEM_PROMPT =
  "You are the Dr's Slack AI Copilot, a clinical assistant chatting with a " +
  'doctor inside their team messaging workspace. Be concise and clinically ' +
  'useful. You are an advisory assistant only: never present anything you ' +
  'say as a final diagnosis or a directive to change a specific patient\'s ' +
  'treatment — the deterministic order-safety check elsewhere in this app, ' +
  'not you, is the source of truth for drug-safety decisions. If asked ' +
  "something outside general clinical/administrative assistance, say so briefly.";

function buildModel() {
  // No `temperature` override — GPT-5.x models reject a non-default value.
  return new ChatOpenAI({ apiKey: API_KEY, model: MODEL, timeout: 20_000 });
}

function toLangchainMessages(messages) {
  return messages.map((m) => {
    if (m.role === 'assistant') return new AIMessage(m.content);
    if (m.role === 'system') return new SystemMessage(m.content);
    return new HumanMessage(m.content);
  });
}

/**
 * @param {{messages: {role: string, content: string}[], conversationId: string|null}} input
 * @returns {Promise<{role: 'assistant', content: string, degraded: boolean}>}
 */
export async function chat({ messages }) {
  if (!API_KEY) {
    return {
      role: 'assistant',
      content:
        'The AI copilot is not configured on this deployment. Set OPENAI_API_KEY in ' +
        "ai-service/.env to enable it.",
      degraded: true,
    };
  }

  try {
    const model = buildModel();
    const response = await model.invoke([
      new SystemMessage(SYSTEM_PROMPT),
      ...toLangchainMessages(messages),
    ]);
    const content = typeof response.content === 'string' ? response.content : String(response.content ?? '');
    return { role: 'assistant', content: content || "I wasn't able to generate a response — please try again.", degraded: false };
  } catch (err) {
    console.error('[chat] LLM call failed:', err.message);
    return {
      role: 'assistant',
      content: 'The AI assistant is temporarily unavailable. Please try again in a moment.',
      degraded: true,
    };
  }
}
