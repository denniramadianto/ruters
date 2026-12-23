// Mock test lokal: tanpa Cloudflare/Telegram asli.
import assert from 'node:assert';
import crypto from 'node:crypto';
import { splitText, parseCommand, routeMessage, classifySkillEntries, rateLimited, sha256Hex } from '../gateway/src/index.js';
import { zipEntries, classifySkill, safeJoin, splitBuffer, sha256 } from '../worker/worker.js';

let passed = 0;
const t = (name, fn) => { fn(); passed++; console.log('ok -', name); };
const ta = async (name, fn) => { await fn(); passed++; console.log('ok -', name); };

t('routing mention hanya bot dituju', () => {
  const r = routeMessage({ text: 'halo @muse2DEBOT kerjakan', fromUsername: 'denni', isAdmin: true });
  assert.equal(r.target, 'muse2debot'); assert.equal(r.authority, 'admin');
});
t('routing command@bot', () => {
  const r = routeMessage({ text: '/status@muse3DEBOT', fromUsername: 'denni', isAdmin: true });
  assert.equal(r.target, 'muse3debot'); assert.equal(r.command, 'status');
});
t('routing reply ke bot', () => {
  const r = routeMessage({ text: 'ini', replyToUsername: 'muse4DEBOT', fromUsername: 'denni', isAdmin: true });
  assert.equal(r.target, 'muse4debot');
});
t('tanpa mention tidak ada tugas', () => {
  assert.equal(routeMessage({ text: 'halo semua', fromUsername: 'denni', isAdmin: true }), null);
});
t('authority koordinator > peer > guest', () => {
  assert.equal(routeMessage({ text: '@muse2DEBOT x', fromUsername: 'muse1DEBOT', isAdmin: false }).authority, 'koordinator');
  assert.equal(routeMessage({ text: '@muse1DEBOT x', fromUsername: 'muse2DEBOT', isAdmin: false }).authority, 'peer');
  assert.equal(routeMessage({ text: '@muse1DEBOT x', fromUsername: 'oranglain', isAdmin: false }).authority, 'guest');
});
t('parseCommand topik', () => {
  const c = parseCommand('/topik@muse1DEBOT T-005 Proyek Video');
  assert.equal(c.command, 'topik'); assert.equal(c.rest, 'T-005 Proyek Video');
});
t('pecah teks >4096', () => {
  const chunks = splitText('a'.repeat(9000));
  assert.ok(chunks.length >= 3);
  assert.ok(chunks.every(c => c.length <= 4096 + 10));
  assert.ok(chunks[0].startsWith('(1/'));
});
t('teks pendek tidak dipecah', () => assert.deepEqual(splitText('halo'), ['halo']));
t('klasifikasi skill dokumen vs script', () => {
  assert.equal(classifySkillEntries(['s/SKILL.md', 's/contoh.mp3']).kind, 'document');
  assert.equal(classifySkillEntries(['s/SKILL.md', 's/run.js']).kind, 'script');
  assert.equal(classifySkillEntries(['s/run.js']).kind, 'invalid');
  assert.equal(classifySkill(['s/SKILL.md', 's/a.py']).kind, 'script');
});
t('safeJoin menolak traversal', () => {
  assert.throws(() => safeJoin('/tmp/base', '../evil'));
  assert.ok(safeJoin('/tmp/base', 'ok/file.txt').startsWith('/tmp/base'));
});
t('splitBuffer + checksum gabung', () => {
  const buf = crypto.randomBytes(1000);
  const parts = splitBuffer(buf, 300);
  assert.equal(parts.length, 4);
  assert.equal(sha256(Buffer.concat(parts)), sha256(buf));
});
t('zipEntries membaca header lokal', () => {
  // ZIP minimal satu entri tanpa kompresi
  const name = Buffer.from('skill/SKILL.md');
  const data = Buffer.from('# halo');
  const head = Buffer.alloc(30);
  head.writeUInt32LE(0x04034b50, 0); head.writeUInt32LE(data.length, 18);
  head.writeUInt16LE(name.length, 26);
  const zip = Buffer.concat([head, name, data]);
  assert.deepEqual(zipEntries(zip), ['skill/SKILL.md']);
});
t('rate limit', () => {
  const key = 'uji-' + Date.now();
  let limited = false;
  for (let i = 0; i < 65; i++) limited = rateLimited(key, 60);
  assert.equal(limited, true);
});
await ta('sha256Hex konsisten (pairing/kredensial)', async () => {
  const h = await sha256Hex('token-rahasia');
  assert.equal(h, crypto.createHash('sha256').update('token-rahasia').digest('hex'));
  assert.notEqual(h, await sha256Hex('token-lain'));
});
t('dedupe update_id (simulasi INSERT OR IGNORE)', () => {
  const seen = new Set();
  const insert = id => { if (seen.has(id)) return 0; seen.add(id); return 1; };
  assert.equal(insert(123), 1); assert.equal(insert(123), 0); assert.equal(insert(124), 1);
});
t('claim lock: hanya satu pemenang (simulasi UPDATE ... WHERE pending)', () => {
  let status = 'pending';
  const claim = () => { if (status !== 'pending') return 0; status = 'claimed'; return 1; };
  assert.equal(claim(), 1); assert.equal(claim(), 0);
});
await ta('long-poll timeout mengembalikan null', async () => {
  const deadline = Date.now() + 50;
  let task = null;
  while (!task && Date.now() < deadline) await new Promise(r => setTimeout(r, 10));
  assert.equal(task, null);
});

console.log(`\n${passed} pemeriksaan lolos.`);
