// توزيع يومي بعد 4 م (القاهرة) + عدالة بإجمالي ما استلمه الموظف هذا الشهر
const { test, before, after, beforeEach } = require('node:test');
const assert = require('node:assert');
const { q, pool, migrate, resetDb, seedUsers, loginAgent, supertest, app } = require('./helpers');
const { runAll } = require('../src/lib/automation');

let users;
before(async () => { await migrate(); await resetDb(); users = await seedUsers(); });
after(async () => { await pool.end(); });

const setTime = (t) => q(`INSERT INTO settings(key,value) VALUES ('lead_distribution_time',$1::jsonb) ON CONFLICT (key) DO UPDATE SET value=$1::jsonb`, [JSON.stringify(t)]);
const BEFORE = '23:59', AFTER = '00:00'; // قبل/بعد وقت التوزيع مهما كانت الساعة الآن
const present = async (...ids) => {
  await q('DELETE FROM staff_presence');
  for (const id of ids) await q(`INSERT INTO staff_presence (user_id, work_date, present) VALUES ($1, current_date, TRUE)`, [id]);
};
let n = 0;
const wa = async () => {
  const phone = '0109' + String(1000000 + (++n));
  const r = await supertest(app).post('/api/webhooks/whatsapp').set('x-webhook-secret', 'test-wa').send({ phone, name: 'ع' + n, text: 'x' });
  assert.equal(r.status, 200);
  return (await q(`SELECT l.id, l.assigned_to FROM leads l JOIN customers c ON c.id=l.customer_id WHERE c.phone=$1`, [phone])).rows[0];
};
const owner = async (id) => (await q('SELECT assigned_to FROM leads WHERE id=$1', [id])).rows[0].assigned_to;
const counts = async () => Object.fromEntries((await q(`SELECT assigned_to, count(*)::int n FROM leads WHERE assigned_to IS NOT NULL GROUP BY 1`)).rows.map(r => [r.assigned_to, r.n]));
beforeEach(async () => { await q(`TRUNCATE lead_assignments, leads, customers, job_runs, notifications RESTART IDENTITY CASCADE`); });

test('before the daily time: new leads wait without an owner even when staff are present', async () => {
  await setTime(BEFORE); await present(users.sales1, users.sales2);
  const a = await wa(), b = await wa();
  assert.equal(a.assigned_to, null); assert.equal(b.assigned_to, null);
  const job = await runAll();
  assert.deepEqual(job.daily_lead_distribution, { skipped: 'before_cutoff' });
  assert.equal(await owner(a.id), null);
});

test('after the daily time: the job distributes all waiting leads equally among present staff in one batch', async () => {
  await setTime(BEFORE); await present(users.sales1, users.sales2);
  const ids = []; for (let i = 0; i < 5; i++) ids.push((await wa()).id);
  await setTime(AFTER);
  const job = await runAll();
  assert.equal(job.daily_lead_distribution.details.moved, 5);
  const c = await counts();
  assert.equal(Math.abs(c[users.sales1] - c[users.sales2]), 1);
  assert.equal(c[users.sales1] + c[users.sales2], 5);
  assert.equal((await runAll()).daily_lead_distribution.details.moved, 0); // آمن للتكرار
});

test('after the daily time, nobody present: leads stay unowned; once someone is marked present the next run distributes', async () => {
  await setTime(BEFORE); await present();
  const a = await wa(); const b = await wa();
  await setTime(AFTER);
  const r1 = await runAll();
  assert.equal(r1.daily_lead_distribution.details.moved, 0);
  assert.equal(await owner(a.id), null);
  const c = await wa(); // وصل بعد الوقت ولا أحد حاضر
  assert.equal(c.assigned_to, null);
  await present(users.sales2);
  const r2 = await runAll();
  assert.equal(r2.daily_lead_distribution.details.moved, 3);
  assert.equal(await owner(a.id), users.sales2); assert.equal(await owner(b.id), users.sales2);
});

test('after the daily time: a new lead is assigned on arrival to the fairest present person', async () => {
  await setTime(AFTER); await present(users.sales1, users.sales2);
  const a = await wa(); const b = await wa();
  assert.ok(a.assigned_to && b.assigned_to && a.assigned_to !== b.assigned_to);
});

test('fairness uses total leads received this month, not only open leads', async () => {
  await setTime(BEFORE); await present(users.sales1, users.sales2);
  // sales1 استلم هذا الشهر ٥ عملاء (أُغلقت كلها، فلا عملاء مفتوحين عنده)، sales2 لم يستلم
  for (let i = 0; i < 5; i++) {
    const cu = (await q(`INSERT INTO customers(name,phone) VALUES ('قديم',$1) RETURNING id`, ['0108' + (1000000 + i)])).rows[0].id;
    const l = (await q(`INSERT INTO leads(customer_id,source,status,assigned_to,assigned_at) VALUES ($1,'manual','closed_lost',$2,now()) RETURNING id`, [cu, users.sales1])).rows[0].id;
    await q(`INSERT INTO lead_assignments(lead_id,to_user_id,reason) VALUES ($1,$2,'x')`, [l, users.sales1]);
  }
  for (let i = 0; i < 5; i++) await wa();
  await setTime(AFTER); await runAll();
  const c = await counts();
  assert.equal(c[users.sales2], 5); assert.equal(c[users.sales1] || 0, 5); // الخمسة الجدد كلهم لـ sales2 فيتساويان ٥ و٥ هذا الشهر
  const newToS1 = (await q(`SELECT count(*)::int n FROM leads WHERE assigned_to=$1 AND status='new'`, [users.sales1])).rows[0].n;
  assert.equal(newToS1, 0);
});

test('last month assignments do not count against this month', async () => {
  await setTime(BEFORE); await present(users.sales1, users.sales2);
  for (let i = 0; i < 4; i++) {
    const cu = (await q(`INSERT INTO customers(name,phone) VALUES ('شهر قبل',$1) RETURNING id`, ['0107' + (1000000 + i)])).rows[0].id;
    const l = (await q(`INSERT INTO leads(customer_id,source,status,assigned_to) VALUES ($1,'manual','closed_lost',$2) RETURNING id`, [cu, users.sales1])).rows[0].id;
    await q(`INSERT INTO lead_assignments(lead_id,to_user_id,reason,created_at) VALUES ($1,$2,'x', now() - interval '45 days')`, [l, users.sales1]);
  }
  for (let i = 0; i < 4; i++) await wa();
  await setTime(AFTER); await runAll();
  const rows = (await q(`SELECT assigned_to, count(*)::int n FROM leads WHERE status='new' GROUP BY 1`)).rows;
  assert.deepEqual(rows.map(r => r.n).sort(), [2, 2]);
});

test('manual "distribute now" still works before the daily time', async () => {
  await setTime(BEFORE); await present(users.sales1, users.sales2);
  await wa(); await wa(); await wa();
  const { withCsrf } = await loginAgent('sm@test');
  const r = await withCsrf('post', '/leads/distribution/run', {});
  assert.ok([302, 303].includes(r.status));
  const c = await counts();
  assert.equal(c[users.sales1] + c[users.sales2], 3);
  assert.equal(Math.abs(c[users.sales1] - c[users.sales2]), 1);
});

test('manual distribute with nobody present moves nothing', async () => {
  await setTime(BEFORE); await present();
  const a = await wa();
  const { withCsrf } = await loginAgent('sm@test');
  await withCsrf('post', '/leads/distribution/run', {});
  assert.equal(await owner(a.id), null);
});

test('lazy trigger: the first page request after the daily time distributes the waiting leads, once, with no scheduler', async () => {
  const { lazyDailyDistribution } = require('../src/lib/automation');
  await setTime(BEFORE); await present(users.sales1, users.sales2);
  const ids = []; for (let i = 0; i < 4; i++) ids.push((await wa()).id);
  await lazyDailyDistribution(true); // قبل الوقت: لا شيء
  assert.equal(await owner(ids[0]), null);
  await setTime(AFTER); require('../src/lib/automation').lazyReset();
  const r = await supertest(app).get('/login'); // أي طلب يوقظ الخادم
  assert.equal(r.status, 200);
  for (let i = 0; i < 40 && (await owner(ids[0])) === null; i++) await new Promise(s => setTimeout(s, 50));
  const c = await counts();
  assert.equal(c[users.sales1], 2); assert.equal(c[users.sales2], 2);
  const runs = (await q(`SELECT count(*)::int n FROM job_runs WHERE job='daily_lead_distribution'`)).rows[0].n;
  await supertest(app).get('/login'); await new Promise(s => setTimeout(s, 300));
  assert.equal((await q(`SELECT count(*)::int n FROM job_runs WHERE job='daily_lead_distribution'`)).rows[0].n, runs); // لا تكرار
});
