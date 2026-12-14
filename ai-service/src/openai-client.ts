// Shared helper for calling OpenAI's chat/completions API from ask.ts and
// summarize.ts. Centralized here so every caller gets identical, tested
// timeout/retry behavior instead of copy-pasted fetch logic. (expand-allergy.ts
// and conflict-check.ts are callers that go through @langchain/openai's
// ChatOpenAI instead, for LCEL chains and structured output — see
// that file for why.)
//
// GPT-5.x models reject the legacy `max_tokens` param (use
// `max_completion_tokens`) and reject a non-default `temperature` — callers
// must not pass temperature.

export interface OpenAIChatMessage {
  role: 'system' | 'user' | 'assistant';
  content: string;
}

export interface OpenAIChatCompletion {
  choices: Array<{ message?: { content?: string | null } }>;
}

export interface CallOpenAIOptions {
  apiKey: string;
  model: string;
  maxTokens: number;
  messages: OpenAIChatMessage[];
  timeoutMs?: number;
  /** Optional — e.g. `{ type: 'json_object' }` for structured tasks. */
  responseFormat?: { type: string };
}

interface ChatCompletionRequestBody {
  model: string;
  max_completion_tokens: number;
  messages: OpenAIChatMessage[];
  response_format?: { type: string };
}

const OPENAI_URL = 'https://api.openai.com/v1/chat/completions';
const DEFAULT_TIMEOUT_MS = 15_000;

/** Thrown when the OpenAI call fails after retrying. Callers can check
 * `.retryable` to decide whether to surface a "try again" message. */
export class OpenAICallError extends Error {
  readonly status: number | undefined;
  readonly retryable: boolean;

  constructor(message: string, { status, retryable }: { status?: number; retryable?: boolean } = {}) {
    super(message);
    this.name = 'OpenAICallError';
    this.status = status;
    this.retryable = Boolean(retryable);
  }
}

async function callOnce(apiKey: string, body: ChatCompletionRequestBody, timeoutMs: number): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(OPENAI_URL, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${apiKey}`,
      },
      body: JSON.stringify(body),
      signal: controller.signal,
    });
    return res;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Calls the OpenAI chat/completions API with a timeout and a single retry
 * on 5xx responses or network/timeout errors. 4xx errors (bad request,
 * auth, rate limit) are not retried — retrying a malformed request just
 * wastes the timeout budget twice.
 *
 * @returns the parsed response body
 */
export async function callOpenAI({
  apiKey,
  model,
  maxTokens,
  messages,
  timeoutMs = DEFAULT_TIMEOUT_MS,
  responseFormat,
}: CallOpenAIOptions): Promise<OpenAIChatCompletion> {
  const body: ChatCompletionRequestBody = { model, max_completion_tokens: maxTokens, messages };
  if (responseFormat) body.response_format = responseFormat;

  let lastErr: OpenAICallError | undefined;
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const res = await callOnce(apiKey, body, timeoutMs);

      if (res.ok) {
        return res.json() as Promise<OpenAIChatCompletion>;
      }

      const text = await res.text();
      const retryable = res.status >= 500;
      lastErr = new OpenAICallError(
        `OpenAI API returned ${res.status}: ${text}`,
        { status: res.status, retryable }
      );
      if (!retryable) throw lastErr; // 4xx: fail fast, don't retry
      // 5xx: fall through and retry once.
    } catch (err) {
      if (err instanceof OpenAICallError) throw err;
      // Network error or abort (timeout) — treat as retryable.
      const isTimeout = err instanceof Error && err.name === 'AbortError';
      lastErr = new OpenAICallError(
        isTimeout
          ? `OpenAI API call timed out after ${timeoutMs}ms`
          : `OpenAI API call failed: ${err instanceof Error ? err.message : String(err)}`,
        { retryable: true }
      );
    }
  }
  // Both attempts failed; lastErr is always set by this point.
  throw lastErr ?? new OpenAICallError('OpenAI API call failed', { retryable: true });
}
