-- الفرع للمجموعة: الدقي أو مدينة نصر (نص حر من قائمة ثابتة في الواجهة)
ALTER TABLE groups ADD COLUMN IF NOT EXISTS branch TEXT;

-- إصلاح: مكالمات تبويب « داتا قديمه» (بدون سنة في الاسم) اتخمّنت سنة 2026 وهي ديسمبر 2025
UPDATE lead_activities SET created_at = created_at - INTERVAL '1 year'
WHERE source_ref LIKE 'sheet: داتا قديمه:%' AND type='call' AND created_at > now();
UPDATE leads SET created_at = created_at - INTERVAL '1 year'
WHERE source_ref LIKE 'sheet: داتا قديمه:%' AND created_at > now();
