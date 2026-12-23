// RUTERS gateway — pintu depan Telegram untuk tim bot Muse.
// Jalan di Cloudflare Workers + D1. Token bot hanya dari secret env.
export const BOTS = {
  muse1debot: 'koordinator',
  muse2debot: 'video-editor',
  muse3debot: 'helper',
  muse4debot: 'helper',
};
export const COORDINATOR = 'muse1debot';
const TG_LIMIT = 4096;

export function splitText(text, limit = TG_LIMIT) {
  const s = String(text ?? '');
  if (s.length <= limit) return [s];
  const chunks = [];
  let rest = s;
  while (rest.length > limit) {
    let cut = rest.lastIndexOf('\n\n', limit);
    if (cut < limit * 0.5) cut = rest.lastIndexOf('\n', limit);
    if (cut < limit * 0.5) cut = rest.lastIndexOf(' ', limit);
    if (cut < limit * 0.5) cut = limit;
    chunks.push(rest.slice(0, cut).trimEnd());
    rest = rest.slice(cut).trimStart();
  }
  if (rest) chunks.push(rest);
  return chunks.map((c, i) => chunks.length > 1 ? `(${i + 1}/${chunks.length})\n${c}` : c);
}

export function parseCommand(text) {
  const m = String(text || '').trim().match(/^\/([a-z_]+)(?:@([A-Za-z0-9_]+))?\s*([\s\S]*)$/);
  if (!m) return null;
  return { command: m[1].toLowerCase(), target: m[2] ? m[2].toLowerCase() : null, rest: (m[3] || '').trim() };
}

// Tentukan bot penerima + authority. Hanya bot yang dituju yang dapat tugas.
export function routeMessage({ text, caption, replyToUsername, fromUsername, isAdmin, botUsernames }) {
  const bots = (botUsernames || Object.keys(BOTS)).map(b => b.toLowerCase());
  const body = `${text || ''} ${caption || ''}`;
  const cmd = parseCommand(text || caption || '');
  let target = null;
  if (cmd?.target && bots.includes(cmd.target)) target = cmd.target;
  if (!target) {
    const mention = body.match(/@([A-Za-z0-9_]+)/g)?.map(x => x.slice(1).toLowerCase()).find(x => bots.includes(x));
    if (mention) target = mention;
  }
  if (!target && replyToUsername && bots.includes(replyToUsername.toLowerCase())) {
    target = replyToUsername.toLowerCase();
  }
  if (!target) return null;
  const from = (fromUsername || '').toLowerCase();
  const authority = isAdmin ? 'admin' : from === COORDINATOR ? 'koordinator' : bots.includes(from) ? 'peer' : 'guest';
  return { target, authority, command: cmd?.command || null, rest: cmd?.rest || '' };
}

export function classifySkillEntries(names) {
  const scriptExt = /\.(js|mjs|cjs|ts|py|sh|bash|rb|pl|php|exe|dll|so|dylib|bin|ps1|bat|cmd)$/i;
  const hasSkillMd = names.some(n => /(^|\/)SKILL\.md$/i.test(n));
  const scripts = names.filter(n => scriptExt.test(n));
  if (!hasSkillMd) return { kind: 'invalid', scripts };
  return { kind: scripts.length ? 'script' : 'document', scripts };
}

export async function sha256Hex(input) {
  const data = typeof input === 'string' ? new TextEncoder().encode(input) : input;
  const buf = await crypto.subtle.digest('SHA-256', data);
  return [...new Uint8Array(buf)].map(b => b.toString(16).padStart(2, '0')).join('');
}

function envList(env, name) {
  return String(env[name] || '').split(',').map(s => s.trim()).filter(Boolean);
}
function botToken(env, username) {
  return env[`BOT_TOKEN_${username.toUpperCase()}`] || null;
}
async function tg(env, username, method, payload) {
  const token = botToken(env, username);
  if (!token) throw new Error(`token bot ${username} belum diatur`);
  const res = await fetch(`https://api.telegram.org/bot${token}/${method}`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify(payload),
  });
  const data = await res.json().catch(() => ({}));
  if (!data.ok) throw new Error(`Telegram ${method}: ${data.description || res.status}`);
  return data.result;
}
async function tgSendText(env, username, chatId, threadId, text) {
  for (const chunk of splitText(text)) {
    await tg(env, username, 'sendMessage', {
      chat_id: chatId, text: chunk,
      ...(threadId ? { message_thread_id: threadId } : {}),
    });
  }
}
const now = () => Date.now();
const uid = p => `${p}-${now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;

// Rate limit sederhana per isolate: 60 pesan/menit per pengirim.
const rateMap = new Map();
export function rateLimited(key, limit = 60, windowMs = 60000, t = now()) {
  const arr = (rateMap.get(key) || []).filter(x => t - x < windowMs);
  arr.push(t); rateMap.set(key, arr);
  return arr.length > limit;
}

async function authWorker(env, req) {
  const username = (req.headers.get('x-ruters-bot') || '').toLowerCase();
  const key = req.headers.get('x-ruters-key') || '';
  if (!BOTS[username] || !key) return null;
  const hash = await sha256Hex(key);
  const row = await env.DB.prepare('SELECT credential_hash FROM bots WHERE username=?').bind(username).first();
  const envHash = env[`WORKER_KEY_HASH_${username.toUpperCase()}`];
  if (hash === row?.credential_hash || (envHash && hash === envHash)) return username;
  return null;
}

async function enqueueTask(env, task) {
  await env.DB.prepare(
    `INSERT INTO tasks(id,bot_username,chat_id,thread_id,message_id,authority,kind,payload,status,created_at,updated_at)
     VALUES(?,?,?,?,?,?,?,?, 'pending',?,?)`
  ).bind(task.id, task.bot, task.chatId, task.threadId || null, task.messageId || null,
    task.authority, task.kind || 'message', JSON.stringify(task.payload), now(), now()).run();
}

async function handleTopicCommand(env, bot, msg, cmd) {
  const chatId = msg.chat.id;
  const parts = cmd.rest.split(/\s+/).filter(Boolean);
  const taskId = parts[0];
  if (!taskId) return tgSendText(env, bot, chatId, msg.message_thread_id, 'Format: /topik T-001 Nama Proyek');
  if (cmd.command === 'topik') {
    const name = parts.slice(1).join(' ') || taskId;
    const topic = await tg(env, bot, 'createForumTopic', { chat_id: chatId, name: name.slice(0, 128) });
    await env.DB.prepare('INSERT OR REPLACE INTO topics(task_id,chat_id,thread_id,name,status,created_at) VALUES(?,?,?,?,?,?)')
      .bind(taskId, chatId, topic.message_thread_id, name, 'open', now()).run();
    return tgSendText(env, bot, chatId, topic.message_thread_id, `Topik ${taskId} "${name}" dibuat.`);
  }
  const row = await env.DB.prepare('SELECT * FROM topics WHERE task_id=?').bind(taskId).first();
  if (!row) return tgSendText(env, bot, chatId, msg.message_thread_id, `Topik ${taskId} tidak ditemukan.`);
  if (cmd.command === 'tutup_topik') {
    await tg(env, bot, 'closeForumTopic', { chat_id: chatId, message_thread_id: row.thread_id });
    await env.DB.prepare("UPDATE topics SET status='closed' WHERE task_id=?").bind(taskId).run();
  } else if (cmd.command === 'buka_topik') {
    await tg(env, bot, 'reopenForumTopic', { chat_id: chatId, message_thread_id: row.thread_id });
    await env.DB.prepare("UPDATE topics SET status='open' WHERE task_id=?").bind(taskId).run();
  } else if (cmd.command === 'hapus_topik') {
    await tg(env, bot, 'deleteForumTopic', { chat_id: chatId, message_thread_id: row.thread_id });
    await env.DB.prepare('DELETE FROM topics WHERE task_id=?').bind(taskId).run();
  }
}

async function statusText(env, bot) {
  const hb = await env.DB.prepare('SELECT * FROM heartbeats WHERE bot_username=?').bind(bot).first();
  const pending = await env.DB.prepare("SELECT COUNT(*) c FROM tasks WHERE bot_username=? AND status IN ('pending','claimed')").bind(bot).first();
  const lines = [`🤖 @${bot} (${BOTS[bot]})`];
  if (!hb) lines.push('Status: belum pernah heartbeat — pekerja belum terhubung.');
  else {
    const ageMin = Math.round((now() - hb.at) / 60000);
    lines.push(ageMin <= 2 ? 'Status: hidup.' : `Status: tidur/tidak terhubung sejak ${ageMin} menit lalu.`);
    if (hb.uptime_sec) lines.push(`Uptime mesin: ${Math.floor(hb.uptime_sec / 60)} menit.`);
    try {
      const s = JSON.parse(hb.status_json || '{}');
      if (s.plan) lines.push(`Paket Muse: ${s.plan}`);
      if (s.weeklyRemainingPct != null) lines.push(`Token mingguan: sisa ${s.weeklyRemainingPct}%`);
      if (s.weeklyReset) lines.push(`Reset mingguan: ${s.weeklyReset}`);
      if (s.additionalTokens) lines.push(`Token tambahan: ${s.additionalTokens}`);
      if (s.region) lines.push(`Region: ${s.region}`);
      if (s.timezone) lines.push(`Zona waktu: ${s.timezone}`);
      if (s.localTime) lines.push(`Waktu sekarang: ${s.localTime}`);
      if (s.restriction) lines.push(`Pembatasan akun: ${s.restriction}`);
      lines.push(`Video creation: ${s.videoCreation == null ? 'belum teruji' : s.videoCreation ? 'bisa' : 'tidak bisa'}${s.videoNote ? ` (${s.videoNote})` : ''}`);
    } catch {}
  }
  lines.push(`Antrean tugas: ${pending?.c ?? 0}`);
  return lines.join('\n');
}

async function handleWebhook(env, bot, update) {
  // Dedupe update_id
  const seen = await env.DB.prepare('INSERT OR IGNORE INTO updates_seen(bot_username,update_id,seen_at) VALUES(?,?,?)')
    .bind(bot, update.update_id, now()).run();
  if (!seen.meta?.changes) return;

  if (update.callback_query) return handleCallback(env, bot, update.callback_query);
  const msg = update.message || update.edited_message;
  if (!msg) return;
  const adminIds = envList(env, 'ADMIN_IDS').map(Number);
  const groupIds = envList(env, 'GROUP_CHAT_IDS').map(Number);
  const isAdmin = adminIds.includes(msg.from?.id);
  const inGroup = groupIds.length === 0 || groupIds.includes(msg.chat.id);
  if (msg.chat.type !== 'private' && !inGroup) return;
  if (rateLimited(`${msg.from?.id}`)) return;

  const text = msg.text || '';
  const caption = msg.caption || '';
  await env.DB.prepare('INSERT INTO messages(chat_id,thread_id,from_username,text,created_at) VALUES(?,?,?,?,?)')
    .bind(msg.chat.id, msg.message_thread_id || null, msg.from?.username || null, text || caption, now()).run();

  // Pairing di chat pribadi: /token <kode>
  const cmd = parseCommand(text);
  if (msg.chat.type === 'private' && cmd?.command === 'token') {
    const hash = await sha256Hex(cmd.rest);
    const row = await env.DB.prepare('SELECT * FROM pairing WHERE bot_username=?').bind(bot).first();
    if (row?.token_hash === hash && row.expires_at > now()) {
      await env.DB.prepare('UPDATE pairing SET token_hash=NULL, paired_admin_id=? WHERE bot_username=?')
        .bind(msg.from.id, bot).run();
      return tgSendText(env, bot, msg.chat.id, null, 'Pairing berhasil. Kamu terdaftar sebagai admin bot ini.');
    }
    return tgSendText(env, bot, msg.chat.id, null, 'Token pairing salah atau kedaluwarsa.');
  }
  if (msg.chat.type === 'private' && cmd?.command === 'start') {
    return tgSendText(env, bot, msg.chat.id, null, 'Halo, ini bot RUTERS. Kirim /token <kode pairing> dari chat Muse untuk menghubungkan.');
  }

  const route = routeMessage({
    text, caption,
    replyToUsername: msg.reply_to_message?.from?.username,
    fromUsername: msg.from?.username, isAdmin,
  });
  if (!route || route.target !== bot) return;
  if (route.authority === 'guest') return;

  // Perintah yang dijawab gateway langsung
  if (route.command === 'status' && (isAdmin || route.authority !== 'guest')) {
    return tgSendText(env, bot, msg.chat.id, msg.message_thread_id, await statusText(env, bot));
  }
  if (['topik', 'tutup_topik', 'buka_topik', 'hapus_topik'].includes(route.command)) {
    if (bot !== COORDINATOR) return tgSendText(env, bot, msg.chat.id, msg.message_thread_id, 'Topik hanya dikelola koordinator @muse1DEBOT.');
    if (!isAdmin && route.authority !== 'koordinator') return;
    return handleTopicCommand(env, bot, msg, { command: route.command, rest: route.rest });
  }

  const doc = msg.document || null;
  const payload = {
    text, caption, from: msg.from, chatId: msg.chat.id,
    threadId: msg.message_thread_id || null, messageId: msg.message_id,
    replyTo: msg.reply_to_message ? {
      messageId: msg.reply_to_message.message_id,
      from: msg.reply_to_message.from?.username,
      text: (msg.reply_to_message.text || msg.reply_to_message.caption || '').slice(0, 1000),
    } : null,
    file: doc ? { fileId: doc.file_id, fileName: doc.file_name, size: doc.file_size, mime: doc.mime_type } : null,
    authority: route.authority,
  };
  if (doc) {
    const sha = (caption.match(/sha256:([a-f0-9]{64})/i) || [])[1] || null;
    await env.DB.prepare('INSERT OR REPLACE INTO files(id,file_id,file_name,size,sha256,recipient,created_at) VALUES(?,?,?,?,?,?,?)')
      .bind(uid('file'), doc.file_id, doc.file_name, doc.file_size || null, sha, bot, now()).run();
    if (/^\/skill\b/i.test(caption)) {
      await env.DB.prepare('INSERT INTO skills_pending(id,name,sha256,sender,recipient,status,created_at) VALUES(?,?,?,?,?,?,?)')
        .bind(uid('skill'), doc.file_name, sha, msg.from?.username || null, bot, 'quarantine', now()).run();
    }
  }
  await enqueueTask(env, {
    id: uid('task'), bot, chatId: msg.chat.id, threadId: msg.message_thread_id,
    messageId: msg.message_id, authority: route.authority,
    kind: doc ? 'file' : 'message', payload,
  });
  // Tanda terima instan
  await tgSendText(env, bot, msg.chat.id, msg.message_thread_id,
    route.command === 'tugas' ? `/ack@${COORDINATOR} diterima, masuk antrean` : `👋 @${bot} di sini, pesan diterima dan masuk antrean.`);
}

async function handleCallback(env, bot, cb) {
  const [action, skillId] = String(cb.data || '').split(':');
  if (!['skill_ok', 'skill_no'].includes(action)) return;
  const adminIds = envList(env, 'ADMIN_IDS').map(Number);
  if (!adminIds.includes(cb.from.id)) return;
  const status = action === 'skill_ok' ? 'approved' : 'rejected';
  await env.DB.prepare('UPDATE skills_pending SET status=?, decided_at=? WHERE id=?').bind(status, now(), skillId).run();
  const row = await env.DB.prepare('SELECT * FROM skills_pending WHERE id=?').bind(skillId).first();
  if (row) {
    await enqueueTask(env, {
      id: uid('task'), bot: row.recipient, chatId: cb.message.chat.id, authority: 'admin',
      kind: 'skill-decision', payload: { skillId, decision: status, name: row.name, sha256: row.sha256 },
    });
  }
  await tg(env, bot, 'answerCallbackQuery', { callback_query_id: cb.id, text: status === 'approved' ? 'Skill disetujui' : 'Skill ditolak' });
}

async function claimTask(env, bot, waitSec) {
  const deadline = now() + Math.min(Math.max(waitSec || 25, 0), 25) * 1000;
  while (true) {
    const row = await env.DB.prepare(
      "SELECT * FROM tasks WHERE bot_username=? AND status='pending' ORDER BY created_at LIMIT 1"
    ).bind(bot).first();
    if (row) {
      const upd = await env.DB.prepare(
        "UPDATE tasks SET status='claimed', lock_until=?, attempts=attempts+1, updated_at=? WHERE id=? AND status='pending'"
      ).bind(now() + 10 * 60000, now(), row.id).run();
      if (upd.meta?.changes) {
        // Typing indicator saat tugas diambil
        tg(env, bot, 'sendChatAction', { chat_id: row.chat_id, action: 'typing', ...(row.thread_id ? { message_thread_id: row.thread_id } : {}) }).catch(() => {});
        return { id: row.id, kind: row.kind, authority: row.authority, chatId: row.chat_id, threadId: row.thread_id, payload: JSON.parse(row.payload) };
      }
      continue;
    }
    if (now() >= deadline) return null;
    await new Promise(r => setTimeout(r, 1000));
  }
}

const json = (obj, status = 200) => new Response(JSON.stringify(obj), { status, headers: { 'content-type': 'application/json' } });

export default {
  async fetch(req, env) {
    const url = new URL(req.url);
    try {
      if (url.pathname === '/health') return json({ ok: true, service: 'ruters-gateway' });

      const tgMatch = url.pathname.match(/^\/tg\/([A-Za-z0-9_]+)$/);
      if (tgMatch && req.method === 'POST') {
        const bot = tgMatch[1].toLowerCase();
        if (!BOTS[bot]) return json({ ok: false }, 404);
        if (env.WEBHOOK_SECRET && req.headers.get('x-telegram-bot-api-secret-token') !== env.WEBHOOK_SECRET) {
          return json({ ok: false }, 401);
        }
        const update = await req.json();
        await handleWebhook(env, bot, update);
        return json({ ok: true });
      }

      if (url.pathname.startsWith('/api/')) {
        const bot = await authWorker(env, req);
        if (!bot) return json({ ok: false, error: 'kredensial pekerja tidak valid' }, 401);

        if (url.pathname === '/api/claim' && req.method === 'POST') {
          const body = await req.json().catch(() => ({}));
          const task = await claimTask(env, bot, body.waitSec);
          return json({ ok: true, task });
        }
        if (url.pathname === '/api/result' && req.method === 'POST') {
          const body = await req.json();
          await env.DB.prepare('UPDATE tasks SET status=?, updated_at=? WHERE id=? AND bot_username=?')
            .bind(body.status || 'done', now(), body.taskId, bot).run();
          if (body.text) await tgSendText(env, bot, body.chatId, body.threadId, body.text);
          return json({ ok: true });
        }
        if (url.pathname === '/api/heartbeat' && req.method === 'POST') {
          const body = await req.json().catch(() => ({}));
          await env.DB.prepare('INSERT OR REPLACE INTO heartbeats(bot_username,at,uptime_sec,status_json) VALUES(?,?,?,?)')
            .bind(bot, now(), body.uptimeSec || null, JSON.stringify(body.status || {})).run();
          // Tugas claimed yang lock-nya lewat dikembalikan ke antrean
          await env.DB.prepare("UPDATE tasks SET status='pending' WHERE bot_username=? AND status='claimed' AND lock_until<?")
            .bind(bot, now()).run();
          return json({ ok: true });
        }
        if (url.pathname === '/api/send' && req.method === 'POST') {
          const ct = req.headers.get('content-type') || '';
          if (ct.includes('multipart/form-data')) {
            const form = await req.formData();
            const file = form.get('file');
            const chatId = Number(form.get('chatId'));
            const threadId = form.get('threadId') ? Number(form.get('threadId')) : null;
            const caption = String(form.get('caption') || '').slice(0, 1024);
            const tgForm = new FormData();
            tgForm.set('chat_id', String(chatId));
            if (threadId) tgForm.set('message_thread_id', String(threadId));
            if (caption) tgForm.set('caption', caption);
            tgForm.set('document', file, file.name || 'file');
            const token = botToken(env, bot);
            const res = await fetch(`https://api.telegram.org/bot${token}/sendDocument`, { method: 'POST', body: tgForm });
            const data = await res.json().catch(() => ({}));
            if (!data.ok) return json({ ok: false, error: data.description }, 502);
            return json({ ok: true, messageId: data.result.message_id });
          }
          const body = await req.json();
          // Koordinator bisa memerintah topik lewat send
          const cmd = parseCommand(body.text || '');
          if (cmd && ['topik', 'tutup_topik', 'buka_topik', 'hapus_topik'].includes(cmd.command) && bot === COORDINATOR) {
            await handleTopicCommand(env, bot, { chat: { id: body.chatId }, message_thread_id: body.threadId }, cmd);
            return json({ ok: true });
          }
          await tgSendText(env, bot, body.chatId, body.threadId, body.text || '');
          return json({ ok: true });
        }
        if (url.pathname === '/api/skill-approval' && req.method === 'POST') {
          const body = await req.json();
          await env.DB.prepare("UPDATE skills_pending SET classification='script', status='awaiting-approval' WHERE id=?").bind(body.skillId).run();
          const adminId = envList(env, 'ADMIN_IDS').map(Number)[0];
          await tg(env, bot, 'sendMessage', {
            chat_id: adminId,
            text: `Skill "${body.name}" dari ${body.sender || '?'} berisi script (${(body.scripts || []).join(', ')}).\nSHA-256: ${body.sha256}\nSetujui install di @${bot}?`,
            reply_markup: { inline_keyboard: [[
              { text: 'Setuju', callback_data: `skill_ok:${body.skillId}` },
              { text: 'Tolak', callback_data: `skill_no:${body.skillId}` },
            ]] },
          });
          return json({ ok: true });
        }
        if (url.pathname.startsWith('/api/file/') && req.method === 'GET') {
          const fileId = decodeURIComponent(url.pathname.slice('/api/file/'.length));
          const info = await tg(env, bot, 'getFile', { file_id: fileId });
          const token = botToken(env, bot);
          const res = await fetch(`https://api.telegram.org/file/bot${token}/${info.file_path}`);
          return new Response(res.body, { headers: { 'content-type': 'application/octet-stream' } });
        }
        if (url.pathname === '/api/status' && req.method === 'GET') {
          const rows = await env.DB.prepare('SELECT * FROM heartbeats').all();
          return json({ ok: true, bots: BOTS, heartbeats: rows.results });
        }
        if (url.pathname === '/api/pairing' && req.method === 'POST') {
          const body = await req.json();
          await env.DB.prepare('INSERT OR REPLACE INTO pairing(bot_username,token_hash,expires_at) VALUES(?,?,?)')
            .bind(bot, body.tokenHash, body.expiresAt).run();
          return json({ ok: true });
        }
      }
      return json({ ok: false, error: 'tidak ditemukan' }, 404);
    } catch (err) {
      console.log('gateway error', String(err?.message || err).replace(/bot\d+:[A-Za-z0-9_-]+/g, 'bot***'));
      return json({ ok: false, error: 'kesalahan gateway' }, 500);
    }
  },
};
