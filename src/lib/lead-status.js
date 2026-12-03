// حالة الليد (الاكشن): مصدر واحد للتسمية واللون. الأسماء بالإنجليزي بالظبط زي قائمة الاكشن في شيت المبيعات.
const STATUS = [
  { key: 'no_action', ar: 'No action', en: 'No action', tone: 'gray' },
  { key: 'no_answer', ar: 'No Answer', en: 'No Answer', tone: 'yellow' },
  { key: 'need_follow_up', ar: 'need follow up', en: 'need follow up', tone: 'orange' },
  { key: 'waiting_client', ar: 'Waiting client', en: 'Waiting client', tone: 'green' },
  { key: 'close_won', ar: 'close won', en: 'close won', tone: 'darkgreen' },
  { key: 'close_won_recommendation', ar: 'close won recommendation', en: 'close won recommendation', tone: 'darkgreen' },
  { key: 'booked_cash', ar: 'booked cash', en: 'booked cash', tone: 'darkteal' },
  { key: 'booked_installment', ar: 'booked installment', en: 'booked installment', tone: 'amber' },
  { key: 'delayed', ar: 'delayed', en: 'delayed', tone: 'brown' },
  { key: 'closed_lost', ar: 'closed lost', en: 'closed lost', tone: 'pink' },
  { key: 'not_interested', ar: 'not interested', en: 'not interested', tone: 'darkred' },
  { key: 'new', ar: 'new', en: 'new', tone: 'purple' },
  { key: 'wrong_number', ar: 'wrong number', en: 'wrong number', tone: 'darkblue' },
  { key: 'in_progress', ar: 'in progress', en: 'in progress', tone: 'lightblue' }
];

// حالتين قديمتين اتشالوا من القائمة (ترحيل 023). بتظهر في السجل القديم باسم الحالة اللي اتنقلت لها.
const LEGACY = {
  recall: 'need_follow_up',
  interested: 'in_progress'
};

const BY_KEY = Object.fromEntries(STATUS.map(s => [s.key, s]));
const resolve = key => BY_KEY[key] || BY_KEY[LEGACY[key]] || null;

// الحالات المفتوحة اللي لسه بتحتاج شغل (تُستخدم في «فريش ليدز» والمتابعات)
const ACTIVE = ['new', 'no_action', 'no_answer', 'need_follow_up', 'delayed', 'waiting_client', 'in_progress'];
const WON = ['close_won', 'close_won_recommendation', 'booked_cash', 'booked_installment'];
const LOST = ['closed_lost', 'not_interested', 'wrong_number'];

const ACTIVE_SQL = ACTIVE.map(s => `'${s}'`).join(',');
const WON_SQL = WON.map(s => `'${s}'`).join(',');
const LOST_SQL = LOST.map(s => `'${s}'`).join(',');

function tone(key) { return (resolve(key) || {}).tone || 'gray'; }
function ar(key) { return (resolve(key) || {}).ar || key; }
function en(key) { return (resolve(key) || {}).en || ''; }
function label(key) { const s = resolve(key); return s ? s.en : key; }
function isValid(key) { return Object.hasOwn(BY_KEY, key); }

// تحويل قيمة «نوع الاكشن» في الشيت (بعد شيل كلمة old) إلى حالة النظام
const SHEET_MAP = {
  'no action': 'no_action',
  'no answer': 'no_answer',
  'need follow up': 'need_follow_up',
  'waiting client': 'waiting_client',
  'waiting clint': 'waiting_client',
  'close won': 'close_won',
  'close won recommendation': 'close_won_recommendation',
  'coles won recomendacion': 'close_won_recommendation',
  'delayed': 'delayed',
  'closed lost': 'closed_lost',
  'not interested': 'not_interested',
  'new': 'new',
  'wrong number': 'wrong_number',
  'in progress': 'in_progress',
  // أسماء قديمة كانت في النظام
  'recall': 'need_follow_up',
  'interested': 'in_progress'
};

module.exports = { STATUS, LEGACY, BY_KEY, ACTIVE, WON, LOST, ACTIVE_SQL, WON_SQL, LOST_SQL, tone, ar, en, label, isValid, SHEET_MAP };
