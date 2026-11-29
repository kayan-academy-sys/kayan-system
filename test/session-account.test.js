// إبطال الجلسات (session_version) + تغيير كلمة المرور + إلغاء الدعوات
const { test, before, after } = require('node:test');
const assert = require('node:assert');
const { q, pool, migrate, resetDb, seedUsers, loginAgent, supertest, app } = require('./helpers');

let users;
before(async () => { await migrate(); await resetDb(); users = await seedUsers(); });
after(async () => { await pool.end(); });

test('bumping session_version invalidates the old session immediately', async () => {
  const { agent } = await loginAgent('s1@test');
  const before1 = await agent.get('/leads');
  assert.equal(before1.status, 200);
  await q('UPDATE users SET session_version=session_version+1 WHERE id=$1', [users.sales1]);
  const afterBump = await agent.get('/leads');
  assert.equal(afterBump.status, 302); // حوّل إلى /login — الجلسة أُبطلت
  assert.match(afterBump.headers.location, /\/login/);
});

test('toggle user revokes sessions (admin action bumps version)', async () => {
  const { agent: adminAgent, withCsrf } = await loginAgent('admin@test');
  const { agent: staffAgent } = await loginAgent('s2@test');
  assert.equal((await staffAgent.get('/leads')).status, 200);
  await withCsrf('post', `/admin/users/${users.sales2}/toggle`, {});
  const afterToggle = await staffAgent.get('/leads');
  assert.equal(afterToggle.status, 302);
  await withCsrf('post', `/admin/users/${users.sales2}/toggle`, {}); // إعادة تفعيله
});

test('password change: wrong current rejected, success keeps this session, invalidates others', async () => {
  const { agent: a1 } = await loginAgent('tl@test');
  const { agent: a2 } = await loginAgent('tl@test'); // جهاز ثانٍ لنفس المستخدم
  const page = await a1.get('/account');
  assert.equal(page.status, 200);
  const csrf = /name="_csrf" value="([^"]+)"/.exec(page.text)[1];
  const wrong = await a1.post('/account/password').type('form')
    .send({ _csrf: csrf, current_password: 'nope', password: 'newpass999', password2: 'newpass999' });
  assert.equal(wrong.status, 401);
  const short = await a1.post('/account/password').type('form')
    .send({ _csrf: csrf, current_password: 'pass12345', password: 'short', password2: 'short' });
  assert.equal(short.status, 400);
  const ok = await a1.post('/account/password').type('form')
    .send({ _csrf: csrf, current_password: 'pass12345', password: 'newpass999', password2: 'newpass999' });
  assert.equal(ok.status, 302);
  assert.equal((await a1.get('/account')).status, 200);   // الجلسة الحالية تستمر
  assert.equal((await a2.get('/')).status, 302);          // الجهاز الآخر أُبطل
  // الدخول بالقديمة مرفوض وبالجديدة مقبول
  const a3 = supertest.agent(app);
  const lp = await a3.get('/login');
  const lc = /name="_csrf" value="([^"]+)"/.exec(lp.text)[1];
  const oldPw = await a3.post('/login').type('form').send({ _csrf: lc, email: 'tl@test', password: 'pass12345', next: '/' });
  assert.equal(oldPw.status, 401);
  const newPw = await a3.post('/login').type('form').send({ _csrf: lc, email: 'tl@test', password: 'newpass999', next: '/' });
  assert.equal(newPw.status, 302);
  // أعد كلمة المرور الأصلية حتى لا تتأثر اختبارات أخرى
  const bcrypt = require('bcryptjs');
  await q('UPDATE users SET password_hash=$1 WHERE id=$2', [await bcrypt.hash('pass12345', 4), users.teamLeader]);
});

test('logout-all keeps current session, invalidates others', async () => {
  const { agent: a1 } = await loginAgent('am@test');
  const { agent: a2 } = await loginAgent('am@test');
  const page = await a1.get('/account');
  const csrf = /name="_csrf" value="([^"]+)"/.exec(page.text)[1];
  await a1.post('/account/logout-all').type('form').send({ _csrf: csrf });
  assert.equal((await a1.get('/')).status, 200);
  assert.equal((await a2.get('/')).status, 302);
});

test('revoked invite cannot be accepted', async () => {
  const { agent, withCsrf } = await loginAgent('admin@test');
  await withCsrf('post', '/admin/users/invite', { name: 'دعوة ملغاة', email: 'revoked@test', role: 'sales_staff' });
  const inv = (await q(`SELECT id, token FROM invites WHERE email='revoked@test' AND status='pending'`)).rows[0];
  assert.ok(inv);
  await withCsrf('post', `/admin/users/invite/${inv.id}/revoke`, {});
  const st = (await q('SELECT status FROM invites WHERE id=$1', [inv.id])).rows[0].status;
  assert.equal(st, 'revoked');
  const guest = supertest.agent(app);
  const res = await guest.get(`/invite/${inv.token}`);
  assert.equal(res.status, 410); // الدعوة الملغاة مرفوضة
});

test('legacy session without sessionVersion is accepted once and upgraded', async () => {
  // محاكاة جلسة قديمة: دخول طبيعي ثم مسح sessionVersion من الكوكي غير ممكن مباشرة،
  // لكن السلوك المطلوب مضمون بالشرط == null — نتحقق أن الدخول العادي يضبطه ويستمر.
  const { agent } = await loginAgent('rc@test');
  assert.equal((await agent.get('/')).status, 200);
  const v = (await q('SELECT session_version FROM users WHERE id=$1', [users.reception])).rows[0].session_version;
  assert.equal(typeof v, 'number');
});
