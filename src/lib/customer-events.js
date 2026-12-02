const { q } = require('../db');

// ذاكرة العميل: كل حدث يُكتب في customer_events، والتايم لاين يقرأ من الجدول ده
// + من الجداول الأصلية (أنشطة، إسناد، حجوزات، مدفوعات، تسجيل، حضور) عشان تاريخ
// النظام القديم يظهر من غير ما نعيد كتابته.

async function addEvent(ev) {
  const {
    customerId, kind, title, body = null, actorId = null, actorName = null,
    source = 'app', sourceRef = null, occurredAt = null, visibility = 'all', meta = null
  } = ev || {};
  if (!customerId || !kind || !title) return null;
  const { rows } = await q(
    `INSERT INTO customer_events (customer_id, kind, title, body, actor_id, actor_name, source, source_ref, occurred_at, visibility, meta)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,COALESCE($9, now()),$10,$11)
     ON CONFLICT (source, source_ref) WHERE source_ref IS NOT NULL DO NOTHING
     RETURNING id`,
    [customerId, kind, title, body, actorId, actorName, source, sourceRef, occurredAt, visibility, meta ? JSON.stringify(meta) : null]
  );
  return rows[0] ? rows[0].id : null;
}

const TIMELINE_SQL = `
WITH ev AS (
  SELECT ce.id::text AS ref, ce.kind, ce.title, ce.body, ce.occurred_at AS occurred,
         COALESCE(ce.actor_name, u.name) AS actor, ce.source
  FROM customer_events ce
  LEFT JOIN users u ON u.id = ce.actor_id
  WHERE ce.customer_id = $1
  UNION ALL
  SELECT 'la:'||a.id,
         CASE a.type WHEN 'call' THEN 'call' WHEN 'note' THEN 'note' WHEN 'follow_up' THEN 'follow_up' ELSE 'status_change' END,
         CASE a.type WHEN 'call' THEN 'مكالمة' WHEN 'note' THEN 'ملاحظة' WHEN 'follow_up' THEN 'متابعة' ELSE 'تغيير حالة' END
           || COALESCE(' — '||a.result, ''),
         a.notes, a.created_at, u.name,
         COALESCE((SELECT ce2.source FROM customer_events ce2 WHERE ce2.source_ref = 'la:'||a.id LIMIT 1), 'app')
  FROM lead_activities a
  JOIN leads l ON l.id = a.lead_id
  LEFT JOIN users u ON u.id = a.user_id
  WHERE l.customer_id = $1
  UNION ALL
  SELECT 'as:'||x.id, 'assigned',
         'إسناد' || COALESCE(' إلى '||tu.name, ''),
         x.reason, x.created_at, COALESCE(ab.name, 'النظام'), 'app'
  FROM lead_assignments x
  JOIN leads l ON l.id = x.lead_id
  LEFT JOIN users tu ON tu.id = x.to_user_id
  LEFT JOIN users ab ON ab.id = x.assigned_by
  WHERE l.customer_id = $1
  UNION ALL
  SELECT 'or:'||o.id, 'order',
         (CASE o.kind WHEN 'package' THEN 'حجز باقة' ELSE 'حجز كورس' END) || COALESCE(': '||co.name, COALESCE(': '||pk.name, '')),
         o.total_price::text || ' ج.م — ' || (CASE o.payment_type WHEN 'cash' THEN 'نقدي' ELSE 'تقسيط' END)
           || COALESCE(' — ' || o.discount_note, '') || (CASE o.status WHEN 'cancelled' THEN ' (ملغي)' WHEN 'pending' THEN ' (بانتظار الاعتماد)' ELSE '' END),
         o.created_at, u.name, 'app'
  FROM sales_orders o
  LEFT JOIN courses co ON co.id = o.course_id
  LEFT JOIN packages pk ON pk.id = o.package_id
  LEFT JOIN users u ON u.id = o.sales_user_id
  WHERE o.customer_id = $1
  UNION ALL
  SELECT 'pa:'||p.id, 'payment', 'دفعة',
         p.amount::text || ' ج.م — ' ||
         (CASE p.method WHEN 'cash' THEN 'نقدي' WHEN 'bank_transfer' THEN 'تحويل بنكي' WHEN 'instapay' THEN 'إنستاباي' ELSE 'محفظة إلكترونية' END)
           || (CASE p.status WHEN 'voided' THEN ' (ملغاة)' ELSE '' END),
         p.paid_at, u.name, 'app'
  FROM payments p
  JOIN sales_orders o ON o.id = p.order_id
  LEFT JOIN users u ON u.id = p.received_by
  WHERE o.customer_id = $1
  UNION ALL
  SELECT 'en:'||e.id, 'enrollment',
         'تسجيل' || COALESCE(' في '||co.name, '') || COALESCE(' — '||g.name, ''),
         CASE e.status WHEN 'completed' THEN 'أكمل' WHEN 'cancelled' THEN 'ملغي' ELSE 'نشط' END,
         e.created_at, NULL, 'app'
  FROM enrollments e
  LEFT JOIN courses co ON co.id = e.course_id
  LEFT JOIN groups g ON g.id = e.group_id
  WHERE e.customer_id = $1
  UNION ALL
  SELECT 'at:'||at.id, 'attendance',
         CASE at.status WHEN 'absent' THEN 'غياب' WHEN 'late' THEN 'تأخير' WHEN 'excused' THEN 'غياب بعذر' ELSE 'حضور' END,
         COALESCE(g.name, '') || COALESCE(' · '||to_char(s.session_date,'YYYY-MM-DD'), '') || COALESCE(' · '||at.notes, ''),
         at.checked_at, u.name, 'app'
  FROM attendance at
  JOIN enrollments e ON e.id = at.enrollment_id
  LEFT JOIN sessions s ON s.id = at.session_id
  LEFT JOIN groups g ON g.id = s.group_id
  LEFT JOIN users u ON u.id = at.checked_by
  WHERE e.customer_id = $1
)
SELECT ref, kind, title, body, occurred, actor, source
FROM ev
WHERE ($2::timestamptz IS NULL OR occurred < $2)
  AND ($4::text[] IS NULL OR kind = ANY($4::text[]))
ORDER BY occurred DESC, ref DESC
LIMIT $3`;

// نفس الـCTE بدون حد: لتجميع أعداد الأحداث حسب النوع
const CTE_ONLY = TIMELINE_SQL.split('SELECT ref, kind, title, body, occurred, actor, source')[0].replace(/`$/, '');

async function timeline(customerId, { limit = 40, before = null, kinds = null } = {}) {
  const { rows } = await q(TIMELINE_SQL, [customerId, before, limit, kinds]);
  const LS = require('./lead-status');
  // مفاتيح الحالة الإنجليزية تتعرض بالعربي زي باقي النظام
  for (const r of rows) {
    if (r.kind === 'status_change' && r.title) r.title = r.title.replace(/ — (\w+)$/, (m, k) => LS.isValid(k) ? ' — ' + LS.ar(k) : m);
  }
  return rows;
}

async function timelineCounts(customerId) {
  const { rows } = await q(`${CTE_ONLY} SELECT kind, count(*)::int AS n FROM ev GROUP BY 1 ORDER BY 2 DESC`, [customerId]);
  return rows;
}


// ملخص قصير للي حصل مع العميل — يتبعت للموظف الجديد وقت الإسناد
async function handoverSummary(customerId, limit = 5) {
  const events = await timeline(customerId, { limit });
  if (!events.length) return 'مفيش أحداث مسجلة لسه على العميل ده.';
  return events.map(e => {
    const d = e.occurred ? new Date(e.occurred).toISOString().slice(0, 10) : '';
    return d + ' — ' + e.title + (e.body ? ': ' + String(e.body).slice(0, 90) : '');
  }).join('\n');
}

module.exports = { addEvent, timeline, timelineCounts, handoverSummary };
