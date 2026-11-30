// الجلسة المنزلقة: الكوكي يتجدد للمستخدم النشط (مرة كل ساعة)، ولا يتجدد خلال نفس الساعة
const { test, before, after } = require('node:test');
const assert = require('node:assert');
const Keygrip = require('keygrip');
const { q, pool, migrate, resetDb, seedUsers, supertest, app } = require('./helpers');
let users;
before(async () => { await migrate(); await resetDb(); users = await seedUsers(); });
after(async () => { await pool.end(); });
function cookieFor(sess) {
  const kg = new Keygrip(['test-secret']);
  const val = Buffer.from(JSON.stringify(sess)).toString('base64');
  return `kayan_sid=${val}; kayan_sid.sig=${kg.sign('kayan_sid=' + val)}`;
}
test('stale-hour session gets a fresh cookie; same-hour session does not; idle/invalid still rejected', async () => {
  const ver = (await q('SELECT session_version v FROM users WHERE id=$1', [users.sales1])).rows[0].v;
  const base = { userId: users.sales1, sessionVersion: ver, csrf: 'abc' };
  const old = await supertest(app).get('/account').set('Cookie', cookieFor({ ...base, t: Math.floor(Date.now() / 3600000) - 5 }));
  assert.equal(old.status, 200);
  assert.ok((old.headers['set-cookie'] || []).some(c => c.startsWith('kayan_sid=')), 'cookie refreshed');
  const same = await supertest(app).get('/account').set('Cookie', cookieFor({ ...base, t: Math.floor(Date.now() / 3600000) }));
  assert.equal(same.status, 200);
  assert.ok(!(same.headers['set-cookie'] || []).some(c => c.startsWith('kayan_sid=')), 'no refresh in same hour');
  // مستخدم أُبطلت جلسته لا يتجدد
  const bad = await supertest(app).get('/account').set('Cookie', cookieFor({ ...base, sessionVersion: ver + 99, t: 1 }));
  assert.equal(bad.status, 302);
});
