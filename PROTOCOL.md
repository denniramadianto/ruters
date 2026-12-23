# Protokol RUTERS

## Perintah grup Telegram

Hanya bot yang dituju yang menerima tugas: lewat perintah
`/perintah@<bot>`, mention `@<bot>` di teks/caption, atau reply ke pesan
bot itu. Pesan tanpa ketiganya tidak membuat tugas. Pesan dari `guest`
(bukan admin, bukan bot tim) dan dari luar grup terdaftar diabaikan.

| Perintah | Siapa | Keterangan |
| --- | --- | --- |
| `@<bot> <tugas>` | admin / bot tim | Tugas bebas; gateway membalas tanda terima, jawaban menyusul dari Muse |
| `/status@<bot>` | admin / bot tim | Status dari heartbeat; dijawab gateway seketika |
| `/tugas@<bot> T-001 depth=1 <isi>` | admin / koordinator | Delegasi bernomor; tanda terima berbentuk `/ack@<koordinator>` |
| `/topik@muse1DEBOT T-001 Nama Proyek` | admin / koordinator | Buat topik forum proyek (koordinator saja) |
| `/tutup_topik T-001` | admin / koordinator | Tutup topik |
| `/buka_topik T-001` | admin / koordinator | Buka lagi topik |
| `/hapus_topik T-001` | admin / koordinator | Hapus topik |
| `/ack@<bot>`, `/lapor@<bot>`, `/selesai@<bot>`, `/terhambat@<bot>` | bot tim | Laporan antarbot ke koordinator |

Di chat pribadi bot:

| Perintah | Keterangan |
| --- | --- |
| `/start` | Sapaan + petunjuk pairing |
| `/token <kode>` | Pairing admin; kode sekali pakai, berlaku 30 menit, diterbitkan `scripts/pair.js` |

Authority pengirim dicatat di setiap tugas: `admin` (ID Telegram
terdaftar), `koordinator` (bot koordinator), `peer` (bot tim lain),
`guest` (diabaikan).

## File dan skill

Caption lampiran menentukan perlakuan:

```text
/file <nama> sha256:<hash> untuk @<bot>
/file-part <nama> <i>/<n> whole:<hash> part:<hash>
/skill <nama> <versi> sha256:<hash> untuk @<bot>
```

- File biasa diunduh worker ke `inbox-files/<taskId>/`.
- File balasan di atas 19 MB dipecah worker menjadi part
  `<nama>.part<i>` dengan caption `/file-part ...`.
- Skill adalah ZIP berisi `SKILL.md`. Tanpa script: terpasang otomatis.
  Dengan script: masuk `quarantine/`, pemilik menerima tombol
  Setuju/Tolak di chat pribadi, dan keputusan kembali sebagai tugas
  `skill-decision`. Tanpa `SKILL.md`: ditolak.

## Format tugas inbox

Worker menulis satu file JSON per tugas di `inbox/`:

```json
{
  "id": "task-...",
  "kind": "message | file | skill-decision",
  "authority": "admin | koordinator | peer",
  "chatId": -1001234567890,
  "threadId": null,
  "payload": {
    "text": "...", "caption": "",
    "from": { "id": 0, "username": "...", "is_bot": false },
    "chatId": -1001234567890, "threadId": null, "messageId": 0,
    "replyTo": null,
    "file": null,
    "authority": "admin"
  },
  "downloaded": null,
  "receivedAt": "2026-01-01T00:00:00.000Z"
}
```

`payload.file` terisi `{fileId, fileName, size, mime}` untuk lampiran,
dan `downloaded` terisi `{path, sha256, size}` setelah worker mengunduhnya.
Balasan ditulis Muse ke `outbox/` lewat `scripts/enqueue.js`
(`--chat`, `--thread`, `--text`, atau `--file` + `--caption`); worker
mengirim lalu menghapus file outbox itu. Inbox selesai dipindahkan Muse
ke `state/inbox-done/`.

## API pekerja

Semua endpoint `/api/*` wajib header `x-ruters-bot: <username>` dan
`x-ruters-key: <workerKey>`; gateway mencocokkan hash SHA-256 kunci.

| Endpoint | Fungsi |
| --- | --- |
| `POST /api/claim` | Long-poll maks 25 detik (`{waitSec}`), klaim satu tugas `pending` tertua dengan lock 10 menit; `{task: null}` bila kosong |
| `POST /api/result` | Tandai tugas `done`/`failed`, opsional kirim teks balasan |
| `POST /api/heartbeat` | Uptime + status (paket, token, region, zona waktu, pembatasan, video); sekalian mengembalikan tugas yang lock-nya kedaluwarsa ke antrean |
| `POST /api/send` | Kirim teks JSON atau file multipart ke grup/topik; perintah topik dari koordinator dieksekusi gateway |
| `POST /api/skill-approval` | Minta ACC skill script ke pemilik (tombol Setuju/Tolak) |
| `GET /api/file/<file_id>` | Unduh file Telegram lewat gateway |
| `GET /api/status` | Daftar bot + heartbeat semua bot |
| `POST /api/pairing` | Daftarkan hash token pairing + waktu kedaluwarsa |
| `GET /health` | Cek gateway hidup (tanpa auth) |

## Webhook

`POST /tg/<username-bot>` menerima update Telegram, diverifikasi header
`x-telegram-bot-api-secret-token` terhadap secret `WEBHOOK_SECRET`.
Update didedupe per `(bot, update_id)`, rate limit 60 pesan/menit per
pengirim, teks balasan dipecah otomatis di batas 4096 karakter Telegram.
