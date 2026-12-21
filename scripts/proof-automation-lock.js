// إثبات قفل التشغيل: تشغيلان متزامنان، تشغيل مفرد، وسلوك القفل بعد موت العملية.
const { pool } = require('../src/db');
const { runAll } = require('../src/lib/automation');

function summarize(r) {
  if (!r || typeof r !== 'object') return String(r);
  if (r.skipped) return { skipped: r.skipped };
  return Object.keys(r);
}

(async () => {
  let failures = 0;
  const check = (ok, label, extra) => {
    console.log((ok ? 'PASS ' : 'FAIL ') + label + (extra ? ' :: ' + JSON.stringify(extra) : ''));
    if (!ok) failures++;
  };

  // 1) تشغيلان في نفس اللحظة: واحد يشتغل والتاني يتخطى
  const [a, b] = await Promise.all([runAll(), runAll()]);
  const skipped = [a, b].filter(r => r && r.skipped === 'already_running');
  const worked = [a, b].filter(r => r && !r.skipped);
  check(skipped.length === 1, 'concurrent runs: exactly one skipped', { a: summarize(a), b: summarize(b) });
  check(worked.length === 1 && Object.keys(worked[0]).length === 8, 'concurrent runs: the other ran all 8 jobs', worked[0] ? Object.keys(worked[0]).length : null);

  // 2) تشغيل مفرد بعد كده لازم يكمل الـ8 مهام والقفل يتفك
  const single = await runAll();
  check(single && !single.skipped && Object.keys(single).length === 8, 'single run after: 8 jobs, lock released', summarize(single));

  // 3) موت العملية وهي ماسكة القفل: نفك القفل بإنهاء الجلسة من برّه، والتشغيل اللي بعده يكمل
  const holder = await pool.connect();
  await holder.query('SELECT pg_advisory_lock(170133, 7)');
  const pid = (await holder.query('SELECT pg_backend_pid() AS pid')).rows[0].pid;
  const blocked = await runAll();
  check(blocked && blocked.skipped === 'already_running', 'while a session holds the lock: run is skipped', summarize(blocked));
  const killer = await pool.connect(); // جلسة تانية تنهي الجلسة الماسكة (موت مفاجئ للعملية)
  await killer.query('SELECT pg_terminate_backend($1)', [pid]);
  killer.release();
  try { await holder.query('SELECT 1'); } catch (_) { /* الجلسة الماسكة ماتت زي ما هو متوقع */ }
  holder.release(true);
  await new Promise(r => setTimeout(r, 500));
  const afterCrash = await runAll();
  check(afterCrash && !afterCrash.skipped && Object.keys(afterCrash).length === 8, 'after the lock holder dies: next run proceeds (no stuck lock)', summarize(afterCrash));

  await pool.end();
  console.log(failures === 0 ? 'ALL CHECKS PASSED' : failures + ' CHECK(S) FAILED');
  process.exit(failures === 0 ? 0 : 1);
})().catch(e => { console.error('PROOF ERROR', e); process.exit(2); });
