-- 026: صورة/ملف فاتورة المصروف. بتتخزن في قاعدة البيانات نفسها (مجاني، بتدخل في النسخ الاحتياطي، ومبتضيعش مع كل نشر).
CREATE TABLE IF NOT EXISTS expense_files (
  expense_id BIGINT PRIMARY KEY REFERENCES expenses(id),
  filename TEXT NOT NULL,
  mime TEXT NOT NULL,
  size INT NOT NULL,
  data BYTEA NOT NULL,
  uploaded_by INT REFERENCES users(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
