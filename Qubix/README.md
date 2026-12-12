# Qubix

Messenger merah-putih ala Telegram. Isi zip ini:

- `server/` : server Qubix (Node.js + Socket.IO) + aplikasi web (`server/public/index.html`)
- `android/` : APK pembungkus (WebView) yang membuka server kamu
- `.github/workflows/build.yml` : build APK otomatis di GitHub Actions

## Langkah

1. Buat repo baru: https://github.com/new, lalu upload seluruh isi zip ini (folder `server`, `android`, `.github`).
2. Deploy server (pilih salah satu):
   - Render: https://render.com , New > Web Service, Root Directory `server`, Build `npm install`, Start `npm start`.
     Tambah Disk di path `/data` dan env `DATA_DIR=/data` supaya data tidak hilang (disk butuh paket berbayar).
   - Railway: https://railway.app , Deploy from GitHub, Root Directory `server`, tambah Volume di `/data`, env `DATA_DIR=/data`.
   - Koyeb: https://www.koyeb.com
   Tanpa volume, akun dan chat hilang tiap server restart.
3. Isi URL server di repo: `https://github.com/USERNAME/REPO/settings/variables/actions` > New repository variable
   `SERVER_URL` = `https://nama-server-kamu.onrender.com` (wajib https, tanpa garis miring di akhir).
4. Buka `https://github.com/USERNAME/REPO/actions` > Build Qubix APK > Run workflow, tunggu hijau,
   lalu unduh artifact `Qubix-APK` dan install.

Aplikasi web juga langsung bisa dibuka di browser lewat URL server.

## Bot API (mirip Telegram)
Pengaturan > Bot saya > buat bot > dapat token. Lalu:
`GET/POST https://SERVER/bot<TOKEN>/getMe | getUpdates | sendMessage | setWebhook | deleteWebhook`
`sendMessage` menerima `chat_id`, `text`, `reply_markup` (inline_keyboard).

## Catatan
- Panggilan suara/video memakai WebRTC + STUN Google. Di jaringan tertentu (CGNAT/operator) butuh server TURN.
- Maks upload 20 MB per file.
- Tema: ekspor/impor file `.qbx` di Pengaturan > Tema.
