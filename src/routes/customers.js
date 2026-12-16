const express = require('express');
const { q, tx } = require('../db');
const { requireAuth, requireCap } = require('../middleware/auth');
const { audit } = require('../lib/audit');
const { can } = require('../lib/permissions');
const { normalizeEgPhone, phoneVariants } = require('../lib/phone-extract');
const { timeline, timelineCounts, addEvent } = require('../lib/customer-events');
const { notify } = require('../lib/notify');

const router = express.Router();
router.use(requireAuth, requireCap('customers.view'));

// أحدث فرصة للعميل ومعاها اسم موظف المبيعات المسند إليه (لموظف المتابعة: «العميل ده مع مين؟»)
const REP_SQL = `(SELECT u.name FROM leads l JOIN users u ON u.id=l.assigned_to WHERE l.customer_id=c.id AND l.assigned_to IS NOT NULL ORDER BY l.id DESC LIMIT 1) AS sales_rep,
  (SELECT count(*) FROM leads l WHERE l.customer_id=c.id) AS leads_count_all`;
router.get('/', async (req, res) => {
  const search = (req.query.q || '').trim();
  // فلتر المسؤول: التيم ليدر (والمدير) يشوف كل الفريق أو عملاءه هو أو عميل واحد بعينه؛ موظف المبيعات يشوف عملاءه بس
  const canAll = can(req.user.roles, 'leads.view.all');
  let owner = String(req.query.owner || (canAll ? 'all' : 'mine'));
  if (!canAll) owner = 'mine';
  const params = [];
  const conds = [];
  if (search) {
    params.push('%' + search + '%');
    const n = params.length;
    let c = `(c.name ILIKE $${n} OR c.phone ILIKE $${n}`;
    const norm = normalizeEgPhone(search);
    if (norm) { params.push(phoneVariants(norm)); c += ` OR c.phone = ANY($${params.length}::text[])`; }
    conds.push(c + ')');
  }
  const ownerId = owner === 'mine' ? req.user.id : (/^\d+$/.test(owner) ? parseInt(owner, 10) : null);
  if (ownerId) {
    params.push(ownerId);
    const n = params.length;
    conds.push(`(EXISTS (SELECT 1 FROM leads l WHERE l.customer_id=c.id AND l.assigned_to=$${n})
      OR EXISTS (SELECT 1 FROM sales_orders o WHERE o.customer_id=c.id AND o.sales_user_id=$${n}))`);
  }
  const where = conds.length ? 'WHERE ' + conds.join(' AND ') : '';
  const rows = (await q(`SELECT c.*, (SELECT count(*) FROM leads l WHERE l.customer_id=c.id) AS leads_count,
      (SELECT count(*) FROM sales_orders o WHERE o.customer_id=c.id AND o.status='approved') AS orders_count,
      ${REP_SQL}
      FROM customers c ${where} ORDER BY c.id DESC LIMIT 100`, params)).rows;
  const reps = canAll ? (await q(`SELECT id, name FROM users WHERE active=TRUE AND (role IN ('sales_manager','sales_team_leader','sales_staff') OR extra_roles && ARRAY['sales_manager','sales_team_leader','sales_staff']::text[]) ORDER BY name`)).rows : [];
  res.render('customers/index', { title: 'العملاء', nav: 'leads', rows, q: search, owner, reps, canAll });
});

router.get('/:id', async (req, res) => {
  const { rows } = await q('SELECT * FROM customers WHERE id=$1', [req.params.id]);
  if (!rows.length) return res.status(404).render('error', { title: 'غير موجود', message: 'العميل غير موجود.' });
  const customer = rows[0];
  const leads = (await q(`SELECT l.*, c.name AS course_name, u.name AS assigned_name FROM leads l LEFT JOIN courses c ON c.id=l.course_id LEFT JOIN users u ON u.id=l.assigned_to WHERE l.customer_id=$1 ORDER BY l.id DESC`, [customer.id])).rows;
  const orders = (await q(`SELECT o.*, c.name AS course_name, p.name AS package_name,
    (SELECT COALESCE(sum(pay.amount),0) FROM payments pay WHERE pay.order_id=o.id AND pay.status='active') AS paid
    FROM sales_orders o LEFT JOIN courses c ON c.id=o.course_id LEFT JOIN packages p ON p.id=o.package_id
    WHERE o.customer_id=$1 ORDER BY o.id DESC`, [customer.id])).rows;
  const enrollments = (await q(`SELECT e.*, c.name AS course_name, g.name AS group_name FROM enrollments e JOIN courses c ON c.id=e.course_id LEFT JOIN groups g ON g.id=e.group_id WHERE e.customer_id=$1 ORDER BY e.id DESC`, [customer.id])).rows;
  // مرشحو الدمج: نفس الرقم بعد التطبيع أو نفس الاسم — عرض فقط، والدمج يدوي بسبب موثق
  const norm = normalizeEgPhone(customer.phone);
  const candidates = (await q(`SELECT id, name, phone FROM customers WHERE id<>$1 AND (phone = ANY($2::text[]) OR name=$3) ORDER BY id LIMIT 10`,
    [customer.id, norm ? phoneVariants(norm) : [customer.phone], customer.name])).rows;
  // التايم لاين: صفحة واحدة أول مرة، وبعدها «الأقدم» بالكيروسر
  const TABS = ['overview', 'timeline', 'leads', 'orders', 'courses'];
  const tab = TABS.includes(req.query.tab) ? req.query.tab : 'overview';
  const kinds = req.query.kind ? String(req.query.kind).split(',').filter(Boolean) : null;
  const before = req.query.before || null;
  const LIMIT = 40;
  const eventsRaw = tab === 'timeline'
    ? await timeline(customer.id, { limit: LIMIT + 1, before, kinds })
    : await timeline(customer.id, { limit: 8 });
  const hasMore = eventsRaw.length > LIMIT;
  const events = hasMore ? eventsRaw.slice(0, LIMIT) : eventsRaw;
  const counts = await timelineCounts(customer.id);
  const summary = (await q(`SELECT
      (SELECT l.status FROM leads l WHERE l.customer_id=$1 ORDER BY l.created_at DESC, l.id DESC LIMIT 1) AS last_status,
      (SELECT u.name FROM leads l LEFT JOIN users u ON u.id=l.assigned_to WHERE l.customer_id=$1 ORDER BY l.created_at DESC, l.id DESC LIMIT 1) AS owner_name,
      (SELECT min(l.next_follow_up_at) FROM leads l WHERE l.customer_id=$1 AND l.status IN ('new','no_action','no_answer','in_progress','need_follow_up') AND l.next_follow_up_at IS NOT NULL) AS next_follow_up,
      (SELECT count(*)::int FROM leads l WHERE l.customer_id=$1) AS leads_count,
      (SELECT COALESCE(sum(p.amount),0) FROM payments p JOIN sales_orders o ON o.id=p.order_id WHERE o.customer_id=$1 AND p.status='active') AS paid_total,
      (SELECT count(*)::int FROM enrollments e WHERE e.customer_id=$1 AND e.status='active') AS active_enrollments,
      (SELECT count(*)::int FROM lead_activities a JOIN leads l ON l.id=a.lead_id WHERE l.customer_id=$1 AND a.type='call') AS calls_count,
      (SELECT max(a.created_at) FROM lead_activities a JOIN leads l ON l.id=a.lead_id WHERE l.customer_id=$1 AND a.type='call') AS last_call_at`, [customer.id])).rows[0];
  const firstSeen = (await q(`SELECT LEAST($2::timestamptz,
      (SELECT min(l.created_at) FROM leads l WHERE l.customer_id=$1),
      (SELECT min(a.created_at) FROM lead_activities a JOIN leads l ON l.id=a.lead_id WHERE l.customer_id=$1),
      (SELECT min(ce.occurred_at) FROM customer_events ce WHERE ce.customer_id=$1)) AS fs`, [customer.id, customer.created_at])).rows[0].fs;
  res.render('customers/detail', { title: 'ملف العميل: ' + customer.name, nav: 'leads', customer, firstSeen, leads, orders, enrollments, mergeCandidates: candidates, canMerge: can(req.user.roles, 'leads.delete'), tab, events, hasMore, counts, summary, kinds, before });
});

// ملاحظة على ملف العميل من الريسبشن أو السيلز — تتحفظ في التايم لاين وتفضل للأبد
const NOTE_TITLES = { note_positive: 'ملاحظة إيجابية', note_negative: 'ملاحظة سلبية', issue: 'مشكلة', contact: 'تواصل' };

router.post('/:id/note', requireCap('customers.note'), async (req, res) => {
  const text = String(req.body.text || '').trim();
  const kind = Object.hasOwn(NOTE_TITLES, req.body.kind) ? req.body.kind : 'contact';
  const customer = (await q('SELECT id, name FROM customers WHERE id=$1', [req.params.id])).rows[0];
  if (!customer) return res.status(404).render('error', { title: 'غير موجود', message: 'العميل غير موجود.' });
  if (!text) return res.status(400).render('error', { title: 'ملاحظة فارغة', message: 'اكتب نص الملاحظة الأول.' });
  await addEvent({
    customerId: customer.id, kind, title: NOTE_TITLES[kind], body: text,
    actorId: req.user.id, actorName: req.user.name
  });
  // الملاحظة تفضل على ملف العميل، وبتوصل للسيلز المسؤول فورًا كإشعار
  const assignees = (await q(`
    SELECT DISTINCT u.id FROM (
      SELECT l.assigned_to AS uid FROM leads l WHERE l.customer_id=$1 AND l.assigned_to IS NOT NULL
      UNION SELECT o.sales_user_id FROM sales_orders o WHERE o.customer_id=$1 AND o.sales_user_id IS NOT NULL
    ) s JOIN users u ON u.id=s.uid WHERE u.active=TRUE AND u.id<>$2`, [customer.id, req.user.id])).rows;
  for (const a of assignees) {
    await notify(a.id, 'customer_note', 'ملاحظة جديدة على العميل ' + customer.name,
      req.user.name + ': ' + text.slice(0, 140), '/customers/' + customer.id + '?tab=timeline');
  }
  await audit(req, 'customer_note', 'customer', customer.id, { kind, text: text.slice(0, 200), notified: assignees.length });
  res.redirect('/customers/' + customer.id + '?tab=timeline');
});

router.post('/:id/edit', requireCap('customers.edit'), async (req, res) => {
  const { name, phone, email, notes } = req.body;
  const norm = normalizeEgPhone(phone);
  const cleanPhone = norm || String(phone || '').trim();
  const dup = await q('SELECT id FROM customers WHERE phone = ANY($1::text[]) AND id<>$2', [norm ? phoneVariants(norm) : [cleanPhone], req.params.id]);
  if (dup.rowCount) return res.status(409).render('error', { title: 'رقم مكرر', message: 'رقم الهاتف مسجل لعميل آخر.' });
  await q('UPDATE customers SET name=$1, phone=$2, email=$3, notes=$4 WHERE id=$5', [name.trim(), cleanPhone, email || null, notes || null, req.params.id]);
  await audit(req, 'customer_updated', 'customer', req.params.id, { name, phone: cleanPhone });
  res.redirect('/customers/' + req.params.id);
});

// دمج عميل مكرر في هذا العميل — مدير النظام فقط (leads.delete)، بسبب موثق وتأكيد.
// يُنقل كل شيء (فرص، حجوزات، تسجيلات) إلى العميل الأساسي ثم يُحذف المكرر — كله في معاملة واحدة.
router.post('/:id/merge', requireCap('leads.delete'), async (req, res) => {
  const keepId = parseInt(req.params.id, 10);
  const dupId = parseInt(req.body.duplicate_id, 10);
  const reason = String(req.body.reason || '').trim();
  if (!Number.isInteger(dupId) || dupId === keepId || !reason) {
    return res.status(400).render('error', { title: 'بيانات ناقصة', message: 'حدّد العميل المكرر وسبب الدمج.' });
  }
  if (req.body.confirm !== 'yes') {
    return res.status(400).render('error', { title: 'تأكيد مطلوب', message: 'يجب تفعيل خانة تأكيد الدمج.' });
  }
  const result = await tx(async (c) => {
    // اقفل الصفين بترتيب ثابت لمنع القفل المتبادل
    const [lo, hi] = keepId < dupId ? [keepId, dupId] : [dupId, keepId];
    await c.query('SELECT id FROM customers WHERE id = ANY($1::int[]) ORDER BY id FOR UPDATE', [[lo, hi]]);
    const keep = (await c.query('SELECT * FROM customers WHERE id=$1', [keepId])).rows[0];
    const dup = (await c.query('SELECT * FROM customers WHERE id=$1', [dupId])).rows[0];
    if (!keep || !dup) return { notFound: true };
    const movedLeads = await c.query('UPDATE leads SET customer_id=$1 WHERE customer_id=$2', [keepId, dupId]);
    const movedOrders = await c.query('UPDATE sales_orders SET customer_id=$1 WHERE customer_id=$2', [keepId, dupId]);
    const movedEnroll = await c.query('UPDATE enrollments SET customer_id=$1 WHERE customer_id=$2', [keepId, dupId]);
    const notes = [keep.notes, `مُدمج من عميل #${dupId} (${dup.phone}) — ${reason}`].filter(Boolean).join('\n');
    await c.query('UPDATE customers SET notes=$1 WHERE id=$2', [notes, keepId]);
    await audit(req, 'customers_merged', 'customer', keepId, {
      reason, merged_from: dupId, merged_name: dup.name, merged_phone: dup.phone, kept_phone: keep.phone,
      leadsMoved: movedLeads.rowCount, ordersMoved: movedOrders.rowCount, enrollmentsMoved: movedEnroll.rowCount
    }, c);
    await c.query('DELETE FROM customers WHERE id=$1', [dupId]);
    return { ok: true };
  });
  if (result.notFound) return res.status(404).render('error', { title: 'غير موجود', message: 'أحد العميلين غير موجود.' });
  res.redirect('/customers/' + keepId + '?merged=1');
});

module.exports = router;
