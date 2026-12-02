-- 015: حالات الليدز تبقى بنفس مصطلحات شيت المبيعات الحقيقي
-- القديم: 7 حالات. الجديد: نضيف delayed / recall / waiting_client / in_progress / wrong_number / close_won

ALTER TABLE leads DROP CONSTRAINT IF EXISTS leads_status_check;

ALTER TABLE leads ADD CONSTRAINT leads_status_check CHECK (status IN (
  'new','no_answer','need_follow_up','interested',
  'delayed','recall','waiting_client','in_progress',
  'not_interested','closed_lost','wrong_number',
  'close_won','booked_cash','booked_installment'
));

-- «… old» في الشيت = نفس الحالة لكن مُرحّلة من شهر سابق بدون تغيير
ALTER TABLE leads ADD COLUMN IF NOT EXISTS carried_over BOOLEAN NOT NULL DEFAULT FALSE;
