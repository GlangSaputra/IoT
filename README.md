<<<<<<< HEAD
# Smart Box Hortikultura — IoT Microclimate & Gas Monitoring Web

Aplikasi web monitoring *real-time* untuk proyek **Smart Box Hortikultura** (*IoT-Based Microclimate & Spoilage Gas Monitoring and Remaining Shelf-Life Prediction*). Dirancang khusus agar **fleksibel terhadap perubahan hardware/sensor** yang masih dalam tahap pengembangan.

## Fitur Utama
1. **Monitoring Real-Time & Digital Twin Box**:
   - Memantau Suhu (`temperature_c`), Kelembapan (`humidity_pct`), Gas Pembusukan/VOC (`mq135_ppm`), dan ADC Mentah (`mq135_raw`).
   - Kalkulasi otomatis psikrometrik **Titik Embun (Dew Point)** dan **Vapor Pressure Deficit (VPD)**.
   - Visualisasi *Digital Twin* ruang penyimpanan yang bereaksi terhadap status `NORMAL`, `WARNING`, dan `CRITICAL`.
2. **Prediksi Sisa Umur Simpan (Remaining Shelf-Life / RSL)**:
   - Menggunakan model laju respirasi termal **$Q_{10}$** + penalti defisit kelembapan + akselerasi gas pembusukan VOC untuk memprediksi sisa hari penyimpanan & rekomendasi agronomi.
3. **Sensor Studio (Khusus Tahap Pengembangan Sensor)**:
   - **Auto-Discovery Field JSON Baru**: Jika kode Arduino `.ino` diubah dan mengirim field JSON baru (misal `co2_ppm`, `ethylene_ppm`, `weight_g`, `light_lux`), web otomatis mengenali dan membuatkan kartu serta grafik sensornya tanpa perlu mengubah kode web!
   - **Template Cepat & Kustomisasi Penuh**: Tambah, edit, sembunyikan, atau atur ambang batas sensor kapan saja melalui menu *Sensor Studio*.
   - **Kalkulator Kalibrasi MQ-135 & Pembagi Tegangan GPIO34**: Menghitung nilai `MQ135_R0_KOHM` udara bersih dan keamanan tegangan pin ADC ESP32 ($\le 3.3\text{V}$).
4. **3 Metode Koneksi Fleksibel**:
   - **Wi-Fi HTTP POST (`POST /api/telemetry`)**: Langsung dari ESP32 menggunakan `SERVER_URL` lokal yang otomatis dideteksi server.
   - **Kabel USB Langsung (Web Serial API @ 115200 baud)**: Membaca output `Payload : {...}` langsung dari USB ESP32 di Chrome/Edge meskipun tanpa Wi-Fi.
   - **Simulator Mikroklimat Live**: Menguji berbagai skenario (Normal, Panas Tropis, Lonjakan Gas Pembusukan, Kegagalan Pendingin, atau Slider Manual) kapan saja tanpa alat fisik.
5. **Generator Kode `.ino` Otomatis & Ekspor Penelitian**:
   - Menghasilkan kode `HorticultureSmartBox.ino` yang sudah terisi IP server lokal, kalibrasi `R0`, threshold komoditas, hingga variabel sensor tambahan.
   - Ekspor riwayat ke **CSV (Excel)**, **JSON**, dan **Cetak Laporan**.

## Cara Deploy Gratis ke Vercel
Proyek ini sudah dilengkapi folder `api/` (*Vercel Serverless Functions*), `lib/store.js`, dan `vercel.json`.

### Opsi A — Lewat Terminal (`npx vercel` tanpa instalasi ribet)
```powershell
cd C:\Users\ASUS\.gemini\antigravity\scratch\smart-box-hortikultura
npx vercel
```
Ikuti *login* di browser, tekan **Enter** untuk semua pengaturan default, lalu jalankan `npx vercel --prod` untuk mendapatkan domain permanen `https://smart-box-hortikultura.vercel.app`.

### Opsi B — Lewat GitHub + Dashboard Vercel
1. Upload folder ini ke repositori GitHub Anda.
2. Buka https://vercel.com/new, pilih repositori tersebut, lalu klik **Deploy** (tanpa perlu mengubah *Build Command*).
3. Setelah tayang, buka web Vercel Anda → tab **Simulator & ESP32** → salin URL `https://nama-project.vercel.app/api/telemetry` ke variabel `SERVER_URL` di Arduino IDE.

### Opsional: Penyimpanan Cloud Permanen 100% Gratis
Secara bawaan di Vercel, data tersimpan di *warm memory + `/tmp`*. Jika ingin data penelitian tersimpan permanen selamanya, buat **Firebase Realtime Database** gratis, lalu tambahkan *Environment Variable* di Vercel:
- `FIREBASE_DB_URL` = `https://nama-db-default-rtdb.asia-southeast1.firebasedatabase.app`

## Cara Menjalankan Lokal
```powershell
cd C:\Users\ASUS\.gemini\antigravity\scratch\smart-box-hortikultura
node server.js
```
Buka browser di **http://localhost:3000**.

Untuk menghubungkan ESP32 melalui Wi-Fi:
1. Pastikan laptop dan ESP32 terhubung ke jaringan Wi-Fi 2.4 GHz yang sama.
2. Buka tab **Simulator & ESP32** di web, salin URL pada kotak **Endpoint Server Lokal** (misalnya `http://192.168.x.x:3000/api/telemetry`) atau klik **Unduh .ino Terbaru**, lalu unggah ke ESP32 melalui Arduino IDE.
=======
# IoT
>>>>>>> e0792d23d4d2f411696db2c9c19d59e525ee12e8
