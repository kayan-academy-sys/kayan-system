// توزيع العملاء المحتملين على موظفي المبيعات الحاضرين بالتساوي
const { q, pool } = require('../db');
const { getSetting } = require('./settings');
const { notify } = require('./notify');

// وقت التوزيع اليومي بتوقيت القاهرة (إعداد lead_distribution_time، الافتراضي 16:00)
const DEFAULT_CUTOFF = '16:00';
async function afterCutoff(db) {
  const run = db ? db.query.bind(db) : q;
  let t = DEFAULT_CUTOFF;
  try {
    const r = await run(`SELECT value FROM settings WHERE key='lead_distribution_time'`);
    const v = r.rows[0] && r.rows[0].value;
    if (typeof v === 'string' && /^\d{1,2}:\d{2}$/.test(v)) t = v;
  } catch (_) { /* الافتراضي */ }
  const { rows } = await run(`SELECT ((now() AT TIME ZONE 'Africa/Cairo')::time >= $1::time) AS ok`, [t]);
  return rows[0].ok === true;
}

// الحاضرون اليوم، مرتبين بالعدالة: الأقل استلامًا للعملاء هذا الشهر (بتوقيت القاهرة) أولًا،
// ثم الأقل عملاء مفتوحين حاليًا، ثم الأقدم رقمًا.
async function presentSalesStaff(db) {
  const run = db ? db.query.bind(db) : q;
  const { rows } = await run(`
    SELECT u.id, u.name,
      (SELECT count(*) FROM lead_assignments la
         WHERE la.to_user_id=u.id
           AND (la.created_at AT TIME ZONE 'Africa/Cairo') >= date_trunc('month', now() AT TIME ZONE 'Africa/Cairo')) AS received,
      (SELECT count(*) FROM leads l WHERE l.assigned_to=u.id AND l.status IN ('new','no_action','no_answer','in_progress','need_follow_up')) AS load
    FROM users u
    WHERE (u.role IN ('sales_staff','sales_team_leader') OR u.extra_roles && ARRAY['sales_staff','sales_team_leader']::text[]) AND u.active=TRUE
      AND EXISTS (SELECT 1 FROM staff_presence sp WHERE sp.user_id=u.id AND sp.work_date=current_date AND sp.present=TRUE)
    ORDER BY received ASC, load ASC, u.id ASC`);
  rows.forEach(r => { r.received = Number(r.received); r.load = Number(r.load); });
  return rows;
}
const byFairness = (a, b) => a.received - b.received || a.load - b.load || a.id - b.id;

// توزيع قائمة من العملاء (أو كل غير المسندين) على الحاضرين
async function distributeLeads(leadIds, assignedBy, reason) {
  const enabled = await getSetting('lead_distribution_enabled', true);
  if (!enabled) return { moved: 0, message: 'التوزيع الآلي معطّل من الإعدادات' };
  const staff = await presentSalesStaff();
  if (!staff.length) return { moved: 0, message: 'لا يوجد موظفو مبيعات حاضرون اليوم' };
  let leadsQuery, params;
  if (leadIds && leadIds.length) {
    params = [leadIds];
    leadsQuery = `SELECT id, assigned_to FROM leads WHERE id = ANY($1::int[]) AND assigned_to IS NULL ORDER BY id`;
  } else {
    params = [];
    leadsQuery = `SELECT id, assigned_to FROM leads WHERE assigned_to IS NULL AND status='new' ORDER BY id`;
  }
  const { rows: leads } = await q(leadsQuery, params);
  const client = await pool.connect();
  let moved = 0;
  try {
    await client.query('BEGIN');
    await client.query('SELECT pg_advisory_xact_lock(170133,1)');
    for (const lead of leads) {
      const target = staff[0];
      await client.query('UPDATE leads SET assigned_to=$1, assigned_at=now(), updated_at=now() WHERE id=$2', [target.id, lead.id]);
      await client.query('INSERT INTO lead_assignments (lead_id, from_user_id, to_user_id, assigned_by, reason) VALUES ($1,$2,$3,$4,$5)',
        [lead.id, lead.assigned_to, target.id, assignedBy || null, reason || 'توزيع آلي']);
      await client.query(`INSERT INTO notifications (user_id, type, title, body, link) VALUES ($1,'lead_assigned','عميل جديد أُسند إليك','تم إسناد عميل جديد إليك ضمن التوزيع.', $2)`, [target.id, `/leads/${lead.id}`]);
      target.load++; target.received++;
      staff.sort(byFairness);
      moved++;
    }
    await client.query('COMMIT');
  } catch (e) { await client.query('ROLLBACK'); throw e; } finally { client.release(); }
  return { moved, staffCount: staff.length };
}

// إسناد تلقائي لعميل واحد عند إنشائه
// قبل وقت التوزيع اليومي (4 م القاهرة) ينتظر العميل بلا مسؤول ويوزّعه التوزيع اليومي؛ بعده يُسند فورًا للأعدل.
async function autoAssign(leadId, assignedBy) {
  const enabled = await getSetting('lead_distribution_enabled', true);
  if (!enabled) return null;
  if (!(await afterCutoff())) return null;
  const staff = await presentSalesStaff();
  if (!staff.length) return null;
  const target = staff[0];
  await q('UPDATE leads SET assigned_to=$1, assigned_at=now() WHERE id=$2', [target.id, leadId]);
  await q('INSERT INTO lead_assignments (lead_id, to_user_id, assigned_by, reason) VALUES ($1,$2,$3,$4)', [leadId, target.id, assignedBy || null, 'إسناد تلقائي عند الإنشاء']);
  await notify(target.id, 'lead_assigned', 'عميل جديد أُسند إليك', 'تم إسناد عميل جديد إليك تلقائيًا.', `/leads/${leadId}`);
  return target.id;
}

module.exports = { distributeLeads, autoAssign, presentSalesStaff, afterCutoff, byFairness };
