# Changelog

## 0.1.0 — 2026-12-23

Fondasi lokal pertama, belum live, repo belum di-upload.

- Bridge Node tanpa dependensi: long polling, pairing token (hash,
  sekali pakai, kedaluwarsa), whitelist admin/grup, hanya bot yang
  dituju yang bangun, inbox/outbox JSON persisten, dedupe, offset
  tersimpan, heartbeat, /status, /stop admin, rate limit, batas
  kedalaman delegasi anti-loop, log teredaksi token.
- File antarbot lewat lampiran grup dengan checksum SHA-256 di caption;
  file >19 MB dipecah otomatis jadi part dan digabung ulang penerima.
  Interface/config penyimpanan S3-compatible disiapkan (belum
  diimplementasikan; fallback pecah part dengan warning).
- Skill zip: karantina, klasifikasi auto/approval/manual, ACC tombol
  di chat bot pribadi terikat checksum, pasang ke custom-skills dengan
  backup versi lama, proteksi zip-slip dan path sensitif.
- Script: pair.js, enqueue.js, install-service.sh (systemd template,
  tidak auto-enable), watchdog.sh.
- Dokumen: README, DESIGN, PROTOCOL, ROLES, BOOTSTRAP; skill ruters.
- Mock test tanpa token asli: protokol, pairing, dedupe, klasifikasi
  skill, pecah/gabung file, zip list/read/install.
