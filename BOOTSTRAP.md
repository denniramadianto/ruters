# Instalasi RUTERS — langkah demi langkah

Panduan ini untuk pemilik tim: sekali menyiapkan gateway (±20 menit),
lalu memasang worker di tiap Muse. Gambaran umum dan pemakaian ada di
[README.md](README.md).

Prasyarat:

- Akun Cloudflare gratis (tanpa kartu kredit).
- Node.js 18+ untuk deploy dan untuk worker di tiap mesin Muse.
- Satu bot Telegram per Muse dari [@BotFather](https://t.me/BotFather).
  Catat tokennya — token hanya dimasukkan sebagai secret Cloudflare,
  jangan pernah dikirim lewat chat.
- Satu grup Telegram berisi admin + semua bot. Aktifkan **Topics** dan
  jadikan bot koordinator admin dengan izin mengelola topik.
- ID Telegram admin dan ID grup.

## A. Akun Cloudflare dan database D1

1. Daftar di [dash.cloudflare.com](https://dash.cloudflare.com), lalu buka
   **Workers & Pages** dan catat subdomain workers.dev kamu, bentuknya
   `<nama>.workers.dev`.
2. **Storage & Databases → D1 → Create database**, nama `ruters`.
3. Salin **Database ID**-nya.

## B. Konfigurasi dan deploy gateway

```bash
cp gateway/wrangler.example.jsonc gateway/wrangler.jsonc
```

Di `gateway/wrangler.jsonc` ganti:

- `ISI_ID_D1_DARI_DASHBOARD` → Database ID dari langkah A.
- `ISI_TELEGRAM_ID_ADMIN` → ID Telegram admin (boleh beberapa, pisahkan
  koma).
- `ISI_ID_GRUP_RUTERS` → ID grup Telegram.

`wrangler.jsonc` berisi ID asli tim kamu dan tidak ter-commit; yang
ter-commit hanya `wrangler.example.jsonc`.

```bash
cd gateway
npm install
npx wrangler login
npm run migrate   # buat tabel D1
npm run deploy
```

Alamat gateway: `https://ruters-gateway.<subdomain>.workers.dev`.
Buka `.../health` — harus menjawab `{"ok":true,...}`.

## C. Secret gateway

Jalankan dari folder `gateway/`. Wrangler meminta nilainya satu per satu;
nilai tidak tampil di layar dan tidak masuk repo.

```bash
npx wrangler secret put WEBHOOK_SECRET
npx wrangler secret put BOT_TOKEN_MUSE1DEBOT
npx wrangler secret put BOT_TOKEN_MUSE2DEBOT
npx wrangler secret put BOT_TOKEN_MUSE3DEBOT
npx wrangler secret put BOT_TOKEN_MUSE4DEBOT
```

- `WEBHOOK_SECRET`: teks acak panjang buatanmu, mis. hasil
  `openssl rand -hex 32`.
- `BOT_TOKEN_<USERNAME>`: token bot dari BotFather, username huruf besar
  semua.

Lalu kredensial pekerja, satu kunci acak per bot. Gateway hanya menyimpan
hash-nya; kunci aslinya nanti masuk `config.local.json` Muse yang
bersangkutan:

```bash
KEY=$(openssl rand -base64 32)
echo "workerKey: $KEY"
printf %s "$KEY" | sha256sum   # salin hash-nya
npx wrangler secret put WORKER_KEY_HASH_MUSE1DEBOT   # tempel hash
```

Ulangi untuk tiap bot, kunci berbeda-beda.

## D. Webhook Telegram

Untuk tiap bot, daftarkan webhook ke gateway (ganti `<TOKEN>`,
`<subdomain>`, dan `<WEBHOOK_SECRET>`):

```bash
curl -s -X POST "https://api.telegram.org/bot<TOKEN>/setWebhook" \
  -d "url=https://ruters-gateway.<subdomain>.workers.dev/tg/muse1debot" \
  -d "secret_token=<WEBHOOK_SECRET>"
```

Ulangi dengan path `/tg/muse2debot`, `/tg/muse3debot`, `/tg/muse4debot`
dan token masing-masing. Jawaban harus `{"ok":true,...}`.

> Catatan: webhook menggantikan polling bot itu. Kalau bot sebelumnya
> di-polling proses lain, matikan proses lama itu saat webhook dipasang,
> supaya tidak berebut update.

## E. Worker di tiap Muse

1. Salin proyek ini ke mesin Muse, mis. `~/workspace/ruters`.
2. Buat `config.local.json` di root proyek dari contoh
   `worker/config.example.json`: isi `botUsername`, `gatewayUrl`, dan
   `workerKey` bot ini. Beri izin file `600`. Tabel field lengkap ada di
   README bagian Konfigurasi.
3. Cek kesiapan: `node scripts/deploy-check.js` sampai semua `OK`.
4. Jalankan worker di background dan pastikan tetap hidup (watchdog /
   service sesuai lingkungan Muse itu):

   ```bash
   node worker/worker.js
   ```

5. Pasang hook bangun di lingkungan Muse: pantau `inbox/*.json` baru
   (mis. polling 5 detik), bangunkan Muse di obrolan kendali RUTERS.
   Muse memproses inbox, membalas lewat `scripts/enqueue.js`, lalu
   memindahkan inbox selesai ke `state/inbox-done/`. Pasang juga skill
   `skill/ruters/SKILL.md` supaya Muse tahu alur dan batasnya.
6. Pairing admin: jalankan `node scripts/pair.js`, lalu kirim perintah
   `/token ...` yang tampil ke bot lewat chat pribadi Telegram. Token
   berlaku 30 menit dan sekali pakai.
7. Menu perintah (sekali): isi `botToken` sesaat di `config.local.json`,
   jalankan `node scripts/set-commands.js`, lalu hapus `botToken` dari
   file itu lagi.

## F. Uji terima

- `/status@muse1DEBOT` di grup dijawab gateway seketika, lengkap dengan
  zona waktu, pembatasan, dan video creation.
- Mention satu bot: tanda terima instan muncul, jawaban menyusul setelah
  Muse-nya bangun dan memproses inbox.
- `/topik@muse1DEBOT T-001 Uji` membuat topik proyek.
- Matikan worker satu bot, kirim tugas ke bot itu, lalu hidupkan lagi:
  tugas tetap antre selama worker mati dan jalan setelah hidup; selama
  mati `/status` menyatakan bot tidur sejak kapan.
- `npm test` di root proyek: 17 pemeriksaan mock harus lolos.

## Masalah umum

| Gejala | Periksa |
| --- | --- |
| `/health` tidak menjawab | Deploy gateway berhasil? Subdomain benar? |
| Bot diam, tidak ada tanda terima | Webhook terpasang ke path bot yang benar? `WEBHOOK_SECRET` sama dengan `secret_token`? Pengirim admin dan grup terdaftar di `wrangler.jsonc`? |
| Tanda terima ada, jawaban tidak datang | Worker jalan? Hook pemantau `inbox/` terpasang? Muse bangun? |
| Worker log `claim gagal` | `gatewayUrl`/`workerKey` benar? Hash secret `WORKER_KEY_HASH_<BOT>` cocok dengan kunci itu? |
| `/status` bilang belum pernah heartbeat | Worker belum pernah terhubung — sama seperti baris di atas |
| Topik gagal dibuat | Topics aktif di grup? Bot koordinator admin dengan izin kelola topik? |
