-- AI copilot conversation history + general-purpose calendar events.
--
-- Both feature sets are independent of the deterministic /check-order engine
-- and of the existing patients/orders/notes tables — additive only, safe to
-- re-run (IF NOT EXISTS throughout).
--
-- Run with: psql $DATABASE_URL -f backend/migrations/007_add_conversations_and_calendar.sql

-- --- AI copilot conversation history -----------------------------------
-- Owned entirely by the backend (4000) — ai-service (4100) never writes
-- here. The backend persists each user/assistant turn after calling
-- ai-service's POST /chat for the reply; see routes/conversations.js.
CREATE TABLE IF NOT EXISTS conversations (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  doctor_id   INTEGER NOT NULL REFERENCES doctors(id) ON DELETE CASCADE,
  title       TEXT NOT NULL DEFAULT 'New chat',
  created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_conversations_doctor ON conversations(doctor_id, updated_at DESC);

CREATE TABLE IF NOT EXISTS messages (
  id               UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  conversation_id  UUID NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  role             TEXT NOT NULL CHECK (role IN ('user', 'assistant')),
  content          TEXT NOT NULL,
  created_at       TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_messages_conversation ON messages(conversation_id, created_at);

-- --- General-purpose calendar --------------------------------------------
-- No LLM involvement — plain CRUD, scoped per doctor.
CREATE TABLE IF NOT EXISTS events (
  id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  doctor_id    INTEGER NOT NULL REFERENCES doctors(id) ON DELETE CASCADE,
  title        TEXT NOT NULL,
  description  TEXT,
  start_ts     TIMESTAMPTZ NOT NULL,
  end_ts       TIMESTAMPTZ NOT NULL,
  all_day      BOOLEAN NOT NULL DEFAULT false,
  color        TEXT NOT NULL DEFAULT '#2304CF',
  created_at   TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_events_doctor_start ON events(doctor_id, start_ts);
