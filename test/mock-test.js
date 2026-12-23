#!/usr/bin/env node
'use strict';
/* Mock tests: no Telegram, no real tokens. Run: node test/mock-test.js */
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { execFileSync } = require('child_process');
const B = require('../bridge/bridge.js');

let passed = 0;
function check(name, fn) {
  try { fn(); passed++; console.log(`ok - ${name}`); }
  catch (err) { console.error(`FAIL - ${name}: ${err.message}`); process.exitCode = 1; }
}
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ruters-test-'));

// --- protocol parsing
check('parse /tugas with target, task, depth', () => {
  const p = B.parseProtocol('/tugas@muse2 T-001 depth=1 riset endpoint eSIM');
  assert.strictEqual(p.command, 'tugas');
  assert.strictEqual(p.targetBot, 'muse2');
  assert.strictEqual(p.taskId, 'T-001');
  assert.strictEqual(p.depth, 1);
});
check('parse /file caption with checksum and recipient', () => {
  const sum = 'a'.repeat(64);
  const p = B.parseProtocol(`/file T-009 hasil.zip sha256:${sum} untuk @muse3`);
  assert.strictEqual(p.command, 'file');
  assert.strictEqual(p.sha256, sum);
  assert.strictEqual(p.forBot, 'muse3');
});
check('parse /file-part caption', () => {
  const p = B.parseProtocol(`/file-part T-010 big.bin part=2/5 sha256:${'b'.repeat(64)} partsha256:${'c'.repeat(64)} untuk @muse4`);
  assert.strictEqual(p.partIndex, 2);
  assert.strictEqual(p.partTotal, 5);
  assert.strictEqual(p.partSha256, 'c'.repeat(64));
});
check('unknown command is not a protocol command', () => {
  assert.strictEqual(B.parseProtocol('/halo semua').command, null);
  assert.strictEqual(B.parseProtocol('halo @muse2').command, null);
});
check('isAddressed: command target, mention, reply, and non-target', () => {
  assert.ok(B.isAddressed({ text: '/tugas@muse2 T-001 x' }, 'muse2'));
  assert.ok(B.isAddressed({ text: 'tolong @muse2 cek ini' }, 'muse2'));
  assert.ok(B.isAddressed({ text: 'lanjut', reply_to_message: { from: { username: 'muse2' } } }, 'muse2'));
  assert.ok(!B.isAddressed({ text: '/tugas@muse3 T-001 x' }, 'muse2'));
  assert.ok(!B.isAddressed({ text: 'obrolan biasa' }, 'muse2'));
});

// --- pairing
check('pairing hash verify, expiry, single use', () => {
  const token = 'rtr-test-token-123';
  const pairing = { hash: B.sha256(token), expiresAt: new Date(Date.now() + 60000).toISOString(), usedAt: null };
  assert.ok(B.verifyPairing(pairing, token).ok);
  assert.strictEqual(B.verifyPairing(pairing, 'salah').reason, 'mismatch');
  assert.strictEqual(B.verifyPairing({ ...pairing, usedAt: new Date().toISOString() }, token).reason, 'already-used');
  assert.strictEqual(B.verifyPairing({ ...pairing, expiresAt: new Date(Date.now() - 1000).toISOString() }, token).reason, 'expired');
});

// --- dedupe
check('dedupe claims once, caps size', () => {
  const d = new B.Dedupe([], 3);
  assert.ok(d.claim('u:1'));
  assert.ok(!d.claim('u:1'));
  d.claim('u:2'); d.claim('u:3'); d.claim('u:4');
  assert.ok(d.toJSON().length <= 3);
});

// --- path safety
check('safeJoin blocks traversal and zip-slip', () => {
  assert.strictEqual(B.safeJoin('/base', '../etc/passwd'), null);
  assert.strictEqual(B.safeJoin('/base', 'a/../../b'), null);
  assert.strictEqual(B.safeJoin('/base', 'a/b.txt'), '/base/a/b.txt');
});
check('sensitive paths detected', () => {
  assert.ok(B.isSensitivePath('.ssh/id_rsa'));
  assert.ok(B.isSensitivePath('config/.env'));
  assert.ok(B.isSensitivePath('credentials.json'));
  assert.ok(!B.isSensitivePath('docs/readme.md'));
});

// --- skill classification
check('classify: docs-only trusted = auto', () => {
  const v = B.classifySkill([{ name: 'SKILL.md' }, { name: 'references/x.md' }], {}, true);
  assert.strictEqual(v.tier, 'auto');
});
check('classify: script = approval', () => {
  const v = B.classifySkill([{ name: 'SKILL.md' }, { name: 'scripts/run.js' }], { 'scripts/run.js': 'console.log(1)' }, true);
  assert.strictEqual(v.tier, 'approval');
});
check('classify: untrusted docs-only = approval', () => {
  assert.strictEqual(B.classifySkill([{ name: 'SKILL.md' }], {}, false).tier, 'approval');
});
check('classify: credential keyword / sensitive path = manual', () => {
  assert.strictEqual(B.classifySkill([{ name: 'SKILL.md' }], { 'SKILL.md': 'read the api_key from .env' }, true).tier, 'manual');
  assert.strictEqual(B.classifySkill([{ name: '.ssh/id_rsa' }], {}, true).tier, 'manual');
  assert.strictEqual(B.classifySkill([{ name: '../evil.md' }], {}, true).tier, 'manual');
});

// --- split / assemble
check('split and reassemble round-trip with checksum', () => {
  const data = crypto.randomBytes(1024 * 100 + 123);
  const src = path.join(tmp, 'big.bin');
  fs.writeFileSync(src, data);
  const { wholeSha256, parts } = B.splitFileToDir(src, path.join(tmp, 'parts'), 16 * 1024);
  assert.ok(parts.length > 1);
  for (const p of parts) assert.strictEqual(B.sha256File(p.path), p.sha256);
  const dest = path.join(tmp, 'assembled.bin');
  const res = B.assembleParts(parts.map((p) => p.path), dest, wholeSha256);
  assert.ok(res.ok);
  assert.ok(fs.readFileSync(dest).equals(data));
  const bad = B.assembleParts(parts.map((p) => p.path), path.join(tmp, 'bad.bin'), 'f'.repeat(64));
  assert.ok(!bad.ok);
});

// --- zip listing/reading + skill install (uses system zip/unzip if present)
check('zip list/read and installSkill with backup', () => {
  const skillDir = path.join(tmp, 'myskill');
  fs.mkdirSync(skillDir, { recursive: true });
  fs.writeFileSync(path.join(skillDir, 'SKILL.md'), '# myskill\nhello\n');
  const zipFile = path.join(tmp, 'myskill.zip');
  try {
    execFileSync('zip', ['-q', '-r', zipFile, 'myskill'], { cwd: tmp });
  } catch {
    console.log('  (zip binary unavailable, skipping zip install check)');
    return;
  }
  const buf = fs.readFileSync(zipFile);
  const entries = B.listZipEntries(buf);
  assert.ok(entries.some((e) => e.name.endsWith('SKILL.md')));
  const entry = entries.find((e) => e.name.endsWith('SKILL.md'));
  assert.ok(B.readZipEntry(buf, entry).toString('utf8').includes('myskill'));

  const cfg = {
    botToken: '', botUsername: 'muse9', role: 'test', adminIds: [1], groupChatIds: [],
    trustedBots: [], stateDir: path.join(tmp, 'state'), inboxDir: path.join(tmp, 'inbox'),
    outboxDir: path.join(tmp, 'outbox'), inboxFilesDir: path.join(tmp, 'inbox-files'),
    quarantineDir: path.join(tmp, 'quarantine'), customSkillsDir: path.join(tmp, 'custom-skills'),
    maxDelegationDepth: 3, rateLimitPerMinute: 20, pollTimeoutSec: 1, storage: { mode: 'split' },
  };
  const bridge = new B.Bridge(cfg);
  const dest = bridge.installSkill(zipFile, 'myskill');
  assert.ok(fs.existsSync(path.join(dest, 'SKILL.md')));
  // second install backs up the first
  bridge.installSkill(zipFile, 'myskill');
  const backups = fs.readdirSync(path.join(cfg.stateDir, 'skill-backups'));
  assert.ok(backups.length >= 1);
});

check('parse subscription status for /status', () => {
  const s = B.parseSubscriptionStatus([
    'The user does not have a subscription.',
    'Usage: 11% of free weekly limit.',
    'Weekly limit resets Dec 25 at 9:21 AM WIB',
    'Additional tokens: 0% used (31B tokens left)',
  ].join('\n'));
  assert.strictEqual(s.weeklyLeftPct, 89);
  assert.strictEqual(s.weeklyReset, '25 Des pukul 09.21 WIB');
  assert.strictEqual(s.extraLeftPct, 100);
  assert.strictEqual(s.extraLeft, '31B');
});

console.log(`\n${passed} checks passed${process.exitCode ? ' (with failures above)' : ''}`);
fs.rmSync(tmp, { recursive: true, force: true });
