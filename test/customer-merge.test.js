// دفعة 6ب: دمج العملاء المكررين — مدير فقط، سبب + تأكيد، نقل كل التبعيات ذرّيًا
const { test, before, after } = require('node:test');
const assert = require('node:assert');
const { q, pool, migrate, resetDb, seedUsers, loginAgent } = require('./helpers');

let users;
before(async () => { await migrate(); await resetDb(); users = await seedUsers(); });
after(async () => { await pool.end(); });

async function mkCustomer(name, phone) {
  return (await q('INSERT INTO customers (name, phone) VALUES ($1,$2) RETURNING id', [name, phone])).rows[0].id;
}
const merge = (withCsrf, keep, dup, body = {}) =>
  withCsrf('post', `/customers/${keep}/merge`, { duplicate_id: String(dup), reason: 'دمج وهمي', confirm: 'yes', ...body });

test('non-admin cannot merge', async () => {
  const keep = await mkCustomer('أساسي', '01066600001');
  const dup = await mkCustomer('مكرر', '01066600002');
  const { withCsrf } = await loginAgent('sm@test');
  assert.equal((await merge(withCsrf, keep, dup)).status, 403);
  assert.equal((await q('SELECT count(*)::int n FROM customers WHERE id=$1', [dup])).rows[0].n, 1);
});

test('missing reason, confirm, or same-id merge -> 400', async () => {
  const keep = await mkCustomer('أساسي', '01066600003');
  const dup = await mkCustomer('مكرر', '01066600004');
  const { withCsrf } = await loginAgent('admin@test');
  assert.equal((await merge(withCsrf, keep, dup, { reason: '' })).status, 400);
  assert.equal((await merge(withCsrf, keep, dup, { confirm: 'no' })).status, 400);
  assert.equal((await merge(withCsrf, keep, keep)).status, 400);
  assert.equal((await q('SELECT count(*)::int n FROM customers WHERE id=$1', [dup])).rows[0].n, 1);
});

test('merge moves leads, orders and enrollments, deletes duplicate, writes audit', async () => {
  const keep = await mkCustomer('أساسي', '01066600005');
  const dup = await mkCustomer('مكرر', '01066600006');
  const lead = (await q(`INSERT INTO leads (customer_id, source, status) VALUES ($1,'manual','new') RETURNING id`, [dup])).rows[0].id;
  const order = (await q(`INSERT INTO sales_orders (customer_id, lead_id, kind, course_id, total_price, payment_type, sales_user_id) VALUES ($1,$2,'course',1,1000,'cash',$3) RETURNING id`, [dup, lead, users.sales1])).rows[0].id;
  const enroll = (await q(`INSERT INTO enrollments (order_id, customer_id, course_id) VALUES ($1,$2,1) RETURNING id`, [order, dup])).rows[0].id;
  const { withCsrf } = await loginAgent('admin@test');
  const r = await merge(withCsrf, keep, dup);
  assert.equal(r.status, 302);
  assert.equal((await q('SELECT count(*)::int n FROM customers WHERE id=$1', [dup])).rows[0].n, 0);
  assert.equal((await q('SELECT customer_id FROM leads WHERE id=$1', [lead])).rows[0].customer_id, keep);
  assert.equal((await q('SELECT customer_id FROM sales_orders WHERE id=$1', [order])).rows[0].customer_id, keep);
  assert.equal((await q('SELECT customer_id FROM enrollments WHERE id=$1', [enroll])).rows[0].customer_id, keep);
  const notes = (await q('SELECT notes FROM customers WHERE id=$1', [keep])).rows[0].notes;
  assert.ok(notes.includes('01066600006'), 'duplicate phone kept as reference in notes');
  const a = (await q(`SELECT details FROM audit_log WHERE action='customers_merged' AND entity_id=$1`, [String(keep)])).rows[0];
  assert.ok(a);
  assert.equal(a.details.merged_from, dup);
  assert.equal(a.details.leadsMoved, 1);
  assert.equal(a.details.ordersMoved, 1);
  assert.equal(a.details.enrollmentsMoved, 1);
});

test('merging a customer with payments is safe (orders move, money records stay intact)', async () => {
  const keep = await mkCustomer('أساسي', '01066600007');
  const dup = await mkCustomer('مكرر', '01066600008');
  const order = (await q(`INSERT INTO sales_orders (customer_id, kind, course_id, total_price, payment_type, sales_user_id) VALUES ($1,'course',1,1000,'cash',$2) RETURNING id`, [dup, users.sales1])).rows[0].id;
  const pay = (await q(`INSERT INTO payments (order_id, amount, method, account_id, received_by) VALUES ($1,500,'cash',1,$2) RETURNING id`, [order, users.accManager])).rows[0].id;
  const { withCsrf } = await loginAgent('admin@test');
  assert.equal((await merge(withCsrf, keep, dup)).status, 302);
  assert.equal((await q('SELECT customer_id FROM sales_orders WHERE id=$1', [order])).rows[0].customer_id, keep);
  assert.equal((await q('SELECT status FROM payments WHERE id=$1', [pay])).rows[0].status, 'active');
});

test('merge of non-existent customer -> 404 and nothing changes', async () => {
  const keep = await mkCustomer('أساسي', '01066600009');
  const { withCsrf } = await loginAgent('admin@test');
  assert.equal((await merge(withCsrf, keep, 999999)).status, 404);
  assert.equal((await q('SELECT count(*)::int n FROM customers WHERE id=$1', [keep])).rows[0].n, 1);
});
