// Shared helper for calling OpenAI's chat/completions API from ask.js and
// summarize.js. Centralized here so every caller gets identical, tested
// timeout/retry behavior instead of copy-pasted fetch logic. (expand-allergy.js
// and conflict-check.js are callers that go through @langchain/openai's
// ChatOpenAI instead, for LCEL chains and structured output — see
// that file for why.)
//
// GPT-5.x models reject the legacy `max_tokens` param (use
// `max_completion_tokens`) and reject a non-default `temperature` — callers
// must not pass temperature.

const OPENAI_URL = 'https://api.openai.com/v1/chat/completions';
const DEFAULT_TIMEOUT_MS = 15_000;

/** Thrown when the OpenAI call fails after retrying. Callers can check
 * `.retryable` to decide whether to surface a "try again" message. */
export class OpenAICallError extends Error {
  constructor(message, { status, retryable } = {}) {
    super(message);
    this.name = 'OpenAICallError';
    this.status = status;
    this.retryable = Boolean(retryable);
  }
}

async function callOnce(apiKey, body, timeoutMs) {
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
 * @returns {Promise<{choices: Array}>} the parsed response body
 */
export async function callOpenAI({
  apiKey,
  model,
  maxTokens,
  messages,
  timeoutMs = DEFAULT_TIMEOUT_MS,
  responseFormat, // optional — e.g. { type: 'json_object' } for structured tasks
}) {
  const body = { model, max_completion_tokens: maxTokens, messages };
  if (responseFormat) body.response_format = responseFormat;

  let lastErr;
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const res = await callOnce(apiKey, body, timeoutMs);

      if (res.ok) {
        return res.json();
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
      const isTimeout = err.name === 'AbortError';
      lastErr = new OpenAICallError(
        isTimeout
          ? `OpenAI API call timed out after ${timeoutMs}ms`
          : `OpenAI API call failed: ${err.message}`,
        { retryable: true }
      );
    }
  }
  throw lastErr;
}
