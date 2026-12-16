const express = require('express');
const { q, tx } = require('../db');
const { requireAuth, requireCap } = require('../middleware/auth');
const { audit } = require('../lib/audit');
const { can } = require('../lib/permissions');
const { autoAssign, distributeLeads, presentSalesStaff } = require('../lib/distribute');
const { FRESH_SQL, freshLeadsCount, invalidateFreshLeads } = require('../lib/fresh-leads');
const { addEvent, handoverSummary } = require('../lib/customer-events');
const { ACTIVE_SQL, WON_SQL, LOST_SQL, isValid: isValidStatus } = require('../lib/lead-status');

const router = express.Router();
router.use(requireAuth);

function toDigitsCount(s){ return String(s||'').replace(/[^0-9]/g,'').length; }

function scopeLeads(req) {
  // المشاهدة: الكل أو المسند إليه فقط
  if (can(req.user.roles, 'leads.view.all')) return { cond: '', params: [] };
  return { cond: 'AND (l.assigned_to=$1 OR l.created_by=$1)', params: [req.user.id] };
}

router.get('/', requireCap('leads.view.all', 'leads.view.own'), async (req, res) => {
  const { cond, params } = scopeLeads(req);
  const filters = []; 
  if (req.query.source) { params.push(req.query.source); filters.push(`l.source=$${params.length}`); }
  if (req.query.assigned) { params.push(req.query.assigned); filters.push(`l.assigned_to=$${params.length}`); }
  if (req.query.q) { params.push('%' + req.query.q.trim() + '%'); filters.push(`(c.name ILIKE $${params.length} OR c.phone ILIKE $${params.length})`); }
  if (req.query.followup === 'due') { filters.push(`l.next_follow_up_at IS NOT NULL AND l.next_follow_up_at <= now() AND l.status IN (${ACTIVE_SQL})`); }
  // «فريش ليدز»: لسه محدش سجّل عليها مكالمة
  if (req.query.fresh === '1') { filters.push(FRESH_SQL); }
  const MONTH_EXPR = `to_char(l.created_at AT TIME ZONE 'Africa/Cairo', 'YYYY-MM')`;
  // «كل الحالات»: نطاق وفلترة بدون فلتر الحالة عشان نعرف عدد كل حالة
  const whereNoStatus = 'WHERE TRUE ' + cond + (filters.length ? ' AND ' + filters.join(' AND ') : '');
  const paramsNoStatus = params.slice();
  if (req.query.status) { params.push(req.query.status); filters.push(`l.status=$${params.length}`); }
  const baseWhere = 'WHERE TRUE ' + cond + (filters.length ? ' AND ' + filters.join(' AND ') : '');
  const baseParams = params.slice();
  // أعداد الليدز لكل حالة (بنفس الصلاحية والتصفية) — فلتر سريع لكل حالة
  const statusCounts = (await q(`SELECT l.status, count(*)::int AS n
    FROM leads l JOIN customers c ON c.id=l.customer_id ${whereNoStatus} GROUP BY 1 ORDER BY 2 DESC`, paramsNoStatus)).rows;
  // الأشهر المتاحة مع عدد الفرص (بنفس نطاق الصلاحية والتصفية)
  const months = (await q(`SELECT ${MONTH_EXPR} AS m, count(*)::int AS n
    FROM leads l JOIN customers c ON c.id=l.customer_id ${baseWhere} GROUP BY 1 ORDER BY 1 DESC`, baseParams)).rows;
  // الشهر: YYYY-MM أو all. الافتراضي الشهر الحالي، وعند البحث بالاسم/الهاتف كل الأشهر
  const curMonth = (await q(`SELECT to_char(now() AT TIME ZONE 'Africa/Cairo', 'YYYY-MM') AS m`)).rows[0].m;
  let month = String(req.query.month || '');
  // البحث بالاسم/الهاتف أو اختيار حالة = كل الشهور (السيلز يشوف كل ليدز الحالة مع بعض)
  if (month !== 'all' && !/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) month = (req.query.q || req.query.status) ? 'all' : curMonth;
  // «فريش ليدز» قائمة مفتوحة مش شهرية: من غير تحديد شهر، اعرض كل الشهور
  if (req.query.fresh === '1' && !req.query.month) month = 'all';
  let where = baseWhere; const qParams = baseParams.slice();
  if (month !== 'all') { qParams.push(month); where += ` AND ${MONTH_EXPR}=$${qParams.length}`; }
  const { rows } = await q(`
    SELECT l.*, c.name AS customer_name, c.phone AS customer_phone, co.name AS course_name, u.name AS assigned_name,
      ${MONTH_EXPR} AS month_key,
      (l.next_follow_up_at IS NOT NULL AND l.next_follow_up_at <= now() AND l.status IN (${ACTIVE_SQL})) AS followup_due
    FROM leads l JOIN customers c ON c.id=l.customer_id
    LEFT JOIN courses co ON co.id=l.course_id LEFT JOIN users u ON u.id=l.assigned_to
    ${where} ORDER BY month_key DESC, followup_due DESC, l.id DESC`, qParams);
  const salesUsers = can(req.user.roles, 'leads.view.all')
    ? (await q(`SELECT id, name FROM users WHERE (role IN ('sales_manager','sales_team_leader','sales_staff') OR extra_roles && ARRAY['sales_manager','sales_team_leader','sales_staff']::text[]) AND active=TRUE ORDER BY name`)).rows : [];
  res.render('leads/index', { title: 'الليدز', nav: 'leads', rows, salesUsers, query: req.query, months, month, curMonth, statusCounts, freshCount: await freshLeadsCount(req.user) });
});

router.get('/new', requireCap('leads.create'), async (req, res) => {
  const courses = (await q(`SELECT * FROM courses WHERE status='active' ORDER BY name`)).rows;
  res.render('leads/new', { title: 'إضافة عميل محتمل', nav: 'leads', courses, error: null, old: {} });
});

router.post('/', requireCap('leads.create'), async (req, res) => {
  const { name, phone, email, course_id, source, notes } = req.body;
  const courses = (await q(`SELECT * FROM courses WHERE status='active' ORDER BY name`)).rows;
  if (!name || !phone || !source) {
    return res.status(400).render('leads/new', { title: 'إضافة عميل محتمل', nav: 'leads', courses, error: 'الاسم ورقم الهاتف والمصدر حقول إلزامية.', old: req.body });
  }
  const { normalizeEgPhone, phoneVariants } = require('../lib/phone-extract');
  // طبّع المصري إلى 01... واحفظ الأجنبي بعد trim كما هو؛ ارفض المدخل الذي لا يشبه رقمًا أصلًا
  const normPhone = normalizeEgPhone(phone);
  const cleanPhone = normPhone || String(phone).trim();
  if (!normPhone && toDigitsCount(cleanPhone) < 7) {
    return res.status(400).render('leads/new', { title: 'إضافة عميل محتمل', nav: 'leads', courses, error: 'رقم الهاتف غير صحيح: أدخل موبايلًا مصريًا (010/011/012/015) بأي صيغة، أو رقمًا أجنبيًا كاملًا.', old: req.body });
  }
  const variants = normPhone ? phoneVariants(normPhone) : [cleanPhone];
  const result = await tx(async (c) => {
    let customerId;
    const existing = await c.query('SELECT id, name FROM customers WHERE phone = ANY($1::text[]) ORDER BY id LIMIT 1', [variants]);
    if (existing.rowCount) {
      customerId = existing.rows[0].id;
    } else {
      const ins = await c.query('INSERT INTO customers (name, phone, email, created_by) VALUES ($1,$2,$3,$4) RETURNING id', [name.trim(), cleanPhone, email || null, req.user.id]);
      customerId = ins.rows[0].id;
    }
    // تنبيه تكرار: فرصة نشطة لنفس الكورس
    const dup = await c.query(`SELECT id FROM leads WHERE customer_id=$1 AND course_id IS NOT DISTINCT FROM $2 AND status NOT IN ('closed_lost',${WON_SQL})`, [customerId, course_id || null]);
    const lead = await c.query('INSERT INTO leads (customer_id, course_id, source, created_by, status) VALUES ($1,$2,$3,$4,$5) RETURNING id',
      [customerId, course_id || null, source, req.user.id, 'new']);
    return { customerId, leadId: lead.rows[0].id, existed: existing.rowCount > 0, dupOpen: dup.rowCount > 0 };
  });
  const assigned = await autoAssign(result.leadId, req.user.id);
  // أول سطر في تايم لاين العميل: الفرصة اتفتحت إمتى ومنين
  await addEvent({
    customerId: result.customerId, kind: 'lead_created',
    title: 'فرصة جديدة' + (courses.find(c => String(c.id) === String(course_id)) ? ': ' + courses.find(c => String(c.id) === String(course_id)).name : ''),
    body: 'المصدر: ' + (source || '—') + (result.existed ? ' · العميل كان موجود قبل كده' : ''),
    actorId: req.user.id, actorName: req.user.name, sourceRef: 'lead:' + result.leadId
  });
  await audit(req, 'lead_created', 'lead', result.leadId, { customerId: result.customerId, source, existed: result.existed, autoAssigned: !!assigned });
  const notice = [];
  if (result.existed) notice.push('تم ربط الفرصة بملف عميل موجود مسبقًا بنفس رقم الهاتف.');
  if (result.dupOpen) notice.push('تنبيه: توجد فرصة مفتوحة أخرى لنفس العميل والكورس.');
  res.redirect('/leads/' + result.leadId + (notice.length ? '?notice=' + encodeURIComponent(notice.join(' ')) : ''));
});

router.get('/distribution', requireCap('leads.assign'), async (req, res) => {
  const staff = await presentSalesStaff();
  const allSales = (await q(`SELECT u.id, u.name, u.role,
    (SELECT present FROM staff_presence sp WHERE sp.user_id=u.id AND sp.work_date=current_date) AS present,
    (SELECT count(*) FROM lead_assignments la WHERE la.to_user_id=u.id AND (la.created_at AT TIME ZONE 'Africa/Cairo') >= date_trunc('month', now() AT TIME ZONE 'Africa/Cairo')) AS received,
    (SELECT count(*) FROM leads l WHERE l.assigned_to=u.id AND l.status IN (${ACTIVE_SQL})) AS load
    FROM users u WHERE (u.role IN ('sales_staff','sales_team_leader') OR u.extra_roles && ARRAY['sales_staff','sales_team_leader']::text[]) AND u.active=TRUE ORDER BY u.name`)).rows;
  const unassigned = (await q(`SELECT l.id, c.name AS customer_name, c.phone, co.name AS course_name, l.created_at FROM leads l JOIN customers c ON c.id=l.customer_id LEFT JOIN courses co ON co.id=l.course_id WHERE l.assigned_to IS NULL AND l.status='new' ORDER BY l.id`)).rows;
  res.render('leads/distribution', { title: 'توزيع العملاء', nav: 'dist', allSales, unassigned, presentCount: staff.length, msg: req.query.msg || null });
});

router.post('/distribution/presence', requireCap('leads.assign'), async (req, res) => {
  const presentIds = [].concat(req.body.present || []).map(Number);
  const allSales = (await q(`SELECT id FROM users WHERE (role IN ('sales_staff','sales_team_leader') OR extra_roles && ARRAY['sales_staff','sales_team_leader']::text[]) AND active=TRUE`)).rows;
  await tx(async (c) => {
    for (const u of allSales) {
      await c.query(`INSERT INTO staff_presence (user_id, work_date, present, marked_by) VALUES ($1, current_date, $2, $3)
        ON CONFLICT (user_id, work_date) DO UPDATE SET present=$2, marked_by=$3`, [u.id, presentIds.includes(u.id), req.user.id]);
    }
  });
  await audit(req, 'presence_marked', 'staff_presence', null, { presentIds });
  res.redirect('/leads/distribution?msg=' + encodeURIComponent('تم حفظ حضور فريق المبيعات لليوم.'));
});

router.post('/distribution/run', requireCap('leads.assign'), async (req, res) => {
  const result = await distributeLeads(null, req.user.id, 'توزيع يدوي من صفحة التوزيع');
  await audit(req, 'leads_distributed', 'lead', null, result);
  res.redirect('/leads/distribution?msg=' + encodeURIComponent(result.message || `تم توزيع ${result.moved} عميلًا على ${result.staffCount || 0} موظفين.`));
});

// قائمة التركيز: مين محتاج تركيز النهاردة وليه وإيه الحل — الحساب محلي بالكود
router.get('/focus', requireCap('leads.view.all', 'leads.view.own'), async (req, res) => {
  const { rankLeads } = require('../lib/focus-core');
  const { cond, params } = scopeLeads(req);
  const { rows } = await q(`
    SELECT l.id, l.status, l.next_follow_up_at, l.interest_score, l.created_at,
      (SELECT max(a.created_at) FROM lead_activities a WHERE a.lead_id=l.id) AS last_activity_at,
      (SELECT count(*) FROM lead_activities a WHERE a.lead_id=l.id) AS attempts,
      EXISTS(SELECT 1 FROM sales_orders o WHERE o.lead_id=l.id AND o.status='approved') AS has_booking,
      c.name AS customer_name, c.phone AS customer_phone, u.name AS owner_name
    FROM leads l JOIN customers c ON c.id=l.customer_id LEFT JOIN users u ON u.id=l.assigned_to
    WHERE TRUE ${cond} ORDER BY l.next_follow_up_at NULLS LAST LIMIT 300`, params);
  const focus = rankLeads(rows, { limit: 12 });
  res.render('leads/focus', { title: 'قائمة التركيز', nav: 'leads', focus, total: rows.length });
});

router.get('/monitor', requireCap('leads.monitor'), async (req, res) => {
  const staffStats = (await q(`
    SELECT u.id, u.name, u.role,
      count(l.id) FILTER (WHERE l.status NOT IN ('closed_lost',${WON_SQL})) AS active_leads,
      count(l.id) FILTER (WHERE l.status='new') AS new_leads,
      count(l.id) FILTER (WHERE l.next_follow_up_at IS NOT NULL AND l.next_follow_up_at < now() AND l.status IN (${ACTIVE_SQL})) AS overdue,
      count(l.id) FILTER (WHERE l.status IN (${WON_SQL})) AS booked,
      (SELECT count(*) FROM lead_activities a WHERE a.user_id=u.id
        AND a.created_at >= (current_date::timestamp AT TIME ZONE 'Africa/Cairo')) AS actions_today,
      (SELECT max(a.created_at) FROM lead_activities a WHERE a.user_id=u.id) AS last_action_at,
      u.last_seen_at,
      (u.last_seen_at IS NOT NULL AND u.last_seen_at > now() - interval '5 minutes') AS online_now
    FROM users u LEFT JOIN leads l ON l.assigned_to=u.id
    WHERE (u.role IN ('sales_staff','sales_team_leader') OR u.extra_roles && ARRAY['sales_staff','sales_team_leader']::text[]) AND u.active=TRUE
    GROUP BY u.id, u.name, u.role ORDER BY u.name`)).rows;
  const recent = (await q(`
    SELECT a.*, u.name AS user_name, c.name AS customer_name, c.phone AS customer_phone, l.id AS lead_id
    FROM lead_activities a JOIN users u ON u.id=a.user_id JOIN leads l ON l.id=a.lead_id JOIN customers c ON c.id=l.customer_id
    ORDER BY a.id DESC LIMIT 60`)).rows;
  res.render('leads/monitor', { title: 'متابعة فريق المبيعات', nav: 'monitor', staffStats, recent });
});

router.get('/:id', requireCap('leads.view.all', 'leads.view.own'), async (req, res) => {
  const { rows } = await q(`
    SELECT l.*, c.name AS customer_name, c.phone AS customer_phone, c.email AS customer_email, co.name AS course_name, u.name AS assigned_name
    FROM leads l JOIN customers c ON c.id=l.customer_id LEFT JOIN courses co ON co.id=l.course_id LEFT JOIN users u ON u.id=l.assigned_to
    WHERE l.id=$1`, [req.params.id]);
  if (!rows.length) return res.status(404).render('error', { title: 'غير موجود', message: 'الفرصة غير موجودة.' });
  const lead = rows[0];
  if (!can(req.user.roles, 'leads.view.all') && lead.assigned_to !== req.user.id && lead.created_by !== req.user.id) {
    return res.status(403).render('error', { title: 'غير مسموح', message: 'هذه الفرصة مسندة لموظف آخر.' });
  }
  const activities = (await q(`SELECT a.*, u.name AS user_name FROM lead_activities a JOIN users u ON u.id=a.user_id WHERE a.lead_id=$1 ORDER BY a.id DESC`, [lead.id])).rows;
  const assignments = (await q(`SELECT la.*, f.name AS from_name, t.name AS to_name, b.name AS by_name FROM lead_assignments la
    LEFT JOIN users f ON f.id=la.from_user_id LEFT JOIN users t ON t.id=la.to_user_id LEFT JOIN users b ON b.id=la.assigned_by
    WHERE la.lead_id=$1 ORDER BY la.id DESC`, [lead.id])).rows;
  const salesUsers = can(req.user.roles, 'leads.assign') ? (await q(`SELECT id, name FROM users WHERE (role IN ('sales_staff','sales_team_leader') OR extra_roles && ARRAY['sales_staff','sales_team_leader']::text[]) AND active=TRUE ORDER BY name`)).rows : [];
  const order = (await q(`SELECT o.*, (SELECT COALESCE(sum(pay.amount),0) FROM payments pay WHERE pay.order_id=o.id AND pay.status='active') AS paid
    FROM sales_orders o WHERE o.lead_id=$1 AND o.status<>'cancelled' ORDER BY o.id DESC LIMIT 1`, [lead.id])).rows[0] || null;
  let plan = null, installments = [];
  if (order) {
    plan = (await q('SELECT * FROM installment_plans WHERE order_id=$1', [order.id])).rows[0] || null;
    if (plan) installments = (await q(`SELECT i.*, (SELECT COALESCE(sum(pay.amount),0) FROM payments pay WHERE pay.installment_id=i.id AND pay.status='active') AS paid FROM installments i WHERE i.plan_id=$1 ORDER BY i.seq`, [plan.id])).rows;
  }
  const canOrder = can(req.user.roles, 'orders.view.all') || can(req.user.roles, 'installments.view') || (order && order.sales_user_id === req.user.id);
  // ملاحظات حد تاني (ريسبشن/حسابات/مدير) على العميل — تظهر للسيلز فورًا على صفحة الليد
  const custNotes = (await q(`SELECT ce.id, ce.kind, ce.title, ce.body, ce.occurred_at, COALESCE(ce.actor_name,u.name) AS actor, ce.actor_id
    FROM customer_events ce LEFT JOIN users u ON u.id=ce.actor_id
    WHERE ce.customer_id=$1 AND ce.kind IN ('note_positive','note_negative','issue','contact')
    ORDER BY ce.occurred_at DESC LIMIT 5`, [lead.customer_id])).rows;
  res.render('leads/detail', { title: 'فرصة: ' + lead.customer_name, nav: 'leads', lead, order, plan, installments, canOrder, activities, assignments, salesUsers, custNotes, notice: req.query.notice || null });
});

router.post('/:id/activity', requireCap('leads.edit'), async (req, res) => {
  const lead = (await q('SELECT * FROM leads WHERE id=$1', [req.params.id])).rows[0];
  if (!lead) return res.status(404).render('error', { title: 'غير موجود', message: 'الفرصة غير موجودة.' });
  if (!can(req.user.roles, 'leads.view.all') && lead.assigned_to !== req.user.id && lead.created_by !== req.user.id) {
    return res.status(403).render('error', { title: 'غير مسموح', message: 'هذه الفرصة مسندة لموظف آخر.' });
  }
  const { type, result, notes, next_follow_up_at, status, interest_score, lost_reason } = req.body;
  const score = interest_score ? parseInt(interest_score, 10) : null;
  if (score !== null && (score < 1 || score > 10)) {
    return res.status(400).render('error', { title: 'قيمة غير صالحة', message: 'درجة الاهتمام يجب أن تكون بين 1 و 10.' });
  }
  // كل حالات الشيت المعتمدة (المصدر: lib/lead-status)
  const validStatus = require('../lib/lead-status').STATUS.map(x => x.key);
  await tx(async (c) => {
    await c.query('INSERT INTO lead_activities (lead_id, user_id, type, result, notes, next_follow_up_at) VALUES ($1,$2,$3,$4,$5,$6)',
      [lead.id, req.user.id, ['call','note','follow_up'].includes(type) ? type : 'call', result || null, notes || null, next_follow_up_at || null]);
    const updates = []; const params = [lead.id];
    if (status && validStatus.includes(status)) {
      params.push(status); updates.push(`status=$${params.length}`);
      if (status === 'closed_lost') { params.push(lost_reason || null); updates.push(`lost_reason=$${params.length}`); }
      if (status === 'in_progress' && score) { params.push(score); updates.push(`interest_score=$${params.length}`); }
      await c.query('INSERT INTO lead_activities (lead_id, user_id, type, result, notes) VALUES ($1,$2,$3,$4,$5)',
        [lead.id, req.user.id, 'status_change', status, notes || null]);
    }
    if (next_follow_up_at) { params.push(next_follow_up_at); updates.push(`next_follow_up_at=$${params.length}`); }
    if (updates.length) await c.query(`UPDATE leads SET ${updates.join(', ')}, updated_at=now() WHERE id=$1`, params);
  });
  await audit(req, 'lead_activity', 'lead', lead.id, { type, status });
  invalidateFreshLeads(req.user.id);
  res.redirect('/leads/' + lead.id);
});

router.post('/:id/assign', requireCap('leads.assign'), async (req, res) => {
  const lead = (await q('SELECT * FROM leads WHERE id=$1', [req.params.id])).rows[0];
  if (!lead) return res.status(404).render('error', { title: 'غير موجود', message: 'الفرصة غير موجودة.' });
  const toId = parseInt(req.body.to_user_id, 10);
  const target = (await q(`SELECT id, name FROM users WHERE id=$1 AND (role IN ('sales_staff','sales_team_leader') OR extra_roles && ARRAY['sales_staff','sales_team_leader']::text[]) AND active=TRUE`, [toId])).rows[0];
  if (!target) return res.status(400).render('error', { title: 'اختيار غير صالح', message: 'الموظف المختار غير صالح.' });
  await tx(async (c) => {
    await c.query('UPDATE leads SET assigned_to=$1, assigned_at=now(), updated_at=now() WHERE id=$2', [toId, lead.id]);
    await c.query('INSERT INTO lead_assignments (lead_id, from_user_id, to_user_id, assigned_by, reason) VALUES ($1,$2,$3,$4,$5)', [lead.id, lead.assigned_to, toId, req.user.id, req.body.reason || 'إسناد يدوي']);
  });
  // تسليم الملف: الموظف الجديد يعرف اللي حصل قبل كده من غير ما يسأل حد
  const summary = await handoverSummary(lead.customer_id);
  await addEvent({
    customerId: lead.customer_id, kind: 'handover',
    title: 'تسليم الملف إلى ' + target.name,
    body: summary, actorId: req.user.id, actorName: req.user.name,
    sourceRef: 'handover:' + lead.id + ':' + Date.now()
  });
  await require('../lib/notify').notify(toId, 'handover', 'ملف عميل اتسلم لك', 'ملخص اللي حصل مع العميل:\n' + summary, '/leads/' + lead.id);
  await audit(req, 'lead_assigned', 'lead', lead.id, { from: lead.assigned_to, to: toId });
  invalidateFreshLeads();
  res.redirect('/leads/' + lead.id);
});


// حذف فرصة نهائيًا — مدير النظام فقط (leads.delete)، سبب إلزامي، قفل الصف ومعاملة واحدة
router.post('/:id/delete', requireCap('leads.delete'), async (req, res) => {
  const reason = String(req.body.reason || '').trim();
  if (!reason) {
    return res.status(400).render('error', { title: 'سبب مطلوب', message: 'حذف فرصة يتطلب كتابة سبب واضح، ويُحفظ في سجل المراجعة.' });
  }
  if (req.body.confirm !== 'yes') {
    return res.status(400).render('error', { title: 'تأكيد مطلوب', message: 'يجب تفعيل خانة تأكيد الحذف النهائي.' });
  }
  const wantCustomer = req.body.delete_customer === 'yes';
  const result = await tx(async (c) => {
    const { rows } = await c.query(
      `SELECT l.*, cu.name AS customer_name, cu.phone AS customer_phone
       FROM leads l JOIN customers cu ON cu.id=l.customer_id WHERE l.id=$1 FOR UPDATE`,
      [req.params.id]);
    if (!rows.length) return { notFound: true };
    const lead = rows[0];
    const bookings = await c.query('SELECT count(*)::int AS n FROM sales_orders WHERE lead_id=$1', [lead.id]);
    if (bookings.rows[0].n > 0) return { hasBooking: true };
    if (wantCustomer) {
      await c.query('SELECT id FROM customers WHERE id=$1 FOR UPDATE', [lead.customer_id]);
      const otherLeads = await c.query('SELECT count(*)::int AS n FROM leads WHERE customer_id=$1 AND id<>$2', [lead.customer_id, lead.id]);
      const custOrders = await c.query('SELECT count(*)::int AS n FROM sales_orders WHERE customer_id=$1', [lead.customer_id]);
      if (otherLeads.rows[0].n > 0 || custOrders.rows[0].n > 0) return { customerBusy: true };
    }
    // التبعيات أولًا بترتيب المفاتيح الأجنبية، ثم الفرصة، ثم العميل عند الطلب
    const acts = await c.query('DELETE FROM lead_activities WHERE lead_id=$1', [lead.id]);
    const asgs = await c.query('DELETE FROM lead_assignments WHERE lead_id=$1', [lead.id]);
    await c.query('DELETE FROM leads WHERE id=$1', [lead.id]);
    let customerDeleted = false;
    if (wantCustomer) {
      await c.query('DELETE FROM customers WHERE id=$1', [lead.customer_id]);
      customerDeleted = true;
    }
    await audit(req, 'lead_deleted', 'lead', lead.id, {
      reason,
      customerId: lead.customer_id,
      customerName: lead.customer_name,
      customerPhone: lead.customer_phone,
      status: lead.status,
      source: lead.source,
      activitiesRemoved: acts.rowCount,
      assignmentsRemoved: asgs.rowCount,
      customerDeleted
    }, c);
    return { ok: true, customerDeleted };
  });
  if (result.notFound) return res.status(404).render('error', { title: 'غير موجود', message: 'الفرصة غير موجودة.' });
  if (result.hasBooking) return res.status(409).render('error', { title: 'لا يمكن الحذف', message: 'لا يمكن حذف فرصة مرتبطة بحجز. العمليات المالية لا تُحذف.' });
  if (result.customerBusy) return res.status(409).render('error', { title: 'لا يمكن حذف العميل', message: 'العميل له فرص أخرى أو حجوزات، فلم يُحذف شيء. أعد المحاولة بدون خانة حذف العميل.' });
  const msg = result.customerDeleted ? 'تم حذف الفرصة وملف العميل نهائيًا.' : 'تم حذف الفرصة نهائيًا.';
  res.redirect('/leads?notice=' + encodeURIComponent(msg));
});

module.exports = router;
