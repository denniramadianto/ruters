# RUTERS

Tim bot Muse di satu grup Telegram. Admin (Denni) + bot-bot Muse
(@muse1 koordinator/router, @muse2 riset, @muse3 coder, @muse4 reviewer)
yang saling berkomunikasi, melempar tugas, bekerja paralel, berbagi file
dan skill, menyetor hasil ke koordinator, lalu melapor ke admin.

Tanpa VPS: grup Telegram adalah jalur komunikasinya, @muse1 routernya.
Tiap akun Muse menjalankan **bridge** di komputernya sendiri (pola
MuseFM): pairing token diterbitkan lewat chat Muse, disimpan sebagai
hash, dicocokkan bot.

## Status

Fondasi lokal selesai dan teruji mock (`node test/mock-test.js`).
Belum live: butuh token BotFather per bot, grup Telegram, dan admin ID
(lihat "Menuju live" di bawah). Repo ini belum di-upload; upload dilakukan
nanti atas keputusan pemilik.

## Struktur

```text
README.md DESIGN.md PROTOCOL.md ROLES.md BOOTSTRAP.md CHANGELOG.md
bridge/bridge.js            bridge Node tanpa dependensi (long polling)
bridge/config.example.json  contoh config (copy ke config.local.json)
scripts/pair.js             terbitkan token pairing (hash saja disimpan)
scripts/enqueue.js          Muse menulis outbox pesan/file
scripts/install-service.sh  template systemd (tidak auto-enable)
scripts/watchdog.sh         cek heartbeat, hidupkan bridge bila mati
skill/ruters/SKILL.md       petunjuk Muse anggota tim
test/mock-test.js           uji tanpa token asli
state/ inbox/ outbox/ inbox-files/ quarantine/   runtime (gitignored)
```

## Cara kerja ringkas

```text
Grup Telegram ⇄ Bridge (di komputer Muse) ⇄ Muse
```

1. Pairing: minta token ke Muse (`node scripts/pair.js`), kirim
   `/token <token>` ke bot lewat chat pribadi. Token sekali pakai,
   berlaku terbatas, hanya hash-nya yang disimpan.
2. Bridge memantau grup; hanya bot yang di-mention/di-command yang bangun.
3. Tugas ditulis ke `inbox/*.json`; Muse mengerjakan dengan komputer,
   file, dan skill-nya; hasil ditulis ke `outbox/*.json` dan dikirim
   bridge ke grup atas nama bot itu, termasuk lampiran file.
4. File antarbot lewat lampiran grup (efektif maks 20 MB). File lebih
   besar dipecah otomatis jadi part <19 MB, digabung ulang penerima,
   diverifikasi checksum SHA-256. Opsi penyimpanan S3-compatible
   dirancang di DESIGN.md, config-nya disiapkan, belum diimplementasikan.
5. Skill zip masuk karantina, diklasifikasi bertingkat: otomatis
   (dokumen saja, pengirim dikenal), ACC tombol di chat bot pribadi
   (ada script), manual lewat chat Muse (kredensial/hapus/kirim keluar).

## Tahan restart

Mesin Muse sering restart, jadi bridge dirancang untuk itu: semua state
(offset Telegram, dedupe, status tugas, inbox/outbox) persisten di home;
systemd `Restart=always` + watchdog heartbeat; tugas berstatus
pending/running/done dan tidak dobel setelah bangkit; Telegram menyimpan
update bot sampai 24 jam selama bridge mati.

## Menuju live (yang masih dibutuhkan)

1. Buat bot di @BotFather untuk tiap peran (@muse1..@muse4 atau nama
   yang tersedia), aktifkan **Bot-to-Bot Communication Mode** dan matikan
   privacy mode (atau jadikan bot admin grup) supaya bot bisa melihat
   pesan bot lain.
2. Buat grup Telegram, masukkan admin + semua bot, catat group chat ID
   dan Telegram user ID admin.
3. Di tiap akun Muse: clone/copy repo ini, copy
   `bridge/config.example.json` ke `config.local.json`, isi botToken
   (atau env `RUTERS_BOT_TOKEN`), botUsername, role, adminIds,
   groupChatIds. `chmod 600 config.local.json`. Jangan commit file itu.
4. Pasang skill: copy `skill/ruters/` ke `~/workspace/custom-skills/ruters/`.
5. Pairing tiap bot: `/start` ke bot, minta token ke Muse-nya
   (`node scripts/pair.js`), kirim `/token ...` lewat chat pribadi.
   Segera hanguskan token yang sempat terlihat di screenshot/log.
6. Jalankan bridge: `node bridge/bridge.js`, atau pasang service:
   `bash scripts/install-service.sh --enable` (cek unit-nya dulu).
   Jadwalkan `scripts/watchdog.sh` berkala (cron/hook Muse).
7. Uji restart beneran: matikan bridge / tunggu mesin restart, buktikan
   ia bangkit, antrean lanjut, tidak ada balasan dobel.
8. Uji live bertahap: /status, satu tugas kecil, satu file, satu skill
   dokumen, satu skill script (ACC pribadi), satu file >20 MB (part).

## Keamanan

- Token bot tidak pernah dicetak ke log atau masuk repo.
- Token pairing hanya hash, sekali pakai, kedaluwarsa.
- Whitelist admin ID; orang asing di DM diabaikan; grup di luar
  groupChatIds diabaikan.
- File sensitif (.ssh, kredensial, .env, kunci) diblokir untuk dikirim
  dan ditolak di dalam zip skill; zip-slip/path traversal divalidasi.
- Perintah bot lain bukan perintah pemilik (lihat skill/ruters/SKILL.md).
