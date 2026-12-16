// بروفيت ١٪ — اختبار الحساب نفسه بالأرقام (دالة نقية، مش محتاج قاعدة بيانات)
const { test } = require('node:test');
const assert = require('node:assert');
const { computeProfit } = require('../src/lib/profit-core');

const RULE = { rate_pct: 1, threshold_pct: 80 };
const T = 50000;

test('١) شهر ٧٩.٩٩٪ من التارجت ميتحسبش خالص', () => {
  const r = computeProfit([{ mkey: '2027-01', target: T, invoiced: 39995, collected: 10000 }], RULE);
  assert.equal(r.months[0].pct, 79.99);
  assert.equal(r.months[0].eligible, false);
  assert.equal(r.base, 0);
  assert.equal(r.profit, 0);
});

test('٢) شهر ٨٠٪ بالظبط يتحسب', () => {
  const r = computeProfit([{ mkey: '2027-02', target: T, invoiced: 40000, collected: 10000 }], RULE);
  assert.equal(r.months[0].pct, 80);
  assert.equal(r.months[0].eligible, true);
  assert.equal(r.base, 10000);
  assert.equal(r.profit, 100);
});

test('٣) شهر فوق التارجت يتحسب بكل تحصيله', () => {
  const r = computeProfit([{ mkey: '2027-03', target: T, invoiced: 70000, collected: 25000 }], RULE);
  assert.equal(r.months[0].eligible, true);
  assert.equal(r.base, 25000);
  assert.equal(r.profit, 250);
});

test('٤) ديبوزيت في شهر والباقي في شهر تاني — كل جزء في شهره', () => {
  const r = computeProfit([
    { mkey: '2027-01', target: T, invoiced: 50000, collected: 500 },     // مقدم ديبوزيت
    { mkey: '2027-02', target: T, invoiced: 50000, collected: 2500 }     // باقي الحجز
  ], RULE);
  assert.equal(r.months[0].counted, 500);
  assert.equal(r.months[1].counted, 2500);
  assert.equal(r.base, 3000);
  assert.equal(r.profit, 30);
});

test('٤ب) الشهر اللي تحت العتبة بيستبعد جزءه هو بس', () => {
  const r = computeProfit([
    { mkey: '2027-01', target: T, invoiced: 50000, collected: 500 },
    { mkey: '2027-02', target: T, invoiced: 10000, collected: 2500 }     // ٢٠٪ — مستبعد
  ], RULE);
  assert.equal(r.base, 500);
  assert.equal(r.profit, 5);
});

test('٥) دفعة اتعملها عكس مالي: الشهر بيرجع صفر والبروفيت ميتأثرش', () => {
  // التحصيل في الاستعلام بيتجمع من المدفوعات النشطة بس (status='active')،
  // فدفعة ملغاة بترجع صفر هنا ومالهاش أي أثر.
  const r = computeProfit([{ mkey: '2027-04', target: T, invoiced: 50000, collected: 0 }], RULE);
  assert.equal(r.base, 0);
  assert.equal(r.profit, 0);
});

test('سنة كاملة: الشهور المستبعدة متأثرش على المحسوبة', () => {
  const r = computeProfit([
    { mkey: '2027-01', target: T, invoiced: 39999, collected: 9000 },  // ٧٩.٩٩٨٪ مستبعد
    { mkey: '2027-02', target: T, invoiced: 40000, collected: 9000 },  // ٨٠٪ محسوب
    { mkey: '2027-03', target: T, invoiced: 60000, collected: 12000 }  // فوق محسوب
  ], RULE);
  assert.equal(r.base, 21000);
  assert.equal(r.profit, 210);
  assert.equal(r.months.filter(m => m.eligible).length, 2);
});
