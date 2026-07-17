-- Real doctor-to-doctor messaging: direct messages + department channels.
--
-- A "channel" is just a department — every doctor can read and post in
-- every department's channel (open, Slack-style), which is the whole point
-- of a cross-department collaboration tool. No separate channels table.
--
-- Run with: psql $DATABASE_URL -f backend/migrations/009_add_messaging.sql

CREATE TABLE IF NOT EXISTS direct_messages (
  id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  sender_id     INTEGER NOT NULL REFERENCES doctors(id) ON DELETE CASCADE,
  recipient_id  INTEGER NOT NULL REFERENCES doctors(id) ON DELETE CASCADE,
  content       TEXT NOT NULL,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  read_at       TIMESTAMPTZ,
  CHECK (sender_id != recipient_id)
);
CREATE INDEX IF NOT EXISTS idx_dm_sender_recipient ON direct_messages(sender_id, recipient_id, created_at);
CREATE INDEX IF NOT EXISTS idx_dm_recipient_sender ON direct_messages(recipient_id, sender_id, created_at);

CREATE TABLE IF NOT EXISTS channel_messages (
  id             UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  department_id  INTEGER NOT NULL REFERENCES departments(id) ON DELETE CASCADE,
  author_id      INTEGER NOT NULL REFERENCES doctors(id) ON DELETE CASCADE,
  content        TEXT NOT NULL,
  created_at     TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_channel_messages_department ON channel_messages(department_id, created_at);
