#!/usr/bin/env node
// تقرير تطبيع أرقام العملاء — قراءة فقط، لا يكتب أي شيء في قاعدة البيانات.
// الغرض: مراجعة ما سيتغير قبل أي تنظيف فعلي. الدمج الفعلي يتم يدويًا عبر
// مسار /customers/:id/merge (بسبب موثق وتأكيد) بعد مراجعة هذا التقرير.
// التشغيل: DATABASE_URL=... node scripts/normalize-phones-report.js
const { q, pool } = require('../src/db');
const { normalizeEgPhone } = require('../src/lib/phone-extract');

(async () => {
  const { rows } = await q('SELECT id, name, phone FROM customers ORDER BY id');
  const wouldChange = [];
  const groups = new Map();
  for (const r of rows) {
    const norm = normalizeEgPhone(r.phone);
    if (norm && norm !== r.phone) wouldChange.push({ id: r.id, name: r.name, from: r.phone, to: norm });
    const key = norm || r.phone;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(r);
  }
  const collisions = [...groups.entries()]
    .filter(([, v]) => v.length > 1)
    .map(([normalized, v]) => ({ normalized, customers: v.map(x => ({ id: x.id, name: x.name, phone: x.phone })) }));

  console.log('=== تقرير تطبيع أرقام العملاء (قراءة فقط — لم يتغير أي شيء) ===');
  console.log(`إجمالي العملاء: ${rows.length}`);
  console.log(`\nأرقام ستتغير صيغتها بالتطبيع (${wouldChange.length}):`);
  for (const ch of wouldChange) console.log(`  #${ch.id} ${ch.name}: "${ch.from}" -> "${ch.to}"`);
  console.log(`\nمجموعات تصادم (أكثر من عميل لنفس الرقم بعد التطبيع) (${collisions.length}):`);
  for (const g of collisions) {
    console.log(`  ${g.normalized}:`);
    for (const cu of g.customers) console.log(`    #${cu.id} ${cu.name} "${cu.phone}"`);
  }
  console.log('\nالخطوات التالية اليدوية:');
  console.log('  1) راجع كل مجموعة تصادم بنفسك — لا دمج تلقائي أبدًا.');
  console.log('  2) ادمج المكررين عبر صفحة العميل (قسم "دمج عميل مكرر") بسبب موثق.');
  console.log('  3) بعد الدمج، الإدخال الجديد (يدوي/شيت/واتساب) يُطبَّع تلقائيًا فلن تتكرر المشكلة.');
  await pool.end();
})().catch(e => { console.error('فشل التقرير:', e.message); process.exit(1); });
