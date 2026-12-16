const crypto = require('crypto');
const { q } = require('../db');
const { can, rolesOf } = require('../lib/permissions');

// تحميل المستخدم من الجلسة
async function loadUser(req, res, next) {
  res.locals.user = null;
  req.user = null;
  const uid = req.session && req.session.userId;
  if (uid) {
    const { rows } = await q('SELECT id, name, email, role, extra_roles, active, session_version FROM users WHERE id=$1', [uid]);
    // إبطال الجلسات: زيادة session_version في قاعدة البيانات تُبطل كل الجلسات القديمة فورًا.
    // تسامح انتقالي: الجلسات الصادرة قبل هذه الميزة (بلا sessionVersion) تُقبل مرة وتُضبط.
    const u = rows[0];
    const versionOk = u && (req.session.sessionVersion == null || u.session_version === req.session.sessionVersion);
    if (u && u.active && versionOk) {
      if (req.session.sessionVersion == null) req.session.sessionVersion = u.session_version;
      // جلسة منزلقة: نجدد الكوكي مرة كل ساعة تقريبًا للمستخدم النشط، فلا يُطرد في منتصف يوم العمل.
      // الخامل أكثر من 12 ساعة تنتهي جلسته كما كان، وإبطال session_version يعمل فورًا كما هو.
      const hourBucket = Math.floor(Date.now() / 3600000);
      if (req.session.t !== hourBucket) req.session.t = hourBucket;
      req.user = u;
      req.user.roles=rolesOf(req.user);
      // آخر ظهور: تحديث مرة كل دقيقة على الأكثر (مش كل طلب) عشان «مين أونلاين» يبقى حقيقي من غير حمل
      q(`UPDATE users SET last_seen_at=now() WHERE id=$1 AND (last_seen_at IS NULL OR last_seen_at < now() - interval '60 seconds')`, [u.id]).catch(() => {});
      res.locals.user = u;
      res.locals.can = (cap) => can(req.user.roles, cap);
    } else {
      req.session = {};
    }
  }
  // عدّاد «فريش ليدز» للبادج في القائمة الجانبية — صفر لغير مسؤولي المبيعات
  res.locals.freshLeads = 0;
  if (req.user) {
    try { res.locals.freshLeads = await require('../lib/fresh-leads').freshLeadsCount(req.user); } catch (e) { res.locals.freshLeads = 0; }
  }
  // CSRF token per session
  if (!req.session.csrf) req.session.csrf = crypto.randomBytes(24).toString('hex');
  res.locals.csrf = req.session.csrf;
  res.locals.L = require('../lib/labels');
  // إصدار الملفات الثابتة: يُرفع مع كل تعديل على CSS/JS لكسر كاش المتصفح (كاش 7 أيام)
  res.locals.assetV = require('../config').assetVersion;
  next();
}

function requireAuth(req, res, next) {
  if (!req.user) return res.redirect('/login?next=' + encodeURIComponent(req.originalUrl));
  next();
}

function requireCap(...caps) {
  return (req, res, next) => {
    if (!req.user) return res.redirect('/login');
    if (caps.some(c => can(req.user.roles, c))) return next();
    res.status(403).render('error', { title: 'غير مسموح', message: 'ليس لديك صلاحية لتنفيذ هذه العملية.' });
  };
}

function csrfCheck(req, res, next) {
  if (['GET', 'HEAD', 'OPTIONS'].includes(req.method)) return next();
  const token = (req.body && req.body._csrf) || req.query._csrf || req.get('x-csrf-token');
  if (!token || token !== req.session.csrf) {
    return res.status(403).render('error', { title: 'خطأ أمان', message: 'رمز التحقق غير صالح. حدّث الصفحة وحاول مرة أخرى.' });
  }
  next();
}

// حد بسيط لمحاولات الدخول
const attempts = new Map();
function loginRateLimit(req, res, next) {
  const key = req.ip + '|' + (req.body.email || '');
  const now = Date.now();
  const rec = attempts.get(key) || { count: 0, reset: now + 10 * 60 * 1000 };
  if (now > rec.reset) { rec.count = 0; rec.reset = now + 10 * 60 * 1000; }
  if (rec.count >= 10) {
    return res.status(429).render('error', { title: 'محاولات كثيرة', message: 'تم تجاوز عدد محاولات الدخول المسموح. انتظر 10 دقائق وحاول مجددًا.' });
  }
  rec.count++;
  attempts.set(key, rec);
  next();
}

module.exports = { loadUser, requireAuth, requireCap, csrfCheck, loginRateLimit };
