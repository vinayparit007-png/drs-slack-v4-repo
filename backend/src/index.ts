import 'dotenv/config';
import express from 'express';
import type { ErrorRequestHandler } from 'express';
import type { HttpError } from './types.js';
import cors from 'cors';

import authRouter from './routes/auth.js';
import patientsRouter from './routes/patients.js';
import ordersRouter from './routes/orders.js';
import notesRouter from './routes/notes.js';
import aiRouter from './routes/ai.js';
import auditRouter from './routes/audit.js';
import emergenciesRouter from './routes/emergencies.js';
import intakeRouter from './routes/intake.js';
import conversationsRouter from './routes/conversations.js';
import eventsRouter from './routes/events.js';
import demoRouter from './routes/demo.js';
import messagesRouter from './routes/messages.js';

const app = express();
app.use(cors({ origin: process.env.CORS_ORIGIN || 'http://localhost:5173' }));
app.use(express.json({ limit: '2mb' }));

app.get('/health', (_req, res) => res.json({ ok: true, service: 'backend' }));

app.use('/api/auth', authRouter);
app.use('/api/patients', patientsRouter);   // list + get
app.use('/api/patients', ordersRouter);     // /:patientId/orders*
app.use('/api/patients', notesRouter);      // /:patientId/notes
app.use('/api/ai', aiRouter);
app.use('/api/audit', auditRouter);
app.use('/api/emergencies', emergenciesRouter);
app.use('/api/intake', intakeRouter);   // patient intake + allergy expansion (separate prefix from /api/patients)
app.use('/api/conversations', conversationsRouter);  // AI copilot chat history
app.use('/api/events', eventsRouter);                // calendar
app.use('/api/demo', demoRouter);                    // public demo reset, called on every page load
app.use('/api/messages', messagesRouter);            // DMs + department channels

// Error handler. Routes that throw a validated 4xx (e.g. intake.ts's Zod
// parseOrThrow) set err.status/err.code — everything else still falls
// through as a 500 exactly as before.
const errorHandler: ErrorRequestHandler = (err: HttpError, _req, res, _next) => {
  console.error(err);
  res.status(err.status || 500).json({ error: err.code || 'server_error', message: err.message });
};
app.use(errorHandler);

const port = process.env.PORT || 4000;
app.listen(port, () => {
  console.log(`Backend listening on http://localhost:${port}`);
});
