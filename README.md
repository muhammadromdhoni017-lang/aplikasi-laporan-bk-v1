# ROM IS COOKING BK — Live Sales Dashboard

Web app dashboard interaktif yang terhubung langsung (auto-sync) ke Google Spreadsheet **ROM IS COOKING BK**.

## Cara Menjalankan
1. Klik dua kali `start_dashboard.bat`, **atau** jalankan dari terminal:
   ```powershell
   python server.py
   ```
2. Buka browser ke `http://127.0.0.1:8765`.

## Cara Kerja Auto-Update
- Setiap kali Anda menambah/mengubah data mentah di tab `ARTIKEL`, `SMT`, atau `TARGET 2026` pada Google Sheet, web app menarik ulang CSV terbaru secara otomatis sesuai interval yang dipilih (`15 dtk`, `30 dtk`, `60 dtk`, `5 mnt`) atau saat tombol **Sync Sekarang** diklik.
- Seluruh KPI, proyeksi akhir bulan, grafik harian, grafik MTD, pola hari, bauran kategori produk, leaderboard SMT, heatmap harian, Top SKU, dan tabel data mentah dihitung ulang otomatis.
