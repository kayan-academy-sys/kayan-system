-- 014: ذاكرة العميل الدائمة — جدول أحداث موحّد يجمع السيلز والريسبشن والحسابات
-- كل حدث له مصدر (app / sheet / auto) ومرجع يمنع التكرار عند إعادة الاستيراد.

CREATE TABLE IF NOT EXISTS customer_events (
  id BIGSERIAL PRIMARY KEY,
  customer_id INT NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
  kind TEXT NOT NULL,                 -- call, note, status_change, assigned, order, payment, enrollment, attendance, group_finished, collection_issue, reception_note, handover, import
  title TEXT NOT NULL,
  body TEXT,
  actor_id INT REFERENCES users(id),
  actor_name TEXT,
  source TEXT NOT NULL DEFAULT 'app', -- app | sheet | auto
  source_ref TEXT,                    -- مثل sheet:112026:14
  occurred_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  visibility TEXT NOT NULL DEFAULT 'all',
  meta JSONB,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS customer_events_cust_time ON customer_events (customer_id, occurred_at DESC, id DESC);
CREATE UNIQUE INDEX IF NOT EXISTS customer_events_source_ref_uniq ON customer_events (source, source_ref) WHERE source_ref IS NOT NULL;

-- الأنشطة المستوردة من الشيت تُخزَّن كأنشطة ليد حقيقية (فتحسب في «فريش ليدز» صح)
-- source_ref يمنع تكرارها لو نفس الشيت اترفع تاني
ALTER TABLE lead_activities ADD COLUMN IF NOT EXISTS source_ref TEXT;
CREATE UNIQUE INDEX IF NOT EXISTS lead_activities_source_ref_uniq ON lead_activities (source_ref) WHERE source_ref IS NOT NULL;

-- أرقام بديلة للعميل: خلايا فيها رقمين، أو رقم قديم اتغيّر
ALTER TABLE customers ADD COLUMN IF NOT EXISTS alias_phones TEXT[] DEFAULT '{}';
CREATE INDEX IF NOT EXISTS customers_alias_phones_idx ON customers USING GIN (alias_phones);

-- بحث أسرع على الهاتف وقت الاستيراد والبحث
CREATE INDEX IF NOT EXISTS leads_customer_idx ON leads (customer_id);
CREATE INDEX IF NOT EXISTS lead_activities_lead_time ON lead_activities (lead_id, created_at DESC);
