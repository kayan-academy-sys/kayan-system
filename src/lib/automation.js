// محرك الأتمتة الداخلي: مهام مجدولة بدون n8n
const { q, pool } = require('../db');
const { getSetting } = require('./settings');
const { notify, notifyRole } = require('./notify');
const { ACTIVE_SQL } = require('./lead-status');
const { addEvent } = require('./customer-events');

async function runJob(name, fn) {
  const { rows } = await q('INSERT INTO job_runs (job, status) VALUES ($1, $2) RETURNING id', [name, 'success']);
  const runId = rows[0].id;
  try {
    const details = await fn();
    await q(`UPDATE job_runs SET status='success', details=$2, finished_at=now() WHERE id=$1`, [runId, JSON.stringify(details || {})]);
    return { ok: true, details };
  } catch (e) {
    await q(`UPDATE job_runs SET status='error', details=$2, finished_at=now() WHERE id=$1`, [runId, JSON.stringify({ error: e.message })]);
    console.error('job failed', name, e);
    return { ok: false, error: e.message };
  }
}

// 1) تذكير بمواعيد المتابعة المستحقة والمتأخرة
async function followupReminders() {
  return runJob('followup_reminders', async () => {
    const { rows } = await q(`
      SELECT l.id, l.assigned_to, c.name AS customer_name, l.next_follow_up_at
      FROM leads l JOIN customers c ON c.id=l.customer_id
      WHERE l.status IN (${ACTIVE_SQL})
        AND l.next_follow_up_at IS NOT NULL AND l.next_follow_up_at <= now() + interval '6 hours'
        AND l.assigned_to IS NOT NULL
        AND NOT EXISTS (SELECT 1 FROM notifications n WHERE n.user_id=l.assigned_to AND n.type='follow_up'
                        AND n.link=('/leads/' || l.id) AND n.created_at > now() - interval '12 hours')`);
    for (const r of rows) {
      await notify(r.assigned_to, 'follow_up', 'موعد متابعة مستحق', `العميل ${r.customer_name} لديه موعد متابعة الآن.`, `/leads/${r.id}`);
    }
    return { notified: rows.length };
  });
}

// 2) تحويل العملاء بعد انقضاء مدة الإسناد دون حجز (90 يومًا افتراضيًا)
async function reassignStaleLeads() {
  return runJob('reassign_stale_leads', async () => {
    const days = parseInt(await getSetting('lead_reassign_days', 90), 10);
    const exempt = await getSetting('reassign_exempt_statuses', ['closed_lost']);
    const { rows: stale } = await q(`
      SELECT l.*, c.name AS customer_name FROM leads l JOIN customers c ON c.id=l.customer_id
      WHERE l.assigned_to IS NOT NULL
        AND l.assigned_at < now() - ($1 || ' days')::interval
        AND NOT (l.status = ANY($2::text[]))
        AND l.status IN (${ACTIVE_SQL})
        AND NOT EXISTS (SELECT 1 FROM notifications n WHERE n.type='reassign_skip' AND n.link=('/leads/'||l.id) AND n.created_at > now() - interval '1 day')
      `, [String(days), exempt]);
    const { rows: staff } = await q(`
      SELECT u.id, (SELECT count(*) FROM leads l WHERE l.assigned_to=u.id AND l.status IN (${ACTIVE_SQL})) AS load
      FROM users u WHERE (u.role IN ('sales_staff','sales_team_leader') OR u.extra_roles && ARRAY['sales_staff','sales_team_leader']::text[]) AND u.active=TRUE
        AND EXISTS (SELECT 1 FROM staff_presence sp WHERE sp.user_id=u.id AND sp.work_date=current_date AND sp.present=TRUE)
      ORDER BY load ASC`);
    let moved = 0;
    for (const lead of stale) {
      const candidates = staff.filter(s => s.id !== lead.assigned_to);
      if (!candidates.length) {
        await notifyRole('sales_manager', 'reassign_skip', 'عميل متجاوز للمدة بدون بديل', `العميل ${lead.customer_name} تجاوز ${days} يومًا دون حجز ولا يوجد موظف حاضر بديل.`, `/leads/${lead.id}`);
        continue;
      }
      const nextStaff = candidates[0];
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        await client.query(`UPDATE leads SET assigned_to=$1, assigned_at=now(), updated_at=now() WHERE id=$2`, [nextStaff.id, lead.id]);
        await client.query(`INSERT INTO lead_assignments (lead_id, from_user_id, to_user_id, assigned_by, reason) VALUES ($1,$2,$3,NULL,$4)`,
          [lead.id, lead.assigned_to, nextStaff.id, `تحويل تلقائي بعد ${days} يومًا دون حجز`]);
        await client.query(`INSERT INTO notifications (user_id, type, title, body, link) VALUES ($1,'reassign',$2,$3,$4)`,
          [nextStaff.id, 'عميل محوّل إليك', `تم تحويل العميل ${lead.customer_name} إليك تلقائيًا بعد ${days} يومًا دون حجز. راجع تاريخه السابق مع الموظف السابق.`, `/leads/${lead.id}`]);
        await client.query('COMMIT');
        nextStaff.load++;
        moved++;
      } catch (e) { await client.query('ROLLBACK'); throw e; } finally { client.release(); }
    }
    return { stale: stale.length, moved };
  });
}

// 3) تنبيه الأقساط المستحقة اليوم والمتأخرة
async function installmentAlerts() {
  return runJob('installment_alerts', async () => {
    const { rows } = await q(`
      SELECT i.id, i.due_date, i.amount, cu.name AS customer_name,
        i.due_date < current_date AS overdue
      FROM installments i
      JOIN installment_plans p ON p.id=i.plan_id
      JOIN sales_orders o ON o.id=p.order_id AND o.status='approved'
      JOIN customers cu ON cu.id=o.customer_id
      WHERE i.status='pending' AND i.due_date <= current_date + 1
        AND (SELECT COALESCE(sum(pay.amount),0) FROM payments pay WHERE pay.installment_id=i.id AND pay.status='active') < i.amount
        AND NOT EXISTS (SELECT 1 FROM notifications n WHERE n.type='installment_due' AND n.link=('/accounting/installments#i' || i.id) AND n.created_at::date=current_date)`);
    let count = 0;
    for (const r of rows) {
      const {rows:us}=await q("SELECT id FROM users WHERE active=TRUE AND (role IN ('accounting_manager','accounting_staff','follow_up','general_supervisor') OR extra_roles && ARRAY['accounting_manager','accounting_staff','follow_up','general_supervisor']::text[])");
      for(const u of us){await notify(u.id,'installment_due',r.overdue?'قسط متأخر':'قسط مستحق قريبًا',`${r.customer_name}: قسط بقيمة ${r.amount} ج.م`, '/accounting/installments#i'+r.id);count++;}

    }
    return { alerts: count };
  });
}

// 4) المجموعات التي قاربت على الاكتمال
async function groupFullnessAlerts() {
  return runJob('group_fullness', async () => {
    const threshold = parseInt(await getSetting('nearly_full_threshold', 3), 10);
    const { rows } = await q(`
      SELECT g.id, g.name, g.capacity,
        (SELECT count(*) FROM enrollments e WHERE e.group_id=g.id AND e.status='active') AS booked
      FROM groups g WHERE g.status IN ('open','nearly_full')`);
    let changed = 0;
    for (const g of rows) {
      const avail = g.capacity - g.booked;
      let target = null;
      if (avail <= 0) target = 'full';
      else if (avail <= threshold) target = 'nearly_full';
      if (target && target !== g.status) {
        await q('UPDATE groups SET status=$1 WHERE id=$2', [target, g.id]);
        if (target === 'nearly_full') await notifyRole('follow_up', 'group_nearly_full', 'مجموعة قاربت على الاكتمال', `المجموعة ${g.name}: متبقي ${avail} أماكن فقط.`, `/groups/${g.id}`); await notifyRole('course_manager', 'group_nearly_full', 'مجموعة قاربت على الاكتمال', `المجموعة ${g.name}: متبقي ${avail} أماكن فقط.`, `/groups/${g.id}`);
        changed++;
      }
    }
    return { changed };
  });
}

// 5) التوزيع اليومي: بعد 4 م (القاهرة) كل عميل منتظر بلا مسؤول يُوزَّع على الحاضرين. آمن للتكرار.
async function dailyLeadDistribution() {
  const { distributeLeads, afterCutoff } = require('./distribute');
  if (!(await afterCutoff())) return { skipped: 'before_cutoff' };
  return runJob('daily_lead_distribution', async () => distributeLeads(null, null, 'توزيع يومي'));
}


// 6) تسجيل تلقائي: «العميل خلص المجموعة» — يُكتب في تايم لاين العميل من غير ما حد يفتكر
async function groupCompletionEvents() {
  return runJob('group_completion_events', async () => {
    const { rows } = await q(`
      SELECT g.id AS group_id, g.name AS group_name, co.name AS course_name, e.customer_id
      FROM groups g
      JOIN enrollments e ON e.group_id=g.id AND e.status='active'
      LEFT JOIN courses co ON co.id=g.course_id
      WHERE g.status='finished'
        AND NOT EXISTS (SELECT 1 FROM customer_events ce WHERE ce.source='auto' AND ce.source_ref='group_finished:'||g.id||':'||e.customer_id)`);
    let count = 0;
    for (const r of rows) {
      const id = await addEvent({
        customerId: r.customer_id, kind: 'group_finished',
        title: 'خلص المجموعة: ' + r.group_name,
        body: (r.course_name ? r.course_name + ' — ' : '') + 'اتسجل تلقائيًا عند انتهاء المجموعة',
        source: 'auto', sourceRef: 'group_finished:' + r.group_id + ':' + r.customer_id
      });
      if (id) count++;
    }
    return { events: count };
  });
}

// 7) تسجيل تلقائي: غياب متكرر (غيابين ورا بعض على الأقل) — إشارة إن العميل «محضرش النص التاني»
async function attendanceGapEvents() {
  return runJob('attendance_gap_events', async () => {
    const { rows } = await q(`
      WITH last_sessions AS (
        SELECT s.id, s.group_id, s.session_date,
               row_number() OVER (PARTITION BY s.group_id ORDER BY s.session_date DESC) AS rn
        FROM sessions s WHERE s.status='done'
      ),
      absences AS (
        SELECT a.enrollment_id, e.customer_id, e.group_id, count(*)::int AS n
        FROM attendance a
        JOIN enrollments e ON e.id=a.enrollment_id
        JOIN last_sessions ls ON ls.id=a.session_id AND ls.rn <= 4
        WHERE a.status IN ('absent','late')
        GROUP BY 1,2,3 HAVING count(*) >= 2
      )
      SELECT ab.customer_id, ab.group_id, ab.n, g.name AS group_name
      FROM absences ab JOIN groups g ON g.id=ab.group_id
      WHERE NOT EXISTS (SELECT 1 FROM customer_events ce WHERE ce.source='auto' AND ce.source_ref='attendance_gap:'||ab.group_id||':'||ab.customer_id)`);
    let count = 0;
    for (const r of rows) {
      const id = await addEvent({
        customerId: r.customer_id, kind: 'note_negative',
        title: 'غياب متكرر في ' + r.group_name,
        body: r.n + ' غياب/تأخير في آخر المحاضرات — اتسجل تلقائيًا من الحضور',
        source: 'auto', sourceRef: 'attendance_gap:' + r.group_id + ':' + r.customer_id
      });
      if (id) count++;
    }
    return { events: count };
  });
}

// 8) تسجيل تلقائي: مشكلة تحصيل — قسط متأخر أكتر من 7 أيام
async function collectionIssueEvents() {
  return runJob('collection_issue_events', async () => {
    const { rows } = await q(`
      SELECT i.id AS installment_id, i.amount, i.due_date, o.customer_id, cu.name AS customer_name
      FROM installments i
      JOIN installment_plans p ON p.id=i.plan_id
      JOIN sales_orders o ON o.id=p.order_id
      JOIN customers cu ON cu.id=o.customer_id
      WHERE i.status='pending' AND o.status='approved'
        AND i.due_date < current_date - interval '7 days'
        AND (SELECT COALESCE(sum(pay.amount),0) FROM payments pay WHERE pay.installment_id=i.id AND pay.status='active') < i.amount
        AND NOT EXISTS (SELECT 1 FROM customer_events ce WHERE ce.source='auto' AND ce.source_ref='collection:'||i.id)`);
    let count = 0;
    for (const r of rows) {
      const id = await addEvent({
        customerId: r.customer_id, kind: 'collection_issue',
        title: 'مشكلة تحصيل: قسط متأخر',
        body: 'قسط بقيمة ' + Number(r.amount).toLocaleString('ar-EG') + ' ج.م مستحق من ' + String(r.due_date).slice(0, 10),
        source: 'auto', sourceRef: 'collection:' + r.installment_id
      });
      if (id) count++;
    }
    return { events: count };
  });
}

const JOBS = { daily_lead_distribution: dailyLeadDistribution, followup_reminders: followupReminders, reassign_stale_leads: reassignStaleLeads, installment_alerts: installmentAlerts, group_fullness: groupFullnessAlerts, group_completion_events: groupCompletionEvents, attendance_gap_events: attendanceGapEvents, collection_issue_events: collectionIssueEvents };

// قفل تشغيل واحد: يمنع تشغيلين متزامنين (إعادة محاولة من الـcron أو الجدول الداخلي)
// من تكرار نفس الشغل. القفل على مستوى الجلسة، فلو العملية ماتت بيتفك لوحده.
async function runAll() {
  const client = await pool.connect();
  try {
    const { rows } = await client.query('SELECT pg_try_advisory_lock(170133, 7) AS ok');
    if (!rows[0].ok) return { skipped: 'already_running' };
    try {
      const results = {};
      for (const [name, fn] of Object.entries(JOBS)) results[name] = await fn();
      return results;
    } finally {
      await client.query('SELECT pg_advisory_unlock(170133, 7)');
    }
  } finally {
    client.release();
  }
}

// تشغيل كسول: على استضافة تنام، أول طلب بعد 4 م (أي دخول أو فتح صفحة أو سحب شيت) يشغّل التوزيع اليومي.
// بلا ping خارجي. محمي بحد أدنى 2 دقيقة بين محاولتين وبمنع التكرار المتزامن. لا يعمل إن لم يصحُ الخادم أصلًا.
let lazyLast = 0, lazyBusy = false;
async function lazyDailyDistribution(force) {
  const now = Date.now();
  if (lazyBusy || (!force && now - lazyLast < 2 * 60 * 1000)) return;
  lazyLast = now; lazyBusy = true;
  try {
    const { afterCutoff } = require('./distribute');
    if (!(await afterCutoff())) return;
    const { rows } = await q(`SELECT count(*)::int AS n FROM leads WHERE assigned_to IS NULL AND status='new'`);
    if (rows[0].n > 0) await dailyLeadDistribution();
  } catch (e) { console.error('lazy distribution failed', e.message); }
  finally { lazyBusy = false; }
}
function lazyMiddleware(req, res, next) {
  if (!req.path.startsWith('/static') && req.path !== '/health') lazyDailyDistribution().catch(() => {});
  next();
}

let timer = null;
function startScheduler() {
  if (timer) return;
  // يعمل كل 15 دقيقة داخل العملية
  timer = setInterval(() => { runAll().catch(e => console.error('scheduler error', e)); }, 15 * 60 * 1000);
  timer.unref?.();
  setTimeout(() => runAll().catch(() => {}), 30 * 1000).unref?.();
  console.log('automation scheduler started (15 min interval)');
}

module.exports = { JOBS, runAll, runJob, startScheduler, lazyDailyDistribution, lazyMiddleware, lazyReset: () => { lazyLast = 0; } };
