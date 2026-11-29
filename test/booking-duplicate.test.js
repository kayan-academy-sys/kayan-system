// حجزان متزامنان لنفس الفرصة والمنتج: يمر واحد فقط، والثاني 409
const { test, before, after } = require('node:test');
const assert = require('node:assert');
const { q, pool, migrate, resetDb, seedUsers, loginAgent } = require('./helpers');
let users, lead, courseId;
before(async () => {
  await migrate(); await resetDb(); users = await seedUsers();
  courseId = (await q(`SELECT id FROM courses WHERE status='active' ORDER BY id LIMIT 1`)).rows[0].id;
  const c = (await q(`INSERT INTO customers(name,phone) VALUES('عميل حجز مكرر وهمي','01000000001') RETURNING id`)).rows[0].id;
  lead = (await q(`INSERT INTO leads(customer_id,course_id,source,created_by,assigned_to) VALUES($1,$2,'manual',$3,$3) RETURNING id`, [c, courseId, users.salesManager])).rows[0].id;
});
after(async () => { await pool.end(); });

test('simultaneous bookings for the same lead+course create exactly one order', async () => {
  const a = await loginAgent('sm@test'), b = await loginAgent('admin@test'), c = await loginAgent('tl@test');
  const body = { kind: 'course', course_id: String(courseId), payment_type: 'cash', lead_id: String(lead) };
  const rs = await Promise.all([a.withCsrf('post', '/orders', body), b.withCsrf('post', '/orders', body), a.withCsrf('post', '/orders', body)]);
  const codes = rs.map(r => r.status).sort();
  assert.equal(codes.filter(x => x === 302).length, 1, 'codes ' + codes);
  assert.ok(codes.every(x => x === 302 || x === 409), 'codes ' + codes);
  assert.equal((await q(`SELECT count(*)::int n FROM sales_orders WHERE lead_id=$1`, [lead])).rows[0].n, 1);
});
test('after cancelling, the lead can be booked again', async () => {
  const a = await loginAgent('sm@test');
  const o = (await q('SELECT id FROM sales_orders WHERE lead_id=$1', [lead])).rows[0].id;
  await q(`UPDATE sales_orders SET status='cancelled' WHERE id=$1`, [o]);
  const r = await a.withCsrf('post', '/orders', { kind: 'course', course_id: String(courseId), payment_type: 'cash', lead_id: String(lead) });
  assert.equal(r.status, 302);
});
