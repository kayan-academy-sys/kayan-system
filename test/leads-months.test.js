// قائمة الفرص: بلا سقف 300، مجمّعة بالشهر، والصلاحيات كما هي (الموظف يرى فرصه فقط)
const { test, before, after } = require('node:test');
const assert = require('node:assert');
const { q, pool, migrate, resetDb, seedUsers, loginAgent } = require('./helpers');
let users;
before(async () => {
  await migrate(); await resetDb(); users = await seedUsers();
  await q(`INSERT INTO customers(name,phone) SELECT 'عميل شهري '||g,'0109'||lpad(g::text,7,'0') FROM generate_series(1,700) g`);
  // 700 فرصة: 350 للموظف 1 و350 للموظف 2؛ موزعة على الشهر الحالي ومنذ شهرين
  await q(`INSERT INTO leads(customer_id,source,status,assigned_to,created_by,created_at)
    SELECT c.id,'manual','new', CASE WHEN c.id%2=0 THEN $1::int ELSE $2::int END, $3::int,
      CASE WHEN c.id%7=0 THEN now()-interval '70 days' ELSE now() END FROM customers c`, [users.sales1, users.sales2, users.admin]);
});
after(async () => { await pool.end(); });
const rowsIn = (html) => (html.match(/href="\/leads\/\d+"/g) || []).length;

test('admin sees every lead of the month (no 300 cap) and can switch to all months', async () => {
  const { agent } = await loginAgent('admin@test');
  const cur = (await q(`SELECT count(*)::int n FROM leads WHERE to_char(created_at AT TIME ZONE 'Africa/Cairo','YYYY-MM')=to_char(now() AT TIME ZONE 'Africa/Cairo','YYYY-MM')`)).rows[0].n;
  assert.ok(cur > 300);
  assert.equal(rowsIn((await agent.get('/leads')).text), cur);
  assert.equal(rowsIn((await agent.get('/leads?month=all')).text), 700);
  const old = (await q(`SELECT to_char(created_at AT TIME ZONE 'Africa/Cairo','YYYY-MM') m, count(*)::int n FROM leads GROUP BY 1 ORDER BY 1 LIMIT 1`)).rows[0];
  assert.equal(rowsIn((await agent.get('/leads?month=' + old.m)).text), old.n);
});

test('salesperson still sees only own leads, now all of them, by month', async () => {
  const { agent } = await loginAgent('s1@test');
  const mine = (await q('SELECT count(*)::int n FROM leads WHERE assigned_to=$1 OR created_by=$1', [users.sales1])).rows[0].n;
  const all = await agent.get('/leads?month=all');
  assert.equal(rowsIn(all.text), mine);
  assert.ok(mine > 300 || mine > 0);
  const html = (await agent.get('/leads?month=all')).text;
  const ids = [...html.matchAll(/href="\/leads\/(\d+)"/g)].map(m => +m[1]);
  const others = (await q('SELECT id FROM leads WHERE id = ANY($1::int[]) AND assigned_to<>$2', [ids, users.sales1])).rowCount;
  assert.equal(others, 0);
});

test('search without month looks in all months; invalid month falls back safely', async () => {
  const { agent } = await loginAgent('admin@test');
  const old = (await q(`SELECT c.name FROM leads l JOIN customers c ON c.id=l.customer_id WHERE l.created_at < now()-interval '60 days' LIMIT 1`)).rows[0].name;
  const expected = (await q(`SELECT count(*)::int n FROM leads l JOIN customers c ON c.id=l.customer_id WHERE c.name ILIKE $1`, ['%' + old + '%'])).rows[0].n;
  assert.equal(rowsIn((await agent.get('/leads?q=' + encodeURIComponent(old))).text), expected);
  const oldOnly = (await q(`SELECT count(*)::int n FROM leads l JOIN customers c ON c.id=l.customer_id WHERE c.name=$1 AND l.created_at < now()-interval '60 days'`, [old])).rows[0].n;
  assert.equal(oldOnly, 1);
  assert.equal((await agent.get('/leads?month=%27%3BDROP')).status, 200);
});
