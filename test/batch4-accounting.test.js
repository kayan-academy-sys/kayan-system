// دفعة 4: إلغاء التحويلات بالعكس المالي، تقليم سبب الإلغاء، حارس المقدم السالب
const { test, before, after } = require('node:test');
const assert = require('node:assert');
const { q, pool, migrate, resetDb, seedUsers, loginAgent } = require('./helpers');

let users;
before(async () => { await migrate(); await resetDb(); users = await seedUsers(); });
after(async () => { await pool.end(); });

test('transfer void reverses balances and audits; whitespace reason rejected; staff forbidden', async () => {
  const { withCsrf: mgrCsrf } = await loginAgent('am@test');
  const { withCsrf: staffCsrf } = await loginAgent('as@test');
  const before = (await q('SELECT id, (SELECT COALESCE(sum(amount),0) FROM transfers WHERE from_account_id=a.id AND status=\'active\') AS out_sum FROM financial_accounts a ORDER BY id')).rows;
  await mgrCsrf('post', '/accounting/transfers', { from_account_id: '1', to_account_id: '2', amount: '500', transfer_date: '2026-11-30' });
  const t = (await q(`SELECT * FROM transfers WHERE status='active' ORDER BY id DESC LIMIT 1`)).rows[0];
  assert.ok(t);
  // موظف الحسابات لا يملك transfers.void
  assert.equal((await staffCsrf('post', `/accounting/transfers/${t.id}/void`, { reason: 'محاولة' })).status, 403);
  // سبب من مسافات فقط مرفوض
  assert.equal((await mgrCsrf('post', `/accounting/transfers/${t.id}/void`, { reason: '   ' })).status, 400);
  // الإلغاء الصحيح
  assert.equal((await mgrCsrf('post', `/accounting/transfers/${t.id}/void`, { reason: 'تحويل وهمي خاطئ' })).status, 302);
  const after = (await q('SELECT status, void_reason FROM transfers WHERE id=$1', [t.id])).rows[0];
  assert.equal(after.status, 'voided');
  assert.equal(after.void_reason, 'تحويل وهمي خاطئ');
  const auditRow = (await q(`SELECT details FROM audit_log WHERE action='transfer_voided' AND entity_id=$1`, [String(t.id)])).rows[0];
  assert.ok(auditRow);
  assert.equal(auditRow.details.after.status, 'voided');
  // الأرصدة عادت كما كانت (الأرصدة تُحسب من التحويلات النشطة فقط)
  const now = (await q('SELECT id, (SELECT COALESCE(sum(amount),0) FROM transfers WHERE from_account_id=a.id AND status=\'active\') AS out_sum FROM financial_accounts a ORDER BY id')).rows;
  assert.deepEqual(now.map(r => r.out_sum), before.map(r => r.out_sum));
  // إلغاء مكرر صامت (302 بلا تغيير)
  assert.equal((await mgrCsrf('post', `/accounting/transfers/${t.id}/void`, { reason: 'تكرار' })).status, 302);
  const cnt = (await q(`SELECT count(*)::int n FROM audit_log WHERE action='transfer_voided' AND entity_id=$1`, [String(t.id)])).rows[0].n;
  assert.equal(cnt, 1);
});

test('whitespace-only void reason rejected on payments and expenses', async () => {
  const { withCsrf } = await loginAgent('am@test');
  const cust = (await q(`INSERT INTO customers(name,phone) VALUES('عميل مسافات وهمي','TEST-WS-REASON') RETURNING id`)).rows[0].id;
  const ord = (await q(`INSERT INTO sales_orders(customer_id,kind,total_price,payment_type,sales_user_id) VALUES($1,'course',1000,'cash',$2) RETURNING id`, [cust, users.salesManager])).rows[0].id;
  const p = (await q(`INSERT INTO payments(order_id,amount,method,account_id,received_by) VALUES($1,100,'cash',1,$2) RETURNING id`, [ord, users.accManager])).rows[0];
  assert.equal((await withCsrf('post', `/accounting/payments/${p.id}/void`, { reason: '  ' })).status, 400);
  assert.equal((await q('SELECT status FROM payments WHERE id=$1', [p.id])).rows[0].status, 'active');
  const type = (await q('SELECT id FROM expense_types LIMIT 1')).rows[0].id;
  const e = (await q(`INSERT INTO expenses(type_id,amount,expense_date,account_id,recorded_by) VALUES($1,50,current_date,1,$2) RETURNING id`, [type, users.accManager])).rows[0];
  assert.equal((await withCsrf('post', `/accounting/expenses/${e.id}/void`, { reason: '  ' })).status, 400);
  assert.equal((await q('SELECT status FROM expenses WHERE id=$1', [e.id])).rows[0].status, 'active');
});

test('negative down payment rejected even when the equation balances', async () => {
  const { withCsrf } = await loginAgent('sm@test');
  const course = (await q(`SELECT id, base_price FROM courses WHERE status='active' ORDER BY id LIMIT 1`)).rows[0];
  const total = Number(course.base_price);
  // مقدم سالب معوَّض بأقساط أكبر: كان يجتاز قبل الإصلاح
  const each = (total + 1000) / 2;
  const r = await withCsrf('post', '/orders', {
    kind: 'course', course_id: String(course.id), payment_type: 'installments',
    customer_name: 'عميل وهمي مقدم سالب', customer_phone: 'TEST-NEG-DOWN',
    down_payment: '-1000', installments_count: '2', installment_amount: String(each), first_due_date: '2026-12-15'
  });
  assert.equal(r.status, 400);
  assert.equal((await q(`SELECT count(*)::int n FROM sales_orders WHERE payment_type='installments' AND customer_id IN (SELECT id FROM customers WHERE phone='TEST-NEG-DOWN')`)).rows[0].n, 0);
});

test('cancel booking with active payments returns 409 and changes nothing', async () => {
  const { withCsrf: smCsrf } = await loginAgent('sm@test');
  const { withCsrf: mgrCsrf } = await loginAgent('am@test');
  const course = (await q(`SELECT id, base_price FROM courses WHERE status='active' ORDER BY id LIMIT 1`)).rows[0];
  const cust = (await q(`INSERT INTO customers(name,phone) VALUES('عميل إلغاء وهمي','TEST-CANCEL-409') RETURNING id`)).rows[0].id;
  const order = (await q(`INSERT INTO sales_orders(customer_id,kind,course_id,total_price,payment_type,sales_user_id) VALUES($1,'course',$2,$3,'cash',$4) RETURNING id`, [cust, course.id, course.base_price, users.salesManager])).rows[0].id;
  await q(`INSERT INTO payments(order_id,amount,method,account_id,received_by) VALUES($1,500,'cash',1,$2)`, [order, users.accManager]);
  assert.equal((await mgrCsrf('post', `/orders/${order}/cancel`, { reason: 'إلغاء وهمي' })).status, 409);
  assert.equal((await q('SELECT status FROM sales_orders WHERE id=$1', [order])).rows[0].status, 'approved');
  assert.equal((await q(`SELECT count(*)::int n FROM audit_log WHERE action='order_cancelled' AND entity_id=$1`, [String(order)])).rows[0].n, 0);
  // بعد عكس الدفعة ينجح الإلغاء
  const p = (await q(`SELECT id FROM payments WHERE order_id=$1 AND status='active'`, [order])).rows[0];
  await mgrCsrf('post', `/accounting/payments/${p.id}/void`, { reason: 'عكس وهمي' });
  assert.equal((await mgrCsrf('post', `/orders/${order}/cancel`, { reason: 'إلغاء وهمي' })).status, 302);
  assert.equal((await q('SELECT status FROM sales_orders WHERE id=$1', [order])).rows[0].status, 'cancelled');
});
