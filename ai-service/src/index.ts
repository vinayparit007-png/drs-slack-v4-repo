import 'dotenv/config';
import express from 'express';
import type { ErrorRequestHandler } from 'express';
import cors from 'cors';
import { runCheck } from './check-order.js';
import { runFullCheck } from './conflict-check.js';
import { ask, askAboutCases } from './ask.js';
import { chat } from './chat.js';
import { summarize } from './summarize.js';
import { expandAllergy } from './expand-allergy.js';
import { globalLlmLimiter, perSessionLlmLimiter } from './rate-limit.js';
import {
  ValidationError,
  validateCheckOrderBody,
  validateFullConflictCheckBody,
  validateAskBody,
  validateAskCasesBody,
  validateChatBody,
  validateSummarizeBody,
  validateExpandAllergyBody,
} from './validation.js';

const app = express();
// The AI copilot's /chat endpoint is called directly from the browser (see
// frontend/src/lib/aiService.ts) rather than proxied through the backend
// like every other route here, so it needs real CORS — everything else on
// this service is server-to-server (backend -> ai-service) and never hit
// this middleware before.
app.use(cors({ origin: process.env.CORS_ORIGIN || 'http://localhost:5173' }));
app.use(express.json({ limit: '2mb' }));

app.get('/health', (_req, res) =>
  res.json({
    ok: true,
    service: 'ai-service',
    llm_configured: Boolean(process.env.OPENAI_API_KEY),
  })
);

app.post('/check-order', (req, res, next) => {
  try {
    const input = validateCheckOrderBody(req.body);
    const result = runCheck(input);
    res.json(result);
  } catch (err) {
    next(err);
  }
});

// Synchronous, multi-specialty, tool-augmented conflict check. Runs BOTH
// deterministic hard filters (runCheck from check-order.ts and
// runTreatmentCheck from check-treatment-conflict.ts — neither modified,
// just imported) plus a two-pass (draft + verify) OpenAI reasoning layer,
// merged and grounding-filtered in runFullCheck. Counts against the same
// LLM rate limiters as /ask, /ask-cases, /summarize-document, /expand-allergy.
app.post('/check-treatment-conflict', globalLlmLimiter, perSessionLlmLimiter, async (req, res, next) => {
  try {
    const input = validateFullConflictCheckBody(req.body);
    const result = await runFullCheck(input);
    res.json(result);
  } catch (err) {
    next(err);
  }
});

app.post('/ask', globalLlmLimiter, perSessionLlmLimiter, async (req, res, next) => {
  try {
    const input = validateAskBody(req.body);
    const result = await ask(input);
    res.json(result);
  } catch (err) {
    next(err);
  }
});

app.post('/ask-cases', globalLlmLimiter, perSessionLlmLimiter, async (req, res, next) => {
  try {
    const input = validateAskCasesBody(req.body);
    const result = await askAboutCases(input);
    res.json(result);
  } catch (err) {
    next(err);
  }
});

// Multi-turn AI copilot chat — distinct from /ask (single-shot, grounded in
// one patient) and /ask-cases (single-shot, grounded across active cases).
// /chat carries no grounding of its own; the frontend sends the running
// message history and this just relays it to the model. Advisory only, and
// never persists anything — the backend (4000) owns conversation storage.
app.post('/chat', globalLlmLimiter, perSessionLlmLimiter, async (req, res, next) => {
  try {
    const input = validateChatBody(req.body);
    const result = await chat(input);
    res.json(result);
  } catch (err) {
    next(err);
  }
});

app.post('/summarize-document', globalLlmLimiter, perSessionLlmLimiter, async (req, res, next) => {
  try {
    const input = validateSummarizeBody(req.body);
    const result = await summarize(input);
    res.json(result);
  } catch (err) {
    next(err);
  }
});

// Allergy-expansion chain (patient intake only — never called from the
// prescribe-time path). Grounded against the read-only `drugs` table and
// Zod-validated; see expand-allergy.ts for the grounding filter.
app.post('/expand-allergy', globalLlmLimiter, perSessionLlmLimiter, async (req, res, next) => {
  try {
    const input = validateExpandAllergyBody(req.body);
    const result = await expandAllergy(input);
    res.json(result);
  } catch (err) {
    next(err);
  }
});

// Error handler — validation errors get a clean 400 with the specific
// reason; anything unexpected gets a 500 and is logged for follow-up.
const errorHandler: ErrorRequestHandler = (err: unknown, _req, res, _next) => {
  if (err instanceof ValidationError) {
    res.status(err.status).json({ error: 'validation_error', message: err.message });
    return;
  }
  console.error(err);
  res.status(500).json({ error: 'ai_service_error', message: err instanceof Error ? err.message : String(err) });
};
app.use(errorHandler);

const port = process.env.PORT || 4100;
app.listen(port, () => {
  console.log(`AI service listening on http://localhost:${port}`);
  console.log(
    `LLM: ${process.env.OPENAI_API_KEY ? 'configured' : 'not configured — /ask and /summarize will return degraded stubs'}`
  );
});
