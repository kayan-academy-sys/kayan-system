const test = require('node:test');
const assert = require('node:assert/strict');
const { snapshot, restore } = require('../src/lib/local-recovery');
const { encrypt, decrypt } = require('../src/lib/local-backup-encryption');
const { pool } = require('../src/db');

test('snapshot -> encrypt -> decrypt round-trip preserves tables', async () => {
  const client = await pool.connect();
  try {
    const doc = await snapshot(client);
    assert.equal(doc.format, 'kayan-recovery-v2');
    assert.ok(Array.isArray(doc.tables) && doc.tables.length > 0);
    const enc = await encrypt(doc, 'test-passphrase-123');
    const back = await decrypt(enc, 'test-passphrase-123');
    assert.equal(back.tables.length, doc.tables.length);
    assert.equal(back.format, doc.format);
  } finally { client.release(); }
});

test('decrypt with wrong passphrase fails', async () => {
  const client = await pool.connect();
  try {
    const doc = await snapshot(client);
    const enc = await encrypt(doc, 'right-passphrase-1');
    await assert.rejects(() => decrypt(enc, 'wrong-passphrase-2'));
  } finally { client.release(); }
});

test('restore refuses a non-empty database without changing rows', async () => {
  const client = await pool.connect();
  try {
    const doc = await snapshot(client);
    // القاعدة الحالية غير فارغة (فيها جداول) — يجب أن ترفض restore
    await assert.rejects(() => restore(client, doc), /empty/i);
    // والجداول ما زالت موجودة بعد الرفض
    const still = await client.query(
      "SELECT count(*)::int AS n FROM information_schema.tables WHERE table_schema='public' AND table_type='BASE TABLE'");
    assert.ok(still.rows[0].n > 0);
  } finally { client.release(); }
});
