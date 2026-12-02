// اختبارات طبقة الفهم الخارجي لمساعد كيان — بدون قاعدة بيانات.
const test = require('node:test');
const assert = require('node:assert');
const ai = require('../src/lib/ai-assistant');

test('scrub: يحذف الهاتف والإيميل والمبلغ والأرقام', () => {
  const out = ai.scrub('العميل أحمد اتصل من 01012345678 وقال إنه دفع 3500 جنيه وإيميله a.b@test.com');
  assert.ok(!/\d/.test(out.text), 'لازم مفيش أي رقم في النص المنقّى: ' + out.text);
  assert.ok(out.text.includes('[رقم]'));
  assert.ok(out.text.includes('[مبلغ]'));
  assert.ok(out.text.includes('[بريد]'));
  assert.ok(out.redactions.includes('phone'));
  assert.ok(out.redactions.includes('email'));
  assert.ok(out.redactions.includes('amount'));
});

test('scrub: يحذف أسماء العملاء المعروفة', () => {
  const out = ai.scrub('محمود عبد الرحمن عنده قسط متأخر؟', ['محمود عبد الرحمن']);
  assert.ok(!out.text.includes('محمود'), out.text);
  assert.ok(out.text.includes('[اسم]'));
  assert.ok(out.redactions.includes('name'));
});

test('scrub: يطبع الأرقام العربية الهندية ويحذفها', () => {
  const out = ai.scrub('اتصل على ٠١٠١٢٣٤٥٦٧٨');
  assert.ok(!/[٠-٩]/.test(out.text));
  assert.ok(!/\d/.test(out.text), out.text);
});

test('scrub: النص العادي يفضل زي ما هو', () => {
  const out = ai.scrub('إزاي أعمل حجز تقسيط؟');
  assert.strictEqual(out.text, 'إزاي أعمل حجز تقسيط؟');
  assert.deepStrictEqual(out.redactions, []);
});

test('classify: بدون إعدادات يرجع not_configured', async () => {
  const res = await ai.classify('سؤال', { url: '', key: '', model: '' });
  assert.strictEqual(res.used, false);
  assert.strictEqual(res.reason, 'not_configured');
});

test('classify: يرسل النص المنقّى فقط ويقرأ النية', async () => {
  let captured = null;
  const fakeFetch = async (url, opts) => {
    captured = { url, headers: opts.headers, body: JSON.parse(opts.body) };
    return { ok: true, status: 200, text: async () => JSON.stringify({ model: 'test/free', choices: [{ message: { content: '{"intent":"late_installments"}' } }] }) };
  };
  const res = await ai.classify('مين متأخر في الأقساط؟ العميل 01098765432 دفع 2000 جنيه', {
    url: 'https://example.test/chat', key: 'k-123', model: 'test/free', fetch: fakeFetch
  });
  assert.strictEqual(res.used, true);
  assert.strictEqual(res.intent, 'late_installments');
  const userMsg = captured.body.messages[1].content;
  assert.ok(!/\d/.test(userMsg), 'المُرسل لازم يخلو من الأرقام: ' + userMsg);
  assert.ok(!userMsg.includes('01098765432'));
  assert.ok(!userMsg.includes('2000'));
  assert.strictEqual(captured.headers.authorization, 'Bearer k-123');
  assert.strictEqual(captured.body.model, 'test/free');
});

test('classify: فشل المزوّد (429) يرجع used=false والمساعد يكمّل محليًا', async () => {
  const fakeFetch = async () => ({ ok: false, status: 429, text: async () => 'rate limited' });
  const res = await ai.classify('سؤال عام', { url: 'https://example.test/chat', key: 'k', model: 'm', fetch: fakeFetch });
  assert.strictEqual(res.used, false);
  assert.strictEqual(res.reason, 'provider_429');
});

test('classify: رد مش JSON يعتبر فشل والمساعد يكمّل محليًا', async () => {
  const fakeFetch = async () => ({ ok: true, status: 200, text: async () => JSON.stringify({ choices: [{ message: { content: 'آسف مش فاهم' } }] }) });
  const res = await ai.classify('سؤال', { url: 'https://example.test/chat', key: 'k', model: 'm', fetch: fakeFetch });
  assert.strictEqual(res.used, false);
  assert.strictEqual(res.reason, 'unknown_intent');
});

test('classify: سلسلة نماذج — الأول 429 والتاني ينجح', async () => {
  const seen = [];
  const fakeFetch = async (url, opts) => {
    const model = JSON.parse(opts.body).model;
    seen.push(model);
    if (model === 'busy:free') return { ok: false, status: 429, text: async () => 'busy' };
    return { ok: true, status: 200, text: async () => JSON.stringify({ model, choices: [{ message: { content: '{"intent":"today_sessions"}' } }] }) };
  };
  const res = await ai.classify('محاضرات النهاردة', { url: 'https://example.test/chat', key: 'k', model: 'busy:free, good:free', fetch: fakeFetch });
  assert.deepStrictEqual(seen, ['busy:free', 'good:free']);
  assert.strictEqual(res.used, true);
  assert.strictEqual(res.intent, 'today_sessions');
  assert.strictEqual(res.model, 'good:free');
});

test('parseReply: يرفض النوايا غير المعروفة ويقبل general_question', () => {
  assert.strictEqual(ai.parseReply('{"intent":"delete_everything"}').intent, 'unknown');
  const g = ai.parseReply('{"intent":"general_question","answer":"من صفحة الحجوزات"}');
  assert.strictEqual(g.intent, 'general_question');
  assert.strictEqual(g.answer, 'من صفحة الحجوزات');
});

test('detectLocal: يفهم صيغ السؤال المختلفة محليًا', () => {
  const assistant = require('../src/routes/assistant');
  assert.strictEqual(assistant.detectLocal('مين عليه أقساط متأخرة؟'), 'late_installments');
  assert.strictEqual(assistant.detectLocal('عندي محاضرات النهاردة؟'), 'today_sessions');
  assert.strictEqual(assistant.detectLocal('فاضل أماكن في مجموعات؟'), 'available_groups');
  assert.strictEqual(assistant.detectLocal('تحصيل اليوم كام؟'), 'today_collections');
  assert.strictEqual(assistant.detectLocal('عندي عميل جديد'), 'new_customers');
  assert.strictEqual(assistant.detectLocal('كيف أعمل حجز تقسيط؟'), 'howto_booking');
  assert.strictEqual(assistant.detectLocal('رقم 01012345678'), 'customer_lookup');
  assert.strictEqual(assistant.detectLocal('إيه أخبار الفريق؟'), null);
});
