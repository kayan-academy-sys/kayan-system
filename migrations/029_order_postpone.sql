-- ٠٢٩: تأجيل الحجز (طلب المستخدم ١٦ ديسمبر ٢٠٢٦: «عايز أوبشن إن العميل ممكن يأجل لمدة ٦ شهور»)
-- التأجيل بيأخّر الاستحقاقات (الباقي بعد الديبوزيت والأقساط غير المسددة) ومش بيلمس المدفوعات ولا التحصيل
ALTER TABLE sales_orders ADD COLUMN IF NOT EXISTS postponed_until DATE;
ALTER TABLE sales_orders ADD COLUMN IF NOT EXISTS postpone_months INT NOT NULL DEFAULT 0;
ALTER TABLE sales_orders ADD COLUMN IF NOT EXISTS postpone_reason TEXT;
ALTER TABLE sales_orders ADD COLUMN IF NOT EXISTS postponed_at TIMESTAMPTZ;
COMMENT ON COLUMN sales_orders.postponed_until IS 'آخر تاريخ استحقاق بعد التأجيل';
COMMENT ON COLUMN sales_orders.postpone_months IS 'عدد شهور آخر تأجيل';
COMMENT ON COLUMN sales_orders.postpone_reason IS 'سبب تأجيل الحجز';
COMMENT ON COLUMN sales_orders.postponed_at IS 'وقت آخر تأجيل';
