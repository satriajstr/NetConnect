# NetConnect

NetConnect adalah aplikasi komunikasi LAN untuk Android dan iPhone. Versi saat ini menyediakan akun lokal, login, penyimpanan sesi, chat teks, serta panggilan suara dan video 1-to-1. Panggilan menampilkan status koneksi media dan durasi. Panel metrik kualitas panggilan dijadwalkan pada tahap berikutnya.

## Backend LAN di Windows

Gunakan Node.js 24.7 atau lebih baru di seri 24, Flutter 3.50.0, Android SDK, dan OpenSSL. Perintah sertifikat otomatis mencoba OpenSSL dari Git for Windows jika tersedia. Jalankan dari root repo dalam PowerShell.

```powershell
Get-NetIPConfiguration | Where-Object IPv4DefaultGateway
$lanAddress = '192.168.1.21'  # Ganti dengan IPv4 Wi-Fi/Ethernet PC
Set-Location server
npm ci
npm run build
npm run setup:tls -- $lanAddress
npm run user:add -- android-lan
npm run user:add -- iphone-lan
$env:NETCONNECT_HOST = $lanAddress
npm start
```

**Buat akun** di layar login menerima username, kata sandi, dan satu kontak berupa email atau nomor HP. Kontak dipakai untuk masuk di jaringan lokal dan pendaftaran langsung aktif tanpa OTP. Perintah `user:add` tetap dapat dipakai untuk membuat akun uji dengan kata sandi acak. Backend menyimpan akun, profil, sesi, dan pesan di `server/data/netconnect.sqlite`. Database, kunci TLS, dan file lokal di `server/data/` diabaikan Git.

Alamat backend adalah `https://<IPv4-PC>:3443`. Jika PC mendapat IP berbeda, jalankan kembali `setup:tls` untuk IP baru dan restart backend. Skrip mempertahankan CA yang sama, jadi build lama dapat dipakai dengan mengisi alamat baru. Jika firewall menghalangi HP, buka TCP 3443 untuk subnet lokal pada antarmuka yang dipakai. Pilih jaringan yang kedua perangkatnya bisa saling menjangkau.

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

- `server/` — `npm ci` dan `npm test` menguji autentikasi HTTPS/WSS, chat dua arah, pemulihan pesan, dan alur signaling panggilan, termasuk isolasi peserta dan putus koneksi.
- `mobile/` — `flutter pub get --enforce-lockfile`, `flutter analyze`, dan `flutter test` memeriksa kode dan validasi URL HTTPS.
- Uji fondasi pada satu Android dan satu iPhone fisik mencakup instalasi, login, koneksi WSS, putus-sambung Wi-Fi, dan logout. Setelah itu, pengujian rilis mencakup inisiasi panggilan dari kedua OS serta media dua arah.
