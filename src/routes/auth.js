const express = require('express');
const bcrypt = require('bcryptjs');
const { q } = require('../db');
const { audit } = require('../lib/audit');
const { loginRateLimit } = require('../middleware/auth');

const router = express.Router();

router.get('/login', (req, res) => {
  if (req.user) return res.redirect('/');
  res.render('login', { title: 'تسجيل الدخول', error: null, next: req.query.next || '/' });
});

router.post('/login', loginRateLimit, async (req, res) => {
  const { email, password, next } = req.body;
  const { rows } = await q('SELECT * FROM users WHERE email=$1', [(email || '').trim().toLowerCase()]);
  const user = rows[0];
  if (!user || !user.active || !(await bcrypt.compare(password || '', user.password_hash))) {
    await audit(req, 'login_failed', 'user', user ? user.id : null, { email });
    return res.status(401).render('login', { title: 'تسجيل الدخول', error: 'بيانات الدخول غير صحيحة.', next: next || '/' });
  }
  req.session.userId = user.id;
  req.session.sessionVersion = user.session_version;
  await q('UPDATE users SET last_login_at=now() WHERE id=$1', [user.id]);
  // حضور تلقائي عند الدخول — معطّل افتراضيًا (auto_presence_on_login)؛ يفعّله المدير من الإعدادات.
  // فشله لا يمنع الدخول أبدًا.
  try {
    const ap = (await q(`SELECT value FROM settings WHERE key='auto_presence_on_login'`)).rows[0];
    if (ap && ap.value === true) {
      const salesRoles = ['sales_staff', 'sales_team_leader'];
      if (salesRoles.includes(user.role) || (user.extra_roles || []).some(r => salesRoles.includes(r))) {
        await q(`INSERT INTO staff_presence (user_id, work_date, present, marked_by) VALUES ($1, current_date, TRUE, $1)
                 ON CONFLICT (user_id, work_date) DO NOTHING`, [user.id]);
      }
    }
  } catch (_) { /* الحضور التلقائي راحة فقط — لا يمنع تسجيل الدخول */ }
  await audit(req, 'login', 'user', user.id, {});
  // Accept only same-origin absolute paths, never network-path references.
  let decodedNext = '';
  try { decodedNext = typeof next === 'string' ? decodeURIComponent(next) : ''; } catch (_) {}
  const safeNext = typeof next === 'string' && /^\/(?![\/\\])/.test(next) && !/[\\\x00-\x20\x7f]/.test(next) && /^\/(?![\/\\])/.test(decodedNext) && !/[\\\x00-\x20\x7f]/.test(decodedNext);
  res.redirect(safeNext ? next : '/');
});

router.post('/logout', async (req, res) => {
  if (req.user) await audit(req, 'logout', 'user', req.user.id, {});
  req.session = null;
  res.redirect('/login');
});

// قبول الدعوة وتعيين كلمة المرور
router.get('/invite/:token', async (req, res) => {
  const { rows } = await q(`SELECT * FROM invites WHERE token=$1 AND status='pending' AND expires_at > now()`, [req.params.token]);
  if (!rows.length) return res.status(410).render('error', { title: 'دعوة غير صالحة', message: 'رابط الدعوة غير صالح أو منتهي. اطلب دعوة جديدة من مدير النظام.' });
  res.render('invite', { title: 'قبول الدعوة', invite: rows[0], error: null });
});

router.post('/invite/:token', async (req, res) => {
  const { rows } = await q(`SELECT * FROM invites WHERE token=$1 AND status='pending' AND expires_at > now()`, [req.params.token]);
  const invite = rows[0];
  if (!invite) return res.status(410).render('error', { title: 'دعوة غير صالحة', message: 'رابط الدعوة غير صالح أو منتهي.' });
  const { password, password2 } = req.body;
  if (!password || password.length < 8 || password !== password2) {
    return res.status(400).render('invite', { title: 'قبول الدعوة', invite, error: 'كلمة المرور يجب أن تكون 8 أحرف على الأقل ومتطابقة في الحقلين.' });
  }
  const hash = await bcrypt.hash(password, 12);
  const existing = await q('SELECT id FROM users WHERE email=$1', [invite.email.toLowerCase()]);
  if (existing.rowCount) return res.status(409).render('error', { title: 'حساب موجود', message: 'يوجد حساب بهذا البريد بالفعل. سجّل الدخول مباشرة.' });
  const ins = await q(
    'INSERT INTO users (name, email, password_hash, role, invited_by) VALUES ($1,$2,$3,$4,$5) RETURNING id',
    [invite.name, invite.email.toLowerCase(), hash, invite.role, invite.created_by]
  );
  await q(`UPDATE invites SET status='accepted', accepted_at=now() WHERE id=$1`, [invite.id]);
  req.user = { id: ins.rows[0].id, name: invite.name };
  await audit(req, 'invite_accepted', 'user', ins.rows[0].id, { email: invite.email, role: invite.role });
  req.session.userId = ins.rows[0].id;
  res.redirect('/');
});

// صفحة الحساب: تغيير كلمة المرور + تسجيل الخروج من كل الأجهزة
router.get('/account', (req, res) => {
  if (!req.user) return res.redirect('/login');
  res.render('account', { title: 'حسابي', ok: req.query.ok === '1', error: null });
});

router.post('/account/password', async (req, res) => {
  if (!req.user) return res.redirect('/login');
  const { current_password, password, password2 } = req.body;
  const { rows } = await q('SELECT password_hash FROM users WHERE id=$1', [req.user.id]);
  if (!rows.length || !(await bcrypt.compare(current_password || '', rows[0].password_hash))) {
    return res.status(401).render('account', { title: 'حسابي', ok: false, error: 'كلمة المرور الحالية غير صحيحة.' });
  }
  if (!password || password.length < 8 || password !== password2) {
    return res.status(400).render('account', { title: 'حسابي', ok: false, error: 'كلمة المرور الجديدة يجب أن تكون 8 أحرف على الأقل ومتطابقة في الحقلين.' });
  }
  const hash = await bcrypt.hash(password, 12);
  // تغيير كلمة المرور يُبطل كل الجلسات الأخرى فورًا (زيادة الإصدار)، وتُعاد كتابة جلسة هذا المتصفح بالإصدار الجديد
  const upd = await q('UPDATE users SET password_hash=$1, session_version=session_version+1, updated_at=now() WHERE id=$2 RETURNING session_version', [hash, req.user.id]);
  req.session.sessionVersion = upd.rows[0].session_version;
  await audit(req, 'password_changed', 'user', req.user.id, {});
  res.redirect('/account?ok=1');
});

router.post('/account/logout-all', async (req, res) => {
  if (!req.user) return res.redirect('/login');
  const upd = await q('UPDATE users SET session_version=session_version+1, updated_at=now() WHERE id=$1 RETURNING session_version', [req.user.id]);
  req.session.sessionVersion = upd.rows[0].session_version;
  await audit(req, 'logout_all_devices', 'user', req.user.id, {});
  res.redirect('/account?ok=1');
});

module.exports = router;
