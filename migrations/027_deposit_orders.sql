-- ٠٢٧: ديبوزيت — العميل داخل على عرض الكاش ودفع مقدم، والباقي مستحق أول يوم حضور
ALTER TABLE sales_orders DROP CONSTRAINT IF EXISTS sales_orders_payment_type_check;
ALTER TABLE sales_orders ADD CONSTRAINT sales_orders_payment_type_check CHECK (payment_type IN ('cash','installments','deposit'));
ALTER TABLE sales_orders ADD COLUMN IF NOT EXISTS deposit_amount NUMERIC(12,2) NOT NULL DEFAULT 0;
ALTER TABLE sales_orders ADD COLUMN IF NOT EXISTS balance_due_date DATE;
COMMENT ON COLUMN sales_orders.deposit_amount IS 'المقدم المدفوع عند الحجز لعرض الكاش (ديبوزيت)';
COMMENT ON COLUMN sales_orders.balance_due_date IS 'تاريخ أول حضور: الباقي بعد الديبوزيت مستحق فيه';
