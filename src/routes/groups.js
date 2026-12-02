const express = require('express');
const { q, tx } = require('../db');
const { requireAuth, requireCap } = require('../middleware/auth');
const { audit } = require('../lib/audit');
const { can } = require('../lib/permissions');

const router = express.Router();
router.use(requireAuth, requireCap('groups.view', 'groups.manage'));

async function groupsWithCounts(status) {
  let where = '';
  const params = [];
  if (status) { params.push(status); where = 'WHERE g.status=$1'; }
  return (await q(`SELECT g.*, c.name AS course_name, t.name AS trainer_name,
    (SELECT count(*) FROM enrollments e WHERE e.group_id=g.id AND e.status='active') AS booked
    FROM groups g JOIN courses c ON c.id=g.course_id LEFT JOIN trainers t ON t.id=g.trainer_id
    ${where} ORDER BY g.start_date NULLS LAST, g.id DESC`, params)).rows;
}

router.get('/', async (req, res) => {
  const rows = await groupsWithCounts(req.query.status || null);
  const courses = (await q(`SELECT * FROM courses WHERE status='active' ORDER BY name`)).rows;
  const trainers = (await q(`SELECT * FROM trainers WHERE status='active' ORDER BY name`)).rows;
  res.render('groups/index', { title: 'المجموعات', nav: 'groups', rows, courses, trainers, query: req.query });
});

router.post('/', requireCap('groups.manage'), async (req, res) => {
  const { course_id, trainer_id, name, start_date, end_date, capacity, days_of_week, time_from, time_to, status, branch } = req.body;
  const validStatus = ['draft','open'];
  const validBranch = ['الدقي','مدينة نصر'];
  await q(`INSERT INTO groups (course_id, trainer_id, name, start_date, end_date, capacity, days_of_week, time_from, time_to, status, branch, created_by)
    VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)`,
    [course_id, trainer_id || null, name.trim(), start_date || null, end_date || null, parseInt(capacity) || 20,
     days_of_week || null, time_from || null, time_to || null, validStatus.includes(status) ? status : 'draft', validBranch.includes(branch) ? branch : null, req.user.id]);
  await audit(req, 'group_created', 'group', null, { name, course_id });
  res.redirect('/groups');
});

router.get('/:id', async (req, res) => {
  const { rows } = await q(`SELECT g.*, c.name AS course_name, t.name AS trainer_name FROM groups g JOIN courses c ON c.id=g.course_id LEFT JOIN trainers t ON t.id=g.trainer_id WHERE g.id=$1`, [req.params.id]);
  if (!rows.length) return res.status(404).render('error', { title: 'غير موجود', message: 'المجموعة غير موجودة.' });
  const group = rows[0];
  const sessions = (await q(`SELECT s.*, u.name AS postponed_by_name,
    (SELECT count(*) FROM attendance a WHERE a.session_id=s.id AND a.status='present') AS present_count
    FROM sessions s LEFT JOIN users u ON u.id=s.postponed_by WHERE s.group_id=$1 ORDER BY s.session_date, s.start_time`, [group.id])).rows;
  const students = (await q(`SELECT e.id AS enrollment_id, cu.name, cu.phone, e.status, e.created_at FROM enrollments e JOIN customers cu ON cu.id=e.customer_id WHERE e.group_id=$1 AND e.status='active' ORDER BY cu.name`, [group.id])).rows;
  const booked = students.length;
  res.render('groups/detail', { title: 'مجموعة ' + group.name, nav: 'groups', group, sessions, students, booked, available: group.capacity - booked, canManage: can(req.user.roles, 'groups.manage') });
});

router.post('/:id/edit', requireCap('groups.manage'), async (req, res) => {
  const { trainer_id, name, start_date, end_date, capacity, days_of_week, time_from, time_to, status, branch } = req.body;
  const validStatus = ['draft','open','nearly_full','full','running','finished','cancelled'];
  const validBranch = ['الدقي','مدينة نصر'];
  try {await tx(async c=>{
    const prior=(await c.query('SELECT trainer_id,status FROM groups WHERE id=$1 FOR UPDATE',[req.params.id])).rows[0];
    if((await c.query("SELECT to_regclass('public.trainer_payments') AS t")).rows[0].t && prior && (String(prior.trainer_id||'')!==String(trainer_id||'') || status!=='finished') && (await c.query("SELECT id FROM trainer_payments WHERE group_id=$1 AND status='active' LIMIT 1",[req.params.id])).rowCount)throw Object.assign(new Error('للمجموعة دفعات محاضر قائمة. ألغها من الحسابات قبل تغيير المحاضر أو إعادة فتح المجموعة.'),{status:409});
    await c.query(`UPDATE groups SET trainer_id=$1, name=$2, start_date=$3, end_date=$4, capacity=$5, days_of_week=$6, time_from=$7, time_to=$8, status=$9, branch=$10 WHERE id=$11`,
    [trainer_id || null, name.trim(), start_date || null, end_date || null, parseInt(capacity) || 20, days_of_week || null, time_from || null, time_to || null, validStatus.includes(status) ? status : 'draft', validBranch.includes(branch) ? branch : null, req.params.id]);
  });}catch(e){return res.status(e.status||500).render('error',{title:'لم تتغير المجموعة',message:e.status?e.message:'لم يتم حفظ التعديل. راجع المسؤول.'});}
  await audit(req, 'group_updated', 'group', req.params.id, { name, status });
  res.redirect('/groups/' + req.params.id);
});

// إضافة محاضرة للمجموعة (سجل مستقل لكل محاضرة)
router.post('/:id/sessions', requireCap('sessions.manage'), async (req, res) => {
  const { session_date, start_time, end_time, topic } = req.body;
  if (!session_date) return res.status(400).render('error', { title: 'بيانات ناقصة', message: 'تاريخ المحاضرة إلزامي.' });
  await q('INSERT INTO sessions (group_id, session_date, start_time, end_time, topic) VALUES ($1,$2,$3,$4,$5)',
    [req.params.id, session_date, start_time || null, end_time || null, topic || null]);
  await audit(req, 'session_created', 'session', null, { group_id: req.params.id, session_date });
  res.redirect('/groups/' + req.params.id);
});

module.exports = router;
