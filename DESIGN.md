# Desain RUTERS

## Masalah

Arsitektur pertama mem-polling Telegram langsung dari mesin Muse. Mesin
Muse bisa tidur atau restart berkala, dan saat itu bot ikut mati: pesan
menggantung tanpa tanda terima, delegasi antarbot hilang di tengah, dan
koordinator tunggal jadi titik lemah — kalau ia tidur, seluruh tim
terlihat mati.

## Arsitektur

```text
Telegram ──webhook──▶ Gateway (Workers + D1) ◀──long-poll 25 dtk── Worker di Muse
```

- **Gateway** selalu hidup di Cloudflare. Ia menerima webhook, memeriksa
  pengirim, mengantre tugas di D1, memberi tanda terima instan,
  menjawab `/status` dari heartbeat, mengelola topik, dan meneruskan
  balasan/file dari worker ke Telegram.
- **Worker** adalah proses Node tanpa dependensi di tiap mesin Muse.
  Ia long-poll gateway, menulis tugas ke `inbox/*.json`, mengunduh
  lampiran, mengirim isi `outbox/`, dan melapor heartbeat tiap menit.
- **Muse** tetap pekerja dengan komputer, file, memori, dan skill-nya
  sendiri. Ia dibangunkan hook pemantau `inbox/` di lingkungannya,
  bekerja, membalas lewat `outbox/`, dan mengarsipkan inbox selesai.

## Keputusan

- **Satu bot per Muse, identitas jelas.** Empat bot (@muse1DEBOT
  koordinator, @muse2DEBOT video editor, @muse3DEBOT dan @muse4DEBOT
  helper) supaya di grup terlihat siapa mengerjakan apa.
- **Koordinator tunggal, tanpa cadangan.** Koordinator cadangan pernah
  dicoba dan dibuang: kompleksitas ambil-alih tidak sebanding, karena
  gateway sudah menutup celah tidur koordinator dengan antrean + tanda
  terima, dan tugas bot lain tetap jalan tanpanya.
- **Long-poll 25 detik**, bukan polling pendek atau WebSocket: tugas
  diteruskan di detik yang sama, estimasi ±14 ribu request/hari untuk
  4 bot — jauh di bawah kuota gratis Workers 100 ribu/hari.
- **Antrean di D1 dengan lock.** Tugas diklaim satu worker
  (`pending → claimed`); lock kedaluwarsa (10 menit) mengembalikan tugas
  ke antrean lewat heartbeat berikutnya, jadi tugas tidak hilang saat
  mesin restart di tengah jalan. Update Telegram didedupe per
  `update_id`.
- **Rahasia seminimal mungkin di mesin Muse.** Token bot hanya secret
  Cloudflare. Kredensial pekerja per bot disimpan gateway sebagai hash
  SHA-256. Token pairing sekali pakai 30 menit, yang disimpan hash-nya.
- **Authority bertingkat**: `admin > koordinator > peer > guest`. Teks
  dan file dari peer adalah input tidak tepercaya dan tidak bisa memberi
  izin; aksi berdampak wajib persetujuan admin.
- **Skill berkarantina.** ZIP skill dokumen saja terpasang otomatis;
  yang berisi script wajib ACC tombol pemilik di chat pribadi, terikat
  checksum SHA-256, dan ekstraknya divalidasi terhadap path traversal.
- **File besar dipecah.** Di atas 19 MB file dikirim sebagai part
  ber-checksum (whole + per-part) karena batas unggah bot Telegram.
- **Satu proyek = satu topik + satu obrolan kerja.** Topik forum
  Telegram per proyek; di Muse pengerja satu obrolan selingan berjudul
  nama proyek, diarsipkan setelah laporan terkirim. Obrolan utama hanya
  untuk eskalasi.
- **`/status` dijawab gateway**, bukan Muse yang mungkin tidur, dari
  heartbeat terakhir: hidup/tidur, uptime, token mingguan + reset, token
  tambahan, region, zona waktu + waktu sekarang, pembatasan akun, video
  creation, dan antrean.

## Batas jujur

- Gateway tidak bisa membangunkan mesin Muse yang tidur. Tugas berat
  tetap menunggu Muse bangun; yang tidak lagi ikut mati adalah antrean,
  tanda terima, routing, topik, dan status.
- Hook bangun adalah tanggung jawab lingkungan tiap Muse (pantau
  `inbox/*.json`); repo ini menentukan kontrak inbox/outbox-nya, bukan
  mekanisme bangunnya.
- Rate limit gateway sederhana per isolate (60 pesan/menit per
  pengirim), cukup untuk grup tim kecil, bukan untuk bot publik.
