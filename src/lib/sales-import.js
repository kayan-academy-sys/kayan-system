// استيراد شيت المبيعات الحقيقي (Excel) كما هو:
// صف = عميل + فرصة لشهر، وأعمدة call 1..6 + «متابعة» تتحول أحداث في تايم لاين العميل.
// التحليل (analyze) نقي بدون قاعدة بيانات، والكتابة (commit) في معاملة واحدة.
const { readXlsx } = require('./xlsx-read');
const LS = require('./lead-status');

const MONTH_START = (y, m) => `${y}-${String(m).padStart(2, '0')}-01`;

function cellText(v) {
  if (v == null) return '';
  return String(v).replace(/\u00a0/g, ' ').replace(/\s+/g, ' ').trim();
}

// أرقام إكسل التسلسلية (1954..2064 تقريبًا) تتحول تاريخ
function serialToDate(n) {
  const ms = Math.round((n - 25569) * 86400000);
  const d = new Date(ms);
  return isNaN(d.getTime()) ? null : d;
}

function monthFromName(name) {
  const s = String(name || '');
  const six = s.match(/(\d{1,2})\s*(20\d{2})/);
  if (six) {
    let m = parseInt(six[1], 10);
    let y = parseInt(six[2], 10);
    // صيغة مضغوطة: 112026 = 11/2026 — لو الشهر أكبر من 12 اقسمه
    if (m > 12) { const t = String(m); m = parseInt(t.slice(0, -4) || t[0], 10); }
    if (m >= 1 && m <= 12) return { year: y, month: m };
  }
  const y = s.match(/(20\d{2})/);
  if (y) return { year: parseInt(y[1], 10), month: null };
  return null;
}

// تاريخ من نص «9/29» أو «28\7 الساعة 4» أو رقم تسلسلي — السنة من الشهر المرجعي
// opts.noFuture: للمكالمات (أحداث ماضية) — لو السنة متخمّنة (مش من اسم التبويب) والتاريخ طلع في المستقبل نطرح سنة
function parseDate(value, ref, opts) {
  if (value == null || value === '') return { date: null, undated: true };
  if (typeof value === 'number' && value > 20000 && value < 60000) {
    const d = serialToDate(value);
    if (d) return { date: d.toISOString().slice(0, 10), undated: false };
  }
  const txt = cellText(value);
  const m = txt.match(/(\d{1,2})\s*[\\\/]\s*(\d{1,2})/);
  if (m) {
    let d = parseInt(m[1], 10);
    let mo = parseInt(m[2], 10);
    if (mo > 12 && d <= 12) { const t = d; d = mo; mo = t; } // 9\29 مقلوبة
    if (mo >= 1 && mo <= 12 && d >= 1 && d <= 31) {
      let y = ref && ref.year ? ref.year : new Date().getFullYear();
      if (ref && ref.month && mo > ref.month) y -= 1; // تاريخ في شهر لاحق = سنة سابقة
      if (opts && opts.noFuture && !(ref && ref.year)) { // سنة متخمّنة ومكالمة في المستقبل = السنة اللي فاتت
        const guess = new Date(Date.UTC(y, mo - 1, d));
        if (guess.getTime() > Date.now() + 86400000) y -= 1;
      }
      const t = new Date(Date.UTC(y, mo - 1, d));
      if (t.getUTCMonth() !== mo - 1 || t.getUTCDate() !== d) return { date: null, undated: true }; // مثل 31/9 مش تاريخ حقيقي
      return { date: `${y}-${String(mo).padStart(2, '0')}-${String(d).padStart(2, '0')}`, undated: false };
    }
  }
  return { date: null, undated: true };
}

// أرقام الهاتف: خلية فيها رقمين، أو +20، أو مسافات — نحوّلها لصيغة مصرية موحّدة
function normalizePhones(raw) {
  const txt = String(raw == null ? '' : raw);
  // خلية ممكن يكون فيها رقمين: نفصل على أي فاصل (مسافة، فاصلة، شرطة، سطر جديد)
  let tokens = txt.split(/[^0-9+]+/).filter(Boolean).map(x => x.replace(/\D/g, '')).filter(Boolean);
  // أرقام مكتوبة بمسافات جوه الرقم نفسه (0100 123 4567) — نلمّ التوكنز القصيرة لحد ما توصل رقم كامل
  const runs = [];
  let acc = '';
  for (const t of tokens) {
    if (t.length >= 10) { if (acc) { runs.push(acc); acc = ''; } runs.push(t); continue; }
    if ((acc + t).length <= 12) acc += t;
    else { if (acc.length >= 10) runs.push(acc); acc = t; }
    if (acc.length >= 11) { runs.push(acc); acc = ''; }
  }
  if (acc.length >= 10) runs.push(acc);
  const out = [];
  for (const run of runs) {
    let d = run;
    if (d.startsWith('0020')) d = d.slice(4);
    else if (d.startsWith('20') && d.length >= 12) d = d.slice(2);
    if (d.length === 10 && /^1[0125]/.test(d)) d = '0' + d;
    if (d.length >= 10 && d.length <= 11) out.push(d);
  }
  const uniq = [...new Set(out)];
  return { primary: uniq[0] || null, aliases: uniq.slice(1) };
}

function mapChannel(v) {
  const s = cellText(v).replace(/[()]/g, '');
  if (/واتس/.test(s)) return 'whatsapp';
  if (/ماسنجر|ميسنجر|فيسبوك|فيسبوك|facebook/i.test(s)) return 'facebook';
  if (/تيك\s*توك|tiktok/i.test(s)) return 'tiktok';
  if (/انست|instagram/i.test(s)) return 'instagram';
  if (/اتصال|تليفون|مكالمه/.test(s)) return 'manual';
  if (/ترشيح|ريفيرال/.test(s)) return 'other';
  return 'other';
}

// «كان مع مصطفى 2024» أو «كانت مع رجاء 2024» جوه خانة الكورس = تاريخ ملكية العميل
function splitOwnerHistory(courseText) {
  const txt = cellText(courseText);
  const m = txt.match(/كان(?:ت)?\s*مع\s+([^\d,،]{2,30}?)\s*(20\d{2})?/);
  if (!m) return { course: txt, owner: null };
  const owner = { name: m[1].trim(), year: m[2] ? parseInt(m[2], 10) : null };
  return { course: txt.replace(m[0], '').replace(/[\s,،-]+/g, ' ').trim(), owner };
}

// ربط كتابة الشيت الحرة بقائمة الكورسات المعتمدة. اللي مش واضح يفضل بدون كورس ويتعرض في التقرير.
const C_DM = 'كورس التسويق الالكتروني', C_GR = 'كورس الجرافيك', C_MO = 'كورس التصوير ومونتاج الفيديوهات', C_AI = 'كورس الـ AI', SVC = 'خدمات الأجنسي';
const P = { 'dm+gr': 'باقة التسويق + الجرافيك', 'dm+mo': 'باقة التسويق + التصوير والمونتاج', 'gr+mo': 'باقة الجرافيك + التصوير والمونتاج', full: 'دبلومة كاملة' };
function mapCourse(text) {
  const s = String(text || '').replace(/[\u064B-\u0652]/g, '').replace(/[أإآ]/g, 'ا').replace(/ى/g, 'ي').replace(/ة/g, 'ه').toLowerCase();
  if (!s.trim()) return { course: null, package: null, service: null };
  const dm = /ماركت|تسويق|ديجيتال|داجيتال|دايجيتال|ديجتال|digital/.test(s);
  const gr = /جرافيك|جرافك|ديزاين|graphic/.test(s);
  const mo = /مونتاج|تصوير|فيديو/.test(s);
  const ai = /\bai\b|ذكاء/.test(s);
  const dip = /دبلوم/.test(s);
  const agency = /اجينسي|ايجنسي|اجنسي|ايجينسي|ايجنسى|اجينسى|agency/.test(s);
  const none = { course: null, package: null, service: null };
  if (dip || (dm && gr && mo)) return { course: null, package: P.full, service: null };
  const n = [dm, gr, mo].filter(Boolean).length;
  if (n === 2) return { course: null, package: dm && gr ? P['dm+gr'] : dm && mo ? P['dm+mo'] : P['gr+mo'], service: null };
  if (n === 1) return { course: dm ? C_DM : gr ? C_GR : C_MO, package: null, service: null };
  if (ai) return { course: C_AI, package: null, service: null };
  if (agency) return { course: null, package: null, service: SVC };
  return none;
}

function findHeader(rows) {
  for (const r of rows) {
    const joined = r.cells.map(c => cellText(c)).join('|');
    if (joined.includes('رقم التليفون') || joined.includes('رقم الهاتف')) return r;
  }
  return null;
}

function buildCols(header) {
  const cols = { action: 0, name: 1, count: 2, phone: 3, channel: 4, course: 5, callDate: 6, followUp: 7, calls: [] };
  if (!header) return cols;
  header.cells.forEach((c, i) => {
    const t = cellText(c).toLowerCase();
    if (!t) return;
    if (t.includes('نوع الاكشن') || t.includes('نوع الأكشن')) cols.action = i;
    else if (t === 'الاسم' || t.includes('اسم العميل')) cols.name = i;
    else if (t === 'عدد') cols.count = i;
    else if (t.includes('تليفون') || t.includes('هاتف')) cols.phone = i;
    else if (t.includes('الرساله') || t.includes('الرسالة') || t.includes('القناه') || t.includes('القناة')) cols.channel = i;
    else if (t.includes('الدوره') || t.includes('الدورة') || t.includes('الكورس')) cols.course = i;
    else if (t.includes('تاريخ المكالمه')) cols.callDate = i;
    else if (t.includes('متابعه') || t.includes('متابعة')) cols.followUp = i;
    else if (/^call\s*\d/i.test(t)) cols.calls.push(i);
  });
  return cols;
}

// تحليل الشيت كله — بدون أي كتابة في قاعدة البيانات
function analyze(buffer) {
  const workbook = readXlsx(buffer);
  const plan = {
    months: [], rows: [], skipped: [], ownerHistory: [],
    stats: { rows: 0, rowsWithPhone: 0, rowsWithoutPhone: 0, callCells: 0, datedEvents: 0, undatedEvents: 0, duplicatePhones: 0, unmappedActions: {}, channels: {}, statuses: {}, courseMap: {} }
  };
  const phoneSeen = new Map();

  for (const sheet of workbook) {
    const ref = monthFromName(sheet.name);
    const header = findHeader(sheet.rows);
    const cols = buildCols(header);
    if (!cols.calls.length) for (let i = 0; i < 6; i++) cols.calls.push(8 + i);
    let sheetRows = 0;
    for (const r of sheet.rows) {
      if (header && r.rowNum <= header.rowNum) continue;
      const cells = r.cells;
      const name = cellText(cells[cols.name]);
      const rawPhone = cells[cols.phone];
      const actionRaw = cellText(cells[cols.action]);
      if (!name && !cellText(rawPhone) && !actionRaw) continue;
      if (name === 'الاسم' || /^نوع الاكشن/.test(actionRaw)) continue;
      sheetRows++;
      plan.stats.rows++;
      const phones = normalizePhones(rawPhone);
      if (!phones.primary) {
        plan.stats.rowsWithoutPhone++;
        plan.skipped.push({ sheet: sheet.name, row: r.rowNum, name: name || '(بدون اسم)', reason: 'رقم هاتف غير صالح' });
        continue;
      }
      plan.stats.rowsWithPhone++;
      const key = phones.primary;
      if (phoneSeen.has(key)) plan.stats.duplicatePhones++;
      else phoneSeen.set(key, { sheet: sheet.name, row: r.rowNum });

      // نوع الاكشن: «… old» = نفس الحالة مُرحّلة من شهر سابق
      let action = actionRaw.toLowerCase().replace(/\s+/g, ' ').trim();
      const carried = /\sold$/.test(action);
      if (carried) action = action.replace(/\sold$/, '').trim();
      let status = LS.SHEET_MAP[action] || null;
      if (!status) {
        if (action) plan.stats.unmappedActions[actionRaw] = (plan.stats.unmappedActions[actionRaw] || 0) + 1;
        status = 'new';
      }
      plan.stats.statuses[status] = (plan.stats.statuses[status] || 0) + 1;

      const channel = mapChannel(cells[cols.channel]);
      plan.stats.channels[channel] = (plan.stats.channels[channel] || 0) + 1;
      const courseInfo = splitOwnerHistory(cells[cols.course]);
      if (courseInfo.owner) plan.ownerHistory.push({ sheet: sheet.name, row: r.rowNum, phone: key, ...courseInfo.owner });

      const mp = mapCourse(courseInfo.course);
      if (courseInfo.course) {
        const key2 = courseInfo.course;
        const tgt = mp.package || mp.course || mp.service || null;
        const e = plan.stats.courseMap[key2] || (plan.stats.courseMap[key2] = { target: tgt, n: 0 });
        e.n++;
      }
      const callDate = parseDate(cells[cols.callDate], ref, { noFuture: true });
      const events = [];
      cols.calls.forEach((ci, idx) => {
        const text = cellText(cells[ci]);
        if (!text) return;
        plan.stats.callCells++;
        const d = parseDate(text, ref, { noFuture: true });
        if (d.undated) plan.stats.undatedEvents++; else plan.stats.datedEvents++;
        events.push({ col: ci, n: idx + 1, text, date: d.date || (ref && ref.month ? MONTH_START(ref.year, ref.month) : null), undated: d.undated });
      });
      const followUpText = cellText(cells[cols.followUp]);
      const followUpDate = parseDate(cells[cols.followUp], ref);

      plan.rows.push({
        sheet: sheet.name, row: r.rowNum, name, phone: key, aliases: phones.aliases,
        status, carried, source: channel, course: courseInfo.course || null, mapped: mapCourse(courseInfo.course),
        status2: null,
        callDate: callDate.date, followUpText, followUpDate: followUpDate.date,
        events
      });
    }
    plan.months.push({ sheet: sheet.name, year: ref ? ref.year : null, month: ref ? ref.month : null, rows: sheetRows, headerRow: header ? header.rowNum : null });
  }
  plan.stats.uniquePhones = phoneSeen.size;
  return plan;
}

// الكتابة الفعلية: عميل واحد لكل رقم، فرصة لكل (شهر/صف)، والأحداث في التايم لاين
async function commit(plan, { q, tx, actorId = null } = {}) {
  const result = { customersCreated: 0, customersMatched: 0, leadsCreated: 0, leadsUpdated: 0, eventsCreated: 0, ownerEvents: 0, coursesMissing: new Set(), errors: [] };
  const courseCache = new Map();
  const courseId = async (c, name) => {
    if (!name) return null;
    if (courseCache.has(name)) return courseCache.get(name);
    const { rows } = await c.query(`SELECT id FROM courses WHERE name = $1 ORDER BY id LIMIT 1`, [name]);
    const id = rows[0] ? rows[0].id : null;
    if (!id) result.coursesMissing.add(name);
    courseCache.set(name, id);
    return id;
  };

  const pkgCache = new Map();
  const packageId = async (c, name) => {
    if (!name) return null;
    if (pkgCache.has(name)) return pkgCache.get(name);
    const { rows } = await c.query(`SELECT id FROM packages WHERE name = $1 ORDER BY id LIMIT 1`, [name]);
    const id = rows[0] ? rows[0].id : null;
    if (!id) result.coursesMissing.add(name);
    pkgCache.set(name, id);
    return id;
  };
  for (const row of plan.rows) {
    const ref = monthFromName(row.sheet);
    const monthStart = ref && ref.month ? MONTH_START(ref.year, ref.month) : (row.callDate || null);
    const created = row.callDate || monthStart || `${new Date().getFullYear()}-01-01`;
    await tx(async (c) => {
      const variants = [row.phone, ...row.aliases];
      const found = await c.query(`SELECT id FROM customers WHERE phone = ANY($1::text[]) OR alias_phones && $1::text[] ORDER BY id LIMIT 1`, [variants]);
      let customerId;
      if (found.rowCount) {
        customerId = found.rows[0].id;
        result.customersMatched++;
        if (row.aliases.length) await c.query(`UPDATE customers SET alias_phones = (SELECT array_agg(DISTINCT x) FROM unnest(coalesce(alias_phones,'{}') || $2::text[]) x) WHERE id=$1`, [customerId, row.aliases]);
      } else {
        const ins = await c.query(`INSERT INTO customers (name, phone, alias_phones) VALUES ($1,$2,$3) RETURNING id`, [row.name || row.phone, row.phone, row.aliases]);
        customerId = ins.rows[0].id;
        result.customersCreated++;
      }

      const leadRef = `sheet:${row.sheet}:${row.row}`;
      const existing = await c.query(`SELECT id FROM leads WHERE source_ref=$1`, [leadRef]);
      let leadId;
      if (existing.rowCount) {
        leadId = existing.rows[0].id;
        const cid0 = await courseId(c, row.mapped.course || row.mapped.service);
        const pid0 = await packageId(c, row.mapped.package);
        await c.query(`UPDATE leads SET status=$1, carried_over=$2, next_follow_up_at=$3, course_id=$5, package_id=$6, updated_at=now() WHERE id=$4`,
          [row.status, row.carried, row.followUpDate, leadId, cid0, pid0]);
        result.leadsUpdated++;
      } else {
        const cid = await courseId(c, row.mapped.course || row.mapped.service);
        const pid = await packageId(c, row.mapped.package);
        const ins = await c.query(`INSERT INTO leads (customer_id, course_id, package_id, source, status, carried_over, next_follow_up_at, created_by, created_at, updated_at, source_ref)
          VALUES ($1,$2,$10,$3,$4,$5,$6,$7,$8,$8,$9) RETURNING id`,
          [customerId, cid, row.source, row.status, row.carried, row.followUpDate, actorId, created, leadRef, pid]);
        leadId = ins.rows[0].id;
        result.leadsCreated++;
      }

      for (const ev of row.events) {
        const evRef = `sheet:${row.sheet}:${row.row}:c${ev.col}`;
        const ins = await c.query(`INSERT INTO lead_activities (lead_id, user_id, type, result, notes, created_at, source_ref)
          VALUES ($1,$2,'call',$3,$4,$5,$6) ON CONFLICT DO NOTHING RETURNING id`,
          [leadId, actorId, ev.undated ? null : 'مكالمة من الشيت', ev.text, ev.date || created, evRef]);
        if (ins.rowCount) result.eventsCreated++;
      }
      if (row.followUpText) {
        const fuRef = `sheet:${row.sheet}:${row.row}:followup`;
        const ins = await c.query(`INSERT INTO lead_activities (lead_id, user_id, type, result, notes, created_at, source_ref)
          VALUES ($1,$2,'follow_up',$3,$4,$5,$6) ON CONFLICT DO NOTHING RETURNING id`,
          [leadId, actorId, null, row.followUpText, row.followUpDate || created, fuRef]);
        if (ins.rowCount) result.eventsCreated++;
      }
    });
  }

  // تاريخ الملكية القديم (كان مع فلان) كحدث في تايم لاين العميل
  for (const oh of plan.ownerHistory) {
    const { rows } = await q(`SELECT id FROM customers WHERE phone=$1 OR $1 = ANY(coalesce(alias_phones,'{}')) LIMIT 1`, [oh.phone]);
    if (!rows.length) continue;
    const when = oh.year ? `${oh.year}-01-01` : null;
    const ins = await q(`INSERT INTO customer_events (customer_id, kind, title, body, source, source_ref, occurred_at)
      VALUES ($1,'note',$2,$3,'sheet',$4, COALESCE($5::timestamptz, now())) ON CONFLICT DO NOTHING RETURNING id`,
      [rows[0].id, 'كان مع ' + oh.name + (oh.year ? ' ' + oh.year : ''), 'تاريخ ملكية العميل مستخرج من خانة الكورس في الشيت', `sheet:${oh.sheet}:${oh.row}:owner`, when]);
    if (ins.rowCount) result.ownerEvents++;
  }
  result.coursesMissing = [...result.coursesMissing];
  return result;
}

module.exports = { mapCourse, analyze, commit, normalizePhones, parseDate, monthFromName, splitOwnerHistory, mapChannel };
