-- 016: مرجع خارجي للفرصة — يمنع تكرار الاستيراد ويعرف مصدر كل صف في الشيت
ALTER TABLE leads ADD COLUMN IF NOT EXISTS source_ref TEXT;
CREATE UNIQUE INDEX IF NOT EXISTS leads_source_ref_uniq ON leads (source_ref) WHERE source_ref IS NOT NULL;
