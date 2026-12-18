/* Ringkas — kompres & perjelas file, 100% di browser */
'use strict';

const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];
const picaInst = window.pica ? window.pica({ features: ['js', 'wasm', 'ww'] }) : null;
const tick = () => new Promise(r => setTimeout(r, 0));

/* ---------- util ---------- */
const MB = 1000 * 1000, KB = 1000;
function fmt(bytes) {
  if (bytes >= MB) return (bytes / MB).toFixed(bytes >= 10 * MB ? 1 : 2) + ' MB';
  return Math.max(1, Math.round(bytes / KB)) + ' KB';
}
function extOf(name) { const m = /\.([^.]+)$/.exec(name); return m ? m[1].toLowerCase() : ''; }
function baseOf(name) { return name.replace(/\.[^.]+$/, ''); }
function makeCanvas(w, h) {
  const c = document.createElement('canvas'); c.width = Math.max(1, Math.round(w)); c.height = Math.max(1, Math.round(h)); return c;
}
function canvasToBlob(canvas, type, q) {
  return new Promise((res, rej) => canvas.toBlob(b => b ? res(b) : rej(new Error('Gagal encode gambar')), type, q));
}
async function blobBytes(b) { return new Uint8Array(await b.arrayBuffer()); }
function download(blob, name) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob); a.download = name;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 60000);
}
async function resizeCanvas(src, w, h) {
  w = Math.max(1, Math.round(w)); h = Math.max(1, Math.round(h));
  const out = makeCanvas(w, h);
  if (w === src.width && h === src.height) { out.getContext('2d').drawImage(src, 0, 0); return out; }
  if (picaInst) {
    try { await picaInst.resize(src, out, { filter: 'mks2013' }); return out; } catch (e) { console.warn('pica gagal, pakai canvas', e); }
  }
  const ctx = out.getContext('2d'); ctx.imageSmoothingEnabled = true; ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(src, 0, 0, w, h); return out;
}
function bitmapToCanvas(bmp, bg) {
  const c = makeCanvas(bmp.width, bmp.height); const ctx = c.getContext('2d');
  if (bg) { ctx.fillStyle = bg; ctx.fillRect(0, 0, c.width, c.height); }
  ctx.drawImage(bmp, 0, 0); return c;
}
function hasAlpha(canvas) {
  const w = canvas.width, h = canvas.height;
  const step = Math.max(1, Math.floor(Math.sqrt(w * h / 250000)));
  const d = canvas.getContext('2d').getImageData(0, 0, w, h).data;
  for (let y = 0; y < h; y += step) for (let x = 0; x < w; x += step) if (d[(y * w + x) * 4 + 3] < 250) return true;
  return false;
}
function flatten(canvas, bg = '#ffffff') {
  const c = makeCanvas(canvas.width, canvas.height); const ctx = c.getContext('2d');
  ctx.fillStyle = bg; ctx.fillRect(0, 0, c.width, c.height); ctx.drawImage(canvas, 0, 0); return c;
}
function encodePNG(canvas, colors) {
  const { width: w, height: h } = canvas;
  const d = canvas.getContext('2d').getImageData(0, 0, w, h).data;
  return new Uint8Array(UPNG.encode([d.buffer], w, h, colors)); // colors 0 = lossless
}
/** encode canvas -> bytes. type: image/jpeg|image/webp|image/png. q in 0..1 */
async function encodeCanvas(canvas, type, q) {
  if (type === 'image/png') {
    const colors = q >= 0.97 ? 0 : Math.max(16, Math.round(256 * Math.pow(q, 2)));
    return encodePNG(canvas, colors);
  }
  return blobBytes(await canvasToBlob(type === 'image/jpeg' ? flatten(canvas) : canvas, type, q));
}

/* ---------- kompres gambar ---------- */
const IMG_EXT = ['jpg', 'jpeg', 'png', 'webp', 'bmp', 'gif', 'avif', 'jfif'];
const MIME_EXT = { 'image/jpeg': 'jpg', 'image/webp': 'webp', 'image/png': 'png' };

async function compressImage(file, target, opts, progress) {
  const bmp = await createImageBitmap(file);
  const src = bitmapToCanvas(bmp); bmp.close && bmp.close();
  const ext = extOf(file.name);
  const alpha = ['png', 'webp', 'gif', 'avif'].includes(ext) ? hasAlpha(src) : false;
  let type = opts.imgFormat;
  if (type === 'auto') type = alpha ? 'image/png' : 'image/jpeg';
  if (type === 'same') type = ext === 'png' ? 'image/png' : ext === 'webp' ? 'image/webp' : 'image/jpeg';
  const notes = [];
  if (alpha && type === 'image/jpeg') notes.push('Latar transparan diganti putih (JPG tidak mendukung transparansi).');
  if (ext === 'gif') notes.push('GIF animasi hanya diambil frame pertama.');

  const enc = (c, q) => encodeCanvas(c, type, q);
  const limit = target * 0.985;
  const W = src.width, H = src.height;

  // kalau sudah di bawah target dan format sama, coba versi kualitas tinggi; kalau tidak lebih kecil pakai asli
  if (file.size <= limit && MIME_EXT[type] === (ext === 'jpeg' || ext === 'jfif' ? 'jpg' : ext)) {
    const hi = await enc(src, type === 'image/png' ? 1 : 0.92);
    if (hi.length < file.size) return { bytes: hi, type, w: W, h: H, q: 0.92, notes: ['File sudah di bawah target; dioptimalkan tanpa menurunkan kualitas terlihat.'] };
    return { bytes: new Uint8Array(await file.arrayBuffer()), type: file.type || type, w: W, h: H, unchanged: true, notes: ['File sudah di bawah target, tidak diubah.'] };
  }

  const qMin = type === 'image/png' ? 0.25 : 0.6;   // kualitas minimum sebelum mulai mengecilkan resolusi
  const qMax = type === 'image/png' ? 1 : 0.95;
  let scale = 1, cur = src, best = null, smallest = null;

  for (let iter = 0; iter < 14; iter++) {
    progress(0.1 + 0.8 * iter / 14);
    const atMin = await enc(cur, qMin);
    if (!smallest || atMin.length < smallest.bytes.length) smallest = { bytes: atMin, w: cur.width, h: cur.height, q: qMin };
    if (atMin.length <= limit) {
      // binary search kualitas tertinggi yang muat
      let lo = qMin, hi = qMax, good = { bytes: atMin, q: qMin };
      const top = await enc(cur, qMax);
      if (top.length <= limit) good = { bytes: top, q: qMax };
      else {
        for (let k = 0; k < 6; k++) {
          const mid = (lo + hi) / 2; const b = await enc(cur, mid);
          if (b.length <= limit) { lo = mid; good = { bytes: b, q: mid }; } else hi = mid;
          await tick();
        }
      }
      best = { ...good, w: cur.width, h: cur.height };
      break;
    }
    // perkecil resolusi berdasarkan rasio ukuran
    const ratio = Math.sqrt(limit / atMin.length) * 0.97;
    const next = Math.max(scale * Math.min(ratio, 0.92), 0.02);
    if (Math.round(W * next) < 16 || Math.round(H * next) < 16) break;
    scale = next;
    cur = await resizeCanvas(src, W * scale, H * scale);
  }
  if (!best) {
    // coba kualitas lebih rendah lagi sebagai upaya terakhir
    const low = await enc(cur, type === 'image/png' ? 0.12 : 0.3);
    if (low.length <= limit) best = { bytes: low, w: cur.width, h: cur.height, q: 0.3 };
  }
  if (!best) return { ...smallest, type, failed: true, notes: [...notes, 'Target terlalu kecil untuk gambar ini; ini ukuran terkecil yang wajar.'] };
  if (best.w !== W) notes.push(`Resolusi diturunkan ${W}×${H} → ${best.w}×${best.h} agar muat.`);
  return { ...best, type, notes };
}

/* ---------- kompres PDF ---------- */
let pdfjsLib = null;
async function getPdfjs() {
  if (!pdfjsLib) {
    pdfjsLib = await import('./lib/pdf.min.js');
    pdfjsLib.GlobalWorkerOptions.workerSrc = new URL('lib/pdf.worker.min.js', location.href).href;
  }
  return pdfjsLib;
}

function pngUnpredict(data, w, h, colors, bpc) {
  const bpp = Math.max(1, (colors * bpc) >> 3), row = (w * colors * bpc + 7) >> 3;
  const out = new Uint8Array(row * h); let prev = new Uint8Array(row);
  for (let y = 0; y < h; y++) {
    const f = data[y * (row + 1)], off = y * (row + 1) + 1, cur = out.subarray(y * row, (y + 1) * row);
    for (let i = 0; i < row; i++) {
      const raw = data[off + i], a = i >= bpp ? cur[i - bpp] : 0, b = prev[i], c = i >= bpp ? prev[i - bpp] : 0;
      let v;
      switch (f) {
        case 0: v = raw; break;
        case 1: v = raw + a; break;
        case 2: v = raw + b; break;
        case 3: v = raw + ((a + b) >> 1); break;
        case 4: { const p = a + b - c, pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c); v = raw + (pa <= pb && pa <= pc ? a : pb <= pc ? b : c); break; }
        default: v = raw;
      }
      cur[i] = v & 255;
    }
    prev = cur;
  }
  return out;
}

function pdfImageInfo(PL, dict) {
  const N = n => PL.PDFName.of(n);
  const get = k => dict.lookup(N(k));
  if (get('Subtype') !== N('Image')) return null;
  if (get('ImageMask') && String(get('ImageMask')) === 'true') return null;
  if (get('Decode')) return null;
  const w = get('Width')?.asNumber?.(), h = get('Height')?.asNumber?.();
  const bpc = get('BitsPerComponent')?.asNumber?.() ?? 8;
  if (!w || !h) return null;
  let filter = get('Filter'), pre = [];
  if (filter instanceof PL.PDFArray) {
    const arr = []; for (let i = 0; i < filter.size(); i++) arr.push(filter.lookup(i).toString());
    pre = arr.slice(0, -1); filter = arr[arr.length - 1];
    if (pre.some(f => !['/ASCII85Decode', '/ASCIIHexDecode', '/FlateDecode', '/A85', '/AHx', '/Fl'].includes(f))) return null;
  }
  const fname = filter ? filter.toString() : '';
  let cs = get('ColorSpace'), ncomp = 0;
  if (cs instanceof PL.PDFName) {
    const s = cs.toString(); ncomp = s === '/DeviceRGB' ? 3 : s === '/DeviceGray' ? 1 : 0;
  } else if (cs instanceof PL.PDFArray && cs.lookup(0)?.toString() === '/ICCBased') {
    const icc = cs.lookup(1); const n = icc?.dict?.lookup(N('N'))?.asNumber?.(); ncomp = n === 3 || n === 1 ? n : 0;
  }
  if (!ncomp) return null;
  let kind = null;
  if (fname === '/DCTDecode') kind = 'dct';
  else if (fname === '/FlateDecode' && bpc === 8) kind = 'flate';
  if (!kind) return null;
  let pred = 1, colors = 1, cols = 1;
  const dp = get('DecodeParms');
  const dpd = dp instanceof PL.PDFArray ? dp.lookup(dp.size() - 1) : dp;
  if (pre.length && dp instanceof PL.PDFArray && pre.some((_, i) => dp.lookup(i) instanceof PL.PDFDict)) return null;
  if (pre.length && !(dp instanceof PL.PDFArray) && dp) return null;
  if (dpd instanceof PL.PDFDict) {
    pred = dpd.lookup(N('Predictor'))?.asNumber?.() ?? 1;
    colors = dpd.lookup(N('Colors'))?.asNumber?.() ?? 1;
    cols = dpd.lookup(N('Columns'))?.asNumber?.() ?? 1;
  }
  if (kind === 'flate' && pred > 1 && pred < 10) return null;
  return { w, h, bpc, ncomp, kind, pred, colors, cols, pre, smask: dict.get(N('SMask')) };
}

function a85decode(u8) {
  let s = ''; for (let i = 0; i < u8.length; i++) s += String.fromCharCode(u8[i]);
  s = s.replace(/\s+/g, ''); if (s.startsWith('<~')) s = s.slice(2); const e = s.indexOf('~>'); if (e >= 0) s = s.slice(0, e);
  const out = []; let grp = [];
  for (let i = 0; i < s.length; i++) {
    const ch = s.charCodeAt(i);
    if (ch === 122 && grp.length === 0) { out.push(0, 0, 0, 0); continue; } // 'z'
    grp.push(ch - 33);
    if (grp.length === 5) { let v = 0; for (const g of grp) v = v * 85 + g; out.push(v >>> 24 & 255, v >>> 16 & 255, v >>> 8 & 255, v & 255); grp = []; }
  }
  if (grp.length) { const n = grp.length; while (grp.length < 5) grp.push(84); let v = 0; for (const g of grp) v = v * 85 + g; const b = [v >>> 24 & 255, v >>> 16 & 255, v >>> 8 & 255, v & 255]; out.push(...b.slice(0, n - 1)); }
  return new Uint8Array(out);
}
function hexdecode(u8) {
  let s = ''; for (let i = 0; i < u8.length; i++) s += String.fromCharCode(u8[i]);
  s = s.replace(/[^0-9a-fA-F]/g, ''); if (s.length % 2) s += '0';
  const out = new Uint8Array(s.length / 2); for (let i = 0; i < out.length; i++) out[i] = parseInt(s.substr(i * 2, 2), 16); return out;
}
function preDecode(bytes, pre) {
  for (const f of pre) {
    if (f === '/ASCII85Decode' || f === '/A85') bytes = a85decode(bytes);
    else if (f === '/ASCIIHexDecode' || f === '/AHx') bytes = hexdecode(bytes);
    else bytes = pako.inflate(bytes);
  }
  return bytes;
}
async function decodePdfImage(PL, stream, info) {
  const contents = info.pre && info.pre.length ? preDecode(stream.contents, info.pre) : stream.contents;
  if (info.kind === 'dct') {
    const bmp = await createImageBitmap(new Blob([contents], { type: 'image/jpeg' }));
    const c = bitmapToCanvas(bmp); bmp.close && bmp.close(); return c;
  }
  let data = pako.inflate(contents);
  if (info.pred >= 10) data = pngUnpredict(data, info.w, info.h, info.ncomp, 8);
  const { w, h, ncomp } = info;
  if (data.length < w * h * ncomp) throw new Error('data gambar tidak lengkap');
  const c = makeCanvas(w, h), ctx = c.getContext('2d'), id = ctx.createImageData(w, h), o = id.data;
  for (let i = 0, j = 0; i < w * h; i++, j += ncomp) {
    const k = i * 4;
    if (ncomp === 3) { o[k] = data[j]; o[k + 1] = data[j + 1]; o[k + 2] = data[j + 2]; }
    else { o[k] = o[k + 1] = o[k + 2] = data[j]; }
    o[k + 3] = 255;
  }
  ctx.putImageData(id, 0, 0); return c;
}

const SCALES = [1, 0.85, 0.72, 0.6, 0.5, 0.42, 0.35, 0.29, 0.24, 0.2, 0.16, 0.13, 0.1, 0.08];
const QUALS = [0.92, 0.85, 0.78, 0.7, 0.62, 0.55, 0.48];

async function pdfSmart(bytes, target, progress) {
  const PL = window.PDFLib;
  const doc = await PL.PDFDocument.load(bytes, { ignoreEncryption: true, updateMetadata: false });
  const ctx = doc.context;
  const smaskRefs = new Set();
  const all = ctx.enumerateIndirectObjects();
  for (const [, obj] of all) {
    if (obj instanceof PL.PDFRawStream) {
      const sm = obj.dict.get(PL.PDFName.of('SMask')); if (sm instanceof PL.PDFRef) smaskRefs.add(sm.toString());
      const mk = obj.dict.get(PL.PDFName.of('Mask')); if (mk instanceof PL.PDFRef) smaskRefs.add(mk.toString());
    }
  }
  const cands = [];
  for (const [ref, obj] of all) {
    if (!(obj instanceof PL.PDFRawStream)) continue;
    if (smaskRefs.has(ref.toString())) continue;
    let info; try { info = pdfImageInfo(PL, obj.dict); } catch { info = null; }
    if (!info || obj.contents.length < 12000 || info.w * info.h < 90000) continue;
    cands.push({ ref, obj, info, orig: obj.contents.length });
  }
  progress(0.08);
  // decode
  for (let i = 0; i < cands.length; i++) {
    try { cands[i].canvas = await decodePdfImage(PL, cands[i].obj, cands[i].info); } catch (e) { console.warn('skip image', e); cands[i].canvas = null; }
    progress(0.08 + 0.17 * (i + 1) / cands.length); await tick();
  }
  const usable = cands.filter(c => c.canvas);
  const saveDoc = () => doc.save({ useObjectStreams: true, addDefaultPage: false, updateFieldAppearances: false });
  const base0 = (await saveDoc()).length;
  const sumOrig = usable.reduce((s, c) => s + c.orig, 0);
  const nonImg = base0 - sumOrig;

  const encodeAll = async (scale, q, store) => {
    let total = 0;
    for (const c of usable) {
      const w = Math.max(1, Math.round(c.info.w * scale)), h = Math.max(1, Math.round(c.info.h * scale));
      const cv = scale === 1 ? c.canvas : await resizeCanvas(c.canvas, w, h);
      const b = await blobBytes(await canvasToBlob(cv, 'image/jpeg', q));
      const useNew = b.length < c.orig;
      total += useNew ? b.length : c.orig;
      if (store) c.pick = useNew ? { bytes: b, w: cv.width, h: cv.height } : null;
      await tick();
    }
    return total;
  };

  const limit = target * 0.985;
  let chosen = null, minEst = Infinity, minParams = null, step = 0;
  const totalSteps = SCALES.length * 2;
  outer:
  for (const s of SCALES) {
    progress(0.25 + 0.6 * Math.min(1, step++ / totalSteps));
    const lowQ = QUALS[QUALS.length - 1];
    const estLow = nonImg + await encodeAll(s, lowQ);
    if (estLow < minEst) { minEst = estLow; minParams = [s, lowQ]; }
    if (estLow > limit) continue;
    for (const q of QUALS) {
      if (q === lowQ) { chosen = [s, q]; break outer; }
      const est = nonImg + await encodeAll(s, q);
      if (est <= limit) { chosen = [s, q]; break outer; }
    }
  }
  const apply = async ([s, q]) => {
    await encodeAll(s, q, true);
    for (const c of usable) {
      if (!c.pick) { ctx.assign(c.ref, c.obj); continue; }
      const d = { Type: 'XObject', Subtype: 'Image', Width: c.pick.w, Height: c.pick.h, ColorSpace: 'DeviceRGB', BitsPerComponent: 8, Filter: 'DCTDecode' };
      if (c.info.smask) d.SMask = c.info.smask;
      ctx.assign(c.ref, ctx.stream(c.pick.bytes, d));
    }
    return saveDoc();
  };
  let params = chosen || minParams;
  if (!params) return { bytes: await saveDoc(), fits: base0 <= limit, images: 0, scale: 1 };
  let out = await apply(params);
  // koreksi kalau estimasi meleset
  let guard = 0;
  while (out.length > limit && chosen && guard++ < 4) {
    const qi = QUALS.indexOf(params[1]), si = SCALES.indexOf(params[0]);
    if (qi < QUALS.length - 1) params = [params[0], QUALS[qi + 1]];
    else if (si < SCALES.length - 1) params = [SCALES[si + 1], QUALS[0]];
    else break;
    out = await apply(params);
  }
  progress(0.95);
  return { bytes: out, fits: out.length <= limit, images: usable.length, scale: params[0], q: params[1] };
}

async function pdfRaster(bytes, target, progress) {
  const pdfjs = await getPdfjs();
  const PL = window.PDFLib;
  const pdf = await pdfjs.getDocument({ data: bytes.slice(0) }).promise;
  const n = pdf.numPages, limit = target * 0.985;
  const DPIS = [200, 160, 130, 110, 96, 84, 72, 60, 50, 42, 36];
  const RQ = [0.88, 0.8, 0.72, 0.64, 0.56, 0.48, 0.4];
  const sizes = [];
  for (let p = 1; p <= n; p++) { const pg = await pdf.getPage(p); const v = pg.getViewport({ scale: 1 }); sizes.push([v.width, v.height]); }
  let best = null, smallest = null;
  for (let di = 0; di < DPIS.length; di++) {
    const dpi = DPIS[di];
    const perQ = RQ.map(() => []);
    for (let p = 1; p <= n; p++) {
      const pg = await pdf.getPage(p);
      const vp = pg.getViewport({ scale: dpi / 72 });
      const cv = makeCanvas(vp.width, vp.height); const c2 = cv.getContext('2d');
      c2.fillStyle = '#fff'; c2.fillRect(0, 0, cv.width, cv.height);
      await pg.render({ canvasContext: c2, viewport: vp }).promise;
      for (let qi = 0; qi < RQ.length; qi++) perQ[qi].push(await blobBytes(await canvasToBlob(cv, 'image/jpeg', RQ[qi])));
      cv.width = cv.height = 1;
      progress(0.05 + 0.85 * ((di + p / n) / DPIS.length));
      await tick();
    }
    const overhead = 2000 + 600 * n;
    for (let qi = 0; qi < RQ.length; qi++) {
      const tot = perQ[qi].reduce((s, b) => s + b.length, 0) + overhead;
      if (!smallest || tot < smallest.tot) smallest = { tot, imgs: perQ[qi], dpi, q: RQ[qi] };
      if (tot <= limit) { best = { tot, imgs: perQ[qi], dpi, q: RQ[qi] }; break; }
    }
    if (best) break;
  }
  const pick = best || smallest;
  const out = await PL.PDFDocument.create();
  for (let i = 0; i < n; i++) {
    const img = await out.embedJpg(pick.imgs[i]);
    const page = out.addPage(sizes[i]);
    page.drawImage(img, { x: 0, y: 0, width: sizes[i][0], height: sizes[i][1] });
  }
  const res = await out.save({ useObjectStreams: true });
  return { bytes: res, fits: res.length <= limit, dpi: pick.dpi, q: pick.q };
}

async function compressPDF(file, target, opts, progress) {
  const bytes = new Uint8Array(await file.arrayBuffer());
  const notes = [];
  if (file.size <= target * 0.985 && opts.pdfMode !== 'raster') {
    return { bytes, type: 'application/pdf', unchanged: true, notes: ['File sudah di bawah target, tidak diubah.'] };
  }
  let smart = null;
  if (opts.pdfMode !== 'raster') {
    try { smart = await pdfSmart(bytes, target, p => progress(opts.pdfMode === 'auto' ? p * 0.5 : p)); }
    catch (e) { console.warn('smart pdf gagal', e); notes.push('Struktur PDF tidak bisa dioptimalkan langsung.'); }
    if (smart && smart.fits) {
      if (smart.images) notes.push(`${smart.images} gambar di dalam PDF dikompres` + (smart.scale < 1 ? ` (resolusi ${Math.round(smart.scale * 100)}%)` : '') + '; teks tetap tajam & bisa diseleksi.');
      return { bytes: smart.bytes, type: 'application/pdf', notes };
    }
    if (opts.pdfMode === 'smart') {
      const b = smart && smart.bytes.length < bytes.length ? smart.bytes : bytes;
      return { bytes: b, type: 'application/pdf', failed: true, notes: [...notes, 'Tanpa rasterisasi, ini ukuran terkecil yang bisa dicapai. Pilih mode "Rasterisasi" untuk lebih kecil lagi.'] };
    }
  }
  const r = await pdfRaster(bytes, target, p => progress(opts.pdfMode === 'auto' ? 0.5 + p * 0.5 : p));
  notes.push(`Halaman dirender ulang pada ${r.dpi} DPI (teks menjadi gambar, tidak bisa diseleksi).`);
  let outBytes = r.bytes, failed = !r.fits;
  if (smart && smart.bytes.length <= r.bytes.length) { outBytes = smart.bytes; notes.length = 0; notes.push('Versi dengan teks asli ternyata lebih kecil, jadi itu yang dipakai.'); failed = !smart.fits; }
  if (failed) notes.push('Target terlalu kecil; ini ukuran terkecil yang masih terbaca.');
  return { bytes: outBytes, type: 'application/pdf', failed, notes };
}

/* ---------- kompres PPTX/DOCX/XLSX ---------- */
const OFFICE = { pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation', docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', ppsx: 'application/vnd.openxmlformats-officedocument.presentationml.slideshow', potx: 'application/vnd.openxmlformats-officedocument.presentationml.template', dotx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.template' };
const reEsc = s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

async function compressOffice(file, target, opts, progress) {
  const zip = await JSZip.loadAsync(file);
  const names = Object.keys(zip.files).filter(n => !zip.files[n].dir);
  const mediaRe = /^(ppt|word|xl)\/media\/[^/]+\.(jpe?g|png|bmp|jfif)$/i;
  const videoRe = /\/media\/[^/]+\.(mp4|mov|m4v|wmv|avi|mp3|wav|m4a)$/i;
  const notes = [];
  if (names.some(n => videoRe.test(n))) notes.push('Video/audio di dalam file tidak dikompres (hanya gambar).');
  const cands = [];
  for (const n of names.filter(n => mediaRe.test(n))) {
    const bytes = await zip.file(n).async('uint8array');
    if (bytes.length < 15000) continue;
    const ext = extOf(n);
    try {
      const bmp = await createImageBitmap(new Blob([bytes], { type: ext === 'png' ? 'image/png' : ext === 'bmp' ? 'image/bmp' : 'image/jpeg' }));
      const canvas = bitmapToCanvas(bmp); bmp.close && bmp.close();
      const alpha = ext === 'png' ? hasAlpha(canvas) : false;
      cands.push({ name: n, bytes, ext, canvas, alpha, orig: bytes.length });
    } catch (e) { console.warn('skip', n, e); }
  }
  progress(0.2);
  const isOrigSmall = file.size <= target * 0.985;
  if (isOrigSmall) return { bytes: new Uint8Array(await file.arrayBuffer()), type: file.type, unchanged: true, notes: ['File sudah di bawah target, tidak diubah.'] };

  // ukuran dasar: semua kandidat dikosongkan
  for (const c of cands) zip.file(c.name, new Uint8Array(0));
  const gen = () => zip.generateAsync({ type: 'uint8array', compression: 'DEFLATE', compressionOptions: { level: 9 }, mimeType: OFFICE[extOf(file.name)] || 'application/zip' });
  const base = (await gen()).length;

  const encOne = async (c, s, q) => {
    const cv = s === 1 ? c.canvas : await resizeCanvas(c.canvas, c.canvas.width * s, c.canvas.height * s);
    if (c.alpha) return { bytes: encodePNG(cv, q >= 0.9 ? 256 : Math.max(32, Math.round(256 * q * q))), ext: 'png' };
    return { bytes: await blobBytes(await canvasToBlob(cv, 'image/jpeg', q)), ext: c.ext === 'jpg' || c.ext === 'jpeg' ? c.ext : 'jpeg' };
  };
  const encodeAll = async (s, q, store) => {
    let tot = 0;
    for (const c of cands) {
      const r = await encOne(c, s, q);
      const useNew = r.bytes.length < c.orig;
      tot += useNew ? r.bytes.length : c.orig;
      if (store) c.pick = useNew ? r : null;
      await tick();
    }
    return tot;
  };
  const limit = target * 0.985;
  let chosen = null, minP = null, minEst = Infinity, step = 0;
  outer:
  for (const s of SCALES) {
    progress(0.25 + 0.6 * Math.min(1, step++ / (SCALES.length * 1.5)));
    const lowQ = QUALS[QUALS.length - 1];
    const estLow = base + await encodeAll(s, lowQ);
    if (estLow < minEst) { minEst = estLow; minP = [s, lowQ]; }
    if (estLow > limit) continue;
    for (const q of QUALS) {
      if (q === lowQ) { chosen = [s, q]; break outer; }
      if (base + await encodeAll(s, q) <= limit) { chosen = [s, q]; break outer; }
    }
  }
  const params = chosen || minP;
  if (params) await encodeAll(params[0], params[1], true);

  // tulis hasil + rename referensi bila format berubah
  const renames = [];
  const taken = new Set(names.map(n => n.toLowerCase()));
  for (const c of cands) {
    if (!c.pick) { zip.file(c.name, c.bytes); continue; }
    let newName = c.name;
    if (c.pick.ext !== c.ext) {
      const b = baseOf(c.name);
      newName = `${b}.${c.pick.ext}`;
      let k = 1; while (taken.has(newName.toLowerCase())) newName = `${b}_r${k++}.${c.pick.ext}`;
      taken.add(newName.toLowerCase());
      zip.remove(c.name);
      renames.push([c.name.split('/').pop(), newName.split('/').pop(), c.name, newName]);
    }
    zip.file(newName, c.pick.bytes);
  }
  if (renames.length) {
    for (const n of Object.keys(zip.files).filter(n => n.endsWith('.rels'))) {
      let t = await zip.file(n).async('string'), changed = false;
      for (const [o, nn] of renames) {
        const re = new RegExp('(media/)' + reEsc(o) + '(?=["\'])', 'g');
        if (re.test(t)) { t = t.replace(re, '$1' + nn); changed = true; }
      }
      if (changed) zip.file(n, t);
    }
    const ctName = '[Content_Types].xml';
    let ct = await zip.file(ctName).async('string');
    for (const [, , oFull, nFull] of renames) ct = ct.split('"/' + oFull + '"').join('"/' + nFull + '"');
    if (!/Extension="jpeg"/i.test(ct)) ct = ct.replace('<Default ', '<Default Extension="jpeg" ContentType="image/jpeg"/><Default ');
    zip.file(ctName, ct);
  }
  const out = await gen();
  progress(0.97);
  const changed = cands.filter(c => c.pick).length;
  if (changed) notes.unshift(`${changed} gambar di dalam file dikompres` + (params[0] < 1 ? ` (resolusi ${Math.round(params[0] * 100)}%)` : '') + '; teks & tata letak tidak diubah.');
  else notes.unshift('Tidak ada gambar besar yang bisa dikompres di file ini.');
  const fits = out.length <= limit;
  if (!fits) notes.push('Target terlalu kecil untuk isi file ini; ini ukuran terkecil yang wajar.');
  return { bytes: out, type: OFFICE[extOf(file.name)] || file.type, failed: !fits, notes };
}

/* ---------- file lain: ZIP ---------- */
async function compressGeneric(file, target) {
  const zip = new JSZip(); zip.file(file.name, file);
  const out = await zip.generateAsync({ type: 'uint8array', compression: 'DEFLATE', compressionOptions: { level: 9 } });
  const fits = out.length <= target * 0.985;
  return { bytes: out, type: 'application/zip', zipName: file.name + '.zip', failed: !fits, notes: ['Jenis file ini dikompres sebagai ZIP (isi tidak diubah).', ...(fits ? [] : ['Isi file ini sudah padat, sulit dikecilkan lagi.'])] };
}

/* ---------- UI kompres ---------- */
const state = { items: [] };
const list = $('#list');

function targetBytes(item) {
  const v = item && item.ownTarget ? item.ownTarget : parseFloat($('#targetVal').value);
  const unit = item && item.ownTarget ? item.ownUnit : $('#targetUnit').value;
  return Math.max(1, v) * (unit === 'KB' ? KB : MB);
}
function kindOf(name) {
  const e = extOf(name);
  if (IMG_EXT.includes(e)) return 'img';
  if (e === 'pdf') return 'pdf';
  if (OFFICE[e]) return 'office';
  return 'other';
}
function addFiles(files) {
  for (const f of files) {
    const it = { id: Math.random().toString(36).slice(2), file: f, kind: kindOf(f.name), status: 'ready', result: null };
    state.items.push(it); renderItem(it);
  }
  refreshButtons();
}
function renderItem(it) {
  let el = $(`#i-${it.id}`);
  if (!el) {
    el = document.createElement('div'); el.className = 'item'; el.id = `i-${it.id}`;
    el.innerHTML = `<div class="thumb"></div><div class="meta"><div class="name"></div><div class="sub"></div><div class="bar"><i></i></div><div class="note"></div></div><div class="right"></div>`;
    list.appendChild(el);
    const th = $('.thumb', el);
    if (it.kind === 'img') { const img = new Image(); img.src = URL.createObjectURL(it.file); th.appendChild(img); }
    else th.textContent = (extOf(it.file.name) || 'FILE').toUpperCase().slice(0, 4);
  }
  $('.name', el).textContent = it.file.name;
  const sub = $('.sub', el), right = $('.right', el), note = $('.note', el), bar = $('.bar', el);
  const r = it.result;
  if (it.status === 'ready') {
    sub.innerHTML = `<span>${fmt(it.file.size)}</span><span class="own">target sendiri: <input type="number" min="0.01" step="0.1" placeholder="—" value="${it.ownTarget || ''}"><select style="width:auto;padding:3px 4px;font-size:12px;border-radius:7px"><option ${it.ownUnit !== 'KB' ? 'selected' : ''}>MB</option><option ${it.ownUnit === 'KB' ? 'selected' : ''}>KB</option></select></span>`;
    const [inp, sel] = [$('input', sub), $('select', sub)];
    inp.oninput = () => { it.ownTarget = parseFloat(inp.value) || null; it.ownUnit = sel.value; };
    sel.onchange = () => { it.ownUnit = sel.value; };
    bar.classList.add('hidden'); note.textContent = '';
    right.innerHTML = `<button class="x" title="Hapus">✕</button>`;
    $('.x', right).onclick = () => removeItem(it);
  } else if (it.status === 'busy') {
    sub.innerHTML = `<span>${fmt(it.file.size)}</span><span>memproses…</span>`;
    bar.classList.remove('hidden'); right.innerHTML = '';
  } else if (it.status === 'done') {
    bar.classList.add('hidden');
    const pct = Math.round((1 - r.bytes.length / it.file.size) * 100);
    const badge = r.failed ? `<span class="badge warn">di atas target</span>` : r.unchanged ? `<span class="badge ok">sudah kecil</span>` : `<span class="badge ok">${pct > 0 ? '−' + pct + '%' : 'selesai'}</span>`;
    sub.innerHTML = `<span>${fmt(it.file.size)} → <b style="color:var(--ink)">${fmt(r.bytes.length)}</b></span>${badge}<span>target ${fmt(targetBytes(it))}</span>`;
    note.textContent = (r.notes || []).join(' ');
    right.innerHTML = `<button class="btn sm">Unduh</button><button class="x" title="Hapus">✕</button>`;
    $('.btn', right).onclick = () => download(new Blob([r.bytes], { type: r.type }), r.outName);
    $('.x', right).onclick = () => removeItem(it);
  } else if (it.status === 'error') {
    bar.classList.add('hidden');
    sub.innerHTML = `<span>${fmt(it.file.size)}</span><span class="badge err">gagal</span>`;
    note.textContent = it.error;
    right.innerHTML = `<button class="x" title="Hapus">✕</button>`; $('.x', right).onclick = () => removeItem(it);
  }
}
function setProgress(it, p) { const i = $(`#i-${it.id} .bar i`); if (i) i.style.width = Math.round(p * 100) + '%'; }
function removeItem(it) { state.items = state.items.filter(x => x !== it); $(`#i-${it.id}`)?.remove(); refreshButtons(); }
function refreshButtons() {
  const any = state.items.length > 0, busy = state.items.some(i => i.status === 'busy');
  $('#runBtn').disabled = !any || busy;
  $('#clearBtn').disabled = !any || busy;
  $('#zipBtn').disabled = state.items.filter(i => i.status === 'done').length < 2 || busy;
}
function outName(it, r) {
  if (r.zipName) return r.zipName;
  const b = baseOf(it.file.name);
  if (r.unchanged) return it.file.name;
  if (it.kind === 'img') return `${b}-ringkas.${MIME_EXT[r.type] || extOf(it.file.name)}`;
  return `${b}-ringkas.${extOf(it.file.name)}`;
}
async function processItem(it) {
  it.status = 'busy'; renderItem(it); setProgress(it, 0.03); await tick();
  const opts = { imgFormat: $('#imgFormat').value, pdfMode: $('#pdfMode').value };
  const target = targetBytes(it), prog = p => setProgress(it, p);
  try {
    let r;
    if (it.kind === 'img') r = await compressImage(it.file, target, opts, prog);
    else if (it.kind === 'pdf') r = await compressPDF(it.file, target, opts, prog);
    else if (it.kind === 'office') r = await compressOffice(it.file, target, opts, prog);
    else r = await compressGeneric(it.file, target);
    r.outName = outName(it, r);
    it.result = r; it.status = 'done';
  } catch (e) {
    console.error(e); it.status = 'error';
    it.error = 'Tidak bisa memproses file ini: ' + (e && e.message ? e.message : e) + (/encrypt|password/i.test(String(e)) ? ' (PDF terkunci kata sandi)' : '');
  }
  renderItem(it);
}
$('#runBtn').onclick = async () => {
  for (const it of state.items) if (it.status !== 'busy') { it.status = 'queued'; }
  refreshButtons();
  for (const it of state.items) if (it.status === 'queued') { $('#runBtn').disabled = true; await processItem(it); }
  refreshButtons();
};
$('#zipBtn').onclick = async () => {
  const z = new JSZip(); const used = new Set();
  for (const it of state.items.filter(i => i.status === 'done')) {
    let n = it.result.outName, k = 1; while (used.has(n)) n = `${baseOf(it.result.outName)}-${k++}.${extOf(it.result.outName)}`;
    used.add(n); z.file(n, it.result.bytes);
  }
  download(await z.generateAsync({ type: 'blob', compression: 'STORE' }), 'ringkas-hasil.zip');
};
$('#clearBtn').onclick = () => { state.items = []; list.innerHTML = ''; refreshButtons(); };
$$('.chip').forEach(c => c.onclick = () => { const m = /([\d.]+)(KB|MB)/.exec(c.dataset.p); $('#targetVal').value = m[1]; $('#targetUnit').value = m[2]; markStale(); });
function markStale() { for (const it of state.items) if (it.status === 'done' || it.status === 'error') { it.status = 'ready'; it.result = null; renderItem(it); } refreshButtons(); }
['#targetVal', '#targetUnit', '#imgFormat', '#pdfMode'].forEach(s => $(s).addEventListener('change', markStale));

function wireDrop(zone, input, onFiles) {
  zone.addEventListener('click', () => input.click());
  input.addEventListener('change', () => { onFiles([...input.files]); input.value = ''; });
  zone.addEventListener('dragover', e => { e.preventDefault(); zone.classList.add('over'); });
  zone.addEventListener('dragleave', () => zone.classList.remove('over'));
  zone.addEventListener('drop', e => { e.preventDefault(); zone.classList.remove('over'); onFiles([...e.dataTransfer.files]); });
}
wireDrop($('#drop'), $('#fileInput'), addFiles);

/* ---------- tabs ---------- */
$$('.tab').forEach(t => t.onclick = () => {
  $$('.tab').forEach(x => x.setAttribute('aria-selected', String(x === t)));
  ['compress', 'convert', 'enhance'].forEach(n => $('#tab-' + n).classList.toggle('hidden', t.dataset.tab !== n));
});

/* ================= PERJELAS GAMBAR ================= */
const E = { file: null, srcCanvas: null, outCanvas: null, outBlob: null, method: 'ai', scale: 2 };
function segWire(id, key) {
  $$(`#${id} button`).forEach(b => b.onclick = () => {
    $$(`#${id} button`).forEach(x => x.setAttribute('aria-pressed', String(x === b)));
    E[key] = key === 'scale' ? +b.dataset.v : b.dataset.v;
  });
}
segWire('eMethod', 'method'); segWire('eScale', 'scale');
[['eSharp', 'vSharp'], ['eDenoise', 'vDenoise'], ['eSat', 'vSat']].forEach(([a, b]) => { const f = () => $('#' + b).textContent = $('#' + a).value; $('#' + a).oninput = f; f(); });
const eStatus = t => $('#eStatus').textContent = t;
const eBar = p => { const b = $('#eBar'); if (p == null) { b.classList.add('hidden'); return; } b.classList.remove('hidden'); $('i', b).style.width = Math.round(p * 100) + '%'; };

wireDrop($('#eDrop'), $('#eInput'), async files => {
  const f = files.find(x => x.type.startsWith('image/') || IMG_EXT.includes(extOf(x.name)));
  if (!f) return eStatus('Pilih file gambar ya.');
  await loadEnhanceFile(f);
});
async function loadEnhanceFile(f) {
  E.file = f;
  const bmp = await createImageBitmap(f);
  E.srcCanvas = bitmapToCanvas(bmp); bmp.close && bmp.close();
  E.outCanvas = null; E.outBlob = null;
  $('#eRun').disabled = false; $('#eDl').disabled = true; $('#eToCompress').disabled = true;
  showCompare(E.srcCanvas, null);
  $('#eInfo').innerHTML = `<span>Asli: <b>${E.srcCanvas.width}×${E.srcCanvas.height}</b> · ${fmt(f.size)}</span>`;
  eStatus('');
  // saran: gambar besar → default Klasik
  if (E.srcCanvas.width * E.srcCanvas.height > 1200 * 1200 && E.method === 'ai') eStatus('Gambar cukup besar — mode AI akan lebih lama. Mode Klasik lebih cepat.');
}

function showCompare(before, after) {
  const stage = $('#stage'); stage.innerHTML = '';
  if (!after) { const img = new Image(); img.src = before.toDataURL('image/png'); img.style.maxWidth = '100%'; img.style.maxHeight = '70vh'; stage.appendChild(img); return; }
  const wrap = document.createElement('div'); wrap.className = 'cmp';
  const bImg = new Image(); bImg.className = 'before-img';
  // tampilkan "sebelum" diperbesar dengan nearest/bilinear standar browser agar perbandingan adil
  const up = makeCanvas(after.width, after.height); const uc = up.getContext('2d'); uc.imageSmoothingEnabled = true; uc.imageSmoothingQuality = 'low'; uc.drawImage(before, 0, 0, up.width, up.height);
  bImg.src = up.toDataURL('image/jpeg', 0.92);
  const aWrap = document.createElement('div'); aWrap.className = 'after';
  const aImg = new Image(); aImg.src = URL.createObjectURL(E.outBlob || new Blob());
  aWrap.appendChild(aImg);
  const h = document.createElement('div'); h.className = 'handle';
  const l1 = document.createElement('span'); l1.className = 'lbl l'; l1.textContent = 'SEBELUM';
  const l2 = document.createElement('span'); l2.className = 'lbl r'; l2.textContent = 'SESUDAH';
  wrap.style.width = `min(100%, ${after.width}px, calc(70vh * ${after.width / after.height}))`;
  wrap.append(bImg, aWrap, h, l1, l2); stage.appendChild(wrap);
  const set = x => { const r = wrap.getBoundingClientRect(); const p = Math.min(1, Math.max(0, (x - r.left) / r.width)); aWrap.style.clipPath = `inset(0 0 0 ${p * 100}%)`; h.style.left = `calc(${p * 100}% - 1.5px)`; };
  let drag = false;
  wrap.addEventListener('pointerdown', e => { drag = true; wrap.setPointerCapture(e.pointerId); set(e.clientX); });
  wrap.addEventListener('pointermove', e => drag && set(e.clientX));
  wrap.addEventListener('pointerup', () => drag = false);
  bImg.onload = () => { const r = wrap.getBoundingClientRect(); set(r.left + r.width / 2); };
}

/* --- pengolahan piksel --- */
function denoise(canvas, strength) { // edge-preserving smoothing (box blur dengan bobot perbedaan)
  if (strength <= 0) return canvas;
  const w = canvas.width, h = canvas.height, ctx = canvas.getContext('2d');
  const id = ctx.getImageData(0, 0, w, h), d = id.data;
  const r = strength > 60 ? 2 : 1, src = new Uint8ClampedArray(d), tmp = new Float32Array(w * h * 3), blur = new Float32Array(w * h * 3);
  // horizontal
  for (let y = 0; y < h; y++) for (let c = 0; c < 3; c++) {
    let s = 0, n = 0;
    for (let x = -r; x <= r; x++) { const xx = Math.min(w - 1, Math.max(0, x)); s += src[(y * w + xx) * 4 + c]; n++; }
    for (let x = 0; x < w; x++) {
      tmp[(y * w + x) * 3 + c] = s / n;
      const xo = Math.max(0, x - r), xi = Math.min(w - 1, x + r + 1);
      s += src[(y * w + xi) * 4 + c] - src[(y * w + xo) * 4 + c];
    }
  }
  for (let x = 0; x < w; x++) for (let c = 0; c < 3; c++) {
    let s = 0, n = 0;
    for (let y = -r; y <= r; y++) { const yy = Math.min(h - 1, Math.max(0, y)); s += tmp[(yy * w + x) * 3 + c]; n++; }
    for (let y = 0; y < h; y++) {
      blur[(y * w + x) * 3 + c] = s / n;
      const yo = Math.max(0, y - r), yi = Math.min(h - 1, y + r + 1);
      s += tmp[(yi * w + x) * 3 + c] - tmp[(yo * w + x) * 3 + c];
    }
  }
  const thr = 6 + strength * 0.32, amt = Math.min(1, strength / 70);
  for (let i = 0, j = 0; i < d.length; i += 4, j += 3) {
    const diff = (Math.abs(src[i] - blur[j]) + Math.abs(src[i + 1] - blur[j + 1]) + Math.abs(src[i + 2] - blur[j + 2])) / 3;
    const wgt = Math.max(0, 1 - diff / thr) * amt;
    d[i] = src[i] + (blur[j] - src[i]) * wgt; d[i + 1] = src[i + 1] + (blur[j + 1] - src[i + 1]) * wgt; d[i + 2] = src[i + 2] + (blur[j + 2] - src[i + 2]) * wgt;
  }
  ctx.putImageData(id, 0, 0); return canvas;
}
function autoLevels(canvas) {
  const w = canvas.width, h = canvas.height, ctx = canvas.getContext('2d'), id = ctx.getImageData(0, 0, w, h), d = id.data;
  const hist = new Uint32Array(256); let n = 0;
  const step = Math.max(1, Math.floor(d.length / 4 / 400000)) * 4;
  for (let i = 0; i < d.length; i += step) { hist[(d[i] * 77 + d[i + 1] * 150 + d[i + 2] * 29) >> 8]++; n++; }
  let lo = 0, hi = 255, acc = 0;
  while (lo < 255 && (acc += hist[lo]) < n * 0.004) lo++;
  acc = 0; while (hi > 0 && (acc += hist[hi]) < n * 0.004) hi--;
  if (hi - lo < 30 || (lo < 4 && hi > 251)) return canvas;
  lo = Math.min(lo, 40); hi = Math.max(hi, 215);
  const lut = new Uint8ClampedArray(256); for (let v = 0; v < 256; v++) lut[v] = (v - lo) * 255 / (hi - lo);
  for (let i = 0; i < d.length; i += 4) { d[i] = lut[d[i]]; d[i + 1] = lut[d[i + 1]]; d[i + 2] = lut[d[i + 2]]; }
  ctx.putImageData(id, 0, 0); return canvas;
}
function sharpenCanvas(canvas, amount) { // unsharp mask ringan setelah AI
  if (amount <= 0) return canvas;
  const w = canvas.width, h = canvas.height, ctx = canvas.getContext('2d');
  const blurC = makeCanvas(w, h), bc = blurC.getContext('2d'); bc.filter = 'blur(1px)'; bc.drawImage(canvas, 0, 0);
  const a = ctx.getImageData(0, 0, w, h), b = bc.getImageData(0, 0, w, h), d = a.data, e = b.data, k = amount;
  for (let i = 0; i < d.length; i += 4) for (let c = 0; c < 3; c++) { const diff = d[i + c] - e[i + c]; if (Math.abs(diff) > 2) d[i + c] = d[i + c] + diff * k; }
  ctx.putImageData(a, 0, 0); return canvas;
}
function adjustColor(canvas, sat) {
  if (!sat) return canvas;
  const c = makeCanvas(canvas.width, canvas.height), ctx = c.getContext('2d');
  ctx.filter = `saturate(${1 + sat / 100})`; ctx.drawImage(canvas, 0, 0); return c;
}

/* --- AI (UpscalerJS + ESRGAN slim), dimuat saat dibutuhkan --- */
const loaded = {};
function loadScript(src) {
  if (loaded[src]) return loaded[src];
  return loaded[src] = new Promise((res, rej) => { const s = document.createElement('script'); s.src = src; s.onload = res; s.onerror = () => rej(new Error('Gagal memuat ' + src)); document.head.appendChild(s); });
}
const upscalers = {};
async function getUpscaler(scale) {
  await loadScript('lib/tf.min.js');
  await loadScript('lib/upscaler.min.js');
  await loadScript(`lib/esrgan/x${scale}.js`);
  if (!upscalers[scale]) {
    try { await tf.setBackend('webgl'); } catch { }
    await tf.ready();
    const def = window[`ESRGANSlim${scale}x`];
    upscalers[scale] = new Upscaler({ model: { ...def, path: new URL(`lib/models/x${scale}/model.json`, location.href).href } });
  }
  return upscalers[scale];
}
async function aiUpscale(canvas, scale, onProg) {
  const up = await getUpscaler(scale);
  const src = await up.upscale(canvas, { output: 'base64', patchSize: 64, padding: 6, awaitNextFrame: true, progress: p => onProg(p) });
  const img = new Image(); img.src = src; await img.decode();
  const c = makeCanvas(img.naturalWidth, img.naturalHeight); c.getContext('2d').drawImage(img, 0, 0); return c;
}

$('#eRun').onclick = async () => {
  if (!E.srcCanvas) return;
  const btn = $('#eRun'); btn.disabled = true; $('#eDl').disabled = true; $('#eToCompress').disabled = true;
  const t0 = performance.now();
  try {
    const sharp = +$('#eSharp').value, dn = +$('#eDenoise').value, sat = +$('#eSat').value, auto = $('#eAuto').checked;
    let scale = E.scale;
    const MAXPX = 8000;
    const long = Math.max(E.srcCanvas.width, E.srcCanvas.height);
    if (long * scale > MAXPX) { scale = Math.max(1, Math.floor(MAXPX / long)); if (scale === 3) scale = 2; }
    let work = makeCanvas(E.srcCanvas.width, E.srcCanvas.height); work.getContext('2d').drawImage(E.srcCanvas, 0, 0);
    eBar(0.02); eStatus('Membersihkan noise…'); await tick();
    work = denoise(work, dn);
    if (auto) work = autoLevels(work);
    let method = E.method;
    if (method === 'ai' && scale > 1) {
      eStatus('Memuat model AI…'); await tick();
      try {
        work = await aiUpscale(work, scale, p => { eBar(0.05 + p * 0.85); eStatus(`AI memperjelas… ${Math.round(p * 100)}%`); });
        work = sharpenCanvas(work, sharp / 140);
      } catch (e) {
        console.warn('AI gagal, pakai klasik', e);
        eStatus('AI tidak tersedia di perangkat ini, memakai mode Klasik…'); method = 'classic';
      }
    }
    if (method !== 'ai' || scale === 1) {
      eStatus('Memperbesar & menajamkan…'); eBar(0.4); await tick();
      const out = makeCanvas(work.width * scale, work.height * scale);
      await picaInst.resize(work, out, { filter: 'lanczos3', unsharpAmount: Math.round(sharp * 2.2), unsharpRadius: scale >= 4 ? 1.1 : 0.75, unsharpThreshold: 2 });
      work = out;
    }
    work = adjustColor(work, sat);
    eBar(0.95); eStatus('Menyimpan…'); await tick();
    const type = $('#eFormat').value;
    E.outCanvas = work;
    E.outBlob = await canvasToBlob(type === 'image/jpeg' ? flatten(work) : work, type, 0.95);
    showCompare(E.srcCanvas, work);
    const secs = ((performance.now() - t0) / 1000).toFixed(1);
    $('#eInfo').innerHTML = `<span>Asli: <b>${E.srcCanvas.width}×${E.srcCanvas.height}</b> · ${fmt(E.file.size)}</span><span>Hasil: <b>${work.width}×${work.height}</b> · ${fmt(E.outBlob.size)}</span><span>${method === 'ai' && scale > 1 ? 'AI ESRGAN' : 'Klasik'} · ${secs} dtk</span>`;
    eStatus(scale !== E.scale ? `Skala dibatasi ${scale}× agar tidak melebihi ${MAXPX}px.` : 'Selesai. Geser garis untuk membandingkan.');
    $('#eDl').disabled = false; $('#eToCompress').disabled = false;
  } catch (e) {
    console.error(e); eStatus('Gagal: ' + (e.message || e));
  } finally { btn.disabled = false; eBar(null); }
};
function enhancedName() { const t = $('#eFormat').value; return `${baseOf(E.file.name)}-diperjelas.${MIME_EXT[t]}`; }
$('#eDl').onclick = () => E.outBlob && download(E.outBlob, enhancedName());
$('#eToCompress').onclick = () => {
  if (!E.outBlob) return;
  const f = new File([E.outBlob], enhancedName(), { type: E.outBlob.type });
  $$('.tab')[0].click(); addFiles([f]);
};

// paste gambar dari clipboard
window.addEventListener('paste', e => {
  const files = [...(e.clipboardData?.files || [])]; if (!files.length) return;
  if (!$('#tab-enhance').classList.contains('hidden')) loadEnhanceFile(files[0]);
  else if (!$('#tab-convert').classList.contains('hidden')) cAdd(files); else addFiles(files);
});

// untuk pengujian otomatis
window.Ringkas = { compressImage, compressPDF, compressOffice, compressGeneric, aiUpscale };
