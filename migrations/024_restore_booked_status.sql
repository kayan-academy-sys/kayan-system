-- 024: نسخة وسيطة من 023 حوّلت حالتي booked_cash / booked_installment إلى close_won على النسخة التجريبية.
-- الحالتين دول فاضلين حالتين مستقلتين، فنرجّع أي ليد حالته close_won وآخر تغيير حالة في سجله هو حجز كاش/تقسيط.
-- ليد اتقفل بيع من غير حجز، أو اتغيرت حالته يدويًا بعد الحجز، ما بيتغيرش. مفيش حذف، والسجل زي ما هو.
UPDATE leads l SET status = la.result
FROM (
  SELECT DISTINCT ON (lead_id) lead_id, result
  FROM lead_activities WHERE type = 'status_change'
  ORDER BY lead_id, created_at DESC, id DESC
) la
WHERE la.lead_id = l.id AND l.status = 'close_won' AND la.result IN ('booked_cash', 'booked_installment');
