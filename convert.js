/* Ringkas — Ubah Format & Gabung (100% di browser) */
'use strict';

/* ================= helper umum ================= */
const CV = {};
const xmlEsc = s => String(s).replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]/g, '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const SRC_KIND = n => {
  const e = extOf(n);
  if (['jpg', 'jpeg', 'jfif', 'png', 'webp', 'bmp', 'gif', 'avif'].includes(e)) return 'img';
  if (e === 'pdf') return 'pdf';
  if (e === 'docx') return 'docx';
  if (['xlsx', 'xls', 'ods'].includes(e)) return 'sheet';
  if (e === 'csv') return 'csv';
  if (['txt', 'md', 'text'].includes(e)) return 'txt';
  if (['pptx', 'ppt', 'doc'].includes(e)) return 'unsupported';
  return 'unknown';
};
const TARGETS = {
  img: ['pdf', 'docx', 'jpg', 'png', 'webp', 'txt'],
  pdf: ['docx', 'jpg', 'png', 'txt', 'pdf'],
  docx: ['pdf', 'txt', 'jpg', 'png', 'docx'],
  sheet: ['xlsx', 'csv', 'pdf'],
  csv: ['xlsx', 'pdf'],
  txt: ['pdf', 'docx'],
  unsupported: [], unknown: []
};
const TLABEL = { pdf: 'PDF', docx: 'Word (DOCX)', jpg: 'JPG', png: 'PNG', webp: 'WEBP', txt: 'Teks (TXT)', xlsx: 'Excel (XLSX)', csv: 'CSV' };
const MERGEABLE = ['pdf', 'docx', 'txt'];
const MIME = { pdf: 'application/pdf', docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', jpg: 'image/jpeg', png: 'image/png', webp: 'image/webp', txt: 'text/plain;charset=utf-8', xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', csv: 'text/csv;charset=utf-8', zip: 'application/zip' };

async function fileCanvas(file) {
  const bmp = await createImageBitmap(file);
  const c = bitmapToCanvas(bmp); bmp.close && bmp.close(); return c;
}
async function canvasBytes(c, type, q = 0.92) { return new Uint8Array(await (await canvasToBlob(type === 'image/jpeg' ? flatten(c) : c, type, q)).arrayBuffer()); }
function sanitizeName(s) { return s.replace(/[^\p{L}\p{N} ._-]/gu, '').trim() || 'hasil'; }

/* ================= OCR (Tesseract, dimuat saat perlu) ================= */
let ocrWorkerP = null;
function wasmSimd() {
  try { return WebAssembly.validate(new Uint8Array([0, 97, 115, 109, 1, 0, 0, 0, 1, 5, 1, 96, 0, 1, 123, 3, 2, 1, 0, 10, 10, 1, 8, 0, 65, 0, 253, 15, 253, 98, 11])); } catch { return false; }
}
async function getOCR(onStatus) {
  if (!ocrWorkerP) {
    ocrWorkerP = (async () => {
      onStatus && onStatus('Memuat mesin OCR (sekali saja)…');
      await loadScript('lib/ocr/tesseract.min.js');
      const base = new URL('lib/ocr/', location.href).href;
      const core = base + 'tesseract-core-' + (wasmSimd() ? 'simd-lstm' : 'lstm') + '.js';
      const timeout = new Promise((_, rej) => setTimeout(() => rej(new Error('Mesin OCR gagal dimuat. Coba muat ulang halaman.')), 120000));
      return Promise.race([Tesseract.createWorker(['ind', 'eng'], 1, { workerPath: base + 'worker.min.js', corePath: core, langPath: base + 'lang', gzip: true, cacheMethod: 'none', workerBlobURL: false }), timeout]);
    })();
    ocrWorkerP.catch(() => { ocrWorkerP = null; });
  }
  return ocrWorkerP;
}
/** OCR sebuah canvas → array paragraf (string) */
async function ocrCanvas(canvas, onStatus) {
  const w = await getOCR(onStatus);
  onStatus && onStatus('Membaca teks (OCR)…');
  // perbesar gambar kecil supaya OCR lebih akurat
  let c = canvas;
  const long = Math.max(c.width, c.height);
  if (long < 1600) { const s = Math.min(3, 1600 / long); const u = makeCanvas(c.width * s, c.height * s); const x = u.getContext('2d'); x.imageSmoothingQuality = 'high'; x.drawImage(c, 0, 0, u.width, u.height); c = u; }
  const { data } = await w.recognize(c);
  const paras = [];
  if (data.paragraphs && data.paragraphs.length) {
    for (const p of data.paragraphs) {
      const t = p.lines ? p.lines.map(l => l.text.trim()).filter(Boolean).join(' ') : p.text.replace(/\s*\n\s*/g, ' ').trim();
      if (t) paras.push(t.replace(/- (?=[a-z])/g, '').replace(/\s+/g, ' '));
    }
  } else {
    for (const p of (data.text || '').split(/\n\s*\n/)) { const t = p.replace(/\s*\n\s*/g, ' ').trim(); if (t) paras.push(t); }
  }
  return paras;
}

/* ================= DOCX writer (tanpa library) ================= */
/* blok: {t:'p', runs:[{text,b,i,sz}], align, after, before} | {t:'img', data, ext, w, h, full} | {t:'br'} */
function para(text, o = {}) { return { t: 'p', runs: [{ text, b: o.b, i: o.i, sz: o.sz }], align: o.align, after: o.after }; }
async function buildDocx(blocks, page = {}) {
  const pgW = page.w || 11906, pgH = page.h || 16838; // twips (A4)
  const mar = page.margin ?? 1134; // 2 cm
  const contentEmu = (pgW - 2 * mar) * 635, maxHEmu = (pgH - 2 * mar) * 635 * 0.97;
  const zip = new JSZip();
  const rels = [];
  let imgN = 0, body = '';
  for (const bl of blocks) {
    if (bl.t === 'br') { body += '<w:p><w:r><w:br w:type="page"/></w:r></w:p>'; continue; }
    if (bl.t === 'p') {
      let ppr = '';
      if (bl.align) ppr += `<w:jc w:val="${bl.align}"/>`;
      ppr += `<w:spacing w:before="${bl.before ?? 0}" w:after="${bl.after ?? 120}"/>`;
      let runs = '';
      for (const r of bl.runs) {
        if (!r.text) continue;
        let rpr = '';
        if (r.b) rpr += '<w:b/>';
        if (r.i) rpr += '<w:i/>';
        if (r.sz) rpr += `<w:sz w:val="${Math.round(r.sz)}"/><w:szCs w:val="${Math.round(r.sz)}"/>`;
        const parts = String(r.text).split('\n');
        runs += `<w:r>${rpr ? '<w:rPr>' + rpr + '</w:rPr>' : ''}` + parts.map((p, i) => (i ? '<w:br/>' : '') + p.split('\t').map((q, j) => (j ? '<w:tab/>' : '') + `<w:t xml:space="preserve">${xmlEsc(q)}</w:t>`).join('')).join('') + '</w:r>';
      }
      body += `<w:p><w:pPr>${ppr}</w:pPr>${runs}</w:p>`;
      continue;
    }
    if (bl.t === 'img') {
      imgN++;
      const rid = 'rIdImg' + imgN, fname = `image${imgN}.${bl.ext}`;
      zip.file('word/media/' + fname, bl.data);
      rels.push(`<Relationship Id="${rid}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/${fname}"/>`);
      let cx, cy;
      if (bl.full) { cx = Math.floor(pgW * 635 * 0.995); cy = Math.floor(cx * bl.h / bl.w); if (cy > pgH * 635 * 0.985) { cy = Math.floor(pgH * 635 * 0.985); cx = Math.floor(cy * bl.w / bl.h); } }
      else {
        const dpi = bl.dpi || 96;
        cx = Math.round(bl.w / dpi * 914400); cy = Math.round(bl.h / dpi * 914400);
        const s = Math.min(1, contentEmu / cx, maxHEmu / cy); cx = Math.round(cx * s); cy = Math.round(cy * s);
      }
      body += `<w:p><w:pPr><w:spacing w:before="0" w:after="${bl.full ? 0 : 120}"/>${bl.align ? `<w:jc w:val="${bl.align}"/>` : ''}</w:pPr><w:r><w:drawing><wp:inline distT="0" distB="0" distL="0" distR="0"><wp:extent cx="${cx}" cy="${cy}"/><wp:docPr id="${imgN}" name="Gambar ${imgN}"/><wp:cNvGraphicFramePr><a:graphicFrameLocks xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" noChangeAspect="1"/></wp:cNvGraphicFramePr><a:graphic xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:pic xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:nvPicPr><pic:cNvPr id="${imgN}" name="${fname}"/><pic:cNvPicPr/></pic:nvPicPr><pic:blipFill><a:blip r:embed="${rid}"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill><pic:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="${cx}" cy="${cy}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></pic:spPr></pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r></w:p>`;
    }
  }
  if (!body) body = '<w:p/>';
  const sect = `<w:sectPr><w:pgSz w:w="${pgW}" w:h="${pgH}"${pgW > pgH ? ' w:orient="landscape"' : ''}/><w:pgMar w:top="${mar}" w:right="${mar}" w:bottom="${mar}" w:left="${mar}" w:header="0" w:footer="0" w:gutter="0"/></w:sectPr>`;
  zip.file('[Content_Types].xml', '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Default Extension="png" ContentType="image/png"/><Default Extension="jpeg" ContentType="image/jpeg"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/><Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/></Types>');
  zip.file('_rels/.rels', '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>');
  zip.file('word/_rels/document.xml.rels', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rIdStyles" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>${rels.join('')}</Relationships>`);
  zip.file('word/styles.xml', '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="Calibri" w:hAnsi="Calibri" w:eastAsia="Calibri" w:cs="Calibri"/><w:sz w:val="22"/><w:szCs w:val="22"/><w:lang w:val="id-ID"/></w:rPr></w:rPrDefault><w:pPrDefault><w:pPr><w:spacing w:after="120" w:line="264" w:lineRule="auto"/></w:pPr></w:pPrDefault></w:docDefaults><w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/></w:style></w:styles>');
  zip.file('word/document.xml', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture"><w:body>${body}${sect}</w:body></w:document>`);
  return zip.generateAsync({ type: 'blob', mimeType: MIME.docx, compression: 'DEFLATE' });
}

/* ================= PDF → blok Word (teks bisa diedit) ================= */
function mul(m, n) { return [m[0] * n[0] + m[2] * n[1], m[1] * n[0] + m[3] * n[1], m[0] * n[2] + m[2] * n[3], m[1] * n[2] + m[3] * n[3], m[0] * n[4] + m[2] * n[5] + m[4], m[1] * n[4] + m[3] * n[5] + m[5]]; }
function pdfImgToCanvas(img) {
  if (img.bitmap) { const c = makeCanvas(img.bitmap.width, img.bitmap.height); c.getContext('2d').drawImage(img.bitmap, 0, 0); return c; }
  const { width: w, height: h, data, kind } = img; if (!data) return null;
  const c = makeCanvas(w, h), ctx = c.getContext('2d'), id = ctx.createImageData(w, h), o = id.data;
  if (kind === 3) o.set(data.subarray(0, w * h * 4));
  else if (kind === 2) for (let i = 0, j = 0; i < w * h; i++, j += 3) { o[i * 4] = data[j]; o[i * 4 + 1] = data[j + 1]; o[i * 4 + 2] = data[j + 2]; o[i * 4 + 3] = 255; }
  else if (kind === 1) { const rb = (w + 7) >> 3; for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { const v = (data[y * rb + (x >> 3)] >> (7 - (x & 7))) & 1 ? 255 : 0; const k = (y * w + x) * 4; o[k] = o[k + 1] = o[k + 2] = v; o[k + 3] = 255; } }
  else return null;
  ctx.putImageData(id, 0, 0); return c;
}
const getObj = (objs, id) => new Promise(r => { try { objs.get(id, r); } catch { r(null); } setTimeout(() => r(null), 4000); });

async function renderPdfPage(page, dpi) {
  const vp = page.getViewport({ scale: dpi / 72 });
  const c = makeCanvas(vp.width, vp.height), x = c.getContext('2d');
  x.fillStyle = '#fff'; x.fillRect(0, 0, c.width, c.height);
  await page.render({ canvasContext: x, viewport: vp }).promise; return c;
}

async function pdfPageBlocks(pdfjs, page, opts, status) {
  const vp = page.getViewport({ scale: 1 });
  const [tc, ops] = await Promise.all([page.getTextContent(), page.getOperatorList()]);
  const OPS = pdfjs.OPS, blocks = [];
  // --- teks → baris
  const items = [];
  let chars = 0;
  for (const it of tc.items) {
    if (!('str' in it) || !it.str) continue;
    const t = it.transform, size = Math.hypot(t[2], t[3]) || it.height || 10;
    let fname = '';
    try { if (page.commonObjs.has(it.fontName)) fname = page.commonObjs.get(it.fontName)?.name || ''; } catch { }
    const style = tc.styles[it.fontName] || {};
    items.push({ str: it.str, x: t[4], y: t[5], w: it.width, size, b: /bold|black|heavy|semibold|demi/i.test(fname + ' ' + (style.fontFamily || '')), i: /italic|oblique/i.test(fname) });
    chars += it.str.trim().length;
  }
  // --- gambar via operator list (lacak matriks transformasi)
  const imgs = [];
  let ctm = [1, 0, 0, 1, 0, 0]; const stack = [];
  for (let k = 0; k < ops.fnArray.length; k++) {
    const fn = ops.fnArray[k], a = ops.argsArray[k];
    if (fn === OPS.save) stack.push(ctm);
    else if (fn === OPS.restore) ctm = stack.pop() || [1, 0, 0, 1, 0, 0];
    else if (fn === OPS.transform) ctm = mul(ctm, a);
    else if (fn === OPS.paintFormXObjectBegin) { stack.push(ctm); if (a && a[0]) ctm = mul(ctm, a[0]); }
    else if (fn === OPS.paintFormXObjectEnd) ctm = stack.pop() || ctm;
    else if (fn === OPS.paintImageXObject || fn === OPS.paintImageXObjectRepeat) {
      const xs = [ctm[4], ctm[4] + ctm[0], ctm[4] + ctm[2], ctm[4] + ctm[0] + ctm[2]], ys = [ctm[5], ctm[5] + ctm[1], ctm[5] + ctm[3], ctm[5] + ctm[1] + ctm[3]];
      const bw = Math.max(...xs) - Math.min(...xs), bh = Math.max(...ys) - Math.min(...ys);
      if (bw > 40 && bh > 40) imgs.push({ id: a[0], top: Math.max(...ys), w: bw, h: bh, area: bw * bh, flipY: ctm[3] < 0 });
    }
  }
  const pageArea = vp.width * vp.height;
  const scanned = chars < 25 && (imgs.some(m => m.area > pageArea * 0.4) || chars === 0);
  if (scanned) {
    const c = await renderPdfPage(page, 200);
    if (opts.ocr) {
      const paras = await ocrCanvas(c, status);
      if (paras.length) { for (const p of paras) blocks.push(para(p)); return blocks; }
    }
    blocks.push({ t: 'img', data: await canvasBytes(c, 'image/jpeg', 0.85), ext: 'jpeg', w: c.width, h: c.height, dpi: 200 });
    return blocks;
  }
  // kelompokkan jadi baris
  items.sort((p, q) => (q.y - p.y) || (p.x - q.x));
  const lines = [];
  for (const it of items) {
    let ln = lines.length ? lines[lines.length - 1] : null;
    if (!ln || Math.abs(ln.y - it.y) > Math.max(ln.size, it.size) * 0.45) { ln = { y: it.y, size: it.size, segs: [] }; lines.push(ln); }
    ln.segs.push(it); ln.size = Math.max(ln.size, it.size);
  }
  for (const ln of lines) {
    ln.segs.sort((p, q) => p.x - q.x);
    const runs = []; let lastEnd = null;
    for (const s of ln.segs) {
      let txt = s.str;
      if (lastEnd !== null && s.x - lastEnd > s.size * 0.18 && !/\s$/.test(runs.at(-1)?.text || '') && !/^\s/.test(txt)) txt = ' ' + txt;
      const prev = runs.at(-1);
      if (prev && prev.b === s.b && prev.i === s.i) prev.text += txt; else runs.push({ text: txt, b: s.b, i: s.i });
      lastEnd = s.x + s.w;
    }
    ln.runs = runs;
    ln.x0 = ln.segs[0].x; ln.x1 = Math.max(...ln.segs.map(s => s.x + s.w));
    ln.text = runs.map(r => r.text).join('');
  }
  const sizes = lines.flatMap(l => l.segs.map(s => Math.round(s.size * 2) / 2)).sort((p, q) => p - q);
  const body = sizes.length ? sizes[Math.floor(sizes.length / 2)] : 11;
  const center = vp.width / 2;
  // gabungkan baris → paragraf + sisipkan gambar sesuai posisi
  const elems = lines.map(l => ({ kind: 'line', top: l.y + l.size, l })).concat(imgs.map(m => ({ kind: 'img', top: m.top, m })));
  elems.sort((p, q) => q.top - p.top);
  let cur = null;
  const flush = () => { if (cur) { blocks.push(cur.block); cur = null; } };
  for (const e of elems) {
    if (e.kind === 'img') {
      flush();
      const obj = await getObj(page.objs, e.m.id);
      const c = obj && pdfImgToCanvas(obj);
      if (c) {
        const alpha = obj.kind === 3 || obj.bitmap ? hasAlpha(c) : false;
        blocks.push({ t: 'img', data: await canvasBytes(c, alpha ? 'image/png' : 'image/jpeg', 0.9), ext: alpha ? 'png' : 'jpeg', w: e.m.w / 72 * 96, h: e.m.h / 72 * 96, align: 'center' });
      }
      continue;
    }
    const l = e.l;
    const mid = (l.x0 + l.x1) / 2, width = l.x1 - l.x0;
    const isCenter = Math.abs(mid - center) < vp.width * 0.04 && width < vp.width * 0.6 && l.x0 > vp.width * 0.15;
    const heading = l.size >= body * 1.2;
    const bullet = /^\s*([•\-–▪●◦*]|\d{1,3}[.)]|[a-z][.)])\s/.test(l.text);
    const gap = cur ? cur.lastY - l.y : 0;
    const newPara = !cur || Math.abs(cur.size - l.size) > 0.8 || gap > l.size * 1.75 || bullet || isCenter !== cur.center || heading || cur.heading || /[.:!?]$/.test(cur.lastText.trim()) && (cur.lastX1 < (cur.maxX1 - l.size * 3));
    if (newPara) {
      flush();
      const sz = Math.max(16, Math.min(72, Math.round(l.size * 2)));
      cur = { size: l.size, center: isCenter, heading, block: { t: 'p', runs: [], align: isCenter ? 'center' : undefined, before: heading ? 120 : 0, after: 120 }, sz, maxX1: l.x1 };
      for (const r of l.runs) cur.block.runs.push({ text: r.text.replace(/^\s+/, ''), b: r.b || heading, i: r.i, sz });
    } else {
      const last = cur.block.runs.at(-1);
      const join = /-$/.test(last.text) && !/\s-$/.test(last.text) ? (last.text = last.text.slice(0, -1), '') : ' ';
      l.runs.forEach((r, k) => cur.block.runs.push({ text: (k === 0 ? join : '') + r.text.replace(k === 0 ? /^\s+/ : /$^/, ''), b: r.b || cur.heading, i: r.i, sz: cur.sz }));
      cur.maxX1 = Math.max(cur.maxX1, l.x1);
    }
    cur.lastY = l.y; cur.lastText = l.text; cur.lastX1 = l.x1;
  }
  flush();
  return blocks;
}

/* ================= konverter per sumber ================= */
async function loadPdf(file) { const pdfjs = await getPdfjs(); return { pdfjs, doc: await pdfjs.getDocument({ data: new Uint8Array(await file.arrayBuffer()) }).promise }; }

// → blok Word
async function toBlocks(file, opts, st) {
  const k = SRC_KIND(file.name);
  if (k === 'img') {
    const c = await fileCanvas(file);
    if (opts.wordMode === 'text' && opts.ocr) {
      const paras = await ocrCanvas(c, st);
      if (paras.length) return paras.map(p => para(p));
      st && st('Tidak ada teks terbaca, gambar disisipkan apa adanya.');
    }
    const alpha = hasAlpha(c);
    return [{ t: 'img', data: await canvasBytes(c, alpha ? 'image/png' : 'image/jpeg', 0.92), ext: alpha ? 'png' : 'jpeg', w: c.width, h: c.height, dpi: Math.max(96, c.width / 6.3), full: opts.wordMode === 'layout', align: 'center' }];
  }
  if (k === 'pdf') {
    const { pdfjs, doc } = await loadPdf(file); const out = [];
    for (let p = 1; p <= doc.numPages; p++) {
      st && st(`Halaman ${p}/${doc.numPages}…`);
      const page = await doc.getPage(p);
      if (p > 1) out.push({ t: 'br' });
      if (opts.wordMode === 'layout') { const c = await renderPdfPage(page, 150); out.push({ t: 'img', data: await canvasBytes(c, 'image/jpeg', 0.88), ext: 'jpeg', w: c.width, h: c.height, full: true }); }
      else out.push(...await pdfPageBlocks(pdfjs, page, opts, st));
    }
    return out;
  }
  if (k === 'txt' || k === 'docx' || k === 'csv') {
    const t = await toText(file, opts, st);
    return t.split(/\r?\n/).map(l => para(l, { after: 60 }));
  }
  throw new Error('Format ini belum bisa diubah ke Word');
}

// → teks
async function toText(file, opts, st) {
  const k = SRC_KIND(file.name);
  if (k === 'txt' || k === 'csv') return await file.text();
  if (k === 'docx') {
    const zip = await JSZip.loadAsync(file);
    const xml = await zip.file('word/document.xml').async('string');
    const dom = new DOMParser().parseFromString(xml, 'application/xml');
    const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
    const out = [];
    for (const p of dom.getElementsByTagNameNS(W, 'p')) {
      let s = '';
      const walk = n => { for (const c of n.childNodes) { if (c.namespaceURI === W) { if (c.localName === 't') s += c.textContent; else if (c.localName === 'tab') s += '\t'; else if (c.localName === 'br' || c.localName === 'cr') s += '\n'; else if (c.localName !== 'p') walk(c); } } };
      walk(p); out.push(s);
    }
    return out.join('\n');
  }
  if (k === 'pdf' || k === 'img') {
    const bl = await toBlocks(file, { ...opts, wordMode: 'text' }, st);
    return bl.map(b => b.t === 'p' ? b.runs.map(r => r.text).join('') : b.t === 'br' ? '\n' : '').filter((s, i, a) => !(s === '' && a[i - 1] === '')).join('\n\n').replace(/\n{3,}/g, '\n\n').trim();
  }
  if (k === 'sheet') { const wb = XLSX.read(await file.arrayBuffer()); return wb.SheetNames.map(n => XLSX.utils.sheet_to_csv(wb.Sheets[n])).join('\n\n'); }
  throw new Error('Tidak bisa mengambil teks dari format ini');
}

// render elemen HTML → kanvas halaman (dipakai DOCX, XLSX, CSV → PDF/gambar)
async function withStage(fn) {
  const stage = document.createElement('div');
  stage.style.cssText = 'position:absolute;left:0;top:0;background:#fff;z-index:-50;pointer-events:none;width:max-content';
  document.body.appendChild(stage);
  try { return await fn(stage); } finally { stage.remove(); }
}

async function snap(el, scale) {
  const r = el.getBoundingClientRect();
  return html2canvas(el, { scale, backgroundColor: '#ffffff', logging: false, useCORS: true, scrollX: -window.scrollX, scrollY: -window.scrollY,
    windowWidth: Math.max(document.documentElement.clientWidth, Math.ceil(r.right) + 40), windowHeight: Math.max(window.innerHeight, Math.ceil(r.height) + 40) });
}
/** potong kanvas tinggi jadi beberapa halaman, memotong di baris kosong agar teks tidak terbelah */
function sliceCanvas(full, pageH, padTop, padBot) {
  const contentH = pageH - padTop - padBot;
  if (full.height <= pageH + 2) return [full];
  const ctx = full.getContext('2d', { willReadFrequently: true });
  const W = full.width, pages = [];
  const isBlank = y => { const d = ctx.getImageData(0, y, W, 1).data; for (let i = 0; i < d.length; i += 16) if (d[i] < 245 || d[i + 1] < 245 || d[i + 2] < 245) return false; return true; };
  let y = padTop, first = true;
  while (y < full.height - padBot - 2) {
    let end = Math.min(y + contentH, full.height - padBot);
    if (end < full.height - padBot) { const lim = Math.max(y + contentH * 0.75, y + 1); let b = end; while (b > lim && !isBlank(b)) b--; if (b > lim) end = b; }
    const c = makeCanvas(W, pageH), cx = c.getContext('2d');
    cx.fillStyle = '#fff'; cx.fillRect(0, 0, W, pageH);
    cx.drawImage(full, 0, y, W, end - y, 0, padTop, W, end - y);
    pages.push(c); y = end; first = false;
  }
  return pages;
}
async function docxPages(file, scale, st) {
  await loadScript('lib/docx-preview.min.js'); await loadScript('lib/html2canvas.min.js');
  return withStage(async stage => {
    st && st('Menata halaman Word…');
    await docx.renderAsync(file, stage, stage, { inWrapper: false, breakPages: true, ignoreWidth: false, ignoreHeight: false, ignoreLastRenderedPageBreak: false, renderHeaders: true, renderFooters: true, experimental: true });
    await (document.fonts ? document.fonts.ready : null);
    const secs = [...stage.querySelectorAll('section.docx')];
    const pages = [];
    for (let i = 0; i < secs.length; i++) {
      st && st(`Merender halaman ${i + 1}/${secs.length}…`);
      const el = secs[i]; el.style.margin = '0'; el.style.boxShadow = 'none';
      const cs = getComputedStyle(el);
      const pageHpx = parseFloat(cs.minHeight) || el.offsetWidth * 1.4142;
      const full = await snap(el, scale);
      for (const c of sliceCanvas(full, Math.round(pageHpx * scale), Math.round(parseFloat(cs.paddingTop) * scale) || 0, Math.round(parseFloat(cs.paddingBottom) * scale) || 0))
        pages.push({ canvas: c, wPt: el.offsetWidth * 0.75, hPt: c.height / scale * 0.75 });
    }
    return pages;
  });
}
async function tablePages(html, scale, st) {
  await loadScript('lib/html2canvas.min.js');
  return withStage(async stage => {
    stage.innerHTML = `<style>.rk-t{font:12px Calibri,Arial,sans-serif;color:#111;padding:24px;width:max-content;max-width:2400px}.rk-t table{border-collapse:collapse}.rk-t td,.rk-t th{border:1px solid #bbb;padding:4px 8px;white-space:nowrap;vertical-align:top}.rk-t h3{font-size:14px;margin:0 0 8px}</style><div class="rk-t">${html}</div>`;
    const el = stage.querySelector('.rk-t');
    st && st('Merender tabel…');
    const full = await snap(el, scale);
    // A4 landscape, potong per tinggi halaman sesuai lebar
    const pageWpt = 842, pageHpt = 595;
    const cssW = el.offsetWidth;
    const fit = Math.min(1, (pageWpt - 40) / (cssW * 0.75));
    const sliceH = Math.floor((pageHpt - 40) / (0.75 * fit) * scale);
    const pages = [];
    for (let y = 0; y < full.height; y += sliceH) {
      const h = Math.min(sliceH, full.height - y), c = makeCanvas(full.width, h);
      c.getContext('2d').drawImage(full, 0, y, full.width, h, 0, 0, full.width, h);
      pages.push({ canvas: c, wPt: pageWpt, hPt: pageHpt, place: { x: 20, y: pageHpt - 20 - h / scale * 0.75 * fit, w: full.width / scale * 0.75 * fit, h: h / scale * 0.75 * fit } });
    }
    return pages;
  });
}
async function sheetHtml(file) {
  const wb = XLSX.read(await file.arrayBuffer(), { type: 'array' });
  return wb.SheetNames.map(n => (wb.SheetNames.length > 1 ? `<h3>${xmlEsc(n)}</h3>` : '') + XLSX.utils.sheet_to_html(wb.Sheets[n], { header: '', footer: '' }).replace(/<\/?(html|head|body|meta)[^>]*>/g, '')).join('<div style="height:20px"></div>');
}
async function pagesToPdf(pages) {
  const out = await PDFLib.PDFDocument.create();
  for (const p of pages) {
    const img = await out.embedJpg(await canvasBytes(p.canvas, 'image/jpeg', 0.9));
    const pg = out.addPage([p.wPt, p.hPt]);
    const pl = p.place || { x: 0, y: 0, w: p.wPt, h: p.hPt };
    pg.drawImage(img, { x: pl.x, y: pl.y, width: pl.w, height: pl.h });
  }
  return out;
}

// → dokumen PDF (PDFDocument pdf-lib)
const PAGE_SIZES = { a4: [595.28, 841.89], letter: [612, 792], f4: [609.45, 935.43] };
async function imageToPdfDoc(files, opts, st) {
  const out = await PDFLib.PDFDocument.create();
  for (const f of files) {
    st && st('Menyusun ' + f.name);
    let img;
    const e = extOf(f.name);
    if (e === 'jpg' || e === 'jpeg' || e === 'jfif') { try { img = await out.embedJpg(new Uint8Array(await f.arrayBuffer())); } catch { img = null; } }
    else if (e === 'png') { try { img = await out.embedPng(new Uint8Array(await f.arrayBuffer())); } catch { img = null; } }
    if (!img) { const c = await fileCanvas(f); img = hasAlpha(c) ? await out.embedPng(await canvasBytes(c, 'image/png')) : await out.embedJpg(await canvasBytes(c, 'image/jpeg', 0.92)); }
    const iw = img.width, ih = img.height;
    if (opts.pageSize === 'fit') {
      const w = iw * 0.75, h = ih * 0.75; // 96 dpi
      out.addPage([w, h]).drawImage(img, { x: 0, y: 0, width: w, height: h });
    } else {
      let [W, H] = PAGE_SIZES[opts.pageSize] || PAGE_SIZES.a4;
      if (iw > ih) [W, H] = [H, W];
      const m = opts.margin === 'none' ? 0 : 28;
      const s = Math.min((W - 2 * m) / iw, (H - 2 * m) / ih);
      const w = iw * s, h = ih * s;
      out.addPage([W, H]).drawImage(img, { x: (W - w) / 2, y: (H - h) / 2, width: w, height: h });
    }
  }
  return out;
}
async function txtToPdfDoc(text) {
  const out = await PDFLib.PDFDocument.create();
  const font = await out.embedFont(PDFLib.StandardFonts.Helvetica);
  const safe = s => [...s].map(ch => { try { font.encodeText(ch); return ch; } catch { return ch === '\t' ? '    ' : '?'; } }).join('');
  const [W, H] = PAGE_SIZES.a4, m = 56, size = 11, lh = 15, maxW = W - 2 * m;
  let page = out.addPage([W, H]), y = H - m;
  const newLine = () => { y -= lh; if (y < m) { page = out.addPage([W, H]); y = H - m - 0; } };
  for (const raw of text.replace(/\r/g, '').split('\n')) {
    const words = safe(raw.replace(/\t/g, '    ')).split(/(\s+)/);
    let line = '';
    for (const w of words) {
      const test = line + w;
      if (font.widthOfTextAtSize(test, size) > maxW && line.trim()) { page.drawText(line, { x: m, y: y - size, size, font }); newLine(); line = w.trimStart(); }
      else line = test;
    }
    page.drawText(line, { x: m, y: y - size, size, font }); newLine();
  }
  return out;
}
async function toPdfDoc(file, opts, st) {
  const k = SRC_KIND(file.name);
  if (k === 'pdf') return PDFLib.PDFDocument.load(new Uint8Array(await file.arrayBuffer()), { ignoreEncryption: true });
  if (k === 'img') return imageToPdfDoc([file], opts, st);
  if (k === 'docx') return pagesToPdf(await docxPages(file, 2, st));
  if (k === 'sheet') { await loadScript('lib/xlsx.full.min.js'); return pagesToPdf(await tablePages(await sheetHtml(file), 2, st)); }
  if (k === 'csv') { await loadScript('lib/xlsx.full.min.js'); return pagesToPdf(await tablePages(await sheetHtml(file), 2, st)); }
  if (k === 'txt') return txtToPdfDoc(await file.text());
  throw new Error('Format ini belum bisa diubah ke PDF');
}

// → gambar (array {name, blob})
async function toImages(file, fmt, opts, st) {
  const type = fmt === 'jpg' ? 'image/jpeg' : fmt === 'png' ? 'image/png' : 'image/webp';
  const k = SRC_KIND(file.name), b = baseOf(file.name), res = [];
  if (k === 'img') { const c = await fileCanvas(file); res.push({ name: `${b}.${fmt}`, blob: await canvasToBlob(type === 'image/jpeg' ? flatten(c) : c, type, 0.92) }); return res; }
  if (k === 'pdf') {
    const { doc } = await loadPdf(file);
    for (let p = 1; p <= doc.numPages; p++) {
      st && st(`Halaman ${p}/${doc.numPages}…`);
      const c = await renderPdfPage(await doc.getPage(p), opts.dpi);
      res.push({ name: `${b}-hal${String(p).padStart(2, '0')}.${fmt}`, blob: await canvasToBlob(c, type, 0.92) });
    }
    return res;
  }
  if (k === 'docx') {
    const pages = await docxPages(file, opts.dpi / 96, st);
    pages.forEach(() => 0);
    for (let i = 0; i < pages.length; i++) res.push({ name: `${b}-hal${String(i + 1).padStart(2, '0')}.${fmt}`, blob: await canvasToBlob(pages[i].canvas, type, 0.92) });
    return res;
  }
  throw new Error('Format ini belum bisa diubah ke gambar');
}

/* ================= orkestrasi ================= */
async function convertJob(files, target, opts, st) {
  const outs = [];
  const mergedName = sanitizeName(opts.mergeName || baseOf(files[0].name) + '-gabungan');
  if (opts.merge && files.length > 1 && MERGEABLE.includes(target)) {
    if (target === 'pdf') {
      const out = await PDFLib.PDFDocument.create();
      // gambar berurutan dikumpulkan agar efisien
      for (const f of files) {
        st(`Memproses ${f.name}…`);
        const d = await toPdfDoc(f, opts, st);
        const pages = await out.copyPages(d, d.getPageIndices());
        pages.forEach(p => out.addPage(p));
      }
      outs.push({ name: mergedName + '.pdf', blob: new Blob([await out.save({ useObjectStreams: true })], { type: MIME.pdf }) });
    } else if (target === 'docx') {
      let all = [];
      for (const f of files) { st(`Memproses ${f.name}…`); const bl = await toBlocks(f, opts, st); if (all.length && opts.wordMode === 'layout' || all.length && SRC_KIND(f.name) !== 'img') all.push({ t: 'br' }); all = all.concat(bl); }
      outs.push({ name: mergedName + '.docx', blob: await buildDocx(all, opts.wordMode === 'layout' ? { margin: 0 } : {}) });
    } else if (target === 'txt') {
      const parts = []; for (const f of files) { st(`Memproses ${f.name}…`); parts.push(await toText(f, opts, st)); }
      outs.push({ name: mergedName + '.txt', blob: new Blob([parts.join('\n\n')], { type: MIME.txt }) });
    }
    return outs;
  }
  for (const f of files) {
    const b = baseOf(f.name), k = SRC_KIND(f.name);
    st(`Memproses ${f.name}…`);
    if (target === 'pdf') {
      const d = await toPdfDoc(f, opts, st);
      outs.push({ name: b + '.pdf', blob: new Blob([await d.save({ useObjectStreams: true })], { type: MIME.pdf }) });
    } else if (target === 'docx') {
      let page = {};
      if (opts.wordMode === 'layout') page.margin = 0;
      if (k === 'pdf' && opts.wordMode === 'layout') {
        const { doc } = await loadPdf(f); const vp = (await doc.getPage(1)).getViewport({ scale: 1 });
        page = { w: Math.round(vp.width * 20), h: Math.round(vp.height * 20), margin: 0 };
      }
      outs.push({ name: b + '.docx', blob: await buildDocx(await toBlocks(f, opts, st), page) });
    } else if (target === 'txt') {
      outs.push({ name: b + '.txt', blob: new Blob([await toText(f, opts, st)], { type: MIME.txt }) });
    } else if (['jpg', 'png', 'webp'].includes(target)) {
      outs.push(...await toImages(f, target, opts, st));
    } else if (target === 'csv') {
      await loadScript('lib/xlsx.full.min.js');
      const wb = XLSX.read(await f.arrayBuffer(), { type: 'array' });
      wb.SheetNames.forEach(n => outs.push({ name: (wb.SheetNames.length > 1 ? `${b}-${sanitizeName(n)}` : b) + '.csv', blob: new Blob(['\ufeff' + XLSX.utils.sheet_to_csv(wb.Sheets[n])], { type: MIME.csv }) }));
    } else if (target === 'xlsx') {
      await loadScript('lib/xlsx.full.min.js');
      const wb = k === 'csv' ? XLSX.read(await f.text(), { type: 'string', raw: false }) : XLSX.read(await f.arrayBuffer(), { type: 'array' });
      outs.push({ name: b + '.xlsx', blob: new Blob([XLSX.write(wb, { bookType: 'xlsx', type: 'array' })], { type: MIME.xlsx }) });
    }
  }
  return outs;
}

/* ================= UI ================= */
const C = { files: [], outs: [] };
function cTargets() {
  if (!C.files.length) return [];
  let set = null;
  for (const f of C.files) { const t = TARGETS[SRC_KIND(f.name)] || []; set = set ? set.filter(x => t.includes(x)) : [...t]; }
  // PDF→PDF / DOCX→DOCX hanya masuk akal untuk penggabungan
  if (C.files.length < 2) set = set.filter(t => !(t === 'pdf' && SRC_KIND(C.files[0].name) === 'pdf') && !(t === 'docx' && SRC_KIND(C.files[0].name) === 'docx'));
  return set;
}
function cRender() {
  const list = $('#cList'); list.innerHTML = '';
  C.files.forEach((f, i) => {
    const k = SRC_KIND(f.name);
    const el = document.createElement('div'); el.className = 'item';
    const bad = !(TARGETS[k] || []).length;
    el.innerHTML = `<div class="thumb"></div><div class="meta"><div class="name"></div><div class="sub"><span>${fmt(f.size)}</span>${bad ? '<span class="badge err">format belum didukung</span>' : ''}</div></div><div class="right"><button class="x" data-a="up" title="Naik">↑</button><button class="x" data-a="down" title="Turun">↓</button><button class="x" data-a="del" title="Hapus">✕</button></div>`;
    $('.name', el).textContent = `${i + 1}. ${f.name}`;
    const th = $('.thumb', el);
    if (k === 'img') { const im = new Image(); im.src = URL.createObjectURL(f); th.appendChild(im); } else th.textContent = (extOf(f.name) || 'FILE').toUpperCase().slice(0, 4);
    el.querySelectorAll('.x').forEach(b => b.onclick = () => {
      const a = b.dataset.a;
      if (a === 'del') C.files.splice(i, 1);
      if (a === 'up' && i > 0) [C.files[i - 1], C.files[i]] = [C.files[i], C.files[i - 1]];
      if (a === 'down' && i < C.files.length - 1) [C.files[i + 1], C.files[i]] = [C.files[i], C.files[i + 1]];
      cRender();
    });
    list.appendChild(el);
  });
  const ts = cTargets(), sel = $('#cTarget'), prev = sel.value;
  sel.innerHTML = ts.length ? ts.map(t => `<option value="${t}">${TLABEL[t]}</option>`).join('') : '<option value="">— pilih file dulu —</option>';
  if (ts.includes(prev)) sel.value = prev;
  else if (ts.length) { const kinds = new Set(C.files.map(f => SRC_KIND(f.name))); sel.value = kinds.size === 1 && kinds.has('img') && C.files.length > 1 && ts.includes('pdf') ? 'pdf' : kinds.has('pdf') && ts.includes('docx') ? 'docx' : ts[0]; }
  const anyBad = C.files.some(f => !(TARGETS[SRC_KIND(f.name)] || []).length);
  $('#cWarn').textContent = anyBad ? 'Beberapa file belum bisa diubah di browser (mis. PPTX/PPT/DOC). Untuk PPTX → PDF, pakai "Save as PDF" di PowerPoint/Google Slides. Hapus file itu untuk lanjut.' : (C.files.length && !ts.length ? 'Kombinasi file ini tidak punya format tujuan yang sama. Proses per jenis file secara terpisah.' : '');
  $('#cRun').disabled = !ts.length || anyBad;
  $('#cSort').disabled = C.files.length < 2;
  $('#cClear').disabled = !C.files.length;
  cOptions();
}
function cOptions() {
  const t = $('#cTarget').value, kinds = new Set(C.files.map(f => SRC_KIND(f.name)));
  const show = (id, on) => $(id).classList.toggle('hidden', !on);
  const canMerge = C.files.length > 1 && MERGEABLE.includes(t);
  show('#oMerge', canMerge);
  show('#oMergeName', canMerge && $('#cMerge').checked);
  show('#oWord', t === 'docx' && (kinds.has('pdf') || kinds.has('img')));
  show('#oOcr', (t === 'docx' && $('#cWordMode').value === 'text' && (kinds.has('pdf') || kinds.has('img'))) || (t === 'txt' && (kinds.has('img') || kinds.has('pdf'))));
  show('#oPage', t === 'pdf' && kinds.has('img'));
  show('#oDpi', ['jpg', 'png', 'webp'].includes(t) && (kinds.has('pdf') || kinds.has('docx')));
  const hint = {
    docx: kinds.has('pdf') ? 'PDF → Word: teks, ukuran huruf, tebal/miring, dan gambar diambil ulang supaya bisa diedit. Tata letak yang rumit (kolom, tabel) bisa sedikit bergeser. Pilih "Tampilan sama persis" kalau yang penting tampilannya.' : kinds.has('img') ? 'Gambar → Word: teks di gambar dibaca dengan OCR (Bahasa Indonesia & Inggris) lalu jadi teks yang bisa diedit.' : '',
    pdf: kinds.has('docx') ? 'Word → PDF: halaman dirender di browser; font yang tidak ada di perangkatmu diganti font serupa.' : kinds.has('sheet') || kinds.has('csv') ? 'Tabel dirender ke halaman A4 mendatar.' : '',
    txt: '', jpg: '', png: ''
  }[t] || '';
  $('#cHint').textContent = hint;
}
function cAdd(files) { C.files.push(...files); cRender(); }
wireDrop($('#cDrop'), $('#cInput'), cAdd);
$('#cTarget').onchange = cOptions; $('#cMerge').onchange = cOptions; $('#cWordMode').onchange = cOptions;
$('#cSort').onclick = () => { C.files.sort((a, b) => a.name.localeCompare(b.name, 'id', { numeric: true })); cRender(); };
$('#cClear').onclick = () => { C.files = []; C.outs = []; $('#cOut').innerHTML = ''; $('#cZip').disabled = true; cRender(); };
$('#cRun').onclick = async () => {
  const target = $('#cTarget').value; if (!target) return;
  const opts = {
    merge: $('#cMerge').checked, mergeName: $('#cMergeName').value.trim(),
    wordMode: $('#cWordMode').value, ocr: $('#cOcr').checked,
    pageSize: $('#cPage').value, margin: $('#cMargin').value, dpi: +$('#cDpi').value
  };
  const btn = $('#cRun'); btn.disabled = true; $('#cZip').disabled = true;
  const st = t => $('#cStatus').textContent = t;
  const t0 = performance.now();
  try {
    const outs = await convertJob([...C.files], target, opts, st);
    C.outs = outs;
    const box = $('#cOut'); box.innerHTML = '';
    for (const o of outs) {
      const el = document.createElement('div'); el.className = 'item';
      const e = extOf(o.name);
      el.innerHTML = `<div class="thumb"></div><div class="meta"><div class="name"></div><div class="sub"><span>${fmt(o.blob.size)}</span><span class="badge ok">siap</span></div></div><div class="right"><button class="btn sm">Unduh</button><button class="btn sm ghost" title="Kompres file ini">Kompres</button></div>`;
      $('.name', el).textContent = o.name;
      const th = $('.thumb', el);
      if (o.blob.type.startsWith('image/')) { const im = new Image(); im.src = URL.createObjectURL(o.blob); th.appendChild(im); } else th.textContent = e.toUpperCase();
      const [dl, cp] = el.querySelectorAll('.btn');
      dl.onclick = () => download(o.blob, o.name);
      cp.onclick = () => { $$('.tab')[0].click(); addFiles([new File([o.blob], o.name, { type: o.blob.type })]); };
      box.appendChild(el);
    }
    $('#cZip').disabled = outs.length < 2;
    st(`Selesai: ${outs.length} file dalam ${((performance.now() - t0) / 1000).toFixed(1)} detik.`);
  } catch (e) {
    console.error(e); st('Gagal: ' + (e && e.message ? e.message : e));
  } finally { btn.disabled = false; }
};
$('#cZip').onclick = async () => {
  const z = new JSZip(); const used = new Set();
  for (const o of C.outs) { let n = o.name, k = 1; while (used.has(n)) n = `${baseOf(o.name)}-${k++}.${extOf(o.name)}`; used.add(n); z.file(n, o.blob); }
  download(await z.generateAsync({ type: 'blob' }), 'ringkas-konversi.zip');
};
cRender();
window.RingkasConvert = { convertJob, buildDocx };
