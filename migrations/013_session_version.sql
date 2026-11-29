-- 013: إبطال الجلسات عبر رقم إصدار لكل مستخدم
ALTER TABLE users ADD COLUMN IF NOT EXISTS session_version INTEGER NOT NULL DEFAULT 1;
