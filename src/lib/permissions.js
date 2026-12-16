// الأدوار والصلاحيات - تُطبق على الواجهة والخادم
const ROLES = {
  admin: 'مدير النظام',
  general_supervisor: 'المشرف العام',
  sales_manager: 'مدير المبيعات',
  sales_team_leader: 'تيم ليدر المبيعات',
  sales_staff: 'موظف مبيعات',
  accounting_manager: 'مدير الحسابات',
  accounting_staff: 'موظف حسابات',
  reception: 'استقبال',
  course_manager: 'مسؤول الكورسات والمجموعات',
  follow_up: 'متابعة'
};
// أدوار قديمة اتدمجت في «متابعة» (الاستقبال + الحسابات + الكورسات والمجموعات) أو في المشرف العام. تفضل شغالة للمستخدمين الحاليين لكن مش بتظهر في اختيار الدور.
const LEGACY_ROLES = ['accounting_manager', 'accounting_staff', 'course_manager'];

const SALES_ROLES = ['sales_manager', 'sales_team_leader', 'sales_staff'];

const CAPS = {
  admin: ['*'],
  // المشرف العام: كل حاجة في النظام زي مدير النظام (قرار المستخدم ٥ ديسمبر ٢٠٢٦: «خلى المشرف العام و مسئول النظام يقدروا يعملوا كل حاجة فى السيسيتم»).
  // الاستثناء الوحيد المقصود: تعديل/تعطيل حساب مدير النظام الأصلي وإسناد دور admin — محمي في routes/admin.js.
  general_supervisor: ['*'],
  sales_manager: [
    'dashboard.view', 'leads.view.all', 'leads.create', 'leads.edit', 'leads.assign', 'leads.monitor',
    'presence.manage', 'customers.view', 'customers.edit',
    'groups.view', 'packages.view', 'courses.view',
    'orders.create', 'orders.view.all',
    'reports.sales', 'reports.export', 'notifications.view', 'ai.use', 'commissions.view.own'
  , 'customers.note'],
  sales_team_leader: [
    // تيم ليدر المبيعات بيشوف كل ليدز فريق المبيعات ويتابعها (طلب المستخدم ١٦ ديسمبر ٢٠٢٦: «خلي التيم ليدر يشوف باقى ليد السيلز ويشوف ايه الأخبار»)
    'dashboard.view', 'leads.view.all', 'leads.create', 'leads.edit', 'leads.assign', 'leads.monitor',
    'customers.view', 'groups.view', 'packages.view', 'courses.view',
    'orders.create', 'orders.view.own', 'notifications.view', 'ai.use', 'commissions.view.own',
    // تيم ليدر بيشوف تارجت وتحقيق وتحصيل وعجز كل موظفي المبيعات (طلب المستخدم ١٦ ديسمبر ٢٠٢٦، بند ٥ و٧)
    'commissions.view.all'
  , 'customers.note'],
  sales_staff: [
    'dashboard.view', 'leads.view.own', 'leads.create', 'leads.edit',
    'customers.view', 'groups.view', 'packages.view', 'courses.view',
    'orders.create', 'orders.view.own', 'notifications.view', 'ai.use', 'commissions.view.own'
  , 'customers.note'],
  accounting_manager: [
    'dashboard.view', 'payments.view', 'payments.create', 'payments.void',
    'installments.view', 'installments.manage', 'expenses.view', 'expenses.create', 'expenses.void',
    'expense_types.manage', 'accounts.view', 'accounts.manage', 'transfers.create', 'transfers.view', 'transfers.void',
    'closings.manage', 'orders.view.all', 'orders.cancel', 'commissions.view.all', 'commissions.manage', 'commissions.execute',
    'reports.finance', 'reports.export', 'notifications.view', 'ai.use',
    // أي دور غير بيعي بيكتب ملاحظة على العميل وتوصل إشعار للسيلز المسؤول (طلب المستخدم ١٦ ديسمبر ٢٠٢٦)
    'customers.view', 'customers.note'
  ],
  accounting_staff: [
    'dashboard.view', 'payments.view', 'payments.create', 'installments.view',
    'expenses.view', 'expenses.create', 'accounts.view', 'transfers.view',
    'orders.view.all', 'reports.finance', 'notifications.view', 'ai.use', 'commissions.view.all', 'commissions.manage',
    'customers.view', 'customers.note'
  ],
  reception: [
    // الريسبشن بيشوف الليدز والعملاء وبيضيف ملاحظة على العميل (طلب المستخدم ١٦ ديسمبر ٢٠٢٦) — من غير أي صلاحية على الفلوس أو الإسناد أو التقارير المالية
    'dashboard.view', 'reception.view', 'attendance.record', 'attendance.view',
    'leads.view.all',
    'customers.view', 'students.search', 'installments.view.limited', 'groups.view', 'courses.view',
    'notifications.view', 'ai.use'
  , 'customers.note'],
  // متابعة: استقبال + حسابات + كورسات ومجموعات + متابعة العملاء. من غير عمولات ولا إسناد ليدز ولا تقارير مبيعات، ومن غير إلغاء مدفوعات أو تحويلات.
  follow_up: [
    'dashboard.view', 'reception.view', 'attendance.record', 'attendance.view',
    'customers.view', 'customers.edit', 'customers.note', 'students.search',
    'installments.view', 'installments.manage', 'payments.view', 'payments.create', 'accounts.view',
    'orders.view.all', 'orders.create',
    'courses.manage', 'trainers.manage', 'groups.manage', 'sessions.manage', 'packages.manage',
    'notifications.view', 'ai.use'
  ],
  course_manager: [
    'dashboard.view', 'courses.manage', 'trainers.manage', 'groups.manage', 'sessions.manage',
    'packages.manage', 'attendance.view', 'reception.view', 'reports.sales',
    'notifications.view', 'ai.use'
  , 'customers.view', 'customers.note']
};

// استثناءات صريحة: المشرف العام عنده '*' لكن النسخ الاحتياطي (الخادم والنسخة المحلية) لمدير النظام فقط.
// قرار المستخدم ١٣ ديسمبر ٢٠٢٦ (رسالة صوتية): «شيل النسخة الاحتياطية من المشرف العام وخليها لمدير النظام بس».
const DENY = { general_supervisor: ['backups'] };
function isDenied(role, cap) { return (DENY[role] || []).some(d => cap === d || cap.startsWith(d + '.')); }
function rolesOf(user) { return [...new Set([user?.role,...(Array.isArray(user?.extra_roles)?user.extra_roles:[])].filter(r=>Object.hasOwn(ROLES,r)))]; }
function can(roleOrRoles, cap) { return (Array.isArray(roleOrRoles)?roleOrRoles:[roleOrRoles]).some(role=>{if(isDenied(role,cap))return false;const list=CAPS[role]||[];return list.includes('*')||list.includes(cap)||list.includes(cap.split('.')[0]+'.*');}); }
function canAny(user,caps){return caps.some(c=>can(rolesOf(user),c));}
module.exports={LEGACY_ROLES,ROLES,SALES_ROLES,CAPS,can,canAny,rolesOf};
