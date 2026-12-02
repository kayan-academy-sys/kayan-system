-- 019: السعر يتكتب يدويًا عند الحجز (بسبب العروض) + ملاحظة خصم اختيارية. السعر المعروض في القايمة مجرد تلميح.
ALTER TABLE sales_orders ADD COLUMN IF NOT EXISTS list_price NUMERIC(12,2);
ALTER TABLE sales_orders ADD COLUMN IF NOT EXISTS discount_note TEXT;
