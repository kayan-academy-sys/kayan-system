// دفعة 7: الحضور التلقائي عند الدخول — معطّل افتراضيًا، يعمل فقط بإعداد صريح
const { test, before, after } = require('node:test');
const assert = require('node:assert');
const { q, pool, migrate, resetDb, seedUsers, loginAgent } = require('./helpers');

let users;
before(async () => { await migrate(); await resetDb(); users = await seedUsers(); });
after(async () => { await pool.end(); });

const presenceToday = (uid) => q('SELECT count(*)::int n FROM staff_presence WHERE user_id=$1 AND work_date=current_date AND present=true', [uid]).then(r => r.rows[0].n);

test('default (no setting): login records no presence', async () => {
  await loginAgent('s1@test');
  assert.equal(await presenceToday(users.sales1), 0);
});

test('setting explicitly false: login records no presence', async () => {
  await q(`INSERT INTO settings(key,value) VALUES ('auto_presence_on_login','false'::jsonb) ON CONFLICT (key) DO UPDATE SET value='false'::jsonb`);
  await loginAgent('s2@test');
  assert.equal(await presenceToday(users.sales2), 0);
});

test('setting true: sales staff login records presence once; managers and non-sales do not', async () => {
  await q(`INSERT INTO settings(key,value) VALUES ('auto_presence_on_login','true'::jsonb) ON CONFLICT (key) DO UPDATE SET value='true'::jsonb`);
  await loginAgent('s1@test');
  assert.equal(await presenceToday(users.sales1), 1);
  await loginAgent('s1@test'); // دخول ثانٍ: لا صف مكرر
  assert.equal(await presenceToday(users.sales1), 1);
  await loginAgent('am@test'); // حسابات: لا حضور
  assert.equal(await presenceToday(users.accManager), 0);
  await loginAgent('sm@test'); // مدير مبيعات ليس ضمن التوزيع اليومي
  assert.equal(await presenceToday(users.salesManager), 0);
  // الحضور اليدوي لا يتعارض: نفس الصف يُحدَّث ولا يتكرر
  await loginAgent('tl@test');
  assert.equal(await presenceToday(users.teamLeader), 1);
});

test('admin settings form toggles the flag', async () => {
  const { withCsrf } = await loginAgent('admin@test');
  await withCsrf('post', '/admin/settings', { lead_reassign_days: '90', nearly_full_threshold: '3', academy_phone: '01000000000', auto_presence_on_login: 'on' });
  let v = (await q(`SELECT value FROM settings WHERE key='auto_presence_on_login'`)).rows[0].value;
  assert.equal(v, true);
  await withCsrf('post', '/admin/settings', { lead_reassign_days: '90', nearly_full_threshold: '3', academy_phone: '01000000000' });
  v = (await q(`SELECT value FROM settings WHERE key='auto_presence_on_login'`)).rows[0].value;
  assert.equal(v, false);
});
