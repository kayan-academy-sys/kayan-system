// فاتورة المصروف: رفع صورة/PDF، رفض الأنواع الغلط والحجم الكبير، العرض والتحميل، والإلغاء بيحتفظ بالملف
const { test, before, after } = require('node:test');
const assert = require('node:assert');
const { q, pool, migrate, resetDb, seedUsers, loginAgent } = require('./helpers');

const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(200, 7)]);
const PDF = Buffer.concat([Buffer.from('%PDF-1.4\n'), Buffer.alloc(200, 65)]);
before(async () => { await migrate(); await resetDb(); await seedUsers(); });
after(async () => { await pool.end(); });

async function post(email, path, fields, file) {
  const { agent } = await loginAgent(email);
  const p = await agent.get('/accounting/expenses');
  const csrf = /name="_csrf" value="([^"]+)"/.exec(p.text)[1];
  let r = agent.post(path + '?_csrf=' + encodeURIComponent(csrf));
  for (const [k, v] of Object.entries(fields)) r = r.field(k, v);
  if (file) r = r.attach('receipt', file.buf, file.name);
  return { res: await r, agent, csrf };
}
const base = async () => ({ type_id: String((await q('SELECT id FROM expense_types LIMIT 1')).rows[0].id), amount: '150.50', expense_date: '2026-12-01', account_id: String((await q('SELECT id FROM financial_accounts LIMIT 1')).rows[0].id), notes: 'تجربة' });

test('expense with png receipt: saved, viewable, downloadable, kept after void', async () => {
  const { res, agent } = await post('as@test', '/accounting/expenses', await base(), { buf: PNG, name: 'فاتورة الكهرباء.png' });
  assert.equal(res.status, 302);
  const e = (await q('SELECT e.id, f.mime, f.size, f.filename FROM expenses e JOIN expense_files f ON f.expense_id=e.id ORDER BY e.id DESC LIMIT 1')).rows[0];
  assert.equal(e.mime, 'image/png'); assert.equal(e.size, PNG.length);
  const v = await agent.get('/accounting/expenses/' + e.id + '/receipt').buffer(true).parse((r, cb) => { const c = []; r.on('data', d => c.push(d)); r.on('end', () => cb(null, Buffer.concat(c))); });
  assert.equal(v.status, 200); assert.equal(v.headers['content-type'], 'image/png'); assert.ok(v.body.equals(PNG));
  assert.match(v.headers['content-disposition'], /^inline/);
  const d = await agent.get('/accounting/expenses/' + e.id + '/receipt?dl=1');
  assert.match(d.headers['content-disposition'], /^attachment/);
  assert.equal((await agent.get('/accounting/expenses/' + e.id)).status, 200);
  // الإلغاء بصلاحية المدير يبقي الملف
  const { agent: am } = await loginAgent('am@test');
  const pg = await am.get('/accounting/expenses'); const csrf = /name="_csrf" value="([^"]+)"/.exec(pg.text)[1];
  await am.post('/accounting/expenses/' + e.id + '/void').type('form').send({ _csrf: csrf, reason: 'تجربة' });
  assert.equal((await q('SELECT status FROM expenses WHERE id=$1', [e.id])).rows[0].status, 'voided');
  assert.equal((await q('SELECT count(*)::int AS n FROM expense_files WHERE expense_id=$1', [e.id])).rows[0].n, 1);
  assert.equal((await am.get('/accounting/expenses/' + e.id + '/receipt')).status, 200);
});

test('expense without file still saves; pdf accepted; later attach works once', async () => {
  const b = await base();
  assert.equal((await post('as@test', '/accounting/expenses', b)).res.status, 302);
  const id = (await q('SELECT id FROM expenses ORDER BY id DESC LIMIT 1')).rows[0].id;
  assert.equal((await q('SELECT count(*)::int AS n FROM expense_files WHERE expense_id=$1', [id])).rows[0].n, 0);
  const a1 = await post('as@test', '/accounting/expenses/' + id + '/receipt', {}, { buf: PDF, name: 'inv.pdf' });
  assert.equal(a1.res.status, 302);
  assert.equal((await q('SELECT mime FROM expense_files WHERE expense_id=$1', [id])).rows[0].mime, 'application/pdf');
  const a2 = await post('as@test', '/accounting/expenses/' + id + '/receipt', {}, { buf: PDF, name: 'inv2.pdf' });
  assert.equal(a2.res.status, 409);
});

test('rejects wrong type (renamed exe/html), oversize, and roles without access', async () => {
  const b = await base();
  const bad = await post('as@test', '/accounting/expenses', b, { buf: Buffer.from('<script>alert(1)</script>'), name: 'x.png' });
  assert.equal(bad.res.status, 400);
  const big = await post('as@test', '/accounting/expenses', b, { buf: Buffer.alloc(10 * 1024 * 1024 + 10, 1), name: 'big.png' });
  assert.equal(big.res.status, 400);
  const before = (await q('SELECT count(*)::int AS n FROM expenses')).rows[0].n;
  const rc = await loginAgent('rc@test');
  const r = await rc.agent.get('/accounting/expenses/1/receipt');
  assert.equal(r.status, 403);
  assert.equal((await q('SELECT count(*)::int AS n FROM expenses')).rows[0].n, before);
});
