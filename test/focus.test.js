const { test } = require('node:test');
const assert = require('node:assert');
const { rankLeads, scoreLead } = require('../src/lib/focus-core');

const now = new Date('2026-12-16T12:00:00Z');

test('المتابعة المتأخرة تطلع الأول بسبب واضح وحل مكتوب', () => {
  const rows = rankLeads([
    { id: 1, status: 'need_follow_up', next_follow_up_at: '2026-12-10T09:00:00Z', last_activity_at: '2026-12-09T09:00:00Z', interest_score: 8, attempts: 1, created_at: '2026-12-01T09:00:00Z' },
    { id: 2, status: 'in progress', next_follow_up_at: null, last_activity_at: '2026-12-15T09:00:00Z', interest_score: 4, attempts: 1, created_at: '2026-12-10T09:00:00Z' }
  ], { now });
  assert.equal(rows[0].id, 1);
  assert.ok(rows[0].reasons.some(r => r.includes('فات من 6 يوم')));
  assert.ok(rows[0].action.includes('اتصل بيه فورًا'));
});

test('ليد مقفول أو مكسوب ميدخلش القائمة', () => {
  const rows = rankLeads([
    { id: 3, status: 'close won', next_follow_up_at: '2026-12-01T09:00:00Z', last_activity_at: null, created_at: '2026-12-01T09:00:00Z' },
    { id: 4, status: 'closed lost', next_follow_up_at: '2026-12-01T09:00:00Z', last_activity_at: null, created_at: '2026-12-01T09:00:00Z' }
  ], { now });
  assert.equal(rows.length, 0);
});

test('ليد جديد بقاله أيام من غير مكالمة بيطلع بدرجة عالية', () => {
  const r = scoreLead({ status: 'new', created_at: '2026-12-11T09:00:00Z', last_activity_at: null, attempts: 0 }, now);
  assert.ok(r.score >= 30);
  assert.ok(r.reasons.some(x => x.includes('مفيش ولا مكالمة')));
});

test('الحد الأقصى للقائمة بيتحترم والترتيب تنازلي', () => {
  const many = Array.from({ length: 12 }, (_, i) => ({ id: i, status: 'need_follow_up', next_follow_up_at: '2026-12-01T09:00:00Z', last_activity_at: '2026-11-20T09:00:00Z', interest_score: 9, attempts: 4, created_at: '2026-11-01T09:00:00Z' }));
  const rows = rankLeads(many, { now, limit: 5 });
  assert.equal(rows.length, 5);
  for (let i = 1; i < rows.length; i++) assert.ok(rows[i - 1].score >= rows[i].score);
});
