# Ringkas — Kompres & Perjelas File

Web app untuk **mengubah format** (PDF ↔ Word, gambar → PDF/Word dengan OCR, Word/Excel → PDF, gabung banyak file jadi 1 PDF/Word), mengompres **PDF, JPG, PNG, WEBP, PPTX, DOCX, XLSX** ke ukuran target (KB/MB) dan memperjelas gambar beresolusi rendah (AI ESRGAN atau mode klasik).

- Semua proses berjalan **di browser** — file tidak pernah diunggah ke server, tidak ada penyimpanan.
- Kompresi mencari kualitas tertinggi yang masih muat di bawah target; resolusi diturunkan hanya bila perlu.
- PDF: gambar di dalam PDF dikompres, teks tetap tajam & bisa diseleksi (rasterisasi hanya jika target tidak tercapai).
- PPTX/DOCX/XLSX: gambar di dalam file dikompres, isi lain tidak diubah.

Library: pdf-lib, pdf.js, JSZip, pica, UPNG.js, pako, TensorFlow.js, UpscalerJS (ESRGAN slim), Tesseract.js (OCR ind+eng), docx-preview, html2canvas, SheetJS — semuanya disertakan di folder `lib/`.
