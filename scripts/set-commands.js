#!/usr/bin/env node
'use strict';
/* Daftarkan menu perintah bot di Telegram (tombol / di kolom ketik).
 * Jalankan sekali per bot setelah config.local.json terisi:
 *   node scripts/set-commands.js
 * Catatan: nama perintah Telegram hanya boleh huruf kecil, angka, underscore.
 */
const fs = require('fs');
const path = require('path');

const root = path.resolve(__dirname, '..');
const cfg = JSON.parse(fs.readFileSync(path.join(root, 'config.local.json'), 'utf8'));
const token = process.env.RUTERS_BOT_TOKEN || cfg.botToken;
if (!token) { console.error('botToken kosong di config.local.json'); process.exit(1); }

const commands = [
  { command: 'status', description: 'Status bot, sisa token mingguan & tambahan, reset' },
  { command: 'topik', description: 'Buat topik proyek: /topik T-002 Nama Proyek' },
  { command: 'tutup_topik', description: 'Tutup topik proyek selesai: /tutup_topik T-002' },
  { command: 'buka_topik', description: 'Buka lagi topik proyek: /buka_topik T-002' },
  { command: 'hapus_topik', description: 'Hapus permanen topik + isinya: /hapus_topik T-002' },
  { command: 'ambil_alih', description: 'Tetapkan pemimpin RUTERS: /ambil_alih @bot (admin)' },
  { command: 'pemimpin', description: 'Siapa pemimpin RUTERS saat ini' },
  { command: 'tugas', description: 'Beri tugas: /tugas T-002 isi tugas' },
  { command: 'stop', description: 'Berhenti/ jalan lagi menerima tugas (admin)' },
  { command: 'start', description: 'Mulai / pairing bot ini' },
];

(async () => {
  const res = await fetch(`https://api.telegram.org/bot${token}/setMyCommands`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ commands }),
  });
  const data = await res.json().catch(() => ({}));
  if (!data.ok) { console.error('gagal:', data.description || res.status); process.exit(1); }
  console.log(`menu perintah terdaftar untuk @${cfg.botUsername}: ${commands.map((c) => '/' + c.command).join(' ')}`);
})();
