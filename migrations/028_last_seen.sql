-- ٠٢٨: آخر ظهور للموظف — عشان يبان مين أونلاين شغال دلوقتي ومين لأ
ALTER TABLE users ADD COLUMN IF NOT EXISTS last_seen_at TIMESTAMPTZ;
CREATE INDEX IF NOT EXISTS idx_users_last_seen ON users(last_seen_at DESC);
