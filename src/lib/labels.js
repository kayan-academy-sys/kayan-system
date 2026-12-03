const LS = require('./lead-status');

module.exports = {
  leadStatus: Object.fromEntries([...LS.STATUS.map(x => [x.key, x.en]), ...Object.keys(LS.LEGACY).map(k => [k, LS.label(k)])]),
  leadStatusEn: Object.fromEntries(LS.STATUS.map(x => [x.key, x.en])),
  leadStatusTone: Object.fromEntries([...LS.STATUS.map(x => [x.key, x.tone]), ...Object.keys(LS.LEGACY).map(k => [k, LS.tone(k)])]),
  leadStatusList: LS.STATUS,
  leadSource: { whatsapp: 'واتساب', facebook: 'فيسبوك', instagram: 'إنستجرام', tiktok: 'تيك توك', website: 'الموقع', manual: 'إدخال يدوي', other: 'أخرى' },
  groupStatus: { draft: 'مسودة', open: 'متاحة للحجز', nearly_full: 'قاربت على الاكتمال', full: 'مكتملة', running: 'جارية', finished: 'منتهية', cancelled: 'ملغاة' },
  sessionStatus: { scheduled: 'مجدولة', done: 'تمت', postponed: 'مؤجلة', cancelled: 'ملغاة' },
  paymentMethod: { cash: 'نقدي', bank_transfer: 'تحويل بنكي', instapay: 'إنستاباي', wallet: 'محفظة إلكترونية' },
  accountType: { cash: 'خزينة', bank: 'حساب بنكي', instapay: 'إنستاباي', wallet: 'محفظة إلكترونية' },
  attendanceStatus: { present: 'حاضر', absent: 'غائب', late: 'متأخر', excused: 'غياب بعذر' },
  orderStatus: { pending: 'بانتظار الاعتماد', approved: 'معتمد', cancelled: 'ملغي' },
  activityType: { call: 'مكالمة', note: 'ملاحظة', follow_up: 'متابعة', status_change: 'تغيير حالة' }
};
