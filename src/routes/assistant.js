// مساعد كيان: يجيب موظفي النظام عن أي سؤال متعلق بالنظام.
// 1) المطابقة المحلية أولًا (كلمات مفتاحية + قاعدة البيانات) — البيانات الحقيقية تفضل جوه النظام.
// 2) لو مفيش مطابقة، يُرسل نص السؤال فقط بعد تنقيته لمزوّد ذكاء خارجي (Groq/OpenRouter) عشان
//    يحدد نوع السؤال، وبعدها الإجابة بتتبني محليًا بنفس القواعد والصلاحيات.
// التفاصيل: src/lib/ai-assistant.js — ولا تُرسل أي أسماء أو هواتف أو مبالغ أو سجلات طلاب.
const express = require('express');
const config = require('../config');
const { q } = require('../db');
const { can } = require('../lib/permissions');
const { requireAuth, requireCap } = require('../middleware/auth');
const ai = require('../lib/ai-assistant');

const router = express.Router();
router.use(requireAuth, requireCap('ai.use'));
router.use((req, res, next) => {
  const scope = String(req.user.id) + ':' + req.user.roles.slice().sort().join(',');
  if (req.session.aiScope !== scope) req.session.aiHistory = [];
  req.session.aiScope = scope;
  next();
});

const DENIED = 'هذا السؤال خارج نطاق صلاحياتك في النظام.';
const HELP = 'أستطيع مساعدتك في: الأقساط المتأخرة، محاضرات اليوم، المجموعات المتاحة، تحصيل اليوم، العملاء الجدد، بيانات عميل برقمه، وخطوات العمل على النظام (حجز، تقسيط، توزيع...).';

const has = (t, ...words) => words.some((w) => t.includes(w));

// ---------- تحديد نوع السؤال محليًا (بدون أي إرسال خارجي) ----------
function detectLocal(question) {
  const t = String(question || '').trim();
  if (has(t, 'متأخر') && has(t, 'قسط', 'أقساط', 'اقساط')) return 'late_installments';
  if (has(t, 'محاضر', 'حصة', 'حصص') && has(t, 'اليوم', 'النهاردة', 'النهارده')) return 'today_sessions';
  if (has(t, 'مجموع', 'مجموعات') && has(t, 'متاح', 'مكان', 'أماكن', 'اماكن', 'فاضل')) return 'available_groups';
  if (has(t, 'تحصيل', 'إيراد', 'ايراد', 'دخل') && has(t, 'اليوم', 'النهاردة', 'النهارده')) return 'today_collections';
  if (has(t, 'عميل', 'عملاء') && has(t, 'جديد', 'جدد', 'جديدة')) return 'new_customers';
  if (/01[0-9]{9}/.test(t)) return 'customer_lookup';
  if (has(t, 'كيف', 'ازاي', 'إزاي', 'طريقة')) {
    if (has(t, 'حجز')) return 'howto_booking';
    if (has(t, 'قسط', 'تقسيط')) return 'howto_installments';
    if (has(t, 'توزيع')) return 'howto_distribution';
    return 'howto_general';
  }
  return null;
}

// ---------- تنفيذ النية: كل البيانات والصلاحيات محليًا ----------
async function runIntent(intent, question, user) {
  const t = String(question || '').trim();
  const rc = (cap) => can(user.roles || [user.role], cap);

  if (intent === 'late_installments') {
    if (!rc('installments.view')) return DENIED;
    const { rows } = await q(`SELECT cu.name, cu.phone, i.amount, i.due_date FROM installments i
      JOIN installment_plans p ON p.id=i.plan_id JOIN sales_orders o ON o.id=p.order_id AND o.status='approved'
      JOIN customers cu ON cu.id=o.customer_id
      WHERE i.status='pending' AND i.due_date < current_date
      AND (SELECT COALESCE(sum(pay.amount),0) FROM payments pay WHERE pay.installment_id=i.id AND pay.status='active') < i.amount
      ORDER BY i.due_date LIMIT 15`);
    if (!rows.length) return 'لا توجد أقساط متأخرة حاليًا. 🎉';
    return 'الأقساط المتأخرة (' + rows.length + '):\n' + rows.map((r) => `• ${r.name} (${r.phone}): ${Number(r.amount).toLocaleString('ar-EG')} ج.م — استحقاق ${new Date(r.due_date).toLocaleDateString('ar-EG')}`).join('\n');
  }

  if (intent === 'today_sessions') {
    if (!(rc('groups.view') || rc('reception.view') || rc('sessions.manage'))) return DENIED;
    const { rows } = await q(`SELECT s.start_time, g.name AS g, c.name AS c, t.name AS tr FROM sessions s
      JOIN groups g ON g.id=s.group_id JOIN courses c ON c.id=g.course_id LEFT JOIN trainers t ON t.id=g.trainer_id
      WHERE s.session_date=current_date AND s.status!='cancelled' ORDER BY s.start_time`);
    if (!rows.length) return 'لا توجد محاضرات مجدولة اليوم.';
    return 'محاضرات اليوم:\n' + rows.map((r) => `• ${r.g} (${r.c}) — ${r.start_time ? String(r.start_time).slice(0, 5) : ''} — المدرب: ${r.tr || 'غير محدد'}`).join('\n');
  }

  if (intent === 'available_groups') {
    if (!(rc('groups.view') || rc('groups.manage'))) return DENIED;
    const { rows } = await q(`SELECT g.name, c.name AS course, g.capacity,
      (SELECT count(*) FROM enrollments e WHERE e.group_id=g.id AND e.status='active') AS booked
      FROM groups g JOIN courses c ON c.id=g.course_id WHERE g.status IN ('open','nearly_full') ORDER BY g.start_date`);
    if (!rows.length) return 'لا توجد مجموعات متاحة للحجز الآن.';
    return 'المجموعات المتاحة:\n' + rows.map((r) => `• ${r.name} (${r.course}): متاح ${r.capacity - Number(r.booked)} من ${r.capacity}`).join('\n');
  }

  if (intent === 'today_collections') {
    if (!rc('payments.view')) return DENIED;
    const { rows } = await q(`SELECT COALESCE(sum(amount),0) AS total, count(*) AS n FROM payments WHERE status='active' AND paid_at::date=current_date`);
    return `تحصيل اليوم: ${Number(rows[0].total).toLocaleString('ar-EG')} ج.م عبر ${rows[0].n} عملية.`;
  }

  if (intent === 'new_customers') {
    if (!(rc('leads.view.all') || rc('leads.view.own'))) return DENIED;
    const all = rc('leads.view.all');
    const { rows } = await q(`SELECT count(*) FILTER (WHERE created_at::date=current_date) AS today, count(*) FILTER (WHERE created_at >= now() - interval '7 days') AS week FROM leads${all ? '' : ' WHERE assigned_to=$1 OR created_by=$1'}`, all ? [] : [user.id]);
    return `العملاء الجدد: اليوم ${rows[0].today} — آخر ٧ أيام ${rows[0].week}`;
  }

  if (intent === 'customer_lookup') {
    const phoneMatch = t.match(/01[0-9]{9}/);
    if (!phoneMatch) return 'ابعتلي رقم موبايل العميل (١١ رقم) وأنا أجيب بياناته وصلاحياتك عليها.';
    if (!rc('customers.view')) return DENIED;
    const all = rc('leads.view.all') || rc('orders.view.all') || rc('payments.view') || rc('reception.view');
    const { rows } = await q(`SELECT c.* FROM customers c WHERE c.phone=$1${all ? '' : ' AND (EXISTS(SELECT 1 FROM leads l WHERE l.customer_id=c.id AND (l.assigned_to=$2 OR l.created_by=$2)) OR EXISTS(SELECT 1 FROM sales_orders o WHERE o.customer_id=c.id AND o.sales_user_id=$2))'}`, all ? [phoneMatch[0]] : [phoneMatch[0], user.id]);
    if (!rows.length) return `لا يوجد عميل مسجل بالرقم ${phoneMatch[0]}.`;
    const c = rows[0];
    const leads = (await q(`SELECT l.status, co.name AS course FROM leads l LEFT JOIN courses co ON co.id=l.course_id WHERE l.customer_id=$1${rc('leads.view.all') ? '' : ' AND (l.assigned_to=$2 OR l.created_by=$2)'} ORDER BY l.id DESC`, rc('leads.view.all') ? [c.id] : [c.id, user.id])).rows;
    return `العميل: ${c.name} (${c.phone})\nالفرص:\n` + (leads.map((l) => `• ${l.course || 'غير محدد'} — ${l.status}`).join('\n') || 'لا توجد فرص');
  }

  if (intent === 'howto_booking') return 'لإنشاء حجز: من صفحة العميل المحتمل اضغط «إنشاء حجز»، اختر الكورس أو الباقة والمجموعة، حدد نقدي أو تقسيط، ثم «اعتماد الحجز». السعر بيتكتب بإيدك في خانة «سعر الحجز» (بسبب العروض)، وسعر الكورس في القايمة مجرد تلميح. ولو العميل دفع مقدم اختار «ديبوزيت» وحدد المقدم وتاريخ أول يوم حضور (الباقي مستحق فيه)، ولو طلب تأجيل الحجز اعمله من صفحة الحجز نفسه: من شهر لـ٦ شهور بسبب مكتوب.';
  if (intent === 'howto_installments') return 'الأقساط تُدار من قسم الحسابات > الأقساط: يمكن تحصيل قسط أو تأجيله (بصلاحية مدير الحسابات مع تسجيل السبب).';
  if (intent === 'howto_distribution') return 'توزيع العملاء: من «توزيع العملاء» حدّد الحاضرين ثم اضغط «توزيع الآن». العملاء الجدد يُسندون تلقائيًا للحاضرين، وبعد انقضاء مدة الإسناد دون حجز يعاد توزيعهم آليًا.';
  if (intent === 'howto_general') return HELP;

  return null;
}

// أسماء العملاء/الموظفين اللي ظاهرة في السؤال — بتتشال قبل أي إرسال خارجي
async function namesInQuestion(question) {
  const text = String(question || '');
  const names = [];
  // استعلامين منفصلين بدل UNION بحدّين (Postgres بيرفض الصيغة القديمة)
  for (const table of ['customers', 'users']) {
    try {
      const { rows } = await q(`SELECT name FROM ${table} WHERE position(lower(name) in lower($1)) > 0 LIMIT 20`, [text]);
      for (const r of rows) if (r.name) names.push(r.name);
    } catch (e) { /* الجدول مش موجود أو الاستعلام فشل: منكملش بأسماء ناقصة */ }
  }
  return names;
}

// ---------- الإجابة ----------
async function answer(question, user) {
  const intent = detectLocal(question);
  if (intent) return { reply: await runIntent(intent, question, user) };

  const names = await namesInQuestion(question);
  const res = await ai.classify(question, { knownNames: names });

  if (res.used && res.intent && res.intent !== 'unknown' && res.intent !== 'general_question') {
    const local = await runIntent(res.intent, question, user);
    if (local) return { reply: local, ai: res };
  }
  if (res.used && res.intent === 'general_question' && res.answer) {
    return { reply: res.answer + '\n\n(إجابة عامة من النموذج الخارجي — بياناتك لم تُرسل)', ai: res };
  }
  return { reply: 'لم أفهم السؤال بعد. جرّب: «الأقساط المتأخرة»، «محاضرات اليوم»، «المجموعات المتاحة»، «تحصيل اليوم»، أو أرسل رقم هاتف عميل.', ai: res.used ? res : null };
}

router.get('/', (req, res) => {
  res.render('assistant', {
    title: 'مساعد كيان',
    nav: 'assistant',
    history: req.session.aiHistory || [],
    aiExternal: !!config.aiApiKey,
    aiModel: config.aiModel || ''
  });
});

router.post('/', async (req, res) => {
  const question = (req.body.question || '').trim();
  if (!question) return res.redirect('/assistant');
  let result;
  try {
    result = await answer(question, req.user);
  } catch (e) {
    result = { reply: 'حدث خطأ أثناء جلب البيانات. حاول مرة أخرى أو راجع مدير النظام.' };
  }
  const entry = { q: question, a: result.reply };
  if (result.ai && result.ai.used) {
    entry.sent = result.ai.sent;
    entry.model = result.ai.model || '';
    entry.redactions = result.ai.redactions || [];
  }
  req.session.aiHistory = (req.session.aiHistory || []).concat([entry]).slice(-20);
  res.redirect('/assistant');
});

module.exports = router;
module.exports.answer = answer;
module.exports.detectLocal = detectLocal;
module.exports.runIntent = runIntent;
