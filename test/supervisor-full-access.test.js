const {test,before,after}=require('node:test'),assert=require('node:assert/strict');
const {q,pool,migrate,resetDb,seedUsers,loginAgent}=require('./helpers');
const {CAPS,can}=require('../src/lib/permissions');
let u;
before(async()=>{await migrate();await resetDb();u=await seedUsers();});
after(()=>pool.end());

// كل الصلاحيات التي يفحصها النظام فعليًا في المسارات والواجهة (مأخوذة من requireCap و can في src)
const USED_CAPS=['accounts.view','ai.use','attendance.record','attendance.view','audit.view','backups.manage','closings.manage',
'commissions.execute','commissions.manage','commissions.view.all','commissions.view.own','courses.manage','courses.view',
'customers.edit','customers.note','customers.view','data.import','expense_types.manage','expenses.create','expenses.view',
'expenses.void','groups.manage','groups.view','installments.manage','leads.assign','leads.create','leads.delete','leads.edit',
'leads.monitor','leads.view.all','leads.view.own','orders.cancel','orders.create','orders.view.all','orders.view.own',
'packages.manage','packages.view','payments.create','payments.view','payments.void','reception.view','reports.finance',
'reports.sales','sessions.manage','settings.manage','trainers.manage','transfers.create','transfers.view','transfers.void',
'users.manage','users.request'];

test('المشرف العام عنده كل صلاحية بيشيك عليها النظام',()=>{
  assert.deepEqual(CAPS.general_supervisor,['*']);
  for(const cap of USED_CAPS) assert.equal(can('general_supervisor',cap),true,cap);
  for(const cap of USED_CAPS) assert.equal(can('admin',cap),true,cap);
});

test('صفحات الإدارة تفتح للمشرف العام',async()=>{
  const a=await loginAgent('gs@test');
  for(const p of ['/admin/users','/admin/audit','/admin/settings','/admin/backup','/admin/import-sales','/courses','/groups','/packages','/reports']) {
    assert.equal((await a.agent.get(p)).status,200,p);
  }
});

test('موظف المبيعات لسه ممنوع من صفحات الإدارة',async()=>{
  const a=await loginAgent('s1@test');
  for(const p of ['/admin/users','/admin/settings','/admin/backup','/admin/import-sales']) {
    assert.equal((await a.agent.get(p)).status,403,p);
  }
});

test('المشرف العام يعدل أدوار الموظفين لكن لا يلمس حساب مدير النظام',async()=>{
  const a=await loginAgent('gs@test');
  assert.equal((await a.withCsrf('post','/admin/users/'+u.sales2+'/roles',{role:'sales_team_leader'})).status,302);
  assert.equal((await q('SELECT role FROM users WHERE id=$1',[u.sales2])).rows[0].role,'sales_team_leader');
  assert.equal((await a.withCsrf('post','/admin/users/'+u.admin+'/roles',{role:'sales_staff'})).status,403);
  assert.equal((await q('SELECT role FROM users WHERE id=$1',[u.admin])).rows[0].role,'admin');
});

test('المشرف العام لا يعطّل حساب مدير النظام',async()=>{
  const a=await loginAgent('gs@test');
  assert.equal((await a.withCsrf('post','/admin/users/'+u.admin+'/toggle',{})).status,403);
  assert.equal((await q('SELECT active FROM users WHERE id=$1',[u.admin])).rows[0].active,true);
});
