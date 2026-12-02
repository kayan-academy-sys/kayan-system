// طبقة الفهم الخارجي لمساعد كيان.
//
// المبدأ: لا تخرج أي بيانات أكاديمية من النظام.
// اللي بيتبعت للمزوّد هو نص السؤال بعد تنقيته (أرقام هواتف، إيميلات، مبالغ، أي أرقام،
// وأي اسم عميل أو موظف موجود في قاعدة البيانات بيتحوّل لـ[اسم])، ومعاه دليل نظام ثابت
// نفس النص لكل الأسئلة ومفيهوش أي بيانات. النموذج بيرجّع نوع السؤال بس، والبيانات
// الحقيقية بتتجاب محليًا من قاعدة البيانات حسب صلاحية الموظف.

const DEFAULT_TIMEOUT_MS = 9000;

// دليل ثابت عن النظام: نص واحد لكل الأسئلة، بلا أي بيانات.
const GUIDE = [
  'نظام إدارة أكاديمية تدريب. الصفحات: الرئيسية، العملاء المحتملون، العملاء، الحجوزات،',
  'الحسابات (أقساط/مدفوعات/مصروفات)، الكورسات والمجموعات والمحاضرات، الاستقبال والحضور،',
  'التقارير، العمولات، توزيع العملاء.',
  'الحجز: من صفحة العميل المحتمل «إنشاء حجز» ثم اختيار كورس أو باقة ومجموعة، نقدي أو تقسيط،',
  'ثم «اعتماد الحجز». السعر معتمد من النظام ولا تعدّله المبيعات.',
  'الأقساط: الحسابات > الأقساط، تحصيل أو تأجيل، والتأجيل بصلاحية مدير الحسابات مع تسجيل السبب.',
  'التوزيع: صفحة «توزيع العملاء»، للحاضرين فقط، توزيع يومي بعد الرابعة عصرًا، وإعادة توزيع',
  'تلقائي بعد مدة الإسناد من غير حجز.',
  'الأدوار: مبيعات، تيم ليدر، مدير مبيعات، استقبال، كورسات، حسابات، مدير حسابات، مشرف عام،',
  'مدير نظام، ولكل دور صلاحيات محددة.',
  'إلغاء الحجز مرفوض لو عليه مدفوعات: لازم تتلغي المدفوعات الأول.',
  'أنشطة المتابعة: كل مكالمة أو رسالة بتتسجل على العميل المحتمل في سجل الأنشطة، وتحديث الحالة',
  'بيوضح مرحلة الفرصة، والفرص اللي مش بترد بتفضل في المتابعة لحد ما تتقفل بسبب واضح.',
  'الإيصالات: الإيصال النقدي بيتعتمد من الحسابات وبيوصل للمبيعات اللي عمل الحجز.',
  'العمولات: صفحة «عمولات المبيعات» للحسابات، وكل مندوب بيشوف «عمولاتي» بس.',
  'التقارير: صفحة التقارير فيها ملخص المبيعات والتحصيل والمصروفات حسب الفترة المختارة.'
].join(' ');

const INTENTS = [
  'late_installments',
  'today_sessions',
  'available_groups',
  'today_collections',
  'new_customers',
  'customer_lookup',
  'howto_booking',
  'howto_installments',
  'howto_distribution',
  'howto_general',
  'general_question',
  'unknown'
];

const SYSTEM_PROMPT = [
  'أنت مصنّف نوايا لمساعد نظام إدارة أكاديمية تدريب اسمه «كيان».',
  'اقرأ سؤال الموظف وأعد JSON فقط بالشكل: {"intent":"<نية>"}',
  'أو لو السؤال عام عن طريقة العمل ومش محتاج بيانات: {"intent":"general_question","answer":"<إجابة قصيرة>"}',
  'النية واحدة من: ' + INTENTS.join(', ') + '.',
  'قواعد صارمة:',
  '1) ممنوع تكتب أي اسم شخص أو رقم هاتف أو مبلغ أو بيانات عميل في الرد.',
  '2) أسئلة البيانات (أقساط متأخرة، محاضرات اليوم، مجموعات متاحة، تحصيل اليوم، عملاء جدد،',
  'عميل برقمه) ترجّع النية المناسبة فقط والنظام هيجيب البيانات بنفسه.',
  '3) في general_question استخدم دليل النظام المرفق فقط، وبمصري مبسط، في حدود ٦٠ كلمة،',
  'ولو الإجابة مش في الدليل قول: «ده محتاج مدير النظام».',
  '4) أي سؤال عن طريقة العمل أو نصيحة تشغيلية (متابعة عميل، تنظيم شغل، إجراء) -> general_question',
  'مع إجابة من دليل النظام في حدود ٦٠ كلمة.',
  '5) أي سؤال عن شخص معيّن (فيه [اسم] أو بيسأل عن عميل/موظف بالاسم) -> customer_lookup.',
  '6) استخدم unknown فقط لو الكلام مش سؤال مفهوم أصلًا أو خارج شغل الأكاديمية.',
  '7) مفيش نص خارج JSON.'
].join('\n');

// تطبيع الأرقام العربية الهندية لأرقام إنجليزية قبل التنقية
function normalizeDigits(text) {
  return text.replace(/[\u0660-\u0669]/g, (d) => String(d.charCodeAt(0) - 0x0660))
    .replace(/[\u06F0-\u06F9]/g, (d) => String(d.charCodeAt(0) - 0x06F0));
}

// تنقية نص السؤال قبل أي إرسال خارجي. ترجّع النص المنقّى وقائمة بأنواع اللي اتشال.
function scrub(raw, knownNames = []) {
  let text = normalizeDigits(String(raw == null ? '' : raw));
  const redactions = [];
  const note = (label) => { if (!redactions.includes(label)) redactions.push(label); };

  text = text.replace(/[\w.+-]+@[\w-]+\.[\w.]+/g, () => { note('email'); return '[بريد]'; });
  text = text.replace(/\+?\d[\d\s\-()]{6,}\d/g, () => { note('phone'); return '[رقم]'; });
  text = text.replace(/\d[\d.,]*\s*(?:ج\.?\s*م|جنيه|جنيها|EGP|ريال|دولار)/gi, () => { note('amount'); return '[مبلغ]'; });
  text = text.replace(/\d+/g, () => { note('number'); return '[رقم]'; });

  for (const name of knownNames) {
    const n = String(name == null ? '' : name).trim();
    if (n.length < 3) continue;
    const escaped = n.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const re = new RegExp(escaped, 'gi');
    if (re.test(text)) {
      note('name');
      text = text.replace(re, '[اسم]');
    }
  }

  return { text: text.replace(/\s+/g, ' ').trim(), redactions };
}

// استخراج النية من رد النموذج، مع رفض أي نية غير معروفة
function parseReply(content) {
  let data;
  try {
    data = typeof content === 'string' ? JSON.parse(content) : content;
  } catch (e) {
    return { intent: 'unknown', answer: '' };
  }
  if (!data || typeof data !== 'object') return { intent: 'unknown', answer: '' };
  const intent = INTENTS.includes(data.intent) ? data.intent : 'unknown';
  const answer = intent === 'general_question' ? String(data.answer || '').slice(0, 600) : '';
  return { intent, answer };
}

// إرسال السؤال المنقّى للمزوّد الخارجي. بيرجّع {used, intent, answer, sent, redactions, model, ms}
// ولو الإعداد ناقص أو المزوّد فشل بيرجّع used=false مع السبب (المساعد بيكمّل محليًا).
async function classify(question, opts = {}) {
  const config = require('../config');
  const url = opts.url || config.aiApiUrl;
  const key = opts.key || config.aiApiKey;
  const models = String(opts.model || config.aiModel || '').split(',').map((m) => m.trim()).filter(Boolean);
  const fetchImpl = opts.fetch || global.fetch;
  if (!url || !key || !models.length) return { used: false, reason: 'not_configured' };

  const { text, redactions } = scrub(question, opts.knownNames || []);
  if (!text) return { used: false, reason: 'empty_after_scrub' };

  // سلسلة نماذج: لو الأول مشغول أو رفض، بنجرب اللي بعده (المزوّدين المجانيين بيتزحموا).
  let last = { used: false, reason: 'no_model_tried' };
  for (const model of models) {
    const res = await askModel({ url, key, model, text, redactions, fetchImpl, timeoutMs: opts.timeoutMs });
    if (res.used) return res;
    last = res;
  }
  return last;
}

async function askModel({ url, key, model, text, redactions, fetchImpl, timeoutMs }) {
  const body = {
    model,
    temperature: 0,
    max_tokens: 260,
    response_format: { type: 'json_object' },
    messages: [
      { role: 'system', content: SYSTEM_PROMPT + '\n\nدليل النظام:\n' + GUIDE },
      { role: 'user', content: text }
    ]
  };

  const started = Date.now();
  const controller = typeof AbortController === 'function' ? new AbortController() : null;
  const timer = controller ? setTimeout(() => controller.abort(), timeoutMs || DEFAULT_TIMEOUT_MS) : null;
  try {
    const res = await fetchImpl(url, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: 'Bearer ' + key,
        'HTTP-Referer': 'https://kayan-academy-preview.up.railway.app',
        'X-Title': 'Kayan Assistant'
      },
      body: JSON.stringify(body),
      signal: controller ? controller.signal : undefined
    });
    const raw = await res.text();
    const ms = Date.now() - started;
    if (!res.ok) return { used: false, reason: 'provider_' + res.status, model, sent: text, redactions, ms };
    let payload;
    try { payload = JSON.parse(raw); } catch (e) { return { used: false, reason: 'bad_json', model, sent: text, redactions, ms }; }
    const content = payload && payload.choices && payload.choices[0] && payload.choices[0].message
      ? payload.choices[0].message.content : '';
    const parsed = parseReply(content);
    if (parsed.intent === 'unknown') return { used: false, reason: 'unknown_intent', model, sent: text, redactions, ms };
    return {
      used: true,
      intent: parsed.intent,
      answer: parsed.answer,
      sent: text,
      redactions,
      model: (payload && payload.model) || model,
      ms
    };
  } catch (e) {
    return { used: false, reason: e && e.name === 'AbortError' ? 'timeout' : 'network', model, sent: text, redactions, ms: Date.now() - started };
  } finally {
    if (timer) clearTimeout(timer);
  }
}

module.exports = { scrub, classify, askModel, parseReply, INTENTS, GUIDE, SYSTEM_PROMPT, normalizeDigits };
