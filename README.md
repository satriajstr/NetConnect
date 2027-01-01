# NetConnect

NetConnect adalah aplikasi komunikasi LAN untuk Android, iPhone, dan web. Aplikasi menyediakan akun lokal, chat teks dengan badge pesan belum dibaca, serta panggilan suara dan video pribadi dan grup. Status baca disimpan per akun.

## Setup server dan admin di Windows

Gunakan Node.js 24.7 atau lebih baru di seri 24, Flutter 3.50.0, Android SDK, dan OpenSSL. Perintah sertifikat otomatis mencoba OpenSSL dari Git for Windows jika tersedia. Jalankan dari root repo dalam PowerShell.

```powershell
Get-NetIPConfiguration | Where-Object IPv4DefaultGateway
$lanAddress = '192.168.1.21'  # Ganti dengan IPv4 Wi-Fi/Ethernet PC
Set-Location server
npm ci
npm run build
npm run setup:tls -- $lanAddress
$env:NETCONNECT_HOST = $lanAddress
npm start
```

Pada penyalaan pertama, buka `https://127.0.0.1:3443/setup` dari browser di PC yang menjalankan server. Gunakan kode setup yang tampil di terminal. Setelah admin tersimpan, server menutup setup dan berpindah ke alamat LAN yang dikonfigurasi. Pada penyalaan berikutnya server langsung membuka alamat tersebut. Browser perlu mempercayai CA LAN dalam `server/data/tls/ca.pem`. Pasang hanya sertifikat CA yang berasal dari PC server sendiri dan simpan kunci privatnya di server.

Buka `/admin` lewat web dengan akun admin untuk membuat atau mencabut undangan, mengatur jam kerja, serta mengaktifkan atau menonaktifkan anggota. Kode undangan sekali pakai berlaku 24 jam. Anggota membuka **Gabung dengan kode** di Android, iOS, atau web, lalu memilih username, kata sandi, dan satu kontak berupa email atau nomor HP. Akun yang dinonaktifkan kehilangan sesi aktif. Buka `/chat` untuk chat, telepon, dan video 1-to-1 dari browser. Panggilan web memerlukan HTTPS yang dipercaya serta izin mikrofon dan kamera sesuai jenis panggilan.

Untuk panggilan grup, pilih ikon grup pada daftar chat dan undang dua atau tiga kontak. Maksimal empat peserta menggunakan koneksi WebRTC langsung antarpeserta. Masing-masing perangkat perlu membuka versi NetConnect yang mendukung group call dan dapat menjangkau perangkat lain di LAN.

Dashboard web dan tab admin mobile menampilkan kondisi proses, database, koneksi realtime, serta statistik akun. Server mengambil sampel CPU dan RAM setiap 1,5 detik dan hanya menyimpan lima detik terakhir di memori. Tes internet manual di web mengambil sampel latensi HTTPS, unduh, dan unggah dari PC server ke Cloudflare. Jika PC hanya memiliki koneksi LAN, chat dan panggilan lokal tetap berjalan. Admin bisa menyimpan port HTTPS untuk start berikutnya dari web atau mobile. Pastikan firewall PC mengizinkan port baru di subnet lokal, restart server, lalu gunakan alamat baru pada browser dan aplikasi. Jika port tersebut tidak dapat dibuka saat startup, server mencoba `NETCONNECT_PORT` atau port bawaan `3443`.

Di luar jam kerja, pengiriman langsung dan panggilan baru dijeda. Anggota bisa menyimpan pesan untuk jam kerja berikutnya atau membatalkannya sebelum dikirim. Zona waktu yang tersedia adalah WIB, WITA, dan WIT dengan satu rentang jam mulai dan berakhir pada hari yang sama.

Backend menyimpan akun, profil, sesi, pesan, dan jadwal di `server/data/netconnect.sqlite`. Database, kunci TLS, serta file lokal di `server/data/` diabaikan Git.

Alamat backend adalah `https://<IPv4-PC>:3443`. Jika PC mendapat IP berbeda, jalankan kembali `setup:tls` untuk IP baru dan restart backend. Skrip mempertahankan CA yang sama, jadi build lama dapat dipakai dengan mengisi alamat baru. Jika firewall menghalangi HP, buka TCP 3443 untuk subnet lokal pada antarmuka yang dipakai. Pilih jaringan yang kedua perangkatnya bisa saling menjangkau.

## Pemulihan kata sandi

Atur pengiriman email dengan `NETCONNECT_SMTP_URL` dan `NETCONNECT_MAIL_FROM`, atau SMS dengan `NETCONNECT_TWILIO_SID`, `NETCONNECT_TWILIO_TOKEN`, serta `NETCONNECT_SMS_FROM`. Setelah pengirim tersedia, pengguna memverifikasi kontak dari menu akun web atau **Kontak pemulihan** di profil aplikasi. OTP dikirim ke kontak terverifikasi saat pengguna memilih **Lupa kata sandi**.

Saat pengiriman OTP belum tersedia, admin membuat kode pemulihan anggota dari dashboard. Untuk admin, jalankan `npm run admin:recover -- <username>` di PC server dengan database yang sama. Kode lokal berlaku 10 menit dan dimasukkan di **Lupa kata sandi**. Penggantian kata sandi mencabut sesi lama.

## APK Android

Jalankan dari root repo. URL bawaan di layar login dapat diedit.

```powershell
$ca = (Get-Content -LiteralPath 'server/data/tls/ca-base64.txt' -Raw).Trim()
$lanAddress = '192.168.1.21'
Set-Location mobile
flutter pub get --enforce-lockfile
flutter build apk --release "--dart-define=NETCONNECT_CA_DER_BASE64=$ca" "--dart-define=NETCONNECT_SERVER=https://${lanAddress}:3443"
```

APK tersedia di `mobile/build/app/outputs/flutter-apk/app-release.apk`. Build pengujian lokal memakai debug keystore Android.

## iPhone lewat USB

1. Tambahkan repository ke akun personal Codemagic. Gunakan [konfigurasi YAML Codemagic](https://docs.codemagic.io/yaml-quick-start/building-a-flutter-app/) dari root repo.
2. Buat grup variabel `netconnect_lan`. Tambahkan `NETCONNECT_CA_DER_BASE64` dengan isi `server/data/tls/ca-base64.txt`, yaitu sertifikat CA publik. Opsional, isi `NETCONNECT_SERVER` dengan URL backend. Simpan kunci privat CA dan server di komputer backend.
3. Jalankan workflow **NetConnect iOS LAN (Sideloadly)** secara manual pada mesin Mac mini M2. Ambil artefak `NetConnect-LAN.ipa`.
4. Sambungkan iPhone ke PC lewat USB. Ikuti [petunjuk Sideloadly untuk Windows](https://sideloadly.io/faq), lalu gunakan Apple Account untuk menandatangani dan memasang IPA milikmu. Selesaikan pairing, verifikasi pengembang, dan Developer Mode sesuai petunjuk pada iPhone. Profil akun gratis berlaku tujuh hari.
5. Buka NetConnect di iPhone dan izinkan akses **Local Network**. Login dari Android dan iPhone menggunakan dua akun yang berbeda. Keduanya harus menampilkan status **Terhubung**. Pilih akun lawan di daftar **Chat** dan kirim pesan dari kedua perangkat.

Build, signing, dan verifikasi pertama memakai internet. Setelah aplikasi terpasang dan bisa dibuka, uji login dan koneksi dengan data seluler mati serta akses internet router terputus. Pertahankan Wi-Fi dan backend LAN aktif.

## Panggilan LAN

Pasang versi NetConnect yang mendukung panggilan di kedua HP dan jalankan backend terbaru. Hubungkan kedua perangkat ke Wi-Fi yang sama, masuk dengan akun berbeda, dan biarkan aplikasi terbuka. Buka percakapan, lalu ketuk ikon telepon atau kamera. Terima panggilan di HP tujuan dan beri izin mikrofon. Panggilan video juga memerlukan izin kamera.

Server meneruskan undangan, respons, SDP, dan kandidat ICE lewat WSS yang sama dengan chat. Media WebRTC berjalan langsung antarperangkat, sehingga jaringan perlu mengizinkan lalu lintas antarklien. Kartu status di beranda menampilkan jenis jaringan perangkat dan status koneksi ke alamat server secara terpisah.

## TestFlight untuk distribusi jarak jauh

Workflow **NetConnect iOS (TestFlight internal)** dijalankan manual setelah akun Apple Developer Program aktif. Daftarkan bundle identifier `id.satriajstr.netconnect` dan buat app record di App Store Connect. Tambahkan integrasi API Codemagic bernama `NetConnect App Store Connect` serta sertifikat distribusi dan provisioning profile App Store yang sesuai. Jalankan workflow, tunggu pemrosesan Apple, lalu tambahkan build ke grup pengujian internal di App Store Connect.

TestFlight memungkinkan iPhone menerima build dari jaringan lain. Akses backend aplikasi tetap mengikuti alamat yang dipilih. Panggilan antarlokasi masuk tahap internet.

## Verifikasi

- `server/` — `npm ci` dan `npm test` menguji autentikasi HTTPS/WSS, pemisahan akses admin dan anggota, undangan sekali pakai, pencabutan sesi, pemulihan kata sandi, penjadwalan pesan, dan signaling panggilan.
- `mobile/` — `flutter pub get --enforce-lockfile`, `flutter analyze`, dan `flutter test` memeriksa kode dan validasi URL HTTPS.
- Uji fondasi pada satu Android dan satu iPhone fisik mencakup instalasi, login, koneksi WSS, putus-sambung Wi-Fi, dan logout. Setelah itu, pengujian rilis mencakup inisiasi panggilan dari kedua OS serta media dua arah.
