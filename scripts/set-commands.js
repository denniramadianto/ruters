#!/usr/bin/env node
// Daftarkan menu perintah Telegram untuk bot ini.
// Token dibaca dari config.local.json lokal, tidak dicetak.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const cfg = JSON.parse(fs.readFileSync(path.join(root, 'config.local.json'), 'utf8'));
if (!cfg.botToken) { console.error('botToken tidak ada di config.local.json'); process.exit(1); }
const commands = [
  { command: 'status', description: 'Status bot, token, antrean' },
  { command: 'topik', description: 'Buat topik proyek: /topik T-001 Nama' },
  { command: 'tutup_topik', description: 'Tutup topik proyek' },
  { command: 'buka_topik', description: 'Buka lagi topik proyek' },
  { command: 'hapus_topik', description: 'Hapus topik proyek' },
  { command: 'tugas', description: 'Beri tugas ke bot' },
  { command: 'start', description: 'Mulai / pairing' },
];
const res = await fetch(`https://api.telegram.org/bot${cfg.botToken}/setMyCommands`, {
  method: 'POST', headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ commands }),
});
const data = await res.json();
console.log(data.ok ? `menu perintah @${cfg.botUsername} terdaftar` : `gagal: ${data.description}`);
