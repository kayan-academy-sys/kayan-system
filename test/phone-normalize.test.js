// دفعة 6أ: توحيد تطبيع الهاتف — وحدة normalizeEgPhone + الإدخال اليدوي بكل الصيغ
const { test, before, after } = require('node:test');
const assert = require('node:assert');
const { q, pool, migrate, resetDb, seedUsers, loginAgent } = require('./helpers');
const { normalizeEgPhone } = require('../src/lib/phone-extract');

let users;
before(async () => { await migrate(); await resetDb(); users = await seedUsers(); });
after(async () => { await pool.end(); });

test('normalizeEgPhone accepts every Egyptian format and rejects non-mobiles', () => {
  assert.equal(normalizeEgPhone('01012345678'), '01012345678');
  assert.equal(normalizeEgPhone('+201012345678'), '01012345678');
  assert.equal(normalizeEgPhone('00201012345678'), '01012345678');
  assert.equal(normalizeEgPhone('201012345678'), '01012345678');
  assert.equal(normalizeEgPhone('٠١٠١٢٣٤٥٦٧٨'), '01012345678'); // أرقام عربية
  assert.equal(normalizeEgPhone('۰۱۰۱۲۳۴۵۶۷۸'), '01012345678'); // أرقام فارسية
  assert.equal(normalizeEgPhone('010 1234 5678'), '01012345678'); // مسافات
  assert.equal(normalizeEgPhone('01212345678'), '01212345678'); // 012
  assert.equal(normalizeEgPhone('01512345678'), '01512345678'); // 015
  assert.equal(normalizeEgPhone('+15551234567'), null);  // أجنبي
  assert.equal(normalizeEgPhone('0101234'), null);       // ناقص
  assert.equal(normalizeEgPhone('0234567890'), null);    // خط أرضي
  assert.equal(normalizeEgPhone('abc'), null);
});

test('manual lead create normalizes Egyptian formats into one customer', async () => {
  const { withCsrf } = await loginAgent('s1@test');
  const r1 = await withCsrf('post', '/leads', { name: 'عميل تطبيع', phone: '+201055500001', source: 'manual' });
  assert.equal(r1.status, 302);
  const cust = (await q(`SELECT * FROM customers WHERE phone='01055500001'`)).rows[0];
  assert.ok(cust, 'stored normalized to 01... format');
  // نفس الرقم بأرقام عربية يجب أن يرتبط بنفس العميل لا أن ينشئ عميلًا ثانيًا
  const r2 = await withCsrf('post', '/leads', { name: 'عميل تطبيع', phone: '٠١٠٥٥٥٠٠٠٠١', source: 'manual' });
  assert.equal(r2.status, 302);
  const cnt = (await q(`SELECT count(*)::int n FROM customers WHERE phone='01055500001'`)).rows[0].n;
  assert.equal(cnt, 1);
  const leads = (await q('SELECT count(*)::int n FROM leads WHERE customer_id=$1', [cust.id])).rows[0].n;
  assert.equal(leads, 2);
});

test('foreign numbers are saved trimmed, garbage is rejected', async () => {
  const { withCsrf } = await loginAgent('s1@test');
  const r1 = await withCsrf('post', '/leads', { name: 'عميل أجنبي', phone: '+15551234567', source: 'manual' });
  assert.equal(r1.status, 302);
  assert.ok((await q(`SELECT id FROM customers WHERE phone='+15551234567'`)).rows[0]);
  const r2 = await withCsrf('post', '/leads', { name: 'عميل تالف', phone: 'abc!', source: 'manual' });
  assert.equal(r2.status, 400);
});

test('customer edit normalizes phone and blocks cross-format duplicates', async () => {
  await q(`INSERT INTO customers(name,phone) VALUES('أ','+201055500002')`);
  const other = (await q(`INSERT INTO customers(name,phone) VALUES('ب','01055577777') RETURNING id`)).rows[0].id;
  const { withCsrf } = await loginAgent('sm@test');
  // تعديل بصيغة دولية يُخزَّن مطبعًا
  let r = await withCsrf('post', `/customers/${other}/edit`, { name: 'ب', phone: '00201055577777', email: '', notes: '' });
  assert.equal(r.status, 302);
  assert.equal((await q('SELECT phone FROM customers WHERE id=$1', [other])).rows[0].phone, '01055577777');
  // تعديل إلى رقم يطابق عميلًا آخر بعد التطبيع يُرفض 409
  r = await withCsrf('post', `/customers/${other}/edit`, { name: 'ب', phone: '01055500002', email: '', notes: '' });
  assert.equal(r.status, 409);
});
