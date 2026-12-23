// RUTERS worker — pekerja kecil di mesin Muse.
// Long-poll gateway mengambil tugas, menulis inbox lokal untuk Muse,
// mengirim outbox Muse kembali lewat gateway. Tanpa dependensi npm.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import os from 'node:os';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const configPath = process.env.RUTERS_CONFIG || path.join(root, 'config.local.json');
const cfg = fs.existsSync(configPath) ? JSON.parse(fs.readFileSync(configPath, 'utf8')) : {};
const BOT = String(cfg.botUsername || '').toLowerCase();
const GATEWAY = String(cfg.gatewayUrl || '').replace(/\/$/, '');
const KEY = cfg.workerKey || '';
const isMain = process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1]);
if (isMain && (!BOT || !GATEWAY || !KEY)) {
  console.error('config.local.json wajib berisi botUsername, gatewayUrl, workerKey');
  process.exit(1);
}
const dirs = {
  inbox: path.join(root, 'inbox'), outbox: path.join(root, 'outbox'),
  inboxFiles: path.join(root, 'inbox-files'), quarantine: path.join(root, 'quarantine'),
  state: path.join(root, 'state'), inboxDone: path.join(root, 'state', 'inbox-done'),
};
for (const d of Object.values(dirs)) fs.mkdirSync(d, { recursive: true });
const startedAt = Date.now();
const log = (...a) => console.log(new Date().toISOString(), ...a);
export const sha256 = buf => crypto.createHash('sha256').update(buf).digest('hex');

async function api(pathname, opts = {}) {
  const res = await fetch(`${GATEWAY}${pathname}`, {
    ...opts,
    headers: { 'x-ruters-bot': BOT, 'x-ruters-key': KEY, ...(opts.headers || {}) },
  });
  if (!res.ok) throw new Error(`${pathname} HTTP ${res.status}`);
  return res;
}
const apiJson = async (p, body) => (await api(p, {
  method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body || {}),
})).json();

// --- ZIP: daftar entri + ekstrak aman (tanpa dependensi) ---
export function zipEntries(buf) {
  const names = [];
  let i = 0;
  while (i + 30 <= buf.length) {
    const sig = buf.readUInt32LE(i);
    if (sig === 0x04034b50) { // local file header
      const nameLen = buf.readUInt16LE(i + 26);
      const extraLen = buf.readUInt16LE(i + 28);
      const compSize = buf.readUInt32LE(i + 18);
      names.push(buf.toString('utf8', i + 30, i + 30 + nameLen));
      i += 30 + nameLen + extraLen + compSize;
    } else break;
  }
  return names;
}
export function classifySkill(names) {
  const scriptExt = /\.(js|mjs|cjs|ts|py|sh|bash|rb|pl|php|exe|dll|so|dylib|bin|ps1|bat|cmd)$/i;
  const scripts = names.filter(n => scriptExt.test(n));
  const hasSkillMd = names.some(n => /(^|\/)SKILL\.md$/i.test(n));
  if (!hasSkillMd) return { kind: 'invalid', scripts };
  return { kind: scripts.length ? 'script' : 'document', scripts };
}
export function safeJoin(base, entry) {
  const dest = path.resolve(base, entry);
  if (!dest.startsWith(path.resolve(base) + path.sep)) throw new Error(`path tidak aman: ${entry}`);
  return dest;
}

// --- File >19MB: pecah jadi part, gabung di penerima ---
export const PART_SIZE = 19 * 1024 * 1024;
export function splitBuffer(buf, size = PART_SIZE) {
  const parts = [];
  for (let i = 0; i < buf.length; i += size) parts.push(buf.subarray(i, i + size));
  return parts;
}

const SENSITIVE = /(^|\/)(\.ssh|credentials?|\.env|.*\.pem|.*\.key|id_rsa.*)(\/|$)/i;
async function sendFile(chatId, threadId, filePath, caption) {
  if (SENSITIVE.test(filePath)) throw new Error('file sensitif diblokir');
  const buf = fs.readFileSync(filePath);
  const name = path.basename(filePath);
  if (buf.length <= PART_SIZE) {
    const form = new FormData();
    form.set('chatId', String(chatId));
    if (threadId) form.set('threadId', String(threadId));
    form.set('caption', caption || `/file ${name} sha256:${sha256(buf)}`);
    form.set('file', new Blob([buf]), name);
    await api('/api/send', { method: 'POST', body: form });
    return;
  }
  const parts = splitBuffer(buf);
  const whole = sha256(buf);
  for (let i = 0; i < parts.length; i++) {
    const form = new FormData();
    form.set('chatId', String(chatId));
    if (threadId) form.set('threadId', String(threadId));
    form.set('caption', `/file-part ${name} ${i + 1}/${parts.length} whole:${whole} part:${sha256(parts[i])}`);
    form.set('file', new Blob([parts[i]]), `${name}.part${i + 1}`);
    await api('/api/send', { method: 'POST', body: form });
  }
}

async function downloadTaskFile(task) {
  const f = task.payload?.file;
  if (!f?.fileId) return null;
  const res = await api(`/api/file/${encodeURIComponent(f.fileId)}`);
  const buf = Buffer.from(await res.arrayBuffer());
  const dir = path.join(dirs.inboxFiles, task.id);
  fs.mkdirSync(dir, { recursive: true });
  const dest = safeJoin(dir, path.basename(f.fileName || 'file'));
  fs.writeFileSync(dest, buf);
  return { path: dest, sha256: sha256(buf), size: buf.length };
}

async function handleSkillFile(task, downloaded) {
  const buf = fs.readFileSync(downloaded.path);
  const names = zipEntries(buf);
  const cls = classifySkill(names);
  const qPath = path.join(dirs.quarantine, path.basename(downloaded.path));
  fs.copyFileSync(downloaded.path, qPath);
  if (cls.kind === 'document') {
    installSkill(qPath);
    await apiJson('/api/send', { chatId: task.chatId, threadId: task.threadId, text: `Skill ${path.basename(qPath)} terpasang otomatis (dokumen, tanpa script).` });
  } else if (cls.kind === 'script') {
    await apiJson('/api/skill-approval', {
      skillId: task.id, name: path.basename(qPath), sender: task.payload?.from?.username,
      scripts: cls.scripts, sha256: downloaded.sha256,
    });
    await apiJson('/api/send', { chatId: task.chatId, threadId: task.threadId, text: 'Skill berisi script masuk karantina, menunggu ACC pemilik di chat pribadi.' });
  } else {
    await apiJson('/api/send', { chatId: task.chatId, threadId: task.threadId, text: 'ZIP ditolak: tidak ada SKILL.md.' });
  }
  return cls;
}

function installSkill(zipPath) {
  const dest = cfg.customSkillsDir || path.join(root, '..', 'custom-skills');
  fs.mkdirSync(dest, { recursive: true });
  // Ekstrak dengan unzip bila tersedia; entri sudah divalidasi safeJoin per nama.
  const names = zipEntries(fs.readFileSync(zipPath));
  for (const n of names) safeJoin(dest, n);
  const top = names[0]?.split('/')[0];
  if (top && fs.existsSync(path.join(dest, top))) {
    fs.renameSync(path.join(dest, top), path.join(dest, `${top}.bak-${Date.now()}`));
  }
  execFileSync('unzip', ['-o', '-q', zipPath, '-d', dest]);
}

function subscriptionStatus() {
  try {
    const out = execFileSync('subscription-status', ['status'], { timeout: 10000, encoding: 'utf8' });
    const used = out.match(/Usage:\s*(\d+)%/);
    const reset = out.match(/resets\s+(.+)/);
    const add = out.match(/Additional tokens:\s*(.+)/);
    const remaining = used ? 100 - Number(used[1]) : null;
    const noAdditional = /0% used|no additional|none/i.test(add?.[1] || '') && /0 tokens|0B/i.test(add?.[1] || '');
    return {
      plan: /does not have a subscription/.test(out) ? 'Gratis (tanpa langganan)' : 'Berlangganan',
      weeklyRemainingPct: remaining,
      weeklyReset: reset ? reset[1].trim() : null,
      additionalTokens: add ? add[1].trim() : null,
      region: cfg.accountRegion || null,
      timezone: cfg.timezone || 'Asia/Jakarta',
      localTime: new Date().toLocaleString('id-ID', { timeZone: cfg.timezone || 'Asia/Jakarta', dateStyle: 'medium', timeStyle: 'medium' }),
      restriction: remaining === 0 && noAdditional
        ? 'Terbatas: token mingguan habis, menunggu reset'
        : 'Tidak ada pembatasan terdeteksi',
      videoCreation: cfg.videoCreation ?? null,
      videoNote: cfg.videoNote || 'Belum diuji; maks 6 klip per pesan, tanpa kuota video terpisah yang terbaca',
    };
  } catch {
    return {
      region: cfg.accountRegion || null,
      timezone: cfg.timezone || 'Asia/Jakarta',
      localTime: new Date().toLocaleString('id-ID', { timeZone: cfg.timezone || 'Asia/Jakarta', dateStyle: 'medium', timeStyle: 'medium' }),
      restriction: 'Tidak terbaca dari status langganan',
      videoCreation: cfg.videoCreation ?? null,
      videoNote: cfg.videoNote || 'Belum diuji',
    };
  }
}

async function heartbeat() {
  await apiJson('/api/heartbeat', {
    uptimeSec: Math.floor(os.uptime()),
    status: subscriptionStatus(),
  }).catch(e => log('heartbeat gagal', e.message));
}

// --- Penandaan selesai: inbox-done -> POST /api/result done ---
const resultSentPath = path.join(dirs.state, 'result-sent.json');
function loadResultSent() {
  try { return new Set(JSON.parse(fs.readFileSync(resultSentPath, 'utf8'))); }
  catch { return new Set(); }
}
function saveResultSent(set) {
  fs.writeFileSync(resultSentPath, JSON.stringify([...set], null, 2));
}
export function taskIdFromFile(name) {
  const m = name.match(/^(?:\d+-)?(task-[a-z0-9-]+)\.json$/i);
  return m ? m[1] : null;
}
export function knownTaskIds() {
  const ids = new Set();
  for (const dir of [dirs.inbox, dirs.inboxDone]) {
    if (!fs.existsSync(dir)) continue;
    for (const name of fs.readdirSync(dir)) {
      const id = taskIdFromFile(name);
      if (id) ids.add(id);
      else if (name.endsWith('.json')) {
        try { const d = JSON.parse(fs.readFileSync(path.join(dir, name), 'utf8')); if (d.id) ids.add(d.id); } catch {}
      }
    }
  }
  return ids;
}
async function markDoneResults() {
  const sent = loadResultSent();
  let changed = false;
  if (!fs.existsSync(dirs.inboxDone)) return;
  for (const name of fs.readdirSync(dirs.inboxDone).filter(f => f.endsWith('.json'))) {
    let taskId = taskIdFromFile(name);
    if (!taskId) {
      try { taskId = JSON.parse(fs.readFileSync(path.join(dirs.inboxDone, name), 'utf8')).id; } catch {}
    }
    if (!taskId || sent.has(taskId)) continue;
    try {
      await apiJson('/api/result', { taskId, status: 'done' });
      sent.add(taskId); changed = true;
      log('result done terkirim', taskId);
    } catch (e) { log('result done gagal', taskId, e.message); }
  }
  if (changed) saveResultSent(sent);
}

async function processOutbox() {
  for (const name of fs.readdirSync(dirs.outbox).filter(f => f.endsWith('.json'))) {
    const p = path.join(dirs.outbox, name);
    try {
      const msg = JSON.parse(fs.readFileSync(p, 'utf8'));
      if (msg.file) await sendFile(msg.chatId, msg.threadId, msg.file, msg.caption);
      else await apiJson('/api/send', { chatId: msg.chatId, threadId: msg.threadId, text: msg.text });
      fs.unlinkSync(p);
    } catch (e) { log('outbox gagal', name, e.message); }
  }
}

async function claimLoop() {
  log(`RUTERS worker @${BOT} long-poll ${GATEWAY}`);
  await heartbeat();
  setInterval(heartbeat, 60000);
  setInterval(() => processOutbox().catch(() => {}), 2000);
  markDoneResults().catch(e => log('markDone gagal', e.message));
  setInterval(() => markDoneResults().catch(() => {}), 5000);
  while (true) {
    try {
      const { task } = await apiJson('/api/claim', { waitSec: 25 });
      if (!task) continue;
      if (knownTaskIds().has(task.id)) {
        log('tugas duplikat dilewati', task.id);
        continue;
      }
      let downloaded = null;
      if (task.payload?.file) {
        downloaded = await downloadTaskFile(task).catch(e => { log('unduh file gagal', e.message); return null; });
        if (downloaded && /^\/skill\b/i.test(task.payload.caption || '')) {
          await handleSkillFile(task, downloaded).catch(e => log('skill gagal', e.message));
        }
      }
      if (task.kind === 'skill-decision' && task.payload?.decision === 'approved') {
        const q = fs.readdirSync(dirs.quarantine).find(f => f === task.payload.name);
        if (q) installSkill(path.join(dirs.quarantine, q));
      }
      const inboxFile = path.join(dirs.inbox, `${Date.now()}-${task.id}.json`);
      fs.writeFileSync(inboxFile, JSON.stringify({ ...task, downloaded, receivedAt: new Date().toISOString() }, null, 2));
      fs.writeFileSync(path.join(dirs.state, 'heartbeat.json'), JSON.stringify({ bot: BOT, at: new Date().toISOString(), pid: process.pid }));
      log('tugas masuk', task.id, task.kind);
    } catch (e) {
      log('claim gagal, coba lagi 5 detik:', e.message);
      await new Promise(r => setTimeout(r, 5000));
    }
  }
}

if (isMain) claimLoop();
