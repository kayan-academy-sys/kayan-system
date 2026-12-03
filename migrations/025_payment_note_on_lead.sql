-- 025: كاش/تقسيط مبقوش حالة. بقوا ملحوظة على الليد (payment_note) + خطة السداد بتتعرض من الحجز نفسه.
-- الليدز اللي كانت booked_cash / booked_installment بتتنقل لـ close won والملحوظة بتتحفظ. مفيش حذف.
ALTER TABLE leads ADD COLUMN IF NOT EXISTS payment_note TEXT;
ALTER TABLE leads DROP CONSTRAINT IF EXISTS leads_payment_note_check;
ALTER TABLE leads ADD CONSTRAINT leads_payment_note_check CHECK (payment_note IS NULL OR payment_note IN ('cash','installments'));

ALTER TABLE leads DROP CONSTRAINT IF EXISTS leads_status_check;

UPDATE leads SET payment_note = 'cash' WHERE status = 'booked_cash' AND payment_note IS NULL;
UPDATE leads SET payment_note = 'installments' WHERE status = 'booked_installment' AND payment_note IS NULL;
UPDATE leads SET status = 'close_won' WHERE status IN ('booked_cash', 'booked_installment');

-- أي ليد له حجز معتمد ناخد نوع الدفع من الحجز نفسه (لو الملحوظة فاضية)
UPDATE leads l SET payment_note = o.payment_type
FROM (SELECT DISTINCT ON (lead_id) lead_id, payment_type FROM sales_orders
      WHERE lead_id IS NOT NULL AND status <> 'cancelled' ORDER BY lead_id, id DESC) o
WHERE o.lead_id = l.id AND l.payment_note IS NULL;

ALTER TABLE leads ADD CONSTRAINT leads_status_check CHECK (status IN (
  'no_action','no_answer','need_follow_up','waiting_client',
  'close_won','close_won_recommendation','delayed','closed_lost',
  'not_interested','new','wrong_number','in_progress'
));
