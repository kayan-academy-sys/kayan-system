const express = require('express');
const { q, tx } = require('../db');
const { requireAuth, requireCap } = require('../middleware/auth');
const { audit } = require('../lib/audit');
const { WON_SQL: WON, LOST_SQL: LOST } = require('../lib/lead-status');
const { can } = require('../lib/permissions');
const { notifyRole } = require('../lib/notify');

const router = express.Router();
router.use(requireAuth, requireCap('orders.create', 'orders.view.all', 'orders.view.own'));

// يضيف شهور مع تثبيت آخر يوم في الشهر (31 يناير + شهر = آخر يوم فبراير، مش 3 مارس)
function addMonthsClamped(iso, n) {
  const [y, m, d] = String(iso).slice(0, 10).split('-').map(Number);
  const tgtM = m - 1 + n;
  const days = new Date(Date.UTC(y, tgtM + 1, 0)).getUTCDate();
  return new Date(Date.UTC(y, tgtM, Math.min(d, days))).toISOString().slice(0, 10);
}

function scopeOrders(req) {
  if (can(req.user.roles, 'orders.view.all')) return { cond: '', params: [] };
  return { cond: 'AND o.sales_user_id=$1', params: [req.user.id] };
}

router.get('/', async (req, res) => {
  const { cond, params } = scopeOrders(req);
  const { rows } = await q(`
    SELECT o.*, c.name AS customer_name, c.phone AS customer_phone, co.name AS course_name, p.name AS package_name, u.name AS sales_name,
      (SELECT COALESCE(sum(pay.amount),0) FROM payments pay WHERE pay.order_id=o.id AND pay.status='active') AS paid
    FROM sales_orders o JOIN customers c ON c.id=o.customer_id
    LEFT JOIN courses co ON co.id=o.course_id LEFT JOIN packages p ON p.id=o.package_id
    LEFT JOIN users u ON u.id=o.sales_user_id
    WHERE TRUE ${cond} ORDER BY o.id DESC LIMIT 300`, params);
  res.render('orders/index', { title: 'الحجوزات', nav: 'orders', rows });
});

router.get('/new', requireCap('orders.create'), async (req, res) => {
  const lead = req.query.lead_id ? (await q(`SELECT l.*, c.name AS customer_name, c.phone AS customer_phone, co.name AS course_name FROM leads l JOIN customers c ON c.id=l.customer_id LEFT JOIN courses co ON co.id=l.course_id WHERE l.id=$1`, [req.query.lead_id])).rows[0] : null;
  if (lead && !can(req.user.roles,'leads.view.all') && lead.assigned_to !== req.user.id && !(lead.assigned_to === null && lead.created_by === req.user.id)) return res.status(403).render('error',{title:'غير مسموح',message:'العميل يخص موظف مبيعات آخر.'});
  const courses = (await q(`SELECT * FROM courses WHERE status='active' ORDER BY name`)).rows;
  const packages = (await q(`SELECT p.*, (SELECT json_agg(pc.course_id) FROM package_courses pc WHERE pc.package_id=p.id) AS course_ids,
    (SELECT json_agg(c.name) FROM package_courses pc JOIN courses c ON c.id=pc.course_id WHERE pc.package_id=p.id) AS course_names
    FROM packages p WHERE p.status='active' ORDER BY p.id`)).rows;
  const groups = (await q(`SELECT g.*, c.name AS course_name, t.name AS trainer_name,
    (SELECT count(*) FROM enrollments e WHERE e.group_id=g.id AND e.status='active') AS booked
    FROM groups g JOIN courses c ON c.id=g.course_id LEFT JOIN trainers t ON t.id=g.trainer_id
    WHERE g.status IN ('open','nearly_full') ORDER BY g.start_date`)).rows;
  const accounts = (await q(`SELECT * FROM financial_accounts WHERE active=TRUE ORDER BY id`)).rows;
  res.render('orders/new', { title: 'حجز جديد', nav: 'orders', lead, courses, packages, groups, accounts, error: null });
});

router.post('/', requireCap('orders.create'), async (req, res) => {
  const { kind, course_id, package_id, payment_type, lead_id, customer_name, customer_phone } = req.body;
  try {
    const result = await tx(async (c) => {
      let customerId, leadRow = null;
      if (lead_id) {
        leadRow = (await c.query('SELECT l.*, cu.id AS cid FROM leads l JOIN customers cu ON cu.id=l.customer_id WHERE l.id=$1 FOR UPDATE OF l', [lead_id])).rows[0];
        if (!leadRow) throw Object.assign(new Error('الفرصة غير موجودة.'), { status: 404 });
        if (!can(req.user.roles,'leads.view.all') && leadRow.assigned_to !== req.user.id && !(leadRow.assigned_to === null && leadRow.created_by === req.user.id)) throw Object.assign(new Error('العميل يخص موظف مبيعات آخر.'),{status:403});
        customerId = leadRow.customer_id;
      } else {
        if (!customer_name || !customer_phone) throw Object.assign(new Error('بيانات العميل إلزامية.'), { status: 400 });
        const existing = await c.query('SELECT id FROM customers WHERE phone=$1', [customer_phone.trim()]);
        if (existing.rowCount) customerId = existing.rows[0].id;
        else customerId = (await c.query('INSERT INTO customers (name, phone, created_by) VALUES ($1,$2,$3) RETURNING id', [customer_name.trim(), customer_phone.trim(), req.user.id])).rows[0].id;
      }

      let total, orderCourseId = null, orderPackageId = null, enrollCourses = [];
      if (kind === 'package') {
        const pkg = (await c.query(`SELECT * FROM packages WHERE id=$1 AND status='active'`, [package_id])).rows[0];
        if (!pkg) throw Object.assign(new Error('الباقة غير متاحة.'), { status: 400 });
        total = parseFloat(pkg.price);
        orderPackageId = pkg.id;
        enrollCourses = (await c.query('SELECT course_id FROM package_courses WHERE package_id=$1', [pkg.id])).rows.map(r => r.course_id);
      } else {
        const course = (await c.query(`SELECT * FROM courses WHERE id=$1 AND status='active'`, [course_id])).rows[0];
        if (!course) throw Object.assign(new Error('الكورس أو الخدمة غير متاحة.'), { status: 400 });
        total = parseFloat(course.base_price);
        orderCourseId = course.id;
        enrollCourses = [course.id];
      }

      // السعر يتكتب يدويًا (عروض) والسعر في القايمة مجرد تلميح محفوظ للمقارنة
      const listPrice = total;
      // تقريب لأقرب قرش: أي كسر عشري غريب (مثال 81.9999) بيتسجل 82.00
      const money2 = (v) => Math.round((Number(v) || 0) * 100) / 100;
      const manual = money2(req.body.price);
      if (!Number.isFinite(manual) || manual <= 0) throw Object.assign(new Error('اكتب سعر الحجز (إلزامي).'), { status: 400 });
      total = manual;
      const discountNote = String(req.body.discount_note || '').trim().slice(0, 500) || null;

      // التحقق من سعة المجموعات المختارة لكل كورس
      const groupIds = {};
      for (const cid of enrollCourses) {
        const gid = parseInt(req.body['group_' + cid], 10) || null;
        if (gid) {
          const g = (await c.query(`SELECT id, capacity, status, course_id FROM groups WHERE id=$1 FOR UPDATE`, [gid])).rows[0];
          if (!g || g.course_id !== cid || !['open','nearly_full'].includes(g.status)) {
            throw Object.assign(new Error('المجموعة المختارة غير متاحة للحجز.'), { status: 400 });
          }
          const cnt = (await c.query(`SELECT count(*) AS n FROM enrollments WHERE group_id=$1 AND status='active'`, [gid])).rows[0].n;
          if (parseInt(cnt, 10) >= g.capacity) throw Object.assign(new Error('المجموعة مكتملة العدد.'), { status: 409 });
          groupIds[cid] = gid;
        }
      }

      // منع الحجز المكرر لنفس الفرصة والمنتج (الصف مقفول أعلاه فلا يمر حجزان متزامنان)
      if (leadRow) {
        const dupBooking = await c.query(
          `SELECT id FROM sales_orders WHERE lead_id=$1 AND status<>'cancelled' AND kind=$2 AND course_id IS NOT DISTINCT FROM $3 AND package_id IS NOT DISTINCT FROM $4 LIMIT 1`,
          [leadRow.id, kind === 'package' ? 'package' : 'course', orderCourseId, orderPackageId]);
        if (dupBooking.rowCount) throw Object.assign(new Error('يوجد حجز نشط لنفس الفرصة ونفس المنتج (#' + dupBooking.rows[0].id + ').'), { status: 409 });
      }
      // ديبوزيت: مقدم مدفوع الآن + باقي مستحق على الحجز بتاريخ أول يوم حضور (من غير خطة تقسيط)
      let depAmount = 0, depDueDate = null, depMethod = null, depAccount = null;
      if (payment_type === 'deposit') {
        depAmount = parseFloat(req.body.deposit_amount);
        depDueDate = String(req.body.balance_due_date || '').trim();
        depMethod = String(req.body.deposit_method || '').trim();
        depAccount = parseInt(req.body.deposit_account_id, 10);
        if (!Number.isFinite(depAmount) || depAmount <= 0) throw Object.assign(new Error('اكتب المقدم المدفوع الآن.'), { status: 400 });
        if (depAmount >= total) throw Object.assign(new Error('المقدم لازم يكون أقل من إجمالي السعر، وإلا يبقى دفع كامل.'), { status: 400 });
        if (!/^\d{4}-\d{2}-\d{2}$/.test(depDueDate) || Number.isNaN(Date.parse(depDueDate + 'T00:00:00Z'))) throw Object.assign(new Error('تاريخ أول يوم حضور مطلوب.'), { status: 400 });
        if (!['cash','bank_transfer','instapay','wallet'].includes(depMethod)) throw Object.assign(new Error('طريقة دفع المقدم غير صالحة.'), { status: 400 });
        const acc = (await c.query('SELECT id FROM financial_accounts WHERE id=$1 AND active=true FOR SHARE', [depAccount])).rows[0];
        if (!acc) throw Object.assign(new Error('الحساب المستلم غير متاح.'), { status: 400 });
      }
      const payType = payment_type === 'installments' ? 'installments' : (payment_type === 'deposit' ? 'deposit' : 'cash');
      const order = await c.query(`INSERT INTO sales_orders (customer_id, lead_id, kind, course_id, package_id, total_price, offer_type, payment_type, sales_user_id, status, list_price, discount_note, deposit_amount, balance_due_date)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,'approved',$10,$11,$12,$13) RETURNING id`,
        [customerId, lead_id || null, kind === 'package' ? 'package' : 'course', orderCourseId, orderPackageId, total,
         kind === 'package' ? 'package_discount' : 'none', payType, req.user.id, listPrice || null, discountNote, depAmount, depDueDate]);
      const orderId = order.rows[0].id;

      for (const cid of enrollCourses) {
        await c.query('INSERT INTO enrollments (order_id, customer_id, course_id, group_id) VALUES ($1,$2,$3,$4)', [orderId, customerId, cid, groupIds[cid] || null]);
      }

      // تحصيل المقدم كدفعة حقيقية في الخزينة
      if (payType === 'deposit') {
        await c.query(`INSERT INTO payments (order_id, amount, method, account_id, received_by, notes) VALUES ($1,$2,$3,$4,$5,$6)`,
          [orderId, depAmount, depMethod, depAccount, req.user.id, 'مقدم ديبوزيت — الباقي مستحق أول يوم حضور ' + depDueDate]);
      }

      // خطة التقسيط
      if (payment_type === 'installments') {
        const down = Math.round((parseFloat(req.body.down_payment) || 0) * 100) / 100;
        const count = parseInt(req.body.installments_count, 10) || 0;
        const firstDue = req.body.first_due_date;
        const each = Math.round((parseFloat(req.body.installment_amount) || 0) * 100) / 100;
        if (count < 1 || each <= 0 || !firstDue) throw Object.assign(new Error('بيانات التقسيط غير مكتملة.'), { status: 400 });
        if (down < 0 || down > total) throw Object.assign(new Error('المقدم يجب أن يكون بين صفر وإجمالي السعر.'), { status: 400 });
        if (Math.abs(down + each * count - total) > 0.01) {
          throw Object.assign(new Error(`مجموع المقدم (${down}) والأقساط (${each}×${count}) يجب أن يساوي إجمالي السعر (${total}).`), { status: 400 });
        }
        if (count > 120) throw Object.assign(new Error('عدد الأقساط كبير (الحد 120).'), { status: 400 });
        // تواريخ الأقساط: كل قسط بتاريخه لوحده زي ما اتكتب في الفورم؛ لو مش مبعوتة نكمل شهري من تاريخ أول قسط
        const sentDates = [].concat(req.body.due_date || []).map(v => String(v || '').trim());
        if (sentDates.length) {
          if (sentDates.length !== count) throw Object.assign(new Error('عدد تواريخ الأقساط لا يطابق عدد الأقساط.'), { status: 400 });
          sentDates.forEach((d, i) => {
            if (!/^\d{4}-\d{2}-\d{2}$/.test(d) || Number.isNaN(Date.parse(d + 'T00:00:00Z'))) {
              throw Object.assign(new Error('تاريخ القسط رقم ' + (i + 1) + ' غير صالح.'), { status: 400 });
            }
          });
        }
        const plan = await c.query('INSERT INTO installment_plans (order_id, total, down_payment, count, created_by) VALUES ($1,$2,$3,$4,$5) RETURNING id', [orderId, total, down, count, req.user.id]);
        for (let i = 1; i <= count; i++) {
          const due = sentDates.length ? sentDates[i - 1] : addMonthsClamped(firstDue, i - 1);
          await c.query('INSERT INTO installments (plan_id, seq, amount, due_date, original_due_date) VALUES ($1,$2,$3,$4,$4)', [plan.rows[0].id, i, each, due]);
        }
        // المقدم المحصّل: كان بيتسجل على الخطة بس من غير دفعة، فمكانش يظهر في المدفوع
        // ولا يدخل الخزينة. دلوقتي بيتسجل دفعة حقيقية زي الديبوزيت بالظبط.
        if (down > 0) {
          const downMethod = String(req.body.down_method || 'cash').trim();
          if (!['cash','bank_transfer','instapay','wallet'].includes(downMethod)) throw Object.assign(new Error('طريقة دفع المقدم غير صالحة.'), { status: 400 });
          let downAccount = parseInt(req.body.down_account_id, 10);
          if (!Number.isFinite(downAccount)) {
            const first = (await c.query('SELECT id FROM financial_accounts WHERE active=true ORDER BY id LIMIT 1')).rows[0];
            downAccount = first ? first.id : NaN;
          }
          if (!Number.isFinite(downAccount)) throw Object.assign(new Error('مفيش حساب نشط لتسجيل المقدم.'), { status: 400 });
          const acc = (await c.query('SELECT id FROM financial_accounts WHERE id=$1 AND active=true FOR SHARE', [downAccount])).rows[0];
          if (!acc) throw Object.assign(new Error('الحساب المستلم للمقدم غير متاح.'), { status: 400 });
          await c.query(`INSERT INTO payments (order_id, amount, method, account_id, received_by, notes) VALUES ($1,$2,$3,$4,$5,$6)`,
            [orderId, down, downMethod, downAccount, req.user.id, 'مقدم خطة تقسيط']);
        }
      }

      // تحديث حالة الفرصة إلى حجز — حتى لو الحجز اتعمل من غير lead_id، بنربطه بفرصة العميل المفتوحة
      let wonLead = leadRow ? leadRow.id : null;
      if (!wonLead) {
        const open = (await c.query(`SELECT id FROM leads WHERE customer_id=$1 AND status NOT IN (${WON},${LOST}) ORDER BY id DESC LIMIT 1`, [customerId])).rows[0];
        if (open) wonLead = open.id;
      }
      if (wonLead) {
        await c.query('UPDATE leads SET status=$1, payment_note=$2, updated_at=now() WHERE id=$3', ['close_won', payType, wonLead]);
        await c.query('INSERT INTO lead_activities (lead_id, user_id, type, result, notes) VALUES ($1,$2,$3,$4,$5)',
          [wonLead, req.user.id, 'status_change', 'close_won', 'تم إنشاء الحجز #' + orderId + (payType === 'installments' ? ' (تقسيط)' : payType === 'deposit' ? ' (ديبوزيت)' : ' (نقدي)')]);
        if (!lead_id) await c.query('UPDATE sales_orders SET lead_id=$1 WHERE id=$2', [wonLead, orderId]);
      }

      // تحديث حالة المجموعات حسب السعة
      for (const gid of Object.values(groupIds)) {
        const g = (await c.query('SELECT capacity FROM groups WHERE id=$1', [gid])).rows[0];
        const cnt = parseInt((await c.query(`SELECT count(*) AS n FROM enrollments WHERE group_id=$1 AND status='active'`, [gid])).rows[0].n, 10);
        if (cnt >= g.capacity) await c.query(`UPDATE groups SET status='full' WHERE id=$1`, [gid]);
      }
      await audit(req,'order_created','sales_order',orderId,{kind,total,payment_type},c);
      return { orderId, customerId, total };
    });
    try { await notifyRole('follow_up', 'order_created', 'حجز جديد #' + result.orderId, `حجز بقيمة ${result.total} ج.م (${payment_type === 'installments' ? 'تقسيط' : payment_type === 'deposit' ? 'ديبوزيت' : 'نقدي'}).`, '/orders/' + result.orderId); await notifyRole('accounting_manager', 'order_created', 'حجز جديد #' + result.orderId, `حجز بقيمة ${result.total} ج.م (${payment_type === 'installments' ? 'تقسيط' : payment_type === 'deposit' ? 'ديبوزيت' : 'نقدي'}).`, '/orders/' + result.orderId); } catch(e) { console.error('Order saved; internal notification failed',e.code||'notification_error'); }
    res.redirect('/orders/' + result.orderId);
  } catch (e) {
    const status = e.status || 500;
    if(status===403)return res.status(403).render('error',{title:'غير مسموح',message:e.message});
    const lead = lead_id ? (await q(`SELECT l.*, c.name AS customer_name, c.phone AS customer_phone FROM leads l JOIN customers c ON c.id=l.customer_id WHERE l.id=$1`, [lead_id])).rows[0] : null;
    const courses = (await q(`SELECT * FROM courses WHERE status='active' ORDER BY name`)).rows;
    const packages = (await q(`SELECT p.*, (SELECT json_agg(pc.course_id) FROM package_courses pc WHERE pc.package_id=p.id) AS course_ids,
      (SELECT json_agg(c2.name) FROM package_courses pc JOIN courses c2 ON c2.id=pc.course_id WHERE pc.package_id=p.id) AS course_names
      FROM packages p WHERE p.status='active' ORDER BY p.id`)).rows;
    const groups = (await q(`SELECT g.*, c.name AS course_name, t.name AS trainer_name,
      (SELECT count(*) FROM enrollments e WHERE e.group_id=g.id AND e.status='active') AS booked
      FROM groups g JOIN courses c ON c.id=g.course_id LEFT JOIN trainers t ON t.id=g.trainer_id
      WHERE g.status IN ('open','nearly_full') ORDER BY g.start_date`)).rows;
    const accounts = (await q(`SELECT * FROM financial_accounts WHERE active=TRUE ORDER BY id`)).rows;
    res.status(status).render('orders/new', { title: 'حجز جديد', nav: 'orders', lead, courses, packages, groups, accounts, error: e.message });
  }
});

router.get('/:id', async (req, res) => {
  const { rows } = await q(`SELECT o.*, c.name AS customer_name, c.phone AS customer_phone, co.name AS course_name, p.name AS package_name, u.name AS sales_name, cu.name AS cancelled_by_name
    FROM sales_orders o JOIN customers c ON c.id=o.customer_id LEFT JOIN courses co ON co.id=o.course_id
    LEFT JOIN packages p ON p.id=o.package_id LEFT JOIN users u ON u.id=o.sales_user_id LEFT JOIN users cu ON cu.id=o.cancelled_by
    WHERE o.id=$1`, [req.params.id]);
  if (!rows.length) return res.status(404).render('error', { title: 'غير موجود', message: 'الحجز غير موجود.' });
  const order = rows[0];
  if (!can(req.user.roles, 'orders.view.all') && order.sales_user_id !== req.user.id) {
    return res.status(403).render('error', { title: 'غير مسموح', message: 'هذا الحجز يخص موظف مبيعات آخر.' });
  }
  const enrollments = (await q(`SELECT e.*, c.name AS course_name, g.name AS group_name FROM enrollments e JOIN courses c ON c.id=e.course_id LEFT JOIN groups g ON g.id=e.group_id WHERE e.order_id=$1`, [order.id])).rows;
  const payments = (await q(`SELECT p.*, a.name AS account_name, u.name AS received_by_name FROM payments p JOIN financial_accounts a ON a.id=p.account_id LEFT JOIN users u ON u.id=p.received_by WHERE p.order_id=$1 ORDER BY p.id DESC`, [order.id])).rows;
  const plan = (await q('SELECT * FROM installment_plans WHERE order_id=$1', [order.id])).rows[0] || null;
  let installments = [];
  if (plan) {
    installments = (await q(`SELECT i.*, (SELECT COALESCE(sum(pay.amount),0) FROM payments pay WHERE pay.installment_id=i.id AND pay.status='active') AS paid FROM installments i WHERE i.plan_id=$1 ORDER BY i.seq`, [plan.id])).rows;
  }
  const paid = payments.filter(p => p.status === 'active').reduce((s, p) => s + parseFloat(p.amount), 0);
  const accounts = (await q(`SELECT * FROM financial_accounts WHERE active=TRUE ORDER BY id`)).rows;
  res.render('orders/detail', { title: 'حجز #' + order.id, nav: 'orders', order, enrollments, payments, plan, installments, paid, remaining: parseFloat(order.total_price) - paid, accounts, canPay: can(req.user.roles, 'payments.create'), canCancel: can(req.user.roles, 'orders.cancel'), postponed: req.query.postponed === '1' });
});

// إلغاء الحجز (صلاحية خاصة + سبب + سجل مراجعة)
router.post('/:id/cancel', requireCap('orders.cancel'), async (req, res) => {
  const reason = String(req.body.reason || '').trim();
  if (!reason) return res.status(400).render('error', { title: 'سبب مطلوب', message: 'سبب الإلغاء إلزامي.' });
  const orderId=req.params.id;
  try { await tx(async (c) => {
    const order=(await c.query('SELECT * FROM sales_orders WHERE id=$1 FOR UPDATE',[orderId])).rows[0];
    if(!order)throw Object.assign(new Error('الحجز غير موجود.'),{status:404});
    if(order.status==='cancelled')return;
    const activePayments=(await c.query("SELECT count(*) AS n FROM payments WHERE order_id=$1 AND status='active'",[order.id])).rows[0].n;
    // حجز له مدفوعات نشطة لا يُلغى مباشرة: تُعكس المدفوعات أولاً حتى لا يبقى مال في الخزينة بلا مستحق
    if (Number(activePayments) > 0) throw Object.assign(new Error('هذا الحجز له مدفوعات نشطة. ألغِ المدفوعات (بالعكس المالي) من قسم الحسابات أولاً ثم ألغِ الحجز.'), { status: 409 });
    await c.query(`UPDATE sales_orders SET status='cancelled',cancel_reason=$1,cancelled_by=$2,cancelled_at=now() WHERE id=$3`,[reason,req.user.id,order.id]);
    await c.query("UPDATE enrollments SET status='cancelled' WHERE order_id=$1",[order.id]);
    if(order.lead_id)await c.query("UPDATE leads SET status='need_follow_up',updated_at=now() WHERE id=$1",[order.lead_id]);
    await audit(req,'order_cancelled','sales_order',order.id,{reason,before:{status:order.status},after:{status:'cancelled'}},c);
  }); } catch(e) { return res.status(e.status || 500).render('error', { title: 'تعذر إلغاء الحجز', message: e.status ? e.message : 'لم تتغير السجلات.' }); }
  res.redirect('/orders/' + orderId);
});

// تأجيل الحجز (٦ شهور افتراضيًا): بيأخّر الاستحقاقات فقط — المدفوعات والتحصيل مبيتلمسوش
router.post('/:id/postpone', requireCap('orders.create'), async (req, res) => {
  const orderId = req.params.id;
  const months = parseInt(req.body.months, 10) > 0 ? parseInt(req.body.months, 10) : 6;
  const reason = String(req.body.reason || '').trim();
  if (!reason) return res.status(400).render('error', { title: 'سبب مطلوب', message: 'سبب التأجيل إلزامي، وبيتسجل في سجل المراجعة.' });
  // العميل بيختار المدة بنفسه، والحد الأقصى ٦ شهور (طلب المستخدم ١٦ ديسمبر ٢٠٢٦)
  if (months < 1 || months > 6) return res.status(400).render('error', { title: 'مدة غير صالحة', message: 'مدة التأجيل من شهر واحد لـ٦ شهور كحد أقصى.' });
  try {
    await tx(async (c) => {
      const order = (await c.query('SELECT * FROM sales_orders WHERE id=$1 FOR UPDATE', [orderId])).rows[0];
      if (!order) throw Object.assign(new Error('الحجز غير موجود.'), { status: 404 });
      if (order.status !== 'approved') throw Object.assign(new Error('التأجيل متاح للحجوزات المعتمدة فقط.'), { status: 409 });
      if (!can(req.user.roles, 'orders.view.all') && order.sales_user_id !== req.user.id) {
        throw Object.assign(new Error('هذا الحجز يخص موظف مبيعات آخر.'), { status: 403 });
      }
      const shift = (d) => { if (!d) return null; const x = new Date(d); const day = x.getDate(); x.setMonth(x.getMonth() + months); if (x.getDate() < day) x.setDate(0); return x; };
      let newDue = null;
      if (order.balance_due_date) {
        newDue = shift(order.balance_due_date);
        await c.query('UPDATE sales_orders SET balance_due_date=$1 WHERE id=$2', [newDue.toISOString().slice(0, 10), order.id]);
      }
      const plan = (await c.query('SELECT * FROM installment_plans WHERE order_id=$1', [order.id])).rows[0];
      if (plan) {
        const pending = (await c.query(`SELECT i.* FROM installments i WHERE i.plan_id=$1 AND i.status='pending' AND COALESCE((SELECT sum(p.amount) FROM payments p WHERE p.installment_id=i.id AND p.status='active'),0) < i.amount`, [plan.id])).rows;
        for (const ins of pending) {
          const nd = shift(ins.due_date);
          await c.query('UPDATE installments SET due_date=$1 WHERE id=$2', [nd.toISOString().slice(0, 10), ins.id]);
          if (!newDue || nd > newDue) newDue = nd;
        }
      }
      if (!newDue) { newDue = shift(new Date()); await c.query('UPDATE sales_orders SET balance_due_date=$1 WHERE id=$2', [newDue.toISOString().slice(0, 10), order.id]); }
      await c.query('UPDATE sales_orders SET postponed_until=$1, postpone_months=$2, postpone_reason=$3, postponed_at=now() WHERE id=$4', [newDue.toISOString().slice(0, 10), months, reason, order.id]);
      await audit(req, 'order_postponed', 'sales_order', order.id, { months, reason, postponed_until: newDue.toISOString().slice(0, 10) }, c);
    });
  } catch (e) { return res.status(e.status || 500).render('error', { title: 'تعذر تأجيل الحجز', message: e.status ? e.message : 'لم تتغير السجلات.' }); }
  res.redirect('/orders/' + orderId + '?postponed=1');
});

for(const layer of router.stack)for(const item of layer.route?.stack||[])if(item.handle.constructor.name==='AsyncFunction')item.handle=require('../lib/async-route')(item.handle);
module.exports = router;
