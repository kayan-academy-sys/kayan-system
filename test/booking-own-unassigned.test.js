// البائع الذي أنشأ فرصة لم تُسند بعد يستطيع حجزها؛ فرصة غيره (مسندة أو غير مسندة) لا
const { test, before, after } = require('node:test');
const assert = require('node:assert');
const { q, pool, migrate, resetDb, seedUsers, loginAgent } = require('./helpers');
let users, courseId;
before(async () => { await migrate(); await resetDb(); users = await seedUsers(); courseId = (await q(`SELECT id FROM courses WHERE status='active' ORDER BY id LIMIT 1`)).rows[0].id; });
after(async () => { await pool.end(); });
async function mk(phone, assigned, creator) {
  const c = (await q(`INSERT INTO customers(name,phone) VALUES('عميل وهمي',$1) RETURNING id`, [phone])).rows[0].id;
  return (await q(`INSERT INTO leads(customer_id,course_id,source,created_by,assigned_to) VALUES($1,$2,'manual',$3,$4) RETURNING id`, [c, courseId, creator, assigned])).rows[0].id;
}
test('own-scope seller: own unassigned lead OK; others unassigned or assigned-to-other forbidden', async () => {
  const s1 = await loginAgent('s1@test');
  const body = l => ({ kind: 'course', course_id: String(courseId), payment_type: 'cash', lead_id: String(l) });
  assert.equal((await s1.withCsrf('post', '/orders', body(await mk('01011110001', null, users.sales1)))).status, 302);
  assert.equal((await s1.withCsrf('post', '/orders', body(await mk('01011110002', null, users.sales2)))).status, 403);
  assert.equal((await s1.withCsrf('post', '/orders', body(await mk('01011110003', users.sales2, users.sales1)))).status, 403);
});
test('booking form opens for own unassigned lead, stays 403 for others', async () => {
  const s1 = await loginAgent('s1@test');
  assert.equal((await s1.agent.get('/orders/new?lead_id=' + await mk('01011110004', null, users.sales1))).status, 200);
  assert.equal((await s1.agent.get('/orders/new?lead_id=' + await mk('01011110005', null, users.sales2))).status, 403);
});
