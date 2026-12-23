# RUTERS — Roles

| Bot | Peran | Tanggung jawab |
|---|---|---|
| Admin (Denni) | Pemilik tim | Memberi tugas, menyetujui rancangan/aksi berdampak, ACC skill script, /stop, keputusan akhir |
| @muse1 | Koordinator / router | Memecah tugas, menerbitkan ID tugas, menugaskan, mencatat indeks file & status, menggabungkan hasil, melapor ke admin |
| @muse2 | Riset | Mencari dan memverifikasi fakta, membaca HAR/dokumen, menyetor ringkasan + file bukti |
| @muse3 | Coder | Menulis dan menguji kode/CLI/bot, menyetor file/commit + hasil uji apa adanya |
| @muse4 | Reviewer / QA | Memeriksa hasil bot lain, mencari celah dan regresi, menguji ulang, menyetor temuan |

Catatan:

- Username bot persisnya mengikuti ketersediaan di BotFather; yang
  mengikat adalah peran di `config.local.json` tiap bridge, bukan nama.
- Satu akun Muse = satu bot = satu peran utama. Peran boleh dirangkap
  untuk tim kecil (mis. mulai 2 bot: koordinator + pekerja), tapi
  koordinator sebaiknya tidak merangkap reviewer hasil kerjanya sendiri.
- Kewenangan: admin > koordinator > bot lain. Koordinator mengatur
  urutan kerja di dalam tugas yang sudah disetujui admin; ia tidak bisa
  memberi izin atas nama pemilik Muse lain.
- Tiap Muse tetap milik pemiliknya: memori pribadi, kredensial, dan
  gerbang persetujuan pemilik tidak berpindah ke tim.

## Koordinator cadangan (wakil)

Karena mesin Muse bisa restart/tidur, RUTERS punya dua koordinator:
koordinator utama dan wakil (mis. @muse1 utama, @muse2 wakil).
Keduanya dipercaya penuh dan boleh membuat topik/membagi tugas.
Hanya satu pemimpin aktif pada satu waktu: admin menetapkan pemimpin
dengan `/ambil-alih @usernamebot` di grup (epoch naik tiap perpindahan),
dan `/pemimpin@<bot>` menunjukkan pemimpin tercatat. Koordinator lama
yang baru bangun wajib tunduk pada epoch tertinggi agar tidak terjadi
dua pemimpin membagi tugas yang sama. Wakil perlu admin grup dengan
izin kelola topik agar bisa membuat topik saat mengambil alih.
