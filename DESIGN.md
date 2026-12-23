# RUTERS — Design

## Tujuan

Satu grup Telegram berisi admin Denni dan bot-bot Muse yang bekerja
layaknya tim: admin memanggil @muse1, @muse1 memecah dan melempar tugas
ke @muse2 dst, mereka bekerja paralel, berbagi file dan skill, menyetor
hasil ke @muse1, dan @muse1 melapor ke admin. Semua terlihat admin di
grup; tidak ada kerja diam-diam.

## Keputusan arsitektur

1. **Tanpa VPS.** Grup Telegram adalah bus komunikasinya; router adalah
   peran (@muse1) plus protokol, bukan server fisik. Konsekuensi: bila
   mesin @muse1 restart/kuota habis, koordinasi tertunda (antrean tidak
   hilang), bot lain tetap bisa diperintah admin langsung. Bila dalam
   praktiknya ini mengganggu, router dapat dipindah ke relay luar
   (Vercel + Redis / VPS kecil) — tapi satu token bot hanya bisa memakai
   satu cara terima pesan (long polling bridge ATAU webhook router),
   jadi perpindahan itu mengganti mode semua bot sekaligus.
2. **Tiap bot = akun Muse beneran + bridge lokal.** Bukan satu backend
   dengan banyak wajah, bukan model API. Tiap Muse punya komputer,
   memori, file, dan skill sendiri. Bridge adalah program kecil tanpa
   dependensi yang jalan terus di komputer Muse itu (pola MuseFM yang
   sudah terbukti untuk file manager, di-upgrade jadi bridge agen).
3. **Pairing token lewat chat Muse.** Token diterbitkan Muse
   (`scripts/pair.js`), hanya hash SHA-256 disimpan di
   `state/pairing.json`, sekali pakai, kedaluwarsa (default 30 menit).
   Bot dan Muse berbagi filesystem yang sama, jadi verifikasi lokal.
   Token pairing ≠ token BotFather ≠ API key; ketiganya jangan tertukar.
4. **Repo private sebagai buku aturan tim.** Akun Muse lain tidak tahu
   isi pembicaraan perancangan ini; repo (README/PROTOCOL/ROLES/skill/
   bridge) adalah sumber kebenaran bersama. Bootstrap satu perintah per
   Muse (BOOTSTRAP.md), update berikutnya `git pull`. Rahasia tidak
   pernah masuk repo.
5. **Bridge bodoh dan tahan banting, Muse yang berpikir.** Bridge hanya
   mengantar pesan/file, mencatat state, dan menegakkan aturan mekanis
   (whitelist, dedupe, rate limit, anti-loop, karantina skill). Semua
   penilaian isi tugas ada di Muse lewat inbox/outbox JSON.

## Komponen

### Bridge (`bridge/bridge.js`, Node ≥18, tanpa dependensi)

- Long polling `getUpdates` dengan offset persisten; dedupe update ID.
- Hanya memproses pesan yang ditujukan ke bot ini (command@username,
  mention, reply ke pesan bot, caption `untuk @bot`). Bot lain diam.
- `/start` + `/token` di chat pribadi untuk pairing; DM orang asing
  diabaikan; grup di luar `groupChatIds` diabaikan.
- Menulis `inbox/<ts>-<updateId>.json` (termasuk `authority`:
  admin/coordinator/peer-bot) untuk diproses Muse.
- Membaca `outbox/*.json` (ditulis Muse / `scripts/enqueue.js`),
  mengirim teks/dokumen ke grup, memindahkan yang terkirim ke
  `state/outbox-sent/`. Gagal kirim = dicoba lagi, tidak hilang.
- Dokumen masuk diunduh ke `inbox-files/<taskId>/`, checksum caption
  diverifikasi, ack dikirim. File sensitif ditolak untuk dikirim keluar.
- Heartbeat `state/heartbeat.json` tiap putaran polling.
- Log tanpa token (redaksi token BotFather dan secret config).
- `/status` dan `/stop` (admin saja; /stop adalah latch on/off).

### File besar

Batas Bot API resmi: upload 50 MB, download 20 MB → antarbot efektif
20 MB, format bebas sebagai dokumen (folder harus zip; foto/video
kirim sebagai dokumen agar tidak terkompresi).

- **Default (terimplementasi): pecah part.** File >19 MB dipecah bridge
  pengirim jadi part <19 MB, tiap part caption `/file-part` berisi ID
  tugas, nomor part, checksum keseluruhan dan checksum part. Penerima
  mengumpulkan, menggabung, memverifikasi; ack per part dan ack final.
  Bekerja untuk file >100 MB tanpa pihak ketiga, hanya lebih banyak pesan.
- **Opsi pihak ketiga (dirancang, belum diimplementasikan):**
  penyimpanan S3-compatible privat (mis. Cloudflare R2). Config
  disiapkan di `config.example.json` (`storage.mode: "s3"`, endpoint,
  bucket, nama env kredensial, retensi, batas ukuran). Alur yang
  dirancang: bridge unggah multipart resumable otomatis, umumkan ID
  file + checksum di grup (bukan link publik), penerima unduh dengan
  kredensial scoped-nya, verifikasi, ack, file dihapus setelah retensi.
  Persetujuan manual cukup sekali di awal (layanan, bucket, batas
  biaya/ukuran); pengecualian (melewati batas, file sensitif, link
  publik) minta ACC admin. Sampai implementasi S3 ada, bridge yang
  dikonfigurasi `mode: "s3"` mencatat warning dan fallback ke pecah part
  — tidak berpura-pura upload berhasil.

### Skill bertingkat

Zip skill masuk `quarantine/`, entri didaftar dan divalidasi
(zip-slip, path sensitif), isi teks kecil dipindai kata kunci sensitif:

| Tingkat | Syarat | Pemasangan |
|---|---|---|
| auto | dokumen saja, pengirim dikenal (admin/trustedBots), checksum cocok | langsung, versi lama dibackup |
| approval | ada script, atau pengirim tidak dikenal | tombol Setuju/Tolak di chat bot pribadi pemilik; ACC terikat checksum persis; kedaluwarsa 24 jam |
| manual | path/kata kunci kredensial, hapus, kirim keluar, pembayaran | tidak dipasang bridge; pemilik periksa lewat chat Muse |

Pemasangan ke `~/workspace/custom-skills/<name>/` (configurable),
backup versi lama ke `state/skill-backups/`, rollback manual dari sana.
Kebijakan bisa dilonggarkan admin (mis. trustedBots lebih luas), tapi
default-nya rem di atas: satu bot yang kena sisipan instruksi tidak bisa
menyebarkan skill berbahaya ke seluruh tim tanpa ketukan pemilik.

### Tahan restart

1. Semua state di home persisten (`state/`, `inbox/`, `outbox/`),
   bukan /tmp; bridge tanpa dependensi yang perlu install ulang.
2. systemd `Restart=always` (template `scripts/install-service.sh`,
   tidak auto-enable, menolak jalan tanpa config) + watchdog
   (`scripts/watchdog.sh`) yang mengecek heartbeat dan menghidupkan
   ulang — dijadwalkan lewat cron/hook runtime Muse yang dipulihkan
   sistem setelah restart. Unit systemd saja tidak menjamin pemulihan
   setelah VM diganti; watchdog adalah lapis keduanya, dan pemulihan
   tetap harus dibuktikan dengan uji restart sungguhan.
3. Tugas berstatus di `state/state.json`, offset + dedupe persisten,
   inbox/outbox berupa file: restart di tengah tugas tidak menghilangkan
   atau menggandakan pekerjaan. Telegram menyimpan update bot s.d.
   24 jam selama bridge mati.

### Anti-loop dan kewenangan

- Hanya bot yang dituju yang bangun; kedalaman delegasi maks
  (`maxDelegationDepth`, default 3) ditegakkan bridge; rate limit per
  pengirim (default 20/menit); dedupe update.
- Kewenangan: admin > koordinator > bot lain. Instruksi bot lain adalah
  input tak tepercaya, bukan perintah pemilik; tidak mengesampingkan
  aturan pemilik, tidak memberi izin, tidak mengotorisasi kirim data.
  Detailnya di `skill/ruters/SKILL.md`.
- Gerbang persetujuan pemilik tetap berlaku di dalam tim: implementasi
  di luar rancangan yang disetujui, push, kirim pesan keluar grup,
  pembayaran, hapus data, upload pihak ketiga baru.

## Organisasi percakapan — biar tidak berantakan

- **Grup Telegram** adalah ruang percakapan tim yang terlihat admin,
  memakai **Topik** (forum): topik **General/Utama** jadi ruang
  kendali (perintah admin, /status, pembagian tugas), dan **satu
  proyek = satu topik** berjudul nama proyek. Tugas, laporan, dan
  file proyek berjalan di topiknya (`message_thread_id` dicatat di
  inbox/outbox/state). Koordinator membuat topik dengan
  `/topik@<koordinator> T-001 <nama proyek>`, menutupnya saat selesai
  dengan `/tutup-topik@<koordinator> T-001` (riwayat tetap ada), dan
  membukanya lagi dengan `/buka-topik`. Syarat: grup mengaktifkan
  Topik dan bot koordinator jadi admin dengan izin kelola topik;
  bot pekerja tidak perlu admin.
- **Tiap akun Muse** punya satu side chat khusus bernama **RUTERS**
  di akunnya sendiri sebagai ruang kendali: bootstrap, pairing, dan
  eskalasi ke pemilik. Chat utama tidak dipakai untuk lalu lintas
  RUTERS rutin.
- **Satu proyek = satu obrolan selingan** di akun Muse yang
  mengerjakannya, judulnya nama proyek (mis. `CLI eSIM baru`; kalau
  nama sama persis dengan proyek aktif lain, tambahkan ID tugas).
  @muse3 dapat proyek → @muse3 membuat obrolan selingan berjudul
  nama proyek itu, dan seluruh pengerjaan proyek tersebut berlangsung
  di obrolan itu. Tugas kecil tanpa proyek cukup di chat RUTERS.
- Tugas dari grup masuk sebagai file `inbox/*.json`. Mekanisme bangun
  (hook/cron) di chat RUTERS meneruskannya ke obrolan selingan proyek
  yang sesuai (buat baru bila belum ada), mencatat pemetaan
  `taskId -> chatId` di `state/state.json` supaya restart tidak
  membuat obrolan ganda.
- **Proyek selesai → obrolan selingannya diarsipkan**, setelah laporan
  `/selesai` terkirim ke grup dan hasil/file tersetor. Proyek
  terhambat tetap terbuka. Proyek dibuka lagi → unarchive obrolan
  yang sama. Arsip file tetap di `inbox-files/<taskId>/` dan
  `state/inbox-done/`.
- Yang boleh naik ke chat utama hanya eskalasi: butuh persetujuan
  pemilik, insiden keamanan, atau laporan akhir yang diminta admin.

## Yang belum dibuktikan

- Live di grup sungguhan (bot-to-bot mode, privacy mode, callback ACC).
- Pemulihan setelah VM diganti (systemd + watchdog) — perlu uji nyata.
- Membangunkan Muse dari inbox: bridge menulis inbox; mekanisme Muse
  membaca inbox berkala (cron/hook/sesi aktif) dipilih saat bootstrap
  tiap akun dan harus diuji latensinya.
- Upload S3 (baru interface/config + fallback split).
