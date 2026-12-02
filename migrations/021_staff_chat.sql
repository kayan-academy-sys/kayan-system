-- 021: جروب المتابعة — شات داخلي واحد لكل الموظفين، الكل شايف الكل.
CREATE TABLE IF NOT EXISTS chat_messages (
  id BIGSERIAL PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id),
  body TEXT NOT NULL CHECK (length(body) BETWEEN 1 AND 2000),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  hidden_at TIMESTAMPTZ,
  hidden_by INTEGER REFERENCES users(id)
);
CREATE INDEX IF NOT EXISTS chat_messages_id_idx ON chat_messages (id DESC);
ALTER TABLE chat_messages ADD COLUMN IF NOT EXISTS edited_at TIMESTAMPTZ;
