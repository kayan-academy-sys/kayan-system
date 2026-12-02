// قارئ xlsx مبسّط بدون أي مكتبات خارجية: فك ZIP + قراءة XML الخاصة بالشيتات.
// يكفي لملفات Excel/Google Sheets العادية (sharedStrings + أرقام + نصوص).
const zlib = require('zlib');

function readZip(buf) {
  // ابحث عن EOCD من آخر الملف
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 66000); i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) throw new Error('ملف مش ZIP صالح (مش لاقي نهاية الفهرس)');
  const count = buf.readUInt16LE(eocd + 10);
  let ptr = buf.readUInt32LE(eocd + 16);
  const entries = [];
  for (let i = 0; i < count; i++) {
    if (buf.readUInt32LE(ptr) !== 0x02014b50) break;
    const method = buf.readUInt16LE(ptr + 10);
    const compSize = buf.readUInt32LE(ptr + 20);
    const nameLen = buf.readUInt16LE(ptr + 28);
    const extraLen = buf.readUInt16LE(ptr + 30);
    const commentLen = buf.readUInt16LE(ptr + 32);
    const localOff = buf.readUInt32LE(ptr + 42);
    const name = buf.slice(ptr + 46, ptr + 46 + nameLen).toString('utf8');
    entries.push({ name, method, compSize, localOff });
    ptr += 46 + nameLen + extraLen + commentLen;
  }
  const files = new Map();
  for (const e of entries) {
    const lh = e.localOff;
    if (buf.readUInt32LE(lh) !== 0x04034b50) continue;
    const nameLen = buf.readUInt16LE(lh + 26);
    const extraLen = buf.readUInt16LE(lh + 28);
    const start = lh + 30 + nameLen + extraLen;
    const data = buf.slice(start, start + e.compSize);
    files.set(e.name, e.method === 0 ? data : zlib.inflateRawSync(data));
  }
  return files;
}

function decodeEntities(s) {
  return s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'").replace(/&#(\d+);/g, (_, d) => String.fromCharCode(+d))
    .replace(/&amp;/g, '&');
}

function texts(xml) {
  // كل عناصر <t> داخل مقطع (خلية مشتركة أو نص مضمّن) تتجمع
  let out = '';
  const re = /<t[^>]*>([\s\S]*?)<\/t>/g;
  let m;
  while ((m = re.exec(xml))) out += decodeEntities(m[1]);
  return out;
}

function parseSharedStrings(xml) {
  if (!xml) return [];
  const list = [];
  const re = /<si>([\s\S]*?)<\/si>/g;
  let m;
  while ((m = re.exec(xml))) list.push(texts(m[1]));
  return list;
}

function colIndex(ref) {
  const letters = (ref.match(/^[A-Z]+/) || [''])[0];
  let n = 0;
  for (const ch of letters) n = n * 26 + (ch.charCodeAt(0) - 64);
  return n - 1;
}

function parseSheet(xml, shared) {
  const rows = [];
  const rowRe = /<row[^>]*r="(\d+)"[^>]*>([\s\S]*?)<\/row>/g;
  let rm;
  while ((rm = rowRe.exec(xml))) {
    const rowNum = parseInt(rm[1], 10);
    const cells = [];
    const cellRe = /<c([^>]*)>([\s\S]*?)<\/c>|<c([^>]*)\/>/g;
    let cm;
    while ((cm = cellRe.exec(rm[2]))) {
      const attrs = cm[1] || cm[3] || '';
      const body = cm[2] || '';
      const refM = attrs.match(/r="([A-Z]+\d+)"/);
      if (!refM) continue;
      const idx = colIndex(refM[1]);
      const t = (attrs.match(/t="([^"]+)"/) || [])[1];
      let value = null;
      if (t === 's') {
        const v = (body.match(/<v>([\s\S]*?)<\/v>/) || [])[1];
        value = v != null ? (shared[parseInt(v, 10)] ?? '') : '';
      } else if (t === 'inlineStr') {
        value = texts(body);
      } else if (t === 'str') {
        value = decodeEntities((body.match(/<v>([\s\S]*?)<\/v>/) || [])[1] || '');
      } else {
        const v = (body.match(/<v>([\s\S]*?)<\/v>/) || [])[1];
        value = v == null ? null : (Number.isFinite(Number(v)) ? Number(v) : decodeEntities(v));
      }
      cells[idx] = value;
    }
    rows.push({ rowNum, cells });
  }
  return rows;
}

function sheetNames(files) {
  const wb = files.get('xl/workbook.xml');
  if (!wb) return [];
  const xml = wb.toString('utf8');
  const names = [];
  const re = /<sheet[^>]*name="([^"]*)"[^>]*\/?>/g;
  let m;
  while ((m = re.exec(xml))) names.push(decodeEntities(m[1]));
  return names;
}

function readXlsx(buf) {
  const files = readZip(buf);
  const shared = parseSharedStrings((files.get('xl/sharedStrings.xml') || Buffer.from('')).toString('utf8'));
  const names = sheetNames(files);
  const sheetFiles = [...files.keys()]
    .filter(k => /^xl\/worksheets\/sheet\d+\.xml$/.test(k))
    .sort((a, b) => parseInt(a.match(/(\d+)/)[1], 10) - parseInt(b.match(/(\d+)/)[1], 10));
  return sheetFiles.map((f, i) => ({
    name: names[i] || f.replace('xl/worksheets/', '').replace('.xml', ''),
    rows: parseSheet(files.get(f).toString('utf8'), shared)
  }));
}

module.exports = { readXlsx };
