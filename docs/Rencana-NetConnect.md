# Rencana NetConnect

Dokumen ini mencatat rencana pengembangan NetConnect untuk portofolio. Android dan iOS tetap menjadi aplikasi utama. Website LAN akan memberi akses lewat browser dan menjadi tempat pengelolaan server.

## Tujuan

- Chat, panggilan suara, dan video tetap berjalan saat perangkat kehilangan akses internet tetapi masih terhubung ke jaringan lokal.
- Admin mengelola anggota dan jam kerja untuk membantu tim membatasi komunikasi di luar jam kerja.
- Satu PC menjalankan server NetConnect. Untuk tahap awal, satu instalasi server melayani satu ruang kerja.

NetConnect 0.4.0 sudah diuji di Tab-S9 dan iPhone. Saat akses internet kedua perangkat diblokir di router, chat, suara, dan video tetap berfungsi lewat Wi-Fi lokal. Panggilan yang diuji melibatkan dua peserta.

## Website LAN dan aplikasi mobile

- Satu proses Node.js dan Express di PC menyajikan website LAN, API, dan koneksi Socket.IO. Web, Android, dan iOS memakai akun serta database yang sama. File website disajikan dari PC agar bisa dimuat tanpa internet.
- Selama server belum memiliki admin, proses NetConnect hanya mendengarkan di `localhost`. Setelah admin pertama tersimpan dan setup ditutup, layanan beralih ke mode LAN pada alamat jaringan PC, misalnya `https://192.168.1.21:3443`. Perangkat lain kemudian bisa membuka halaman login dan memakai layanan NetConnect.
- `/setup` digunakan untuk membuat admin pertama. `/admin` menjadi dashboard untuk mengelola undangan, anggota, dan jam kerja. Dashboard dibuat responsif agar bisa dibuka dari browser PC atau HP.
- Area pengguna di website memakai halaman login yang sama dengan dashboard. Web pengguna mulai dari daftar chat dan pesan dua arah.
- Aplikasi Android dan iOS menyediakan **Masuk**, **Gabung dengan kode undangan**, chat, serta panggilan. Akun admin juga bisa memakai fitur komunikasi tersebut.
- Server memeriksa hak akses pada setiap tindakan pengelolaan. Akun dan keanggotaan mengikuti server NetConnect yang dipilih.

## Admin pertama dan undangan anggota

1. Saat server belum memiliki admin, pemilik membuka `https://127.0.0.1:3443/setup` di PC server dan memasukkan kode setup sekali pakai yang ditampilkan di PC tersebut.
2. Akun pertama yang berhasil menyelesaikan setup mendapat peran admin. Server menyimpan akun itu, menutup `/setup`, lalu beralih ke mode LAN agar perangkat lain dapat masuk atau bergabung dengan undangan.
3. Dari dashboard, admin membuat satu kode undangan untuk tiap karyawan, lalu menyalin dan menyampaikannya langsung. Dashboard menampilkan status aktif, terpakai, kedaluwarsa, atau dicabut.
4. Karyawan memilih server, membuka **Gabung dengan kode undangan**, dan mengisi formulir sendiri. Rancangan awal memakai kode undangan, username, email kerja, dan kata sandi sebagai kolom wajib, dengan nomor HP opsional. Untuk tim yang tidak memakai email kerja, opsi satu kontak berupa email atau nomor HP masih bisa dipertimbangkan.
5. Server membuat akun dengan peran anggota dan menandai kode terpakai dalam satu transaksi. Kode punya batas waktu dan admin bisa mencabutnya selama belum ditebus. Undangan memberi izin bergabung di LAN tanpa pengiriman OTP email atau SMS.

Pendaftaran terbuka diganti dengan alur undangan. Prosedur untuk akun uji yang sudah ada dan pemulihan admin perlu ditentukan sebelum perubahan diterapkan pada database yang dipakai sekarang.

## Kebijakan jam kerja

Admin menetapkan jadwal dan zona waktu di dashboard. Server menerapkannya pada web, Android, dan iOS. Rekomendasi awal adalah menjeda panggilan baru setelah jam kerja, membiarkan riwayat tetap terbaca, dan mengizinkan panggilan yang sudah berlangsung untuk selesai.

Di luar jam kerja, server menolak kirim langsung dan aplikasi menawarkan **Kirim saat jam kerja berikutnya**. Pesan terjadwal terlihat sebagai menunggu dan bisa dibatalkan sebelum terkirim. Server menyimpan antrean di database dan mengirimnya pada jam kerja aktif, termasuk setelah server dinyalakan ulang. Untuk tahap awal, waktu pengiriman mengikuti jadwal kantor berikutnya.

## Identitas dan pemulihan akun

- Email dan nomor HP dinormalisasi sebelum disimpan. Setiap kontak yang diisi unik di satu server. Akun lama tetap memakai login yang sudah ada dan bisa menautkan kontak untuk pemulihan.
- Pengguna memilih **Lupa kata sandi** dan menerima OTP melalui email atau SMS ke kontak terdaftar yang sudah diverifikasi. Kode berlaku sekali pakai, kedaluwarsa, dan dibatasi jumlah percobaannya. Pengguna membuat kata sandi baru setelah kode berhasil diperiksa.
- Pengiriman OTP bergantung pada layanan email atau SMS yang dikonfigurasi dan dapat dijangkau server. Email dapat diterapkan dulu, lalu SMS ditambahkan saat layanannya tersedia. Untuk LAN yang sepenuhnya offline, cadangan yang diusulkan adalah kode pemulihan sekali pakai dari admin untuk anggota, serta pemulihan lokal di PC server untuk admin.

## Urutan pengerjaan

1. Setup admin pertama, dashboard undangan dan anggota, serta aturan jam kerja dasar. Hubungkan Android dan iOS ke alur undangan yang sama.
2. Login dan chat di web melalui backend yang sama. Tambahkan antrean pesan di luar jam kerja dan uji ulang Android, iOS, dan browser tanpa akses internet.
3. Pemulihan kata sandi lewat OTP email atau SMS sesuai layanan yang tersedia. Uji juga cadangan pemulihan lokal.
4. Panggilan suara dan video di web. Siapkan HTTPS LAN yang dipercaya browser untuk akses kamera dan mikrofon.
5. Group call untuk rapat kecil, mulai dengan pengujian tiga peserta di jaringan lokal.
6. Rekam demo lintas platform dan dokumentasikan skenario yang sudah diuji untuk portofolio.

## Keputusan sebelum implementasi

- **Nasib akun lama dan pemulihan admin.** Tentukan alur menautkan kontak, membuat admin pertama di server lama, menonaktifkan anggota, dan mencabut sesi setelah aksesnya berakhir.
- **Kasus jadwal kerja.** Tetapkan zona waktu kantor serta perilaku antrean ketika jadwal berubah, ada hari libur atau lembur, atau server menyala kembali setelah awal jam kerja.
- **Akses website dari perangkat lain.** Tentukan cara menjaga alamat server tetap stabil dan memasang kepercayaan sertifikat LAN di browser. Uji juga alur saat PC diganti atau data dipulihkan dari cadangan.
