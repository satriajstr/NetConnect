# NetConnect

NetConnect adalah aplikasi komunikasi untuk jaringan lokal yang berjalan di Android, iPhone, dan browser. Satu PC menjadi server untuk akun, chat, dan panggilan. Selama perangkat masih bisa saling menjangkau di LAN, chat serta panggilan tetap bisa digunakan saat koneksi internet terputus.

[Fitur](#fitur) · [Mulai di Windows](#mulai-di-windows) · [Build mobile](#build-mobile) · [Pengujian](#pengujian)

![Dashboard admin NetConnect dengan grafik CPU dan RAM, diagnostik server, dan tes internet](docs/screenshots/admin-dashboard.png)

<details>
<summary>Lihat tampilan mobile</summary>

<p>
  <img src="docs/screenshots/mobile-chats.png" alt="Daftar chat NetConnect dengan badge pesan belum dibaca dan navigasi mengambang" width="260">
  <img src="docs/screenshots/mobile-performance-dark.png" alt="Tab Performance di aplikasi NetConnect dengan tema gelap" width="260">
</p>

Tampilan Flutter menggunakan data demo.

</details>

## Fitur

- **Komunikasi** — Chat pribadi, status baca per akun, serta panggilan suara dan video. Panggilan grup mendukung hingga empat peserta.
- **Akses tim** — Admin pertama dibuat dari PC server. Anggota bergabung dengan kode undangan sekali pakai dan memilih kredensial sendiri.
- **Jam kerja** — Ketika aturan jam kerja aktif, panggilan baru dijeda di luar jadwal. Pesan bisa dijadwalkan untuk jam kerja berikutnya dan dibatalkan sebelum dikirim.
- **Dashboard admin** — Kelola anggota, undangan, jam kerja, dan port HTTPS. Pantau statistik akun, diagnostik server, dan grafik CPU/RAM. Konfigurasi port berlaku setelah server direstart.
- **Aplikasi mobile** — Navigasi mengambang, foto profil, pilihan tema Light/Dark/System, serta tab Performance dan Statistics untuk admin.

## Cara kerja

```mermaid
flowchart LR
    Android[Android] <-->|HTTPS dan WSS| Server[PC server · Node.js dan Express]
    iPhone[iPhone] <-->|HTTPS dan WSS| Server
    Browser[Browser] <-->|HTTPS dan WSS| Server
    Server --- SQLite[(SQLite)]
    Android <-->|Media WebRTC langsung| iPhone
    Browser <-->|Media WebRTC langsung| Android
    Browser <-->|Media WebRTC langsung| iPhone
```

Server menyajikan klien web dan API serta meneruskan sinyal chat dan panggilan melalui Socket.IO. Audio dan video WebRTC mengalir langsung antarpeserta. Jaringan perlu mengizinkan komunikasi antarklien. Isolasi perangkat pada Wi-Fi tamu dapat memblokir media. Untuk panggilan dari browser, gunakan sertifikat HTTPS yang dipercaya serta beri izin mikrofon dan kamera. [MDN](https://developer.mozilla.org/en-US/docs/Web/API/MediaDevices/getUserMedia)

| Direktori | Isi |
| --- | --- |
| [`mobile/`](mobile/) | Klien Flutter untuk Android dan iOS |
| [`server/src/`](server/src/) | API TypeScript, autentikasi, SQLite, dan signaling |
| [`server/web/`](server/web/) | Chat web dan dashboard admin |
| [`codemagic.yaml`](codemagic.yaml) | Workflow iOS untuk USB dan TestFlight internal |

## Mulai di Windows

Siapkan **Node.js 24.7+ dalam seri 24** dan **OpenSSL**. Git for Windows dapat menyediakan OpenSSL. Untuk membangun aplikasi Android, siapkan juga Flutter 3.50.0 dan Android SDK.

```powershell
git clone https://github.com/satriajstr/NetConnect.git
Set-Location NetConnect/server
Get-NetIPConfiguration | Where-Object IPv4DefaultGateway

$lanAddress = '192.168.1.10' # Ganti dengan IPv4 LAN PC server
npm ci
npm run build
npm run setup:tls -- $lanAddress
$env:NETCONNECT_HOST = $lanAddress
npm start
```

1. Di PC server, percayai sertifikat CA publik yang dihasilkan di `server/data/tls/ca.pem`. Distribusikan CA itu hanya ke perangkat yang perlu mengakses server. Simpan `ca-key.pem` dan `server-key.pem` di PC server.
2. Buka `https://127.0.0.1:3443/setup` dari PC. Masukkan kode setup yang muncul di terminal dan buat akun admin pertama. Setelah berhasil, server mulai menerima koneksi di alamat LAN yang dipilih.
3. Masuk melalui `https://<IPv4-PC>:3443/admin` untuk membuat undangan. Dari perangkat lain di LAN, buka alamat server yang sama dan pilih **Join with a code**. Isi username, email atau nomor HP, serta kata sandi.
4. Buka **Chat** dan coba kirim pesan. Untuk panggilan grup, pilih ikon grup dan undang dua atau tiga kontak yang sedang membuka NetConnect.

Jika perangkat lain gagal terhubung, cek alamat IP dan aturan firewall TCP `3443` untuk subnet lokal. Jika IP PC berubah, buat ulang sertifikat server dengan `npm run setup:tls -- <IPv4-baru>` dan perbarui alamat pada klien. Skrip memakai kembali CA yang sudah ada. Database dan kunci TLS tersimpan di `server/data/` dan diabaikan Git.

### Operasi server

- **Metrik** — Grafik web dan mobile menampilkan jendela lima detik dari sampel CPU/RAM setiap 1,5 detik. Tes kecepatan pada dashboard web mengambil sampel koneksi internet PC server secara manual.
- **Pemulihan offline** — Admin dapat membuat kode pemulihan anggota dari dashboard. Untuk akun admin, jalankan `npm run admin:recover -- <username>` dari `server/` memakai database yang sama. Kode berlaku sepuluh menit. Penggantian kata sandi mencabut sesi lama.
- **Pemulihan lewat OTP** — Untuk kontak yang telah diverifikasi, konfigurasikan SMTP melalui `NETCONNECT_SMTP_URL` dan `NETCONNECT_MAIL_FROM`, atau SMS melalui `NETCONNECT_TWILIO_SID`, `NETCONNECT_TWILIO_TOKEN`, dan `NETCONNECT_SMS_FROM`.

## Build mobile

### Android

Jalankan dari root repo setelah sertifikat server dibuat. Alamat bawaan masih bisa diedit di layar masuk.

```powershell
$ca = (Get-Content -LiteralPath 'server/data/tls/ca-base64.txt' -Raw).Trim()
$lanAddress = '192.168.1.10' # Ganti dengan IPv4 LAN PC server
Set-Location mobile
flutter pub get --enforce-lockfile
flutter build apk --release --split-per-abi --target-platform=android-arm64 `
  "--dart-define=NETCONNECT_CA_DER_BASE64=$ca" `
  "--dart-define=NETCONNECT_SERVER=https://${lanAddress}:3443"
```

APK ARM64 tersedia di `mobile/build/app/outputs/flutter-apk/app-arm64-v8a-release.apk` dan ditandatangani dengan keystore debug untuk pengujian lokal. Untuk perangkat dengan arsitektur lain, jalankan `flutter build apk --release` dengan opsi `--dart-define` yang sama.

### iPhone lewat USB

1. Hubungkan repo ke Codemagic dan gunakan [`codemagic.yaml`](codemagic.yaml). [Dokumentasi Codemagic untuk Flutter](https://docs.codemagic.io/yaml-quick-start/building-a-flutter-app/)
2. Buat grup `netconnect_lan` dengan `NETCONNECT_CA_DER_BASE64` dari isi `server/data/tls/ca-base64.txt`. Isi `NETCONNECT_SERVER` jika alamat LAN ingin disertakan sebagai bawaan.
3. Jalankan **NetConnect iOS LAN (Sideloadly)**, lalu unduh artefak `NetConnect-LAN.ipa`.
4. Sambungkan dan buka kunci iPhone, lalu pasang IPA melalui Sideloadly dengan Apple Account. Profil penandatanganan akun gratis berlaku tujuh hari. [Sideloadly](https://sideloadly.io/#faq)
5. Buka NetConnect, izinkan **Local Network**, lalu masuk menggunakan alamat HTTPS PC server.

Workflow **NetConnect iOS (TestFlight internal)** juga tersedia untuk proyek dengan Apple Developer Program dan integrasi App Store Connect di Codemagic. TestFlight mendistribusikan aplikasi, sementara login tetap memerlukan koneksi ke server NetConnect. [Apple TestFlight](https://developer.apple.com/testflight/)

## Pengujian

| Komponen | Perintah dari direktori terkait |
| --- | --- |
| Server (`server/`) | `npm ci`, lalu `npm test` |
| Mobile (`mobile/`) | `flutter pub get --enforce-lockfile`, `flutter analyze`, lalu `flutter test` |

- **Android ↔ iPhone** — Chat dan panggilan suara/video dua arah diuji pada Tab S9 dan iPhone saat akses internet kedua perangkat diblokir dan Wi-Fi LAN tetap aktif.
- **Web ↔ mobile** — Chat web tersedia pada LAN. Panggilan suara dan video dari web ke mobile sudah dicoba pada perangkat fisik.
- **Panggilan grup** — Audio dan video diuji dengan tiga sesi Chrome. Pengujian grup pada Android dan iPhone fisik masih terbuka.

[Catatan rancangan awal](docs/Rencana-NetConnect.md)
