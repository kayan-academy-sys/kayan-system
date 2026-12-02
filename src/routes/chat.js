const express = require('express');
const { q } = require('../db');
const { requireAuth } = require('../middleware/auth');
const { audit } = require('../lib/audit');
const { can, ROLES } = require('../lib/permissions');

// جروب المتابعة: شات واحد لكل الموظفين الفعّالين. الكل بيقرا ويكتب، والمدير بس يخفي رسالة.
const router = express.Router();
router.use(requireAuth);

const SELECT = `SELECT m.id, m.user_id, m.body, m.created_at, m.edited_at, u.name AS user_name, u.role AS user_role
  FROM chat_messages m JOIN users u ON u.id=m.user_id WHERE m.hidden_at IS NULL`;

router.get('/', async (req, res) => {
  const { rows } = await q(`SELECT * FROM (${SELECT} ORDER BY m.id DESC LIMIT 100) t ORDER BY id`);
  res.render('chat', { title: 'جروب المتابعة', nav: 'chat', rows, roles: ROLES, canModerate: can(req.user.roles, 'users.manage') });
});

// استعلام خفيف: الرسائل الأحدث من آخر رقم عند المتصفح + الأرقام المخفية
router.get('/messages', async (req, res) => {
  const after = parseInt(req.query.after, 10) || 0;
  const { rows } = await q(`${SELECT} AND m.id > $1 ORDER BY m.id LIMIT 200`, [after]);
  const hidden = (await q('SELECT id FROM chat_messages WHERE hidden_at IS NOT NULL AND id > $1 - 200', [Math.max(after, 0)])).rows.map(r => r.id);
  const edited = (await q("SELECT id, body, edited_at FROM chat_messages WHERE hidden_at IS NULL AND edited_at > now() - interval '3 hours'")).rows;
  res.json({ rows, hidden, edited });
});

router.post('/', async (req, res) => {
  const body = String(req.body.body || '').trim();
  if (!body || body.length > 2000) return res.status(400).json({ error: 'الرسالة فاضية أو أطول من 2000 حرف' });
  const { rows } = await q('INSERT INTO chat_messages (user_id, body) VALUES ($1,$2) RETURNING id', [req.user.id, body]);
  res.json({ id: rows[0].id });
});

// تعديل الموظف لرسالته هو بس، خلال ساعة من الإرسال
router.post('/:id/edit', async (req, res) => {
  const id = parseInt(req.params.id, 10);
  const body = String(req.body.body || '').trim();
  if (!body || body.length > 2000) return res.status(400).json({ error: 'الرسالة فاضية أو أطول من 2000 حرف' });
  const r = await q(`UPDATE chat_messages SET body=$3, edited_at=now()
    WHERE id=$1 AND user_id=$2 AND hidden_at IS NULL AND created_at > now() - interval '1 hour' RETURNING id`, [id, req.user.id, body]);
  if (!r.rows.length) return res.status(403).json({ error: 'التعديل متاح لرسالتك فقط وخلال ساعة من إرسالها' });
  res.json({ ok: true });
});

router.post('/:id/hide', async (req, res) => {
  if (!can(req.user.roles, 'users.manage')) return res.status(403).json({ error: 'غير مسموح' });
  const id = parseInt(req.params.id, 10);
  await q('UPDATE chat_messages SET hidden_at=now(), hidden_by=$2 WHERE id=$1 AND hidden_at IS NULL', [id, req.user.id]);
  try { await audit(req, 'chat.hide', 'chat_message', id, null); } catch (e) { /* ignore */ }
  res.json({ ok: true });
});

module.exports = router;
