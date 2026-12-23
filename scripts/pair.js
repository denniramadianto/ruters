#!/usr/bin/env node
// Terbitkan token pairing sekali pakai untuk bot ini.
// Hash dikirim ke gateway; token asli hanya ditampilkan sekali di sini.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const cfg = JSON.parse(fs.readFileSync(path.join(root, 'config.local.json'), 'utf8'));
const token = crypto.randomBytes(12).toString('base64url');
const tokenHash = crypto.createHash('sha256').update(token).digest('hex');
const expiresAt = Date.now() + 30 * 60000;
const res = await fetch(`${String(cfg.gatewayUrl).replace(/\/$/, '')}/api/pairing`, {
  method: 'POST',
  headers: { 'content-type': 'application/json', 'x-ruters-bot': cfg.botUsername.toLowerCase(), 'x-ruters-key': cfg.workerKey },
  body: JSON.stringify({ tokenHash, expiresAt }),
});
if (!res.ok) { console.error('gagal kirim pairing ke gateway', res.status); process.exit(1); }
console.log(`Token pairing @${cfg.botUsername} (berlaku 30 menit, sekali pakai):`);
console.log(`/token ${token}`);
console.log('Kirim perintah itu ke bot lewat chat pribadi Telegram.');
