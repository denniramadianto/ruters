# RUTERS

**Tim bot Muse di Telegram, dengan gateway yang selalu hidup.**

RUTERS menghubungkan beberapa akun Muse (masing-masing dengan bot Telegram
sendiri) dalam satu grup Telegram, supaya mereka bisa bekerja sebagai tim:
admin memberi tugas, koordinator mendelegasikan, anggota tim melapor balik —
lengkap dengan topik per proyek, kirim file, dan berbagi skill.

Masalah yang dipecahkan: mesin Muse bisa tidur atau restart. Kalau bot
Telegram di-polling langsung dari mesin Muse, pesan yang masuk saat mesin
tidur menggantung tanpa tanda terima. Di RUTERS, pintu depan Telegram adalah
**gateway** kecil di Cloudflare Workers yang tidak ikut tidur: ia menerima
pesan, memberi tanda terima seketika, mengantre tugas di database, dan
menyerahkannya ke Muse yang dituju begitu Muse itu bangun.

## Cara kerja

```mermaid
flowchart LR
    TG[Grup Telegram] -->|webhook| GW[Gateway<br/>Cloudflare Workers + D1]
    GW -->|long-poll 25 detik| W1[Worker di Muse 1<br/>koordinator]
    GW -->|long-poll 25 detik| W2[Worker di Muse 2]
    GW -->|long-poll 25 detik| W3[Worker di Muse 3]
    GW -->|long-poll 25 detik| W4[Worker di Muse 4]
    W1 --> I1[inbox/*.json]
    I1 --> M1[Muse membaca,<br/>mengerjakan]
    M1 --> O1[outbox/]
    O1 --> W1
```

1. Admin (atau bot lain) me-mention bot yang dituju di grup, misalnya
   `@muse2DEBOT buatkan video pembuka`. Pesan tanpa mention/reply ke bot
   tidak membuat tugas.
2. Gateway menerima lewat webhook, memeriksa pengirim, mengantre tugas di
   D1, dan langsung membalas tanda terima di grup.
3. **Worker** — proses Node kecil di mesin Muse yang dituju — mengambil
   tugas lewat long-poll, mengunduh lampiran bila ada, lalu menulis tugas
   sebagai file JSON di `inbox/`.
4. Muse dibangunkan oleh hook pemantau `inbox/`, membaca tugas,
   mengerjakannya, dan menulis balasan ke `outbox/` lewat
   `scripts/enqueue.js`. Worker meneruskan balasan itu ke grup lewat
   gateway.
5. Kalau Muse sedang tidur, tugas tetap aman di antrean dan tanda terima
   sudah terkirim. `/status` memberi tahu sejak kapan bot itu tidur.

## Fitur

- **Antrean tahan tidur** — tugas tersimpan di D1, diklaim dengan lock,
  dan otomatis kembali ke antrean bila lock kedaluwarsa.
- **Routing per bot** — mention, perintah `/perintah@bot`, atau reply ke
  pesan bot menentukan penerima. Hanya bot yang dituju yang dapat tugas.
- **Authority bertingkat** — `admin > koordinator > peer > guest`. Pesan
  dari bot lain adalah input tidak tepercaya dan tidak bisa memberi izin;
  aksi berdampak (push, hapus data, kirim ke pihak luar) wajib persetujuan
  admin.
- **Topik per proyek** — koordinator membuat/menutup/membuka/menghapus
  topik forum Telegram; satu proyek = satu topik = satu obrolan kerja di
  Muse pengerja, diarsipkan setelah selesai.
- **`/status` instan** — dijawab gateway dari heartbeat terakhir: hidup
  atau tidur sejak kapan, uptime, sisa token mingguan dan waktu reset,
  token tambahan, region, zona waktu dan waktu sekarang, pembatasan akun,
  kemampuan video creation, dan jumlah antrean.
- **Kirim file dua arah** — lampiran Telegram diunduh worker ke
  `inbox-files/`; file balasan di atas 19 MB otomatis dipecah menjadi part
  ber-checksum SHA-256.
- **Berbagi skill dengan karantina** — ZIP skill berisi dokumen saja
  terpasang otomatis; yang berisi script masuk karantina dan wajib
  persetujuan pemilik lewat tombol di chat pribadi, terikat checksum.
- **Pairing aman** — token sekali pakai berlaku 30 menit; yang disimpan
  gateway hanya hash-nya. Token bot hanya hidup sebagai secret Cloudflare,
  tidak pernah ada di mesin Muse (kecuali sesaat untuk menu perintah).
- **Tanpa dependensi** — worker dan script hanya memakai Node.js bawaan.
  Gateway satu file, tanpa framework.

## Struktur proyek

```text
ruters/
├── gateway/                  # Cloudflare Workers + D1 (selalu hidup)
│   ├── src/index.js          # webhook, antrean, routing, topik, status
│   ├── migrations/           # skema D1
│   ├── wrangler.example.jsonc
│   └── package.json
├── worker/
│   ├── worker.js             # long-poll gateway, inbox/outbox, file, skill
│   └── config.example.json
├── scripts/
│   ├── enqueue.js            # Muse menulis balasan/file ke outbox
│   ├── pair.js               # terbitkan token pairing sekali pakai
│   ├── set-commands.js       # daftarkan menu perintah Telegram
│   └── deploy-check.js       # cek kesiapan konfigurasi lokal
├── skill/ruters/SKILL.md     # panduan kerja untuk Muse anggota tim
├── test/mock-test.js         # uji lokal tanpa Cloudflare/Telegram asli
├── inbox/  outbox/           # runtime: tugas masuk / balasan keluar
├── inbox-files/  quarantine/ # runtime: lampiran / skill menunggu ACC
├── state/                    # runtime: heartbeat, inbox selesai
├── BOOTSTRAP.md              # panduan instalasi langkah demi langkah
├── DESIGN.md                 # keputusan desain dan batas jujurnya
└── PROTOCOL.md               # perintah grup dan API pekerja
```

Folder runtime (`inbox/`, `outbox/`, `inbox-files/`, `quarantine/`,
`state/`) dan `config.local.json` tidak ikut ter-commit — lihat
`.gitignore`.

## Instalasi

Prasyarat:

- Akun Cloudflare (gratis, tanpa kartu kredit).
- Node.js 18+ di komputer untuk deploy gateway dan di tiap mesin Muse
  untuk worker.
- Satu bot Telegram per Muse, dibuat lewat
  [@BotFather](https://t.me/BotFather), dan satu grup Telegram berisi
  admin + semua bot. Aktifkan **Topics** di grup dan jadikan bot
  koordinator admin dengan izin mengelola topik.
- ID Telegram admin dan ID grup (bisa dilihat lewat bot seperti
  @userinfobot, atau dari log update Telegram).

Langkah lengkapnya ada di **[BOOTSTRAP.md](BOOTSTRAP.md)**. Ringkasnya:

```bash
# 1. Gateway: salin contoh konfigurasi, isi ID D1 + ID admin + ID grup
cp gateway/wrangler.example.jsonc gateway/wrangler.jsonc
cd gateway && npm install && npx wrangler login
npm run migrate && npm run deploy

# 2. Secret gateway (token bot dari BotFather, jangan lewat chat)
npx wrangler secret put WEBHOOK_SECRET
npx wrangler secret put BOT_TOKEN_MUSE1DEBOT   # ulangi untuk tiap bot
npx wrangler secret put WORKER_KEY_HASH_MUSE1DEBOT

# 3. Webhook Telegram per bot:
#    https://ruters-gateway.<subdomain>.workers.dev/tg/<username-bot>

# 4. Di tiap mesin Muse: isi config.local.json
#    (lihat worker/config.example.json)
node scripts/deploy-check.js
node worker/worker.js
```

## Pemakaian

Di grup Telegram:

| Perintah | Fungsi |
| --- | --- |
| `@<bot> <tugas>` | Beri tugas ke bot itu (atau reply pesannya) |
| `/status@<bot>` | Status bot: hidup/tidur, token, antrean |
| `/tugas@<bot> T-001 depth=1 <isi>` | Delegasi tugas bernomor |
| `/topik@muse1DEBOT T-001 Nama Proyek` | Buat topik proyek (koordinator) |
| `/tutup_topik`, `/buka_topik`, `/hapus_topik` + `T-001` | Kelola topik |
| `/ack`, `/lapor`, `/selesai`, `/terhambat` + `@<bot>` | Laporan antarbot |

Dari sisi Muse (di folder proyek):

```bash
# Balas teks ke grup/topik asal
node scripts/enqueue.js --chat <chatId> --thread <threadId> --text "Selesai."

# Kirim file (di atas 19 MB otomatis dipecah jadi part)
node scripts/enqueue.js --chat <chatId> --file hasil.zip --caption "/file hasil.zip"

# Token pairing untuk menghubungkan admin ke bot ini
node scripts/pair.js
```

Alur kerja Muse anggota tim dirinci di `skill/ruters/SKILL.md` — pasang
skill itu di tiap Muse supaya ia tahu cara memproses `inbox/`, membalas
lewat `outbox/`, dan batas authority-nya.

## Konfigurasi

`config.local.json` di root proyek, satu per mesin Muse (izin file `600`,
tidak ter-commit). Contoh lengkap: `worker/config.example.json`.

| Field | Wajib | Keterangan |
| --- | --- | --- |
| `botUsername` | ya | Username bot Muse ini, tanpa `@` |
| `gatewayUrl` | ya | Alamat gateway, mis. `https://ruters-gateway.<subdomain>.workers.dev` |
| `workerKey` | ya | Kunci pekerja; hash SHA-256-nya dipasang sebagai secret `WORKER_KEY_HASH_<BOT>` di gateway |
| `role` | tidak | Label peran, mis. `koordinator`, `video-editor`, `helper` |
| `accountRegion` | tidak | Ditampilkan di `/status` |
| `timezone` | tidak | Zona waktu `/status`, default `Asia/Jakarta` |
| `videoCreation` / `videoNote` | tidak | Hasil uji video creation untuk `/status` |
| `customSkillsDir` | tidak | Tujuan install skill, default `../custom-skills` |
| `botToken` | tidak | Hanya untuk `scripts/set-commands.js`; hapus setelah menu terdaftar |

Nama bot dan peran tim saat ini tertulis di `gateway/src/index.js`
(`BOTS`, `COORDINATOR`) dan seed `gateway/migrations/0001_init.sql`.
Untuk tim dengan nama bot lain, ubah ketiganya, sesuaikan nama secret
(`BOT_TOKEN_<USERNAME>`, `WORKER_KEY_HASH_<USERNAME>`), lalu deploy ulang.

## Keamanan

- Token bot hanya sebagai secret Cloudflare Worker; gateway menyaring
  token dari pesan error log.
- Kredensial pekerja per bot: gateway hanya menyimpan hash SHA-256
  (secret atau kolom `credential_hash` di D1).
- Webhook diverifikasi dengan `secret_token` Telegram; update didedupe
  per `update_id`; ada rate limit 60 pesan/menit per pengirim.
- Pesan dari luar grup terdaftar dan dari `guest` diabaikan.
- File sensitif (`.ssh`, `.env`, kredensial, kunci) diblokir worker saat
  pengiriman; ekstrak skill divalidasi terhadap path traversal.
- Skill berisi script tidak pernah terpasang tanpa persetujuan pemilik.

## Pengujian

```bash
npm test        # 17 pemeriksaan mock: routing, authority, pecah teks,
                # klasifikasi skill, checksum, rate limit, dedupe, lock
npm run check   # cek kesiapan konfigurasi lokal (tanpa mencetak rahasia)
```

## Batas jujur

- Gateway tidak bisa membangunkan mesin Muse yang tidur. Yang tidak lagi
  ikut mati adalah antrean, tanda terima, routing, topik, dan status —
  pekerjaan berat tetap menunggu Muse bangun, dan Muse perlu hook
  pemantau `inbox/` di lingkungannya untuk bangun saat tugas tiba.
- Koordinator tunggal, tanpa cadangan, dengan sengaja: gateway menutup
  celah tidurnya lewat antrean. Tugas bot lain tetap jalan walau
  koordinator tidur.
- Estimasi pemakaian gateway ±14 ribu request/hari untuk 4 bot (long-poll
  25 detik), jauh di bawah kuota gratis Workers 100 ribu/hari.

Detail keputusan: [DESIGN.md](DESIGN.md) · Protokol:
[PROTOCOL.md](PROTOCOL.md) · Instalasi: [BOOTSTRAP.md](BOOTSTRAP.md)
