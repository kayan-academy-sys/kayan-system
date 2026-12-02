// حالة الليد: مصدر واحد للتسمية (عربي أساسي + إنجليزي تحتيه) واللون.
// المصطلحات دي جاية من شيت المبيعات الحقيقي، عشان الموظفين يشوفوا نفس الكلام اللي بيكتبوه.
const STATUS = [
  { key: 'new', ar: 'جديد', en: 'New', tone: 'teal' },
  { key: 'no_answer', ar: 'لا يرد', en: 'No Answer', tone: 'gray' },
  { key: 'need_follow_up', ar: 'متابعة', en: 'Need follow up', tone: 'orange' },
  { key: 'delayed', ar: 'مؤجل', en: 'Delayed', tone: 'orange' },
  { key: 'recall', ar: 'اطلب تاني', en: 'Recall', tone: 'orange' },
  { key: 'waiting_client', ar: 'مستني العميل', en: 'Waiting client', tone: 'orange' },
  { key: 'in_progress', ar: 'شغال عليه', en: 'In progress', tone: 'teal' },
  { key: 'interested', ar: 'مهتم', en: 'Interested', tone: 'orange' },
  { key: 'not_interested', ar: 'مش مهتم', en: 'Not interested', tone: 'red' },
  { key: 'closed_lost', ar: 'خسرنا العميل', en: 'Closed lost', tone: 'red' },
  { key: 'wrong_number', ar: 'رقم غلط', en: 'Wrong number', tone: 'red' },
  { key: 'close_won', ar: 'تم البيع', en: 'Close won', tone: 'green' },
  { key: 'booked_cash', ar: 'حجز نقدي', en: 'Booked (cash)', tone: 'green' },
  { key: 'booked_installment', ar: 'حجز بالتقسيط', en: 'Booked (installments)', tone: 'green' }
];

const BY_KEY = Object.fromEntries(STATUS.map(s => [s.key, s]));

// الحالات المفتوحة اللي لسه بتحتاج شغل (تُستخدم في «فريش ليدز» والمتابعات)
const ACTIVE = ['new', 'no_answer', 'need_follow_up', 'delayed', 'recall', 'waiting_client', 'in_progress', 'interested'];
const WON = ['close_won', 'booked_cash', 'booked_installment'];
const LOST = ['closed_lost', 'not_interested', 'wrong_number'];

const ACTIVE_SQL = ACTIVE.map(s => `'${s}'`).join(',');
const WON_SQL = WON.map(s => `'${s}'`).join(',');
const LOST_SQL = LOST.map(s => `'${s}'`).join(',');

function tone(key) { return (BY_KEY[key] || {}).tone || 'gray'; }
function ar(key) { return (BY_KEY[key] || {}).ar || key; }
function en(key) { return (BY_KEY[key] || {}).en || ''; }
function label(key) { const s = BY_KEY[key]; return s ? s.ar + ' · ' + s.en : key; }
function isValid(key) { return Object.hasOwn(BY_KEY, key); }

// تحويل قيمة «نوع الاكشن» في الشيت إلى حالة النظام
const SHEET_MAP = {
  'no answer': 'no_answer',
  'need follow up': 'need_follow_up',
  'delayed': 'delayed',
  'recall': 'recall',
  'waiting client': 'waiting_client',
  'waiting clint': 'waiting_client',
  'in progress': 'in_progress',
  'interested': 'interested',
  'not interested': 'not_interested',
  'closed lost': 'closed_lost',
  'close won': 'close_won',
  'coles won recomendacion': 'close_won',
  'wrong number': 'wrong_number',
  'no action': 'new'
};

module.exports = { STATUS, BY_KEY, ACTIVE, WON, LOST, ACTIVE_SQL, WON_SQL, LOST_SQL, tone, ar, en, label, isValid, SHEET_MAP };
