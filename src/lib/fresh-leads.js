const { q } = require('../db');
const { can } = require('./permissions');
const { ACTIVE_SQL } = require('./lead-status');

// «فريش» = ليد لسه مفتوح ومحدش سجّل عليه مكالمة.
// بيتحسب بس ليدز الشهر الحالي والشهر اللي فات (حسب محمد).
// أول مكالمة تتسجل على الليد، يخرج من العدّاد تلقائيًا (حسب اتفاق محمد).
const FRESH_SQL = `l.status IN (${ACTIVE_SQL})
  AND (l.created_at AT TIME ZONE 'Africa/Cairo') >= date_trunc('month', now() AT TIME ZONE 'Africa/Cairo') - interval '1 month'
  AND NOT EXISTS (SELECT 1 FROM lead_activities a WHERE a.lead_id=l.id AND a.type='call')`;

const cache = new Map(); // userId -> { n, at }
const TTL_MS = 30000;

function scopeFor(user) {
  if (can(user.roles, 'leads.view.all')) return { sql: '', params: [] };
  if (can(user.roles, 'leads.view.own')) return { sql: 'AND (l.assigned_to=$1 OR l.created_by=$1)', params: [user.id] };
  return null;
}

async function freshLeadsCount(user) {
  if (!user || !user.roles) return 0;
  const scope = scopeFor(user);
  if (!scope) return 0;
  const hit = cache.get(user.id);
  if (hit && Date.now() - hit.at < TTL_MS) return hit.n;
  const { rows } = await q(`SELECT count(*)::int AS n FROM leads l WHERE ${FRESH_SQL} ${scope.sql}`, scope.params);
  const n = rows[0] ? rows[0].n : 0;
  cache.set(user.id, { n, at: Date.now() });
  return n;
}

// يُنادى بعد أي تسجيل مكالمة/نشاط حتى يتحدّث البادج فورًا بدل ما ينتظر الكاش
function invalidateFreshLeads(userId) {
  if (userId) cache.delete(userId); else cache.clear();
}

module.exports = { FRESH_SQL, freshLeadsCount, invalidateFreshLeads };
