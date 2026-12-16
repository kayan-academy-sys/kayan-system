const { q } = require('../db');
const { getSetting } = require('./settings');
const { computeProfit } = require('./profit-core');
const { getRule: getCommissionRule } = require('./commissions');

const RULE_KEY = 'profit_rule_v1';
const DEFAULTS = { rate_pct: 1, threshold_pct: 80, start_year: 2027 };

async function getRule() {
  const r = await getSetting(RULE_KEY, {});
  return {
    rate_pct: Number.isFinite(parseFloat(r.rate_pct)) ? parseFloat(r.rate_pct) : DEFAULTS.rate_pct,
    threshold_pct: parseFloat(r.threshold_pct) > 0 ? parseFloat(r.threshold_pct) : DEFAULTS.threshold_pct,
    start_year: parseInt(r.start_year, 10) > 2000 ? parseInt(r.start_year, 10) : DEFAULTS.start_year
  };
}

// فواتير وتحصيلات موظف واحد لكل شهر في سنة معينة (حدود الشهر بتوقيت القاهرة)
async function monthsOfYear(userId, year, rule) {
  const from = `${year}-01-01`;
  const inv = (await q(`
    SELECT to_char(date_trunc('month', o.created_at AT TIME ZONE 'Africa/Cairo'), 'YYYY-MM') AS mkey,
           COALESCE(sum(o.total_price),0) AS t
    FROM sales_orders o
    WHERE o.sales_user_id=$1 AND o.status='approved'
      AND o.created_at >= ($2::date)::timestamp AT TIME ZONE 'Africa/Cairo'
      AND o.created_at < (($2::date + interval '1 year')::date)::timestamp AT TIME ZONE 'Africa/Cairo'
    GROUP BY 1`, [userId, from])).rows;
  const col = (await q(`
    SELECT to_char(date_trunc('month', p.paid_at AT TIME ZONE 'Africa/Cairo'), 'YYYY-MM') AS mkey,
           COALESCE(sum(p.amount),0) AS t
    FROM payments p JOIN sales_orders o ON o.id=p.order_id
    WHERE o.sales_user_id=$1 AND p.status='active' AND o.status='approved'
      AND p.paid_at >= ($2::date)::timestamp AT TIME ZONE 'Africa/Cairo'
      AND p.paid_at < (($2::date + interval '1 year')::date)::timestamp AT TIME ZONE 'Africa/Cairo'
    GROUP BY 1`, [userId, from])).rows;
  const tgt = (await q('SELECT monthly_target FROM users WHERE id=$1', [userId])).rows[0];
  // نفس تارجت الموظف المستخدم في العمولة: تارجته الشخصية، وإلا تارجت قاعدة العمولة
  const commissionRule = await getCommissionRule();
  const target = tgt && parseFloat(tgt.monthly_target) > 0 ? parseFloat(tgt.monthly_target) : commissionRule.target;
  const keys = new Set([...inv.map(r => r.mkey), ...col.map(r => r.mkey)]);
  return [...keys].sort().map(mkey => ({
    mkey,
    target,
    invoiced: parseFloat((inv.find(r => r.mkey === mkey) || { t: 0 }).t),
    collected: parseFloat((col.find(r => r.mkey === mkey) || { t: 0 }).t)
  }));
}

async function profitForUser(userId, year, rule) {
  const months = await monthsOfYear(userId, year, rule);
  return computeProfit(months, rule);
}

module.exports = { RULE_KEY, DEFAULTS, getRule, monthsOfYear, profitForUser, computeProfit };
