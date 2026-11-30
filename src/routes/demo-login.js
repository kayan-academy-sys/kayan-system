// PREVIEW ONLY (branch railway-preview). Not for main. Enabled only when DEMO_LOGIN_TOKEN is set.
// Opens a signed-in session for the fictional @kayan.local demo accounts so training videos can be recorded.
const express = require('express');
const crypto = require('crypto');
const { q } = require('../db');
const router = express.Router();
const ROLES = {
  admin: 'admin@kayan.local', sales_manager: 'sales.manager@kayan.local', team_leader: 'team.leader@kayan.local',
  sales_1: 'sales1@kayan.local', sales_2: 'sales2@kayan.local', accounting_manager: 'acc.manager@kayan.local',
  accounting_staff: 'acc1@kayan.local', reception: 'reception@kayan.local', course_manager: 'courses@kayan.local',
  general_supervisor: 'supervisor@kayan.local'
};
router.get('/:role', async (req, res) => {
  const tok = String(req.query.k || ''), want = String(process.env.DEMO_LOGIN_TOKEN || '');
  const a = Buffer.from(tok), b = Buffer.from(want);
  if (!want || a.length !== b.length || !crypto.timingSafeEqual(a, b)) return res.status(404).send('Not found');
  const email = ROLES[req.params.role];
  if (!email) return res.status(404).send('Not found');
  const { rows } = await q('SELECT id, session_version, active FROM users WHERE email=$1', [email]);
  if (!rows[0] || !rows[0].active) return res.status(404).send('Not found');
  req.session.userId = rows[0].id;
  req.session.sessionVersion = rows[0].session_version;
  res.redirect('/');
});
module.exports = router;
