-- 024: نسخة وسيطة من 023 حوّلت حالتي booked_cash / booked_installment إلى close_won على النسخة التجريبية.
-- الحالتين دول فاضلين حالتين مستقلتين، فنرجّع أي ليد حالته close_won وآخر تغيير حالة في سجله هو حجز كاش/تقسيط.
-- ليد اتقفل بيع من غير حجز، أو اتغيرت حالته يدويًا بعد الحجز، ما بيتغيرش. مفيش حذف، والسجل زي ما هو.
-- الـ CHECK اللي عملته النسخة الوسيطة من 023 ماكانش فيه booked_*، فنعيد بناءه بالـ 14 حالة قبل الرجوع
ALTER TABLE leads DROP CONSTRAINT IF EXISTS leads_status_check;
ALTER TABLE leads ADD CONSTRAINT leads_status_check CHECK (status IN (
  'no_action','no_answer','need_follow_up','waiting_client',
  'close_won','close_won_recommendation','booked_cash','booked_installment','delayed','closed_lost',
  'not_interested','new','wrong_number','in_progress'
));

UPDATE leads l SET status = la.result
FROM (
  SELECT DISTINCT ON (lead_id) lead_id, result
  FROM lead_activities WHERE type = 'status_change'
  ORDER BY lead_id, created_at DESC, id DESC
) la
WHERE la.lead_id = l.id AND l.status = 'close_won' AND la.result IN ('booked_cash', 'booked_installment');
