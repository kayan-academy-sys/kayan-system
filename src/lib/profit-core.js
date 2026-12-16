// حساب البروفيت السنوي (١٪) — دالة نقية قابلة للاختبار من غير قاعدة بيانات.
// القاعدة (تأكيد المستخدم ١٦ ديسمبر ٢٠٢٦): ١٪ على التحصيل الفعلي لكل سيلز على حدا،
// سنوي ويتصرف مرة واحدة، وأي شهر تحقيق الفواتير فيه أقل من ٨٠٪ من التارجت،
// التحصيل بتاع الشهر ده ميتحسبش خالص.
function computeProfit(months, rule) {
  const threshold = Number(rule && rule.threshold_pct) > 0 ? Number(rule.threshold_pct) : 80;
  const rate = Number(rule && rule.rate_pct) >= 0 ? Number(rule.rate_pct) : 1;
  const rows = [];
  let base = 0;
  for (const m of months || []) {
    const target = Number(m.target) || 0;
    const invoiced = Number(m.invoiced) || 0;
    const collected = Number(m.collected) || 0;
    // التارجت صفر: مفيش عتبة نقيس عليها، فالشهر يتحسب لو فيه فواتير
    const pct = target > 0 ? (invoiced / target) * 100 : (invoiced > 0 ? 100 : 0);
    const eligible = pct >= threshold;
    const counted = eligible ? collected : 0;
    base += counted;
    rows.push({ mkey: m.mkey, target, invoiced, collected, pct: Math.round(pct * 100) / 100, eligible, counted });
  }
  const profit = Math.round(base * rate * 100) / 10000;
  return { months: rows, base: Math.round(base * 100) / 100, profit };
}

module.exports = { computeProfit };
