// حذف الفرص نهائيًا: صلاحية المدير، سبب إلزامي، تأكيد إلزامي، منع حذف من له حجز،
// حذف التبعيات والعميل الاختياري، وكتابة سجل المراجعة داخل نفس المعاملة
const { test, before, after } = require('node:test');
const assert = require('node:assert');
const { q, pool, migrate, resetDb, seedUsers, loginAgent } = require('./helpers');

let users;
before(async () => { await migrate(); await resetDb(); users = await seedUsers(); });
after(async () => { await pool.end(); });

async function mkLead(phone, { withActivity = true } = {}) {
  const cust = (await q('INSERT INTO customers (name, phone) VALUES ($1,$2) RETURNING id', ['عميل حذف ' + phone, phone])).rows[0].id;
  const lead = (await q(`INSERT INTO leads (customer_id, source, created_by, status) VALUES ($1,'manual',$2,'new') RETURNING id`, [cust, users.admin])).rows[0].id;
  if (withActivity) {
    await q('INSERT INTO lead_activities (lead_id, user_id, type, notes) VALUES ($1,$2,$3,$4)', [lead, users.admin, 'note', 'نشاط تجريبي']);
    await q('INSERT INTO lead_assignments (lead_id, from_user_id, to_user_id, assigned_by, reason) VALUES ($1,$2,$3,$4,$5)', [lead, null, users.sales1, users.admin, 'إسناد تجريبي']);
  }
  return { cust, lead };
}

const del = (withCsrf, lead, body = {}) =>
  withCsrf('post', '/leads/' + lead + '/delete', { reason: 'سبب تجريبي', confirm: 'yes', ...body });

test('non-admin cannot delete: 403 and nothing removed', async () => {
  const { cust, lead } = await mkLead('01000000701');
  const { withCsrf } = await loginAgent('sm@test'); // مدير مبيعات: كل الصلاحيات عدا الحذف
  const r = await del(withCsrf, lead);
  assert.equal(r.status, 403);
  assert.equal((await q('SELECT count(*)::int n FROM leads WHERE id=$1', [lead])).rows[0].n, 1);
  assert.equal((await q('SELECT count(*)::int n FROM customers WHERE id=$1', [cust])).rows[0].n, 1);
  assert.equal((await q(`SELECT count(*)::int n FROM audit_log WHERE action='lead_deleted'`)).rows[0].n, 0);
});

test('admin: missing reason or missing confirm -> 400 and nothing removed', async () => {
  const { lead } = await mkLead('01000000702');
  const { withCsrf } = await loginAgent('admin@test');
  let r = await del(withCsrf, lead, { reason: '' });
  assert.equal(r.status, 400);
  r = await del(withCsrf, lead, { confirm: 'no' });
  assert.equal(r.status, 400);
  assert.equal((await q('SELECT count(*)::int n FROM leads WHERE id=$1', [lead])).rows[0].n, 1);
  assert.equal((await q(`SELECT count(*)::int n FROM audit_log WHERE action='lead_deleted'`)).rows[0].n, 0);
});

test('admin delete removes lead, activities and assignments, writes audit, keeps customer', async () => {
  const { cust, lead } = await mkLead('01000000703');
  const { withCsrf } = await loginAgent('admin@test');
  const r = await del(withCsrf, lead);
  assert.equal(r.status, 302);
  assert.equal((await q('SELECT count(*)::int n FROM leads WHERE id=$1', [lead])).rows[0].n, 0);
  assert.equal((await q('SELECT count(*)::int n FROM lead_activities WHERE lead_id=$1', [lead])).rows[0].n, 0);
  assert.equal((await q('SELECT count(*)::int n FROM lead_assignments WHERE lead_id=$1', [lead])).rows[0].n, 0);
  assert.equal((await q('SELECT count(*)::int n FROM customers WHERE id=$1', [cust])).rows[0].n, 1);
  const a = (await q(`SELECT * FROM audit_log WHERE action='lead_deleted' AND entity_id=$1`, [String(lead)])).rows[0];
  assert.ok(a, 'audit row written in the same transaction');
  const details = typeof a.details === 'string' ? JSON.parse(a.details) : a.details;
  assert.equal(details.reason, 'سبب تجريبي');
  assert.equal(details.customerDeleted, false);
  assert.equal(details.activitiesRemoved, 1);
  assert.equal(details.assignmentsRemoved, 1);
});

test('lead with a sales order -> 409 and nothing removed', async () => {
  const { cust, lead } = await mkLead('01000000704');
  await q(`INSERT INTO sales_orders (customer_id, lead_id, kind, total_price, payment_type, sales_user_id) VALUES ($1,$2,'course',1000,'cash',$3)`, [cust, lead, users.sales1]);
  const { withCsrf } = await loginAgent('admin@test');
  const r = await del(withCsrf, lead, { delete_customer: 'yes' });
  assert.equal(r.status, 409);
  assert.equal((await q('SELECT count(*)::int n FROM leads WHERE id=$1', [lead])).rows[0].n, 1);
  assert.equal((await q('SELECT count(*)::int n FROM customers WHERE id=$1', [cust])).rows[0].n, 1);
  assert.equal((await q(`SELECT count(*)::int n FROM audit_log WHERE action='lead_deleted' AND entity_id=$1`, [String(lead)])).rows[0].n, 0);
});

test('two concurrent deletes: one succeeds, the other gets 404, single audit row', async () => {
  const { lead } = await mkLead('01000000707');
  const a = await loginAgent('admin@test');
  const b = await loginAgent('admin@test');
  const pair = await Promise.all([del(a.withCsrf, lead), del(b.withCsrf, lead)]);
  assert.deepEqual(pair.map(x => x.status).sort(), [302, 404]);
  assert.equal((await q('SELECT count(*)::int n FROM leads WHERE id=$1', [lead])).rows[0].n, 0);
  assert.equal((await q(`SELECT count(*)::int n FROM audit_log WHERE action='lead_deleted' AND entity_id=$1`, [String(lead)])).rows[0].n, 1);
});

test('delete_customer: removed only when no other leads or orders; 409 and intact otherwise', async () => {
  // عميل بلا فرص أخرى ولا حجوزات: يُحذف مع الفرصة
  const solo = await mkLead('01000000705');
  const { withCsrf } = await loginAgent('admin@test');
  let r = await del(withCsrf, solo.lead, { delete_customer: 'yes' });
  assert.equal(r.status, 302);
  assert.equal((await q('SELECT count(*)::int n FROM leads WHERE id=$1', [solo.lead])).rows[0].n, 0);
  assert.equal((await q('SELECT count(*)::int n FROM customers WHERE id=$1', [solo.cust])).rows[0].n, 0);

  // عميل له فرصة أخرى: 409 ولا يُحذف شيء
  const busy = await mkLead('01000000706');
  await q(`INSERT INTO leads (customer_id, source, status) VALUES ($1,'manual','new')`, [busy.cust]);
  r = await del(withCsrf, busy.lead, { delete_customer: 'yes' });
  assert.equal(r.status, 409);
  assert.equal((await q('SELECT count(*)::int n FROM leads WHERE customer_id=$1', [busy.cust])).rows[0].n, 2);
  assert.equal((await q('SELECT count(*)::int n FROM customers WHERE id=$1', [busy.cust])).rows[0].n, 1);
});
