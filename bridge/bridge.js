#!/usr/bin/env node
'use strict';
/*
 * RUTERS bridge — one process per Muse account / Telegram bot.
 * No npm dependencies. Node >= 18 (global fetch, FormData, Blob).
 *
 * The bridge is deliberately dumb and durable:
 *  - Telegram long-polling in, inbox JSON files for Muse to process.
 *  - Outbox JSON files from Muse, Telegram messages/documents out.
 *  - All state on disk under stateDir so VM restarts lose nothing.
 * It never prints the bot token and never logs message bodies at info level.
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const zlib = require('zlib');
const { execFileSync } = require('child_process');

const ROOT = path.resolve(__dirname, '..');
const COMMANDS = ['tugas', 'ack', 'lapor', 'selesai', 'terhambat', 'file', 'file-part', 'skill', 'status', 'stop', 'start', 'token', 'topik', 'tutup-topik', 'buka-topik', 'hapus-topik', 'ambil-alih', 'pemimpin'];
const PART_SIZE = 19 * 1024 * 1024; // < Telegram bot download limit (20 MB)
const MAX_DOWNLOAD = 20 * 1024 * 1024;
const MAX_UPLOAD = 50 * 1024 * 1024;

// ---------------------------------------------------------------- utilities
function sha256(data) {
  return crypto.createHash('sha256').update(data).digest('hex');
}
function sha256File(file) {
  return sha256(fs.readFileSync(file));
}
function nowIso() { return new Date().toISOString(); }
function ensureDir(dir) { fs.mkdirSync(dir, { recursive: true }); return dir; }
function readJson(file, fallback) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return fallback; }
}
function writeJsonAtomic(file, value) {
  ensureDir(path.dirname(file));
  const tmp = `${file}.tmp-${process.pid}`;
  fs.writeFileSync(tmp, JSON.stringify(value, null, 2) + '\n');
  fs.renameSync(tmp, file);
}
function redact(text, secrets = []) {
  let out = String(text == null ? '' : text);
  for (const s of secrets) if (s) out = out.split(s).join('[REDACTED]');
  // BotFather tokens look like 123456789:AA... — never let one reach a log.
  return out.replace(/\b\d{6,}:[A-Za-z0-9_-]{20,}\b/g, '[REDACTED-BOT-TOKEN]');
}
function log(level, msg, secrets) {
  console.log(`${nowIso()} ${level} ${redact(msg, secrets)}`);
}
function safeName(name) {
  const base = path.basename(String(name || 'file')).replace(/[^A-Za-z0-9._-]+/g, '_');
  return base && base !== '.' && base !== '..' ? base : 'file';
}
// Join and refuse anything that escapes base (zip-slip / path traversal).
function safeJoin(base, rel) {
  const target = path.resolve(base, String(rel));
  const root = path.resolve(base);
  if (target !== root && !target.startsWith(root + path.sep)) return null;
  return target;
}
// Parse `subscription-status status` brief (Muse account of this bot).
// Example:
//   The user does not have a subscription.
//   Usage: 11% of free weekly limit.
//   Weekly limit resets Dec 25 at 9:21 AM WIB
//   Additional tokens: 0% used (31B tokens left)
const MONTHS_ID = { Jan: 'Jan', Feb: 'Feb', Mar: 'Mar', Apr: 'Apr', May: 'Mei', Jun: 'Jun', Jul: 'Jul', Aug: 'Agu', Sep: 'Sep', Oct: 'Okt', Nov: 'Nov', Dec: 'Des' };
function parseSubscriptionStatus(text) {
  const out = { plan: null, weeklyUsedPct: null, weeklyLeftPct: null, weeklyReset: null, extraUsedPct: null, extraLeftPct: null, extraLeft: null };
  const s = String(text || '');
  if (/does not have a subscription/i.test(s)) out.plan = 'Gratis (tanpa langganan)';
  else if (/subscription/i.test(s)) out.plan = 'Berlangganan';
  let m = s.match(/Usage:\s*([\d.]+)% of (?:free )?weekly limit/i);
  if (m) { out.weeklyUsedPct = Number(m[1]); out.weeklyLeftPct = Math.max(0, 100 - out.weeklyUsedPct); }
  m = s.match(/Weekly limit resets\s+([A-Z][a-z]{2})\s+(\d{1,2})\s+at\s+([\d:]+)\s*(AM|PM)\s*([A-Z]+)?/i);
  if (m) {
    let hour = Number(m[3].split(':')[0]); const minute = m[3].split(':')[1] || '00';
    if (/PM/i.test(m[4]) && hour < 12) hour += 12;
    if (/AM/i.test(m[4]) && hour === 12) hour = 0;
    out.weeklyReset = `${Number(m[2])} ${MONTHS_ID[m[1]] || m[1]} pukul ${String(hour).padStart(2, '0')}.${minute} ${m[5] || 'WIB'}`;
    out.resetTz = m[5] || null;
  }
  m = s.match(/Additional tokens:\s*([\d.]+)% used(?:\s*\(([^)]+)\))?/i);
  if (m) {
    out.extraUsedPct = Number(m[1]); out.extraLeftPct = Math.max(0, 100 - out.extraUsedPct);
    if (m[2]) out.extraLeft = m[2].replace(/\s*tokens left/i, '').trim();
  }
  return out;
}
let subCache = { at: 0, value: null };
function subscriptionStatus() {
  if (Date.now() - subCache.at < 60000 && subCache.value) return subCache.value;
  try {
    const text = execFileSync('subscription-status', ['status'], { timeout: 10000, encoding: 'utf8' });
    subCache = { at: Date.now(), value: parseSubscriptionStatus(text) };
  } catch {
    subCache = { at: Date.now(), value: null };
  }
  return subCache.value;
}
const SENSITIVE_RE = /(^|\/)(\.ssh|\.aws|\.gnupg|credentials?(\..*)?|secrets?(\..*)?|\.env(\..*)?|id_rsa.*|.*\.pem|.*\.key)$/i;
function isSensitivePath(p) {
  const norm = String(p).replace(/\\/g, '/');
  return SENSITIVE_RE.test(norm) || norm.split('/').includes('.ssh');
}

// ---------------------------------------------------------------- protocol
// Grammar (see PROTOCOL.md):
//   /tugas@muse2 T-001 depth=1 <free text>
//   /ack@muse1 T-001 <text>          /lapor /selesai /terhambat likewise
//   /file T-001 <filename> sha256:<hex> untuk @muse3     (document caption)
//   /file-part T-001 <filename> part=2/5 sha256:<whole> partsha256:<part> untuk @muse3
//   /skill <name> <version> sha256:<hex> untuk @muse3    (zip document caption)
//   /status@muse1   /stop@muse1   /start   /token <pairing-token>
function parseProtocol(text) {
  const raw = String(text || '').trim();
  const m = raw.match(/^\/([a-z_-]+)(?:@([A-Za-z0-9_]+))?\s*([\s\S]*)$/);
  if (!m) return { command: null, targetBot: null, rest: raw, raw };
  const command = m[1].toLowerCase().replace(/_/g, '-');
  if (!COMMANDS.includes(command)) return { command: null, targetBot: null, rest: raw, raw };
  const rest = (m[3] || '').trim();
  const out = { command, targetBot: m[2] ? m[2].toLowerCase() : null, rest, raw };
  const task = rest.match(/\b(T-[A-Za-z0-9-]+)\b/);
  if (task) out.taskId = task[1];
  const depth = rest.match(/\bdepth=(\d+)\b/);
  out.depth = depth ? parseInt(depth[1], 10) : null;
  const sum = rest.match(/\bsha256:([a-f0-9]{64})\b/i);
  if (sum) out.sha256 = sum[1].toLowerCase();
  const psum = rest.match(/\bpartsha256:([a-f0-9]{64})\b/i);
  if (psum) out.partSha256 = psum[1].toLowerCase();
  const part = rest.match(/\bpart=(\d+)\/(\d+)\b/);
  if (part) { out.partIndex = parseInt(part[1], 10); out.partTotal = parseInt(part[2], 10); }
  const untuk = rest.match(/\buntuk\s+@([A-Za-z0-9_]+)/i);
  if (untuk) out.forBot = untuk[1].toLowerCase();
  if (command === 'token') out.token = rest.split(/\s+/)[0] || '';
  return out;
}
// Is this message addressed to this bot? Only addressed bots wake up.
function isAddressed(msg, botUsername) {
  const me = String(botUsername || '').toLowerCase().replace(/^@/, '');
  if (!me) return false;
  const text = msg.text || msg.caption || '';
  const parsed = parseProtocol(text);
  if (parsed.targetBot === me || parsed.forBot === me) return true;
  if (new RegExp(`@${me}\\b`, 'i').test(text)) return true;
  const replyFrom = msg.reply_to_message && msg.reply_to_message.from;
  if (replyFrom && String(replyFrom.username || '').toLowerCase() === me) return true;
  return false;
}

// ---------------------------------------------------------------- pairing
// pair.js writes state/pairing.json: { hash, expiresAt, usedAt, role }.
// Only the SHA-256 hash of the token is ever stored.
function verifyPairing(pairing, token, at = Date.now()) {
  if (!pairing || !token) return { ok: false, reason: 'no-token' };
  if (pairing.usedAt) return { ok: false, reason: 'already-used' };
  if (pairing.expiresAt && at > Date.parse(pairing.expiresAt)) return { ok: false, reason: 'expired' };
  const given = Buffer.from(sha256(String(token).trim()), 'hex');
  const stored = Buffer.from(String(pairing.hash || ''), 'hex');
  if (given.length !== stored.length || !crypto.timingSafeEqual(given, stored)) {
    return { ok: false, reason: 'mismatch' };
  }
  return { ok: true };
}

// ---------------------------------------------------------------- dedupe
class Dedupe {
  constructor(seen = [], cap = 2000) { this.seen = new Set(seen); this.cap = cap; }
  // Returns true if key is new (and records it), false if duplicate.
  claim(key) {
    if (this.seen.has(key)) return false;
    this.seen.add(key);
    if (this.seen.size > this.cap) this.seen = new Set([...this.seen].slice(-this.cap));
    return true;
  }
  toJSON() { return [...this.seen]; }
}

// ---------------------------------------------------------------- zip
// Minimal central-directory reader: list entries and read small entries
// (stored or deflated) without external tools. Extraction uses `unzip`
// after every entry path has been validated with safeJoin().
function listZipEntries(buf) {
  // Find End Of Central Directory record.
  let eocd = -1;
  for (let i = buf.length - 22; i >= 0 && i >= buf.length - 22 - 65536; i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) throw new Error('not a zip file (no end of central directory)');
  const count = buf.readUInt16LE(eocd + 10);
  let off = buf.readUInt32LE(eocd + 16);
  const entries = [];
  for (let n = 0; n < count; n++) {
    if (buf.readUInt32LE(off) !== 0x02014b50) throw new Error('corrupt zip central directory');
    const method = buf.readUInt16LE(off + 10);
    const compSize = buf.readUInt32LE(off + 20);
    const size = buf.readUInt32LE(off + 24);
    const nameLen = buf.readUInt16LE(off + 28);
    const extraLen = buf.readUInt16LE(off + 30);
    const commentLen = buf.readUInt16LE(off + 32);
    const localOff = buf.readUInt32LE(off + 42);
    const name = buf.toString('utf8', off + 46, off + 46 + nameLen);
    entries.push({ name, method, compSize, size, localOff });
    off += 46 + nameLen + extraLen + commentLen;
  }
  return entries;
}
function readZipEntry(buf, entry) {
  const off = entry.localOff;
  if (buf.readUInt32LE(off) !== 0x04034b50) throw new Error('corrupt zip local header');
  const nameLen = buf.readUInt16LE(off + 26);
  const extraLen = buf.readUInt16LE(off + 28);
  const start = off + 30 + nameLen + extraLen;
  const comp = buf.subarray(start, start + entry.compSize);
  if (entry.method === 0) return Buffer.from(comp);
  if (entry.method === 8) return zlib.inflateRawSync(comp);
  throw new Error(`unsupported zip compression method ${entry.method}`);
}

// Skill install tiers (see DESIGN.md):
//   auto     — documents only, trusted sender, checksum already verified
//   approval — contains scripts; owner taps Setuju in private bot chat
//   manual   — touches credentials / deletion / outbound sending / sensitive
//              paths; owner reviews in Muse chat, bridge never auto-installs
const SCRIPT_EXT = /\.(js|mjs|cjs|ts|py|sh|bash|zsh|rb|pl|ps1|bat|cmd|exe|dll|so|dylib)$/i;
const MANUAL_KEYWORDS = /(\.ssh|id_rsa|credentials?|api[_-]?key|bot[_-]?token|password|rm\s+-rf|fs\.rm|unlinkSync|sendMessage|sendDocument|smtp|payment|transfer)/i;
function classifySkill(entries, contents = {}, trustedSender = false) {
  const names = entries.map((e) => (typeof e === 'string' ? e : e.name));
  const reasons = [];
  for (const name of names) {
    if (isSensitivePath(name)) reasons.push(`sensitive path: ${name}`);
    if (!safeJoin('/staging', name)) reasons.push(`unsafe path: ${name}`);
  }
  let hasScript = false;
  for (const name of names) if (SCRIPT_EXT.test(name)) hasScript = true;
  let manualKeyword = null;
  for (const [name, text] of Object.entries(contents)) {
    const hit = String(text).match(MANUAL_KEYWORDS);
    if (hit) { manualKeyword = `${name}: ${hit[0]}`; break; }
  }
  if (reasons.length || manualKeyword) {
    return { tier: 'manual', hasScript, reasons: [...reasons, ...(manualKeyword ? [`sensitive keyword in ${manualKeyword}`] : [])] };
  }
  if (hasScript) return { tier: 'approval', hasScript, reasons: ['contains executable script'] };
  if (!trustedSender) return { tier: 'approval', hasScript, reasons: ['sender not in trustedBots'] };
  return { tier: 'auto', hasScript, reasons: ['documents only, trusted sender'] };
}

// ---------------------------------------------------------------- files
function splitBuffer(buf, partSize = PART_SIZE) {
  const parts = [];
  for (let i = 0; i < buf.length; i += partSize) parts.push(buf.subarray(i, i + partSize));
  return parts.length ? parts : [Buffer.alloc(0)];
}
function splitFileToDir(file, outDir, partSize = PART_SIZE) {
  ensureDir(outDir);
  const buf = fs.readFileSync(file);
  const whole = sha256(buf);
  const parts = splitBuffer(buf, partSize);
  const written = parts.map((part, i) => {
    const name = `${safeName(path.basename(file))}.part${String(i + 1).padStart(3, '0')}of${String(parts.length).padStart(3, '0')}`;
    const dest = path.join(outDir, name);
    fs.writeFileSync(dest, part);
    return { index: i + 1, total: parts.length, path: dest, name, sha256: sha256(part), size: part.length };
  });
  return { wholeSha256: whole, size: buf.length, parts: written };
}
function assembleParts(partFiles, destFile, expectedSha256) {
  const sorted = [...partFiles].sort();
  const buf = Buffer.concat(sorted.map((f) => fs.readFileSync(f)));
  const digest = sha256(buf);
  if (expectedSha256 && digest !== expectedSha256.toLowerCase()) {
    return { ok: false, reason: 'checksum-mismatch', sha256: digest };
  }
  ensureDir(path.dirname(destFile));
  fs.writeFileSync(destFile, buf);
  return { ok: true, sha256: digest, size: buf.length, path: destFile };
}

// ---------------------------------------------------------------- bridge
function loadConfig(configPath) {
  const file = configPath || process.env.RUTERS_CONFIG || path.join(ROOT, 'config.local.json');
  const cfg = readJson(file, null);
  if (!cfg) throw new Error(`config not found: ${file} (copy bridge/config.example.json to config.local.json and fill it in)`);
  cfg.botToken = process.env.RUTERS_BOT_TOKEN || cfg.botToken || '';
  cfg.botUsername = String(cfg.botUsername || '').replace(/^@/, '').toLowerCase();
  cfg.role = cfg.role || 'worker';
  cfg.adminIds = (cfg.adminIds || []).map(Number);
  cfg.groupChatIds = (cfg.groupChatIds || []).map(Number);
  cfg.trustedBots = (cfg.trustedBots || []).map((b) => String(b).replace(/^@/, '').toLowerCase());
  cfg.stateDir = path.resolve(ROOT, cfg.stateDir || 'state');
  cfg.inboxDir = path.resolve(ROOT, cfg.inboxDir || 'inbox');
  cfg.outboxDir = path.resolve(ROOT, cfg.outboxDir || 'outbox');
  cfg.inboxFilesDir = path.resolve(ROOT, cfg.inboxFilesDir || 'inbox-files');
  cfg.quarantineDir = path.resolve(ROOT, cfg.quarantineDir || 'quarantine');
  cfg.customSkillsDir = cfg.customSkillsDir
    ? path.resolve(cfg.customSkillsDir.replace(/^~/, process.env.HOME || '~'))
    : path.join(process.env.HOME || ROOT, 'workspace', 'custom-skills');
  cfg.maxDelegationDepth = cfg.maxDelegationDepth ?? 3;
  cfg.rateLimitPerMinute = cfg.rateLimitPerMinute ?? 20;
  cfg.pollTimeoutSec = cfg.pollTimeoutSec ?? 25;
  cfg.storage = cfg.storage || { mode: 'split' };
  return cfg;
}

class Bridge {
  constructor(cfg) {
    this.cfg = cfg;
    for (const d of [cfg.stateDir, cfg.inboxDir, cfg.outboxDir, cfg.inboxFilesDir, cfg.quarantineDir]) ensureDir(d);
    this.stateFile = path.join(cfg.stateDir, 'state.json');
    this.state = Object.assign(
      { offset: 0, seen: [], tasks: {}, pairedAdmins: [], stopped: false, pendingSkills: {}, transfers: {}, topics: {} },
      readJson(this.stateFile, {})
    );
    this.dedupe = new Dedupe(this.state.seen);
    this.rate = new Map(); // senderKey -> [timestamps]
    this.typing = new Map(); // chatId -> interval, 'typing…' while Muse works
    this.running = false;
  }
  saveState() {
    this.state.seen = this.dedupe.toJSON();
    writeJsonAtomic(this.stateFile, this.state);
  }
  heartbeat(extra = {}) {
    writeJsonAtomic(path.join(this.cfg.stateDir, 'heartbeat.json'), {
      bot: this.cfg.botUsername, role: this.cfg.role, pid: process.pid,
      at: nowIso(), offset: this.state.offset, stopped: this.state.stopped, ...extra,
    });
  }
  isAdmin(userId) {
    return this.cfg.adminIds.includes(Number(userId)) || this.state.pairedAdmins.includes(Number(userId));
  }
  rateOk(senderKey) {
    const now = Date.now();
    const arr = (this.rate.get(senderKey) || []).filter((t) => now - t < 60000);
    arr.push(now);
    this.rate.set(senderKey, arr);
    return arr.length <= this.cfg.rateLimitPerMinute;
  }
  async api(method, payload = {}) {
    const res = await fetch(`https://api.telegram.org/bot${this.cfg.botToken}/${method}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(payload),
    });
    const data = await res.json().catch(() => ({}));
    if (!data.ok) throw new Error(`Telegram ${method} failed: ${data.description || res.status}`);
    return data.result;
  }
  async sendText(chatId, text, extra = {}) {
    // Telegram caps one message at 4096 chars; split long reports into
    // sequential chunks (prefer paragraph/line breaks) instead of truncating.
    const full = String(text);
    if (full.length <= 4096) return this.api('sendMessage', { chat_id: chatId, text: full, ...extra });
    const chunks = [];
    let rest = full;
    while (rest.length > 4000) {
      let cut = rest.lastIndexOf('\n\n', 4000);
      if (cut < 1000) cut = rest.lastIndexOf('\n', 4000);
      if (cut < 1000) cut = 4000;
      chunks.push(rest.slice(0, cut).trimEnd());
      rest = rest.slice(cut).trimStart();
    }
    if (rest) chunks.push(rest);
    let last = null;
    for (let i = 0; i < chunks.length; i++) {
      last = await this.api('sendMessage', { chat_id: chatId, text: `(${i + 1}/${chunks.length})\n${chunks[i]}`, ...extra });
    }
    return last;
  }
  startTyping(chatId, threadId = null) {
    const key = `${chatId}:${threadId || ''}`;
    if (this.typing.has(key)) return;
    const send = () => this.api('sendChatAction', { chat_id: chatId, action: 'typing', ...(threadId ? { message_thread_id: threadId } : {}) }).catch(() => {});
    send();
    const iv = setInterval(send, 4000);
    this.typing.set(key, iv);
    setTimeout(() => this.stopTyping(chatId, threadId), 180000).unref();
  }
  stopTyping(chatId, threadId = null) {
    for (const [key, iv] of this.typing) {
      if (key.startsWith(`${chatId}:`) && (threadId === null || key === `${chatId}:${threadId || ''}`)) {
        clearInterval(iv); this.typing.delete(key);
      }
    }
  }
  async sendDocument(chatId, file, caption = '', threadId = null) {
    const buf = fs.readFileSync(file);
    if (buf.length > MAX_UPLOAD) throw new Error(`file too large to upload: ${file} (${buf.length} bytes)`);
    const form = new FormData();
    form.append('chat_id', String(chatId));
    if (threadId) form.append('message_thread_id', String(threadId));
    if (caption) form.append('caption', String(caption).slice(0, 1024));
    form.append('document', new Blob([buf]), safeName(path.basename(file)));
    const res = await fetch(`https://api.telegram.org/bot${this.cfg.botToken}/sendDocument`, { method: 'POST', body: form });
    const data = await res.json().catch(() => ({}));
    if (!data.ok) throw new Error(`Telegram sendDocument failed: ${data.description || res.status}`);
    return data.result;
  }
  // Large files: split into <19 MB parts (default) so the receiving bot can
  // download each part. S3-compatible storage is an interface stub: config
  // is accepted, but until it is implemented we fall back to splitting and
  // say so in the log instead of silently pretending an upload happened.
  async sendFileMaybeSplit(chatId, file, { taskId = 'T-000', forBot = '', caption = '', threadId = null } = {}) {
    const size = fs.statSync(file).size;
    if (size <= PART_SIZE) {
      const cap = caption || `/file ${taskId} ${safeName(path.basename(file))} sha256:${sha256File(file)}${forBot ? ` untuk @${forBot}` : ''}`;
      return [await this.sendDocument(chatId, file, cap, threadId)];
    }
    if (this.cfg.storage && this.cfg.storage.mode === 's3') {
      log('warn', 'storage.mode=s3 configured but S3 upload is not implemented in this bridge build; falling back to split parts', [this.cfg.botToken]);
    }
    const dir = ensureDir(path.join(this.cfg.stateDir, 'parts', `${taskId}-${Date.now()}`));
    const { wholeSha256, parts } = splitFileToDir(file, dir);
    const sent = [];
    for (const part of parts) {
      const cap = `/file-part ${taskId} ${safeName(path.basename(file))} part=${part.index}/${part.total} sha256:${wholeSha256} partsha256:${part.sha256}${forBot ? ` untuk @${forBot}` : ''}`;
      sent.push(await this.sendDocument(chatId, part.path, cap, threadId));
    }
    return sent;
  }
  async downloadDocument(doc, destDir) {
    if (doc.file_size && doc.file_size > MAX_DOWNLOAD) {
      throw new Error(`document too large for bot download: ${doc.file_size} bytes (limit ${MAX_DOWNLOAD})`);
    }
    const info = await this.api('getFile', { file_id: doc.file_id });
    const res = await fetch(`https://api.telegram.org/file/bot${this.cfg.botToken}/${info.file_path}`);
    if (!res.ok) throw new Error(`download failed: HTTP ${res.status}`);
    const buf = Buffer.from(await res.arrayBuffer());
    ensureDir(destDir);
    const dest = path.join(destDir, safeName(doc.file_name || 'document'));
    fs.writeFileSync(dest, buf);
    return { path: dest, sha256: sha256(buf), size: buf.length };
  }
  writeInbox(record) {
    const name = `${Date.now()}-${record.updateId || crypto.randomUUID()}.json`;
    const file = path.join(this.cfg.inboxDir, name);
    writeJsonAtomic(file, record);
    return file;
  }
  setTask(taskId, patch) {
    if (!taskId) return;
    this.state.tasks[taskId] = { ...(this.state.tasks[taskId] || {}), ...patch, updatedAt: nowIso() };
  }
  async handlePairing(msg, parsed) {
    const pairingFile = path.join(this.cfg.stateDir, 'pairing.json');
    const pairing = readJson(pairingFile, null);
    const verdict = verifyPairing(pairing, parsed.token);
    if (!verdict.ok) {
      await this.sendText(msg.chat.id, `Pairing gagal (${verdict.reason}). Minta token baru lewat chat Muse.`);
      return;
    }
    if (this.cfg.adminIds.length && !this.cfg.adminIds.includes(Number(msg.from.id))) {
      await this.sendText(msg.chat.id, 'Pairing ditolak: ID Telegram ini bukan admin yang terdaftar di config.');
      return;
    }
    pairing.usedAt = nowIso();
    pairing.pairedUserId = msg.from.id;
    writeJsonAtomic(pairingFile, pairing);
    if (!this.state.pairedAdmins.includes(Number(msg.from.id))) this.state.pairedAdmins.push(Number(msg.from.id));
    this.saveState();
    await this.sendText(msg.chat.id, `Terhubung sebagai @${this.cfg.botUsername} (${this.cfg.role}). Silakan masukkan saya ke grup RUTERS.`);
    log('info', `paired admin telegram id ${msg.from.id}`, [this.cfg.botToken]);
  }

  // Install a quarantined skill zip. Every entry path is validated first;
  // extraction uses unzip into a staging dir, then an atomic-ish move with
  // backup of any previous version.
  installSkill(zipFile, skillName) {
    const buf = fs.readFileSync(zipFile);
    const entries = listZipEntries(buf);
    for (const e of entries) {
      if (!safeJoin('/staging', e.name) || isSensitivePath(e.name)) {
        throw new Error(`refusing skill with unsafe/sensitive entry: ${e.name}`);
      }
    }
    const staging = ensureDir(path.join(this.cfg.stateDir, 'skill-staging', `${safeName(skillName)}-${Date.now()}`));
    try {
      execFileSync('unzip', ['-q', '-o', zipFile, '-d', staging], { stdio: 'pipe' });
    } catch (err) {
      throw new Error(`unzip failed or not available: ${err.message}`);
    }
    // Skill root is either staging itself or its single top-level folder.
    let root = staging;
    if (!fs.existsSync(path.join(root, 'SKILL.md'))) {
      const dirs = fs.readdirSync(staging, { withFileTypes: true }).filter((d) => d.isDirectory());
      if (dirs.length === 1 && fs.existsSync(path.join(staging, dirs[0].name, 'SKILL.md'))) root = path.join(staging, dirs[0].name);
      else throw new Error('skill zip has no SKILL.md at root or single top folder');
    }
    ensureDir(this.cfg.customSkillsDir);
    const dest = safeJoin(this.cfg.customSkillsDir, safeName(skillName));
    if (!dest) throw new Error('unsafe skill name');
    if (fs.existsSync(dest)) {
      const backup = ensureDir(path.join(this.cfg.stateDir, 'skill-backups'));
      fs.renameSync(dest, path.join(backup, `${safeName(skillName)}-${Date.now()}`));
    }
    fs.renameSync(root, dest);
    return dest;
  }

  async handleSkillZip(msg, parsed, downloaded) {
    const buf = fs.readFileSync(downloaded.path);
    const entries = listZipEntries(buf);
    const contents = {};
    for (const e of entries) {
      if (e.size <= 256 * 1024 && /\.(md|txt|js|mjs|cjs|py|sh|json|ya?ml)$/i.test(e.name)) {
        try { contents[e.name] = readZipEntry(buf, e).toString('utf8'); } catch { /* unreadable entry: classify by name only */ }
      }
    }
    const senderBot = String((msg.from && msg.from.username) || '').toLowerCase();
    const trusted = this.isAdmin(msg.from.id) || this.cfg.trustedBots.includes(senderBot);
    const verdict = classifySkill(entries, contents, trusted);
    const skillName = safeName((parsed.rest.split(/\s+/)[0] || path.basename(downloaded.path, '.zip')));
    const record = {
      type: 'skill', taskId: parsed.taskId || null, skillName, tier: verdict.tier,
      reasons: verdict.reasons, zipPath: downloaded.path, sha256: downloaded.sha256,
      from: msg.from, chatId: msg.chat.id, at: nowIso(),
    };
    if (verdict.tier === 'auto') {
      const dest = this.installSkill(downloaded.path, skillName);
      record.installedTo = dest;
      await this.sendText(msg.chat.id, `/ack ${parsed.taskId || '-'} skill ${skillName} terpasang otomatis di @${this.cfg.botUsername} (dokumen saja, pengirim dikenal).`);
    } else if (verdict.tier === 'approval') {
      const id = crypto.randomUUID().slice(0, 8);
      this.state.pendingSkills[id] = { ...record, id, expiresAt: new Date(Date.now() + 24 * 3600e3).toISOString() };
      this.saveState();
      const admins = [...new Set([...this.cfg.adminIds, ...this.state.pairedAdmins])];
      for (const adminId of admins) {
        await this.sendText(adminId,
          `Skill baru untuk @${this.cfg.botUsername}: ${skillName}\nDari: @${senderBot || msg.from.id}\nAlasan perlu ACC: ${verdict.reasons.join('; ')}\nChecksum: ${downloaded.sha256}`,
          { reply_markup: { inline_keyboard: [[
            { text: 'Setuju pasang', callback_data: `skill-ok:${id}` },
            { text: 'Tolak', callback_data: `skill-no:${id}` },
          ]] } }).catch((e) => log('warn', `approval DM failed: ${e.message}`, [this.cfg.botToken]));
      }
      await this.sendText(msg.chat.id, `/ack ${parsed.taskId || '-'} skill ${skillName} masuk karantina @${this.cfg.botUsername}, menunggu ACC pemilik di chat pribadi.`);
    } else {
      await this.sendText(msg.chat.id, `/terhambat ${parsed.taskId || '-'} skill ${skillName} tingkat manual (${verdict.reasons.join('; ')}); pemilik harus memeriksa lewat chat Muse. Tidak dipasang.`);
    }
    this.writeInbox(record);
    return record;
  }

  async handleCallback(cb) {
    const data = String(cb.data || '');
    const m = data.match(/^skill-(ok|no):([A-Za-z0-9-]+)$/);
    if (!m) return;
    if (!this.isAdmin(cb.from.id)) {
      await this.api('answerCallbackQuery', { callback_query_id: cb.id, text: 'Hanya admin pemilik yang bisa ACC.' }).catch(() => {});
      return;
    }
    const pending = this.state.pendingSkills[m[2]];
    if (!pending || Date.parse(pending.expiresAt) < Date.now()) {
      await this.api('answerCallbackQuery', { callback_query_id: cb.id, text: 'Permintaan ACC kedaluwarsa/tidak ditemukan.' }).catch(() => {});
      return;
    }
    delete this.state.pendingSkills[m[2]];
    if (m[1] === 'no') {
      this.saveState();
      await this.sendText(cb.message.chat.id, `Skill ${pending.skillName} ditolak, tetap di karantina.`);
      return;
    }
    // Approval is bound to the exact checksum the owner saw.
    if (sha256File(pending.zipPath) !== pending.sha256) {
      this.saveState();
      await this.sendText(cb.message.chat.id, `Pemasangan ${pending.skillName} batal: checksum berubah sejak ACC diminta.`);
      return;
    }
    const dest = this.installSkill(pending.zipPath, pending.skillName);
    this.saveState();
    await this.sendText(cb.message.chat.id, `Skill ${pending.skillName} terpasang di ${dest}. Versi lama (bila ada) dibackup di state/skill-backups.`);
    if (pending.chatId) await this.sendText(pending.chatId, `/ack ${pending.taskId || '-'} skill ${pending.skillName} sudah di-ACC dan terpasang di @${this.cfg.botUsername}.`).catch(() => {});
  }

  async handleMessage(msg, updateId) {
    const text = msg.text || msg.caption || '';
    const parsed = parseProtocol(text);
    const isPrivate = msg.chat.type === 'private';

    if (isPrivate && parsed.command === 'start') {
      await this.sendText(msg.chat.id, `Halo, saya @${this.cfg.botUsername} (${this.cfg.role}).\nKamu belum login.\nMinta token ke saya lewat chat Muse, lalu kirim:\n/token <token>`);
      return;
    }
    if (isPrivate && parsed.command === 'token') return this.handlePairing(msg, parsed);
    if (isPrivate && !this.isAdmin(msg.from.id)) return; // strangers in DM: ignore

    if (!isPrivate) {
      if (this.cfg.groupChatIds.length && !this.cfg.groupChatIds.includes(Number(msg.chat.id))) return;
      if (!isAddressed(msg, this.cfg.botUsername)) return; // only addressed bot wakes
    }
    if (this.state.stopped && parsed.command !== 'status' && !(parsed.command === 'stop' && this.isAdmin(msg.from.id))) {
      return; // /stop latch: stay silent until admin clears it (see PROTOCOL.md)
    }
    if (!this.rateOk(String(msg.from.id))) {
      log('warn', `rate limit: dropping message from ${msg.from.id}`, [this.cfg.botToken]);
      return;
    }
    if (parsed.depth != null && parsed.depth > this.cfg.maxDelegationDepth) {
      await this.sendText(msg.chat.id, `/terhambat ${parsed.taskId || '-'} kedalaman delegasi ${parsed.depth} melebihi batas ${this.cfg.maxDelegationDepth}, tugas tidak diteruskan (anti-loop).`);
      return;
    }
    if (['topik', 'tutup-topik', 'buka-topik', 'hapus-topik', 'ambil-alih', 'pemimpin'].includes(parsed.command)) {
      // Forum topics: one topic per project, General stays the control room.
      // Creating/closing topics needs this bot to be group admin with
      // "manage topics" permission; Telegram errors are reported, not hidden.
      const senderBot = String(msg.from.username || '').toLowerCase();
      if (!this.isAdmin(msg.from.id) && !this.cfg.trustedBots.includes(senderBot)) return;
      const taskId = parsed.taskId || 'umum';
      const threadExtra = msg.message_thread_id ? { message_thread_id: msg.message_thread_id } : {};
      try {
        if (parsed.command === 'topik') {
          const name = parsed.rest.replace(taskId, '').replace(/@[A-Za-z0-9_]+/g, '').replace(/\s+/g, ' ').trim().slice(0, 128) || taskId;
          const existing = this.state.topics[taskId];
          if (existing && existing.threadId) {
            await this.sendText(msg.chat.id, `Topik ${taskId} "${existing.name}" sudah ada (thread ${existing.threadId}).`, threadExtra);
            return;
          }
          const topic = await this.api('createForumTopic', { chat_id: msg.chat.id, name });
          this.state.topics[taskId] = { name, threadId: topic.message_thread_id, chatId: msg.chat.id, closed: false, createdAt: nowIso() };
          this.setTask(taskId, { threadId: topic.message_thread_id, projectName: name });
          this.saveState();
          await this.sendText(msg.chat.id, `📌 Topik proyek ${taskId} "${name}" dibuka. Tugas, laporan, dan file proyek ini di topik tersebut; General tetap ruang kendali.`, { message_thread_id: topic.message_thread_id });
          await this.sendText(msg.chat.id, `Topik "${name}" (${taskId}) sudah dibuat, silakan lanjut di topik itu.`, threadExtra);
        } else {
          const topic = this.state.topics[taskId];
          if (!topic) { await this.sendText(msg.chat.id, `Topik ${taskId} tidak tercatat di @${this.cfg.botUsername}.`, threadExtra); return; }
          if (parsed.command === 'hapus-topik') {
            await this.api('deleteForumTopic', { chat_id: topic.chatId || msg.chat.id, message_thread_id: topic.threadId });
            delete this.state.topics[taskId];
            this.setTask(taskId, { status: 'deleted' });
            this.saveState();
            await this.sendText(msg.chat.id, `Topik "${topic.name}" (${taskId}) sudah dihapus permanen beserta isinya.`, threadExtra);
            return;
          }
          const method = parsed.command === 'tutup-topik' ? 'closeForumTopic' : 'reopenForumTopic';
          await this.api(method, { chat_id: topic.chatId || msg.chat.id, message_thread_id: topic.threadId });
          topic.closed = parsed.command === 'tutup-topik';
          this.saveState();
          await this.sendText(msg.chat.id, topic.closed
            ? `Topik "${topic.name}" (${taskId}) ditutup (proyek selesai). Riwayatnya tetap ada; /buka-topik@${this.cfg.botUsername} ${taskId} untuk membuka lagi.`
            : `Topik "${topic.name}" (${taskId}) dibuka lagi.`, threadExtra);
        }
      } catch (err) {
        await this.sendText(msg.chat.id, `/terhambat ${taskId} topik gagal: ${redact(err.message, [this.cfg.botToken])}. Pastikan grup sudah mengaktifkan Topik dan @${this.cfg.botUsername} admin dengan izin kelola topik.`, threadExtra);
      }
      return;
    }
    if (parsed.command === 'ambil-alih' || parsed.command === 'pemimpin') {
      const extra = msg.message_thread_id ? { message_thread_id: msg.message_thread_id } : {};
      if (parsed.command === 'pemimpin') {
        await this.sendText(msg.chat.id, `Pemimpin RUTERS tercatat di @${this.cfg.botUsername}: ${this.state.leader ? '@' + this.state.leader.bot + ' (sejak ' + this.state.leader.since + ', epoch ' + this.state.leader.epoch + ')' : 'belum tercatat'}`, extra);
        return;
      }
      // Takeover: admin only, announced in group, epoch increments so an
      // old leader returning later knows it must step down (anti split-brain).
      if (!this.isAdmin(msg.from.id)) return;
      const target = (parsed.rest.match(/@([A-Za-z0-9_]+)/) || [])[1];
      if (!target) { await this.sendText(msg.chat.id, 'Format: /ambil-alih @usernamebot', extra); return; }
      const epoch = (this.state.leader?.epoch || 0) + 1;
      this.state.leader = { bot: target.toLowerCase(), since: nowIso(), epoch, by: msg.from.username || msg.from.id };
      this.saveState();
      await this.sendText(msg.chat.id, `👑 Kepemimpinan RUTERS berpindah ke @${target} (epoch ${epoch}, ditetapkan admin). Koordinator lama yang baru bangun wajib tunduk pada epoch tertinggi.`, extra);
      return;
    }
    if (parsed.command === 'stop') {
      if (!this.isAdmin(msg.from.id)) return;
      this.state.stopped = !this.state.stopped;
      this.saveState();
      await this.sendText(msg.chat.id, this.state.stopped
        ? `@${this.cfg.botUsername} berhenti menerima tugas (admin). Kirim /stop@${this.cfg.botUsername} lagi untuk jalan lagi.`
        : `@${this.cfg.botUsername} jalan lagi.`);
      return;
    }
    if (parsed.command === 'status') {
      // Usage/token info is the owner's: admin and trusted team bots only.
      const senderBot = String(msg.from.username || '').toLowerCase();
      if (!this.isAdmin(msg.from.id) && !this.cfg.trustedBots.includes(senderBot)) return;
      const tasks = Object.entries(this.state.tasks).slice(-5)
        .map(([id, t]) => `${id}: ${t.status || '?'}`).join('\n') || '(belum ada tugas)';
      let inboxPending = 0;
      try { inboxPending = fs.readdirSync(this.cfg.inboxDir).filter((f) => f.endsWith('.json')).length; } catch {}
      const upMin = Math.floor(process.uptime() / 60);
      const lines = [
        `🤖 @${this.cfg.botUsername} (${this.cfg.role}) — ${this.state.stopped ? 'BERHENTI menerima tugas' : 'hidup'}`,
        `Bridge jalan: ${upMin >= 60 ? `${Math.floor(upMin / 60)}j ${upMin % 60}m` : `${upMin}m`} • inbox menunggu: ${inboxPending}`,
      ];
      const sub = subscriptionStatus();
      if (sub && (sub.weeklyLeftPct != null || sub.extraLeftPct != null)) {
        if (sub.plan) lines.push(`Paket Muse: ${sub.plan}`);
        if (sub.weeklyLeftPct != null) lines.push(`Token mingguan: sisa ${sub.weeklyLeftPct}% (terpakai ${sub.weeklyUsedPct}%)`);
        if (sub.weeklyReset) lines.push(`Reset mingguan: ${sub.weeklyReset}`);
        if (sub.extraLeftPct != null) lines.push(`Token tambahan: sisa ${sub.extraLeftPct}%${sub.extraLeft ? ` (${sub.extraLeft} token)` : ''} (terpakai ${sub.extraUsedPct}%)`);
      } else {
        lines.push('Info token Muse: tidak terbaca saat ini.');
      }
      // Account restrictions / video / region: Muse exposes no direct
      // preflight API for these, so report real signals + per-bot config
      // overrides (accountRegion, videoCreation) and label estimates.
      const restricted = sub && sub.weeklyLeftPct != null && sub.weeklyLeftPct <= 0
        && !(sub.extraLeftPct > 0);
      lines.push(`Pembatasan akun: ${restricted ? 'TERBATAS — jatah mingguan habis, menunggu reset' : 'tidak ada pembatasan terdeteksi'}${sub && sub.plan ? ` • paket ${sub.plan}` : ''}`);
      const video = this.cfg.videoCreation;
      lines.push(`Video creation: ${video === true ? 'bisa (terverifikasi di akun ini)' : video === false ? 'tidak bisa di akun ini' : 'belum teruji di akun ini (tidak ada cek awal; ketahuan saat dicoba)'}`);
      lines.push('Jatah video (estimasi): maks 6 klip per pesan; tidak ada kuota video terpisah yang terbaca, pemakaian mengurangi jatah token akun.');
      lines.push(`Region akun: ${this.cfg.accountRegion || 'tidak terbaca dari sistem'}${sub && sub.resetTz ? ` • zona waktu akun ${sub.resetTz}` : ''}`);
      lines.push(`Tugas terakhir:\n${tasks}`);
      await this.sendText(msg.chat.id, lines.join('\n'), msg.message_thread_id ? { message_thread_id: msg.message_thread_id } : {});
      return;
    }

    const record = {
      type: parsed.command || 'message', updateId, messageId: msg.message_id,
      chatId: msg.chat.id, chatType: msg.chat.type, threadId: msg.message_thread_id || null, from: msg.from,
      text, parsed, at: nowIso(),
      replyTo: msg.reply_to_message ? {
        messageId: msg.reply_to_message.message_id,
        from: msg.reply_to_message.from ? (msg.reply_to_message.from.username || msg.reply_to_message.from.first_name || null) : null,
        text: String(msg.reply_to_message.text || msg.reply_to_message.caption || '').slice(0, 1000),
        quote: msg.quote && msg.quote.text ? String(msg.quote.text).slice(0, 500) : null,
      } : null,
      authority: this.isAdmin(msg.from.id) ? 'admin'
        : ((this.cfg.coordinators || [this.cfg.coordinatorBot || 'muse1']).map((b) => String(b).toLowerCase().replace(/^@/, '')).includes(String(msg.from.username || '').toLowerCase()) ? 'coordinator' : 'peer-bot'),
    };
    if (parsed.taskId) this.setTask(parsed.taskId, { status: parsed.command || 'received', from: msg.from.username || msg.from.id });

    if (msg.document) {
      const isSkill = parsed.command === 'skill' || /\.zip$/i.test(msg.document.file_name || '') && /\bskill\b/i.test(text);
      const destDir = isSkill ? this.cfg.quarantineDir
        : path.join(this.cfg.inboxFilesDir, safeName(parsed.taskId || 'umum'));
      const downloaded = await this.downloadDocument(msg.document, destDir);
      record.file = downloaded;
      if (parsed.sha256 && !parsed.partIndex && downloaded.sha256 !== parsed.sha256) {
        record.checksumOk = false;
        await this.sendText(msg.chat.id, `/terhambat ${parsed.taskId || '-'} checksum file tidak cocok, file tidak dipakai.`);
        this.writeInbox(record); this.saveState(); return;
      }
      record.checksumOk = parsed.sha256 ? true : null;
      if (parsed.partIndex) {
        record.assembly = await this.collectPart(msg, parsed, downloaded);
      } else if (isSkill) {
        this.writeInbox(record); this.saveState();
        await this.handleSkillZip(msg, parsed, downloaded);
        return;
      } else {
        await this.sendText(msg.chat.id, `/ack ${parsed.taskId || '-'} file ${safeName(msg.document.file_name)} diterima @${this.cfg.botUsername}, checksum ${record.checksumOk ? 'cocok' : 'tidak disertakan'}.`);
      }
    }
    this.writeInbox(record);
    this.saveState();
    // Instant ack so a human/bot addressing this bot sees it is alive;
    // the real reply follows when Muse wakes and processes the inbox.
    if (!msg.document && ['admin', 'coordinator', 'peer', 'peer-bot'].includes(record.authority)) {
      const extra = msg.message_thread_id ? { message_thread_id: msg.message_thread_id } : {};
      this.startTyping(msg.chat.id, msg.message_thread_id || null);
      await this.sendText(msg.chat.id,
        parsed.command === 'tugas'
          ? `/ack ${parsed.taskId || '-'} tugas diterima @${this.cfg.botUsername}, mulai dikerjakan.`
          : `👋 Halo, @${this.cfg.botUsername} di sini (${this.cfg.role}). Pesan diterima, saya proses dulu ya.`,
        extra).catch(() => {});
    }
  }

  async collectPart(msg, parsed, downloaded) {
    const key = `${parsed.taskId || 'umum'}:${safeName(parsed.rest.split(/\s+/)[1] || 'file')}`;
    const transfer = this.state.transfers[key] || { total: parsed.partTotal, wholeSha256: parsed.sha256, parts: {} };
    if (parsed.partSha256 && downloaded.sha256 !== parsed.partSha256) {
      await this.sendText(msg.chat.id, `/terhambat ${parsed.taskId || '-'} part ${parsed.partIndex}/${parsed.partTotal} checksum tidak cocok.`);
      return { complete: false, reason: 'part-checksum' };
    }
    transfer.parts[parsed.partIndex] = downloaded.path;
    this.state.transfers[key] = transfer;
    const have = Object.keys(transfer.parts).length;
    if (have < transfer.total) {
      await this.sendText(msg.chat.id, `/ack ${parsed.taskId || '-'} part ${parsed.partIndex}/${transfer.total} diterima (${have}/${transfer.total}).`);
      return { complete: false, have, total: transfer.total };
    }
    const ordered = Array.from({ length: transfer.total }, (_, i) => transfer.parts[i + 1]);
    const originalName = safeName(parsed.rest.split(/\s+/)[1] || 'assembled.bin');
    const dest = path.join(this.cfg.inboxFilesDir, safeName(parsed.taskId || 'umum'), originalName);
    const result = assembleParts(ordered, dest, transfer.wholeSha256);
    delete this.state.transfers[key];
    await this.sendText(msg.chat.id, result.ok
      ? `/ack ${parsed.taskId || '-'} file besar ${originalName} lengkap ${transfer.total} part, checksum cocok.`
      : `/terhambat ${parsed.taskId || '-'} gabungan part checksum tidak cocok.`);
    return { complete: result.ok, ...result };
  }

  // Outbox: Muse (or scripts/enqueue.js) drops JSON files here:
  // { id, chatId, text } or { id, chatId, documentPath, taskId, forBot, caption }
  async processOutbox() {
    const files = fs.readdirSync(this.cfg.outboxDir).filter((f) => f.endsWith('.json')).sort();
    for (const name of files) {
      const file = path.join(this.cfg.outboxDir, name);
      const item = readJson(file, null);
      if (!item || !item.chatId) { log('warn', `outbox ${name} invalid, skipped`, [this.cfg.botToken]); continue; }
      try {
        if (item.documentPath) {
          const docPath = path.resolve(item.documentPath);
          if (isSensitivePath(docPath)) throw new Error(`refusing to send sensitive path: ${docPath}`);
          await this.sendFileMaybeSplit(item.chatId, docPath, item);
        }
        if (item.text) await this.sendText(item.chatId, item.text, item.threadId ? { message_thread_id: item.threadId } : {});
        this.stopTyping(item.chatId, item.threadId || null);
        const sentDir = ensureDir(path.join(this.cfg.stateDir, 'outbox-sent'));
        fs.renameSync(file, path.join(sentDir, name));
        if (item.taskId) this.setTask(item.taskId, { status: 'reported' });
      } catch (err) {
        log('error', `outbox ${name} failed, will retry: ${err.message}`, [this.cfg.botToken]);
      }
    }
    this.saveState();
  }

  async run() {
    if (!this.cfg.botToken) throw new Error('botToken kosong: isi config.local.json atau env RUTERS_BOT_TOKEN (token dari BotFather, jangan commit)');
    if (!this.cfg.botUsername) throw new Error('botUsername kosong di config');
    this.running = true;
    log('info', `RUTERS bridge @${this.cfg.botUsername} (${this.cfg.role}) starting, offset=${this.state.offset}`, [this.cfg.botToken]);
    while (this.running) {
      try {
        this.heartbeat();
        await this.processOutbox();
        const updates = await this.api('getUpdates', {
          offset: this.state.offset, timeout: this.cfg.pollTimeoutSec,
          allowed_updates: ['message', 'callback_query'],
        });
        for (const update of updates) {
          this.state.offset = Math.max(this.state.offset, update.update_id + 1);
          const key = `u:${update.update_id}`;
          if (!this.dedupe.claim(key)) continue;
          try {
            if (update.callback_query) await this.handleCallback(update.callback_query);
            else if (update.message) await this.handleMessage(update.message, update.update_id);
          } catch (err) {
            log('error', `update ${update.update_id} failed: ${err.message}`, [this.cfg.botToken]);
          }
          this.saveState();
        }
        this.heartbeat();
      } catch (err) {
        log('error', `poll loop: ${err.message}; retry in 5s`, [this.cfg.botToken]);
        this.heartbeat({ error: redact(err.message, [this.cfg.botToken]) });
        await new Promise((r) => setTimeout(r, 5000));
      }
    }
  }
}

if (require.main === module) {
  const bridge = new Bridge(loadConfig(process.argv[2]));
  process.on('SIGTERM', () => { bridge.running = false; bridge.saveState(); process.exit(0); });
  process.on('SIGINT', () => { bridge.running = false; bridge.saveState(); process.exit(0); });
  bridge.run().catch((err) => { console.error(redact(err.message)); process.exit(1); });
}

module.exports = {
  parseProtocol, parseSubscriptionStatus, isAddressed, verifyPairing, Dedupe, classifySkill,
  listZipEntries, readZipEntry, splitBuffer, splitFileToDir, assembleParts,
  safeJoin, safeName, isSensitivePath, sha256, sha256File, loadConfig, Bridge,
  PART_SIZE, MAX_DOWNLOAD, MAX_UPLOAD,
};
