-- 023: قائمة الاكشن = 12 حالة زي شيت المبيعات بالظبط
-- الحالات القديمة بتتنقل في مكانها (المسؤول والملاحظات والسجل زي ما هم، مفيش حذف):
--   recall -> need_follow_up | interested -> in_progress
-- booked_cash و booked_installment فاضلين حالتين مستقلتين (حجز كاش / حجز تقسيط).
ALTER TABLE leads DROP CONSTRAINT IF EXISTS leads_status_check;

UPDATE leads SET status='need_follow_up' WHERE status='recall';
UPDATE leads SET status='in_progress' WHERE status='interested';

ALTER TABLE leads ADD CONSTRAINT leads_status_check CHECK (status IN (
  'no_action','no_answer','need_follow_up','waiting_client',
  'close_won','close_won_recommendation','booked_cash','booked_installment','delayed','closed_lost',
  'not_interested','new','wrong_number','in_progress'
));
