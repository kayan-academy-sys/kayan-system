-- دور «متابعة»: استقبال + حسابات + كورسات ومجموعات + متابعة العملاء في دور واحد.
-- الأدوار القديمة تفضل في القاعدة للمستخدمين الحاليين لكن مش بتظهر في اختيار الدور.
DO $$
DECLARE r record;
BEGIN
  FOR r IN SELECT c.conname, c.conrelid::regclass AS tbl FROM pg_constraint c
           WHERE c.contype='c' AND c.conrelid IN ('users'::regclass,'invites'::regclass)
             AND pg_get_constraintdef(c.oid) LIKE '%sales_team_leader%' AND pg_get_constraintdef(c.oid) LIKE '%role%'
  LOOP EXECUTE format('ALTER TABLE %s DROP CONSTRAINT %I', r.tbl, r.conname); END LOOP;
END $$;
ALTER TABLE users ADD CONSTRAINT users_role_check CHECK (role IN ('admin','general_supervisor','sales_manager','sales_team_leader','sales_staff','accounting_manager','accounting_staff','reception','course_manager','follow_up'));
ALTER TABLE invites ADD CONSTRAINT invites_role_check CHECK (role IN ('general_supervisor','sales_manager','sales_team_leader','sales_staff','accounting_manager','accounting_staff','reception','course_manager','follow_up'));
-- حسابات الديمو الوهمية فقط (@kayan.local): الاستقبال والحسابات والكورسات تبقى «متابعة»، ومدير الحسابات يبقى مشرف عام
UPDATE users SET role='follow_up' WHERE email IN ('reception@kayan.local','acc1@kayan.local','courses@kayan.local');
UPDATE users SET role='general_supervisor' WHERE email='acc.manager@kayan.local';
