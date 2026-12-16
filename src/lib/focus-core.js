// قائمة التركيز: مين العميل اللي السيلز لازم يركّز عليه النهاردة وليه، وإيه الحل المقترح.
// الحساب هنا محلي بالكود (بديل ثابت لو مزوّد الـAI وقع أو خلص حصته)، وقابل للاختبار.
const ACTIVE = new Set(['new', 'need_follow_up', 'in progress', 'delayed', 'no_answer', 'waiting_client']);

function daysBetween(a, b) {
  if (!a) return null;
  const d1 = new Date(a).getTime(), d2 = new Date(b).getTime();
  if (Number.isNaN(d1) || Number.isNaN(d2)) return null;
  return Math.floor((d2 - d1) / 86400000);
}

function scoreLead(l, now = new Date()) {
  const reasons = [];
  let score = 0;
  const overdueDays = l.next_follow_up_at ? daysBetween(l.next_follow_up_at, now) : null;
  const sinceContact = daysBetween(l.last_activity_at, now);
  const sinceCreated = daysBetween(l.created_at, now);
  const attempts = Number(l.attempts) || 0;
  const interest = Number(l.interest_score) || 0;

  if (!ACTIVE.has(l.status)) return { score: 0, reasons: [], action: null, skip: true };

  if (overdueDays !== null && overdueDays > 0) { score += 40 + Math.min(overdueDays, 10); reasons.push(`ميعاد المتابعة فات من ${overdueDays} يوم`); }
  if (!l.last_activity_at && sinceCreated !== null && sinceCreated >= 2) { score += 30; reasons.push(`اتسجل من ${sinceCreated} يوم ومفيش ولا مكالمة`); }
  if (sinceContact !== null && sinceContact >= 7) { score += 25; reasons.push(`آخر تواصل من ${sinceContact} يوم`); }
  if (l.status === 'need_follow_up') { score += 15; reasons.push('معلّم إنه محتاج متابعة'); }
  if (l.status === 'in progress') { score += 10; reasons.push('في مرحلة التفاوض'); }
  if (interest >= 7) { score += 15; reasons.push(`اهتمامه ${interest}/10`); }
  if (attempts >= 3 && !l.has_booking) { score += 10; reasons.push(`${attempts} محاولات ولسه مفيش حجز`); }
  if (l.status === 'waiting_client') { score += 8; reasons.push('مستني رد العميل'); }

  let action = 'اتصل بيه النهاردة وسجّل نتيجة المكالمة';
  if (overdueDays !== null && overdueDays > 0) action = 'اتصل بيه فورًا وحدّد ميعاد جديد في نفس المكالمة';
  else if (!l.last_activity_at) action = 'أول مكالمة: اعرف احتياجه واعرض عليه المجموعة المناسبة';
  else if (interest >= 7 && !l.has_booking) action = 'ابعته تفاصيل المجموعة والدفع وقفّل الحجز';
  else if (attempts >= 3) action = 'غيّر الزاوية: عرض أو مكالمة في وقت تاني، ولو مفيش رد اقفل السبب';
  else if (l.status === 'waiting_client') action = 'متابعة قصيرة: اسأله لو محتاج أي توضيح يوقف القرار';

  return { score, reasons, action, skip: false };
}

function rankLeads(leads, opts = {}) {
  const now = opts.now || new Date();
  const limit = opts.limit || 8;
  return (leads || [])
    .map(l => {
      const r = scoreLead(l, now);
      return { ...l, score: r.score, reasons: r.reasons, action: r.action, skip: r.skip };
    })
    .filter(l => !l.skip && l.score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, limit);
}

module.exports = { scoreLead, rankLeads, ACTIVE };
