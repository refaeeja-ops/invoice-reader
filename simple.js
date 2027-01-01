/* قارئ الفواتير (النسخة المبسطة): قراءة الفواتير ومراجعتها واعتمادها في الإقرار مع حفظ ملفها في مجلد الوجهة. كل المعالجة داخل المتصفح ومجانية. */
(function () {
  'use strict';
  const P = window.InvoiceParse, X = window.InvoiceExport;
  const $ = id => document.getElementById(id);
  const esc = s => String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const abs = p => new URL(p, location.href).href;
  const pathOf = f => f.relPath || f.webkitRelativePath || f.name || '';
  const setProg = p => progress(p);

  if (window.pdfjsLib) pdfjsLib.GlobalWorkerOptions.workerSrc = abs('vendor/pdf.worker.min.js');
  // مكتبات القراءة (PDF و QR و Tesseract ≈ 630KB) تُحمَّل بعد ظهور الصفحة أو عند أول حاجة، فتفتح الصفحة أسرع
  const libs = () => window.loadLibs ? window.loadLibs().catch(e => console.warn(e)) : Promise.resolve();


  const toast = m => { const t = $('toast'), d = [...document.querySelectorAll('dialog[open]')].pop(), p = d || document.body; if (t.parentNode !== p) p.appendChild(t); t.textContent = m; /* داخل النافذة المفتوحة حتى لا يختفي خلفها */ t.classList.add('on'); clearTimeout(toast.h); toast.h = setTimeout(() => t.classList.remove('on'), Math.min(6000, 1800 + String(m).length * 35)); };
  const rdNow = { m: '', p: null }; // آخر خطوة قراءة ونسبتها، يعرضها «مركز الرفع»
  function status(m, err) { rdNow.m = m || ''; $('status').textContent = m || ''; $('status').classList.toggle('err', !!err); }
  function progress(p) { rdNow.p = p; $('prog').classList.toggle('on', p != null); $('barI').style.width = Math.round((p || 0) * 100) + '%'; }

  // ---------- تحويل الملف إلى صور ----------
  function loadImg(src) { return new Promise((ok, no) => { const i = new Image(); i.onload = () => ok(i); i.onerror = () => no(new Error('img')); i.src = src; }); }
  function toCanvas(img, maxSide) {
    const w = img.naturalWidth || img.width, h = img.naturalHeight || img.height;
    const r = Math.min(maxSide / Math.max(w, h), 1);
    const c = document.createElement('canvas'); c.width = Math.round(w * r); c.height = Math.round(h * r);
    const x = c.getContext('2d'); x.fillStyle = '#fff'; x.fillRect(0, 0, c.width, c.height);
    x.imageSmoothingQuality = 'high'; x.drawImage(img, 0, 0, c.width, c.height); return c;
  }
  // صفحة PDF واحدة: صورة + النص الرقمي + أماكن الكلمات (نسبة من الصفحة) لقراءة منطقة محددة بدقة
  async function renderPdfPage(doc, p) {
    const pg = await doc.getPage(p), v0 = pg.getViewport({ scale: 1 });
    const v = pg.getViewport({ scale: Math.min(3, 2200 / Math.max(v0.width, v0.height)) });
    const c = document.createElement('canvas'); c.width = Math.round(v.width); c.height = Math.round(v.height);
    const x = c.getContext('2d'); x.fillStyle = '#fff'; x.fillRect(0, 0, c.width, c.height);
    await pg.render({ canvasContext: x, viewport: v }).promise;
    let text = '', items = [];
    try {
      const tc = await pg.getTextContent(), rows = [];
      tc.items.forEach(it => {
        if (!it.str || !it.str.trim()) return;
        const y = it.transform[5], xx = it.transform[4];
        let row = rows.find(r => Math.abs(r.y - y) < Math.max(3, Math.abs(it.transform[3]) * 0.5));
        if (!row) rows.push(row = { y, parts: [] });
        row.parts.push({ x: xx, s: it.str });
        const [px, py] = v.convertToViewportPoint(xx, y), h = Math.hypot(it.transform[2], it.transform[3]) * v.scale, w = (it.width || 0) * v.scale;
        items.push({ s: it.str, x: px / c.width, y: (py - h) / c.height, w: w / c.width, h: h / c.height });
      });
      rows.sort((a, b) => b.y - a.y);
      text = rows.map(r => {
        const rtl = /[؀-ۿ]/.test(r.parts.map(p => p.s).join(''));
        r.parts.sort((a, b) => rtl ? b.x - a.x : a.x - b.x);
        return r.parts.map(p => p.s.trim()).join('  ');
      }).join('\n');
    } catch (e) { items = []; }
    return { canvas: c, text, items, n: p };
  }
  async function pdfPages(file) { await libs();
    if (!window.pdfjsLib) throw new Error('تعذّر تحميل قارئ PDF.');
    const doc = await pdfjsLib.getDocument({ data: await file.arrayBuffer() }).promise;
    const n = Math.min(doc.numPages, 5), out = [];
    for (let p = 1; p <= n; p++) out.push(await renderPdfPage(doc, p));
    if (doc.numPages > 5) out.push(await renderPdfPage(doc, doc.numPages)); // والصفحة الأخيرة (فيها غالبًا الإجمالي والضريبة)
    return { pages: out, total: doc.numPages, doc };
  }

  // ---------- رمز QR (qr.js) ----------
  // الصورة: من دقتها الأصلية. PDF: من صفحاته، ثم الصفحة التي وُجد فيها رمز لم يُقرأ (وإلا الأولى والأخيرة) بدقة أعلى. وأخيرًا القارئ القديم
  async function findQR(file, img, list, doc) {
    if (file.qr) { const z = window.QR.parse(file.qr); if (z.zatca) return z; } // قرأه الماسح من الصورة الأصلية
    let text = null; const use = r => { if (r && r.zatca) return r; if (r && r.raw && !text) text = r; return null; };
    let g;
    if (img) { const big = Math.max(img.naturalWidth, img.naturalHeight) > 2400 ? window.QR.full(img) : list[0].canvas;
      g = use(await window.QR.read(big)); if (big !== list[0].canvas) big.width = big.height = 0; if (g) return g; }
    else {
      const hit = [];
      for (let i = 0; i < list.length; i++) { const r = await window.QR.read(list[i].canvas, { quick: true }); if (g = use(r)) return g; if (r && !r.raw) hit.push(i); }
      for (const i of hit.length ? hit : [...new Set([0, list.length - 1])]) {
        try { const c = await pdfHi(doc, list[i].n); g = use(await window.QR.read(c)); c.width = c.height = 0; if (g) return g; } catch (e) { console.warn(e); }
      }
    }
    for (const p of list) if (g = use(window.QR.old(p.canvas))) return g;
    return text;
  }
  async function pdfHi(doc, n) {
    const pg = await doc.getPage(n), v0 = pg.getViewport({ scale: 1 }), v = pg.getViewport({ scale: 4000 / Math.max(v0.width, v0.height) });
    const c = document.createElement('canvas'); c.width = Math.round(v.width); c.height = Math.round(v.height);
    const x = c.getContext('2d', { willReadFrequently: true }); x.fillStyle = '#fff'; x.fillRect(0, 0, c.width, c.height);
    await pg.render({ canvasContext: x, viewport: v }).promise; return c;
  }

  // ---------- قراءة النص (Tesseract) ----------
  // نموذجان: «ara+eng» للنص العام، و«Arabic+eng» (نموذج الخط العربي) يُستدعى عند وجود أرقام هندية لأنه أدق فيها.
  const workers = {};
  let deep = false; // إعادة القراءة: كل المحاولات بدل التوقف عند أول نتيجة مقبولة
  let ocrBase = 0, ocrSpan = 1;
  let lastOcr = 0;
  async function getWorker(lang) {
    lastOcr = Date.now();
    if (workers[lang]) return workers[lang];
    status(lang === 'ara+eng' ? 'جارٍ تجهيز قارئ النص العربي والإنجليزي…' : 'جارٍ تجهيز قارئ الأرقام الهندية… (مرة واحدة فقط)');
    workers[lang] = Tesseract.createWorker(lang, 1, {
      workerPath: abs('vendor/worker.min.js'), corePath: abs('vendor/core'), langPath: abs('vendor/lang'), gzip: true, workerBlobURL: false,
      logger: m => { if (m.status === 'recognizing text') setProg(ocrBase + m.progress * ocrSpan); }
    }).then(async w => { await w.setParameters({ preserve_interword_spaces: '1' }); return w; });
    try { return await workers[lang]; } catch (e) { delete workers[lang]; throw e; }
  }
  function prep(canvas, size) {
    // تغيير الحجم بحيث يكون الضلع الأطول = size، ثم تحويل إلى رمادي
    const long = Math.max(canvas.width, canvas.height);
    const r = size ? Math.min(3, size / long) : (long < 1400 ? 1400 / long : 1);
    const c = document.createElement('canvas'); c.width = Math.round(canvas.width * r); c.height = Math.round(canvas.height * r);
    const x = c.getContext('2d', { willReadFrequently: true }); x.imageSmoothingQuality = 'high'; x.drawImage(canvas, 0, 0, c.width, c.height);
    const d = x.getImageData(0, 0, c.width, c.height), a = d.data;
    for (let i = 0; i < a.length; i += 4) { const g = 0.299 * a[i] + 0.587 * a[i + 1] + 0.114 * a[i + 2]; a[i] = a[i + 1] = a[i + 2] = g; }
    x.putImageData(d, 0, 0); return c;
  }
  // محاولات قراءة بإعدادات مختلفة؛ نتوقف عند أول نتيجة متسقة
  const PASSES = [{ size: 0, psm: '4' }, { size: 2400, psm: '6' }, { size: 1800, psm: '4' }, { size: 2400, psm: '4' }];
  const EAST_PASSES = [{ size: 2000, psm: '4' }, { size: 2800, psm: '4' }];
  const eastern = t => (t.match(/[٠-٩۰-۹]/g) || []).length >= 3;
  const quality = (r, q) => P.score(r) + (P.itemsOk(r) ? 20 : 0) - 3 * P.checks(r, q).length;
  const good = r => P.itemsOk(r) && r.invoice_number && r.total != null && r.vendor_tax_number && !P.checkVat(r.vendor_tax_number);

  async function ocrPage(canvas, q, say) {
    const runs = [];
    const add = (t, tag, lines) => { const r = P.parseInvoice(t, q), s = quality(r, q); runs.push({ t, r, s, lines: lines || [] }); return r; };
    const run = async (lang, pass) => {
      const w = await getWorker(lang);
      await w.setParameters({ tessedit_pageseg_mode: pass.psm });
      const img = prep(canvas, pass.size);
      const { data } = await w.recognize(img, {}, { text: true, blocks: true });
      const lines = ocrLines(data, img);
      let r = add(data.text, lang + ' ' + pass.size + '/' + pass.psm, lines);
      // أرقام هندية: نعيد قراءة الكلمات الرقمية بالمصنّف الخاص بها
      if (eastern(data.text) && window.EasternDigits) {
        try {
          await EasternDigits.load(abs('vendor/digits-model.json'));
          const rb = EasternDigits.rebuild(data, img);
          if (rb) { const r2 = add(rb.text, 'digits ' + lang + ' ' + pass.size, lines); if (quality(r2, q) >= quality(r, q)) r = r2; }
        } catch (e) { console.warn(e); }
      }
      return r;
    };
    for (let k = 0; k < PASSES.length; k++) {
      if (k) say(`محاولة قراءة ${k + 1} لتحسين النتيجة…`);
      ocrBase = 0.1 + 0.8 * k / (PASSES.length + EAST_PASSES.length); ocrSpan = 0.8 / (PASSES.length + EAST_PASSES.length);
      const r = await run('ara+eng', PASSES[k]);
      if (!deep && (good(r) || k >= 1)) break; // سرعة: محاولتان على الأكثر في القراءة العادية (كل المحاولات في «إعادة القراءة»)
      if (!deep && eastern(runs[0].t) && k >= 1) break; // للأرقام الهندية ننتقل للنموذج المتخصص
    }
    if (runs.some(x => eastern(x.t)) && (deep || !runs.some(x => good(x.r)))) {
      for (let k = 0; k < EAST_PASSES.length; k++) {
        say('وُجدت أرقام هندية، جارٍ قراءتها بنموذج متخصص…');
        ocrBase = 0.1 + 0.8 * (PASSES.length + k) / (PASSES.length + EAST_PASSES.length);
        const r = await run('Arabic+eng', EAST_PASSES[k]);
        if (!deep) break; // سرعة: محاولة واحدة بالنموذج المتخصص في القراءة العادية
      }
    }
    runs.sort((a, b) => b.s - a.s);
    return { best: runs[0].t, extra: runs.slice(1).map(x => x.t), lines: runs.map(x => x.lines) };
  }

  // القارئ الأساسي (ocr.js): PaddleOCR داخل المتصفح. إن لم يعمل على الجهاز نرجع إلى Tesseract أعلاه
  function turned(c, a) { const s = a % 180 !== 0, r = document.createElement('canvas'); r.width = s ? c.height : c.width; r.height = s ? c.width : c.height; const g = r.getContext('2d', { willReadFrequently: true }); g.translate(r.width / 2, r.height / 2); g.rotate(a * Math.PI / 180); g.drawImage(c, -c.width / 2, -c.height / 2); return r; }
  async function ppPage(canvas, say) {
    if (!window.PPOcr) return null;
    try {
      const read = async c => { const r = await PPOcr.read(c, v => setProg(.25 + .6 * v)); if (r.ms) console.debug("ocr ms", r.ms.join("+")); const l = r.lines || [], big = l.filter(o => o.s.length > 2); return { turn: !!r.turn, l, c, q: big.length ? big.reduce((a, o) => a + o.p, 0) / big.length : 0 }; };
      setProg(.15); let b = await read(canvas);
      if (b.turn || b.l.length > 8 && b.q < .7) { // الصفحة على جنبها أو مقلوبة
        say('الصفحة مقلوبة، جارٍ قراءتها بالاتجاه الصحيح…');
        for (const a of b.turn ? [90, 270] : [180]) { const o = await read(turned(canvas, a)); if (!o.turn && o.q > b.q + .05) { b = o; b.rot = true; } if (b.q > .85) break; }
      }
      if (b.turn || b.l.length < 5) return null;
      const f = PPOcr.fields(b.l, b.c.height / b.c.width);
      if (f._eastVat) { const v = await eastVat(b.c, f._eastVat); if (v) f.vendor_tax_number = { v, r: f._eastVat, sc: 1 }; }
      return { text: PPOcr.text(b.l), f, words: b.rot ? [] : [PPOcr.wordLines(b.l)] }; // المقلوبة: أماكن الكلمات لا تطابق الملف المحفوظ
    } catch (e) { console.warn('ocr', e); return null; }
  }
  // رقم ضريبي مطبوع بالأرقام الهندية فقط: نقرأ سطره بالنموذج العربي في Tesseract
  async function eastVat(canvas, r) {
    // القارئ يسقط أحيانًا رقمًا مكررًا من الأرقام الهندية: إن طابق الباقي موردًا مسجلًا واحدًا فقط فهو رقمه
    if (supVats && r.d && r.d.length >= 11) { const sub = (a, b) => { let i = 0; for (const c of b) if (c === a[i]) i++; return i === a.length; }, hit = [...supVats].filter(v => sub(r.d, v + '00003')); if (hit.length === 1 && !P.blockedVat(hit[0])) return hit[0] + '00003'; }
    try {
      const w = await getWorker('Arabic+eng'), k = Math.max(1, 90 / (r.h * canvas.height)), c = document.createElement('canvas'), m = 20;
      c.width = Math.round(r.w * canvas.width * k) + 2 * m; c.height = Math.round(r.h * canvas.height * k) + 2 * m;
      const g = c.getContext('2d', { willReadFrequently: true }); g.fillStyle = '#fff'; g.fillRect(0, 0, c.width, c.height); g.imageSmoothingQuality = 'high'; g.drawImage(canvas, r.x * canvas.width, r.y * canvas.height, r.w * canvas.width, r.h * canvas.height, m, m, c.width - 2 * m, c.height - 2 * m);
      await w.setParameters({ tessedit_pageseg_mode: '7' }); const img = prep(c, 0), { data } = await w.recognize(img, {}, { text: true, blocks: true }), ts = [data.text];
      if (window.EasternDigits) { await EasternDigits.load(abs('vendor/digits-model.json')); const rb = EasternDigits.rebuild(data, img); if (rb) ts.push(rb.text); }
      for (const t of ts) { const v = (P.normDigits(t).replace(/[\s.-]/g, '').match(/3\d{13}3/) || [])[0]; if (v && !P.blockedVat(v)) return v; }
    } catch (e) { console.warn(e); } return '';
  }
  // خانات القارئ الأساسي أدق من التحليل النصي لأنها تعتمد على مكان الخانة وتطابق المبالغ؛ ورمز QR يبقى الأول
  function mergeFields(d, fs) {
    const q = k => d.src[k] === 'qr', pick = k => fs.filter(f => f[k]).sort((a, b) => k === 'total' ? b[k].sc - a[k].sc : 0)[0];
    ['invoice_number', 'invoice_date', 'vendor_tax_number', 'vendor_name'].forEach(k => { const f = pick(k); if (f && !q(k)) { d[k] = f[k].v; d.src[k] = 'text'; } });
    const m = pick('total');
    if (m) { if (!q('total') && !q('tax_amount')) ['total', 'tax_amount', 'subtotal'].forEach(k => { d[k] = m[k].v; d.src[k] = 'text'; }); if (!q('total') || Math.abs(d.total - m.total.v) < .02) { d.subtotal = m.subtotal.v; if (m.discount) d.discount = m.discount.v; else if (+d.discount > 0) d.discount = null; } d.tax_rate = 15; }
    else if (!q('total') && d.total != null && d.tax_amount != null && !(Math.abs(d.total * 15 / 115 - d.tax_amount) < Math.max(.05, d.total * .002))) { d.tax_amount = null; d.tax_rate = null; d.subtotal = null; } // لا نعرض ضريبة لا تتفق مع الإجمالي
    if (!q('vendor_tax_number') && !pick('vendor_tax_number') && d.vendor_tax_number && P.checkVat(d.vendor_tax_number)) d.vendor_tax_number = '';
    if (!q('invoice_date') && !pick('invoice_date') && d.invoice_date) { const n = (Date.parse(d.invoice_date) - Date.now()) / 864e5; if (n > 40 || n < -900) d.invoice_date = ''; }
    return d;
  }

  // كلمات Tesseract مع أماكنها (نسبة من الصفحة)، سطرًا سطرًا
  function ocrLines(data, img) {
    const out = [], W = img.width, H = img.height;
    try {
      (data.blocks || []).forEach(b => (b.paragraphs || []).forEach(p => (p.lines || []).forEach(l => {
        const ws = (l.words || []).filter(w => w.text && w.text.trim() && w.bbox).map(w => ({ s: w.text, x: w.bbox.x0 / W, y: w.bbox.y0 / H, w: (w.bbox.x1 - w.bbox.x0) / W, h: (w.bbox.y1 - w.bbox.y0) / H }));
        if (ws.length) out.push(ws);
      })));
    } catch (e) { }
    return out;
  }
  // نصوص PDF: نجمع العناصر في أسطر بحسب ارتفاعها
  function pdfLines(items) {
    const rows = [];
    (items || []).slice().sort((a, b) => a.y - b.y).forEach(it => {
      const r = rows.find(r => Math.abs(r.y - it.y) < Math.max(0.004, it.h * 0.5));
      if (r) r.ws.push(it); else rows.push({ y: it.y, ws: [it] });
    });
    return rows.map(r => r.ws.sort((a, b) => a.x - b.x));
  }
  // ---------- موضع القيمة المستخرجة على الفاتورة (للمقتطع تحت الخانة) ----------
  const LOC_KEYS = ['vendor_tax_number', 'invoice_number', 'total', 'invoice_date'];
  const LOC_KW = { vendor_tax_number: /ضريب|vat|tax|trn|tin/i, invoice_number: /فاتور|invoice|inv|رقم|no\b|#/i, total: /إجمالي|اجمالي|الاجمالي|total|المستحق|المجموع|الصافي|net|grand/i, invoice_date: /تاريخ|date/i };
  const dgt = s => P.normDigits(String(s ?? '')).replace(/\D/g, '');
  const aln = s => P.normDigits(String(s ?? '')).toLowerCase().replace(/[^0-9a-z]/g, '');
  function locTargets(k, v) {
    if (v === '' || v == null) return [];
    if (k === 'vendor_tax_number') { const d = dgt(v); return d.length >= 10 ? [d] : []; }
    if (k === 'invoice_number') { const a = aln(v); return a ? [a] : []; }
    if (k === 'total') { const n = +n2(v); if (!isFinite(n) || n <= 0) return []; const t = [dgt(n.toFixed(2))]; if (Number.isInteger(n)) t.push(String(n)); if (Math.round(n * 10) === n * 10) t.push(dgt(n.toFixed(1))); return t; }
    if (k === 'invoice_date') {
      const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(v); if (!m) return [];
      const [, y, mo, d] = m, a = [y + mo + d, d + mo + y, mo + d + y, d + mo + y.slice(2), y.slice(2) + mo + d, (+d) + '' + (+mo) + y, y + (+mo) + (+d), (+mo) + '' + (+d) + y];
      return [...new Set(a)];
    }
    return [];
  }
  function locHit(k, ts, span) {
    const d = dgt(span), a = aln(span);
    if (k === 'vendor_tax_number') return ts.some(t => d.includes(t));
    if (k === 'invoice_number') return ts.some(t => a === t || d === t || (t.length >= 4 && a.includes(t)));
    return ts.some(t => d === t); // المبلغ والتاريخ: تطابق تام للأرقام
  }
  // pagesLines: [[سطر من كلمات {s,x,y,w,h}] لكل صفحة] (قد تتعدد محاولات القراءة للصفحة الواحدة)
  function locate(k, v, pagesLines) {
    const ts = locTargets(k, v); if (!ts.length) return null;
    let best = null;
    pagesLines.forEach((sets, pg) => sets.forEach((lines, si) => lines.forEach((ws, li) => {
      const kw = LOC_KW[k].test(ws.map(w => w.s).join(' '));
      for (let i = 0; i < ws.length; i++) {
        let span = '';
        for (let j = i; j < Math.min(ws.length, i + 6); j++) {
          span += ' ' + ws[j].s;
          if (!locHit(k, ts, span)) continue;
          const sc = (kw ? 10 : 0) - (j - i) - si * 0.5 + (k === 'total' ? pg + li * 0.001 : -(pg + li * 0.001));
          if (!best || sc > best.sc) {
            const g = ws.slice(i, j + 1), x0 = Math.min(...g.map(w => w.x)), y0 = Math.min(...g.map(w => w.y));
            best = { sc, pg, x: x0, y: y0, w: Math.max(...g.map(w => w.x + w.w)) - x0, h: Math.max(...g.map(w => w.y + w.h)) - y0 };
          }
          break;
        }
      }
    })));
    if (!best || !(best.w > 0 && best.h > 0)) return null;
    const r = n => Math.round(n * 10000) / 10000;
    return { pg: best.pg, x: r(best.x), y: r(best.y), w: r(best.w), h: r(best.h) };
  }
  function locAll(x, pagesLines) {
    const loc = {};
    LOC_KEYS.forEach(k => { try { const r = locate(k, x[k], pagesLines); if (r) loc[k] = r; } catch (e) { } });
    return loc;
  }

  // ---------- الاتصال بالإقرار: كل الطلبات تمر من هنا (مهلة، ورسالة واضحة، وإعادة محاولة مرة إن كان الإقرار مشغولًا) ----------
  // البريد والرمز داخل الطلب نفسه (POST) لا في الرابط، حتى لا يُحفظا في سجل المتصفح
  // طلب واحد عند فتح التطبيق (القوالب + المشاريع + الموردون) بدل ثلاثة، متى كان كود الإقرار يدعمه
  const BOOT_VER = 20261209, BOOT_ACTS = { zonesGet: 1, projects: 1, sup: 1 }, bootUsed = {}; let bootP = null, tgtInfo = null; // tgtInfo: الإقرار {ok,name,url,error}
  const setTok = () => { try { const t = JSON.parse(sessionStorage.getItem('invoice-simple-set-tok') || 'null'); return t && t.until > Date.now() ? t.tok : ''; } catch { return ''; } };
  // ⏱ قياس سرعة الاتصال بالإقرار (على هذا الجهاز فقط): آخر 300 طلب. «⋯ المزيد» ← «⏱ سرعة الاتصال»
  const SPDK = 'invoice-speed-log-v1';
  function spdLog(a, ms, j, body) { try { const L = JSON.parse(localStorage.getItem(SPDK) || '[]'), n = Array.isArray(body && body.items) ? body.items.length : 1;
    L.push([Date.now(), String(a || ''), Math.round(ms), j && typeof j.srvMs === 'number' ? j.srvMs : null, n]); localStorage.setItem(SPDK, JSON.stringify(L.slice(-300))); } catch { } }
  async function gsPost(body, opt) {
    opt = opt || {}; const cfg = opt.cfg || gs || {};
    if ((!opt.cfg || (gs && opt.cfg.email === gs.email && opt.cfg.token === gs.token)) && body && BOOT_ACTS[body.action] && !bootUsed[body.action] && performance.now() < 30000 && +(localStorage.getItem('invoice-simple-srvver') || 0) >= BOOT_VER) {
      bootUsed[body.action] = 1; if (!bootP) bootP = gsPost({ action: 'boot' }, { ms: 60000, noRetry: true }).catch(() => null);
      const j = await bootP; if (j && j.tgt) { tgtInfo = Object.assign({}, j.tgt, { url: '' }); try { nvSync(); } catch { } } if (j && j.boot && j.parts && j.parts[body.action]) return j.parts[body.action];
    }
    if (!navigator.onLine) throw new Error('لا يوجد اتصال بالإنترنت: سيتم ذلك عند عودة الاتصال'); // دون اتصال: نفشل فورًا بدل الانتظار
    const stok = setTok(); if (stok) body = Object.assign({ stok }, body);
    if (body && /^(invAdd|invAddMany|fiApproveMany)$/.test(body.action || '') && !body.fdev) { const fd = (() => { try { return flDev(); } catch { return null; } })(); if (fd) body = Object.assign({ fdev: fd }, body); } // 🗂 سجل الملفات: الجهاز
    for (let i = 0; ; i++) {
      const ctl = new AbortController(), tm = setTimeout(() => ctl.abort(), opt.ms || 90000);
      let j; const t0 = performance.now();
      try {
        const r = await fetch(GURL, { method: 'POST', body: JSON.stringify({ email: cfg.email, token: cfg.token, ...body }), redirect: 'follow', signal: ctl.signal });
        try { j = await r.json(); } catch { throw new Error(opt.bad || 'رد غير متوقع من الإقرار. تحقق من الاتصال'); }
        spdLog(body.action, performance.now() - t0, j, body);
      } catch (e) {
        if (e && e.name === 'AbortError') throw new Error('انتهت مهلة الاتصال بالإقرار. تحقق من الإنترنت ثم أعد المحاولة');
        if (e instanceof TypeError) throw new Error(navigator.onLine ? 'تعذّر الوصول إلى الإقرار مع أن الإنترنت يعمل: غالبًا كود الإقرار المنشور قديم أو فيه خطأ (الصق Code.gs الجديد وانشر New version)، أو بريدك غير مسموح له. أعد المحاولة بعد قليل' : 'لا يوجد اتصال بالإنترنت');
        throw e;
      } finally { clearTimeout(tm); }
      if (j && j.busy && !opt.noRetry && i < 1) { await new Promise(ok => setTimeout(ok, 4000)); continue; }
      return j;
    }
  }

  // ---------- القراءة السحابية (Gemini المجاني عبر الإقرار) ----------
  // الصور تُرسل إلى سكربت الإقرار، وهو يرسلها إلى Gemini بالمفتاح المحفوظ عنده. إن تعذّرت نرجع للقراءة داخل المتصفح.
  const AIK = 'invoice-simple-ai-v2'; // القراءة السحابية (Gemini) متوقفة افتراضيًا بطلب المستخدم 9 ديسمبر، وتعمل فقط إذا شغّلها من «الإعداد»
  const ai = { off: false, state: '', model: '', pauseUntil: 0, n: 0 };
  // متى يُستعمل الذكاء الاصطناعي (قرار المستخدم 16 ديسمبر): ask عند الطلب فقط (الافتراضي، الأسرع) / miss تلقائيًا للفواتير الناقصة / all كل الفواتير
  // الزران «✨ اقرأها بالذكاء الاصطناعي» و«✨ حسّن القالب بالذكاء الاصطناعي» يعملان في كل الحالات
  const AIM = 'invoice-simple-ai-mode-v1';
  ai.off = false; ai.mode = 'ask'; try { const m = localStorage.getItem(AIM); if (/^(ask|miss|all)$/.test(m || '')) ai.mode = m; localStorage.removeItem('invoice-simple-ai-v1'); } catch { }
  const aiReady = () => navigator.onLine && !ai.off && gs && GURL && ai.state !== 'nokey' && ai.state !== 'old' && ai.state !== 'badkey' && Date.now() >= ai.pauseUntil;
  const aiAuto = () => ai.mode === 'all' && aiReady(); // القراءة التلقائية لكل فاتورة
  const AI_MN = { ask: 'عند الطلب فقط', miss: 'تلقائيًا للفواتير الناقصة', all: 'كل الفواتير' };
  function jpeg64(c, max) {
    const r = Math.min(1, max / Math.max(c.width, c.height));
    let t = c; if (r < 1) { t = document.createElement('canvas'); t.width = Math.round(c.width * r); t.height = Math.round(c.height * r); const g = t.getContext('2d'); g.imageSmoothingQuality = 'high'; g.drawImage(c, 0, 0, t.width, t.height); }
    return t.toDataURL('image/jpeg', 0.85).split(',')[1];
  }
  let aiWarned = false;
  const AI_LOC = ['invoice_number', 'invoice_date', 'total', 'tax_amount', 'vendor_name', 'vendor_tax_number'];
  async function aiRead(list, q, text, opt) {
    opt = opt || {};
    const body = { email: gs.email, token: gs.token, action: 'ai', pages: list.map(p => ({ mime: 'image/jpeg', data: jpeg64(p.canvas, 2000) })) };
    if (text) body.text = text.slice(0, 20000);
    if (opt.tier) body.tier = opt.tier;
    if (opt.hint) body.hint = opt.hint;
    if (opt.fp) body.fp = 1; // اقتراح بصمة المورد (معالج القالب)
    const j = await gsPost(body, { ms: 60000, noRetry: true });
    if (j && j.ok && !j.data) { ai.state = 'old'; drawSync(); throw new Error('old'); }
    if (!j || !j.ok) {
      const c = j && j.code;
      if (c === 'nokey' || c === 'badkey') { ai.state = c; drawSync(); }
      else if (c === 'limit') { ai.state = 'limit'; ai.pauseUntil = Date.now() + 60000; drawSync(); }
      throw new Error((j && j.error) || 'cloud');
    }
    ai.state = 'ok'; ai.model = j.model || ''; ai.n++;
    const a = j.data || {}, d = P.parseInvoice('', q); // نبدأ بقيم رمز QR (أدق مصدر) ثم نكمل من القراءة السحابية
    const num = v => { if (v === '' || v == null) return null; const n = +P.normDigits(String(v)).replace(/[٬,\s]/g, '').replace('٫', '.'); return isFinite(n) ? n : null; };
    const set = (k, v) => { if (v === '' || v == null) return; if (d[k] === '' || d[k] == null) { d[k] = v; d.src[k] = 'ai'; } };
    let vat = P.normDigits(String(a.vendor_tax_number || '')).replace(/\D/g, '');
    if (vat && P.blockedVat(vat)) vat = '';
    set('vendor_tax_number', vat); set('vendor_name', String(a.vendor_name || '').trim().slice(0, 120));
    set('invoice_number', P.normDigits(String(a.invoice_number || '')).trim().slice(0, 60));
    set('invoice_date', /^\d{4}-\d{2}-\d{2}$/.test(a.invoice_date || '') ? a.invoice_date : '');
    ['total', 'tax_amount', 'subtotal'].forEach(k => set(k, num(a[k])));
    set('payment_method', String(a.payment_method || '').trim()); set('customer_name', String(a.customer_name || '').trim().slice(0, 80)); set('currency', String(a.currency || '').trim());
    d.items = (Array.isArray(a.items) ? a.items : []).map(it => ({ description: String(it.description || ''), quantity: num(it.quantity), unit_price: num(it.unit_price), total: num(it.total) }));
    const loc = {};
    (Array.isArray(a.boxes) ? a.boxes : []).forEach(b => {
      if (!b || !AI_LOC.includes(b.field) || loc[b.field]) return;
      const pg = b.page | 0, bx = b.box_2d; if (pg < 0 || pg >= list.length || !Array.isArray(bx) || bx.length !== 4) return;
      const [y0, x0, y1, x1] = bx.map(v => Math.max(0, Math.min(1000, +v || 0)) / 1000); if (!(x1 > x0 && y1 > y0)) return;
      const pad = 0.004, r = v => Math.round(v * 10000) / 10000;
      loc[b.field] = { pg, x: r(Math.max(0, x0 - pad)), y: r(Math.max(0, y0 - pad)), w: r(Math.min(1, x1 + pad) - Math.max(0, x0 - pad)), h: r(Math.min(1, y1 + pad) - Math.max(0, y0 - pad)) };
    });
    d._loc = loc; d._via = 'ai'; d._model = j.model || ''; d._tier = opt.tier || 'best';
    d._fp = String(a.vendor_fingerprint || '').replace(/\s+/g, ' ').trim().slice(0, 60);
    return d;
  }
  // أماكن القالب نصًا يفهمه النموذج: box_2d [ymin, xmin, ymax, xmax] من 0 إلى 1000
  function tplHint(t) {
    const L = { invoice_number: 'invoice_number', invoice_date: 'invoice_date', total: 'total', tax_amount: 'tax_amount', vendor_name: 'vendor_name', vendor_tax_number: 'vendor_tax_number', payment_method: 'payment_method' };
    return Object.entries((t && t.fields) || {}).filter(([k]) => L[k]).map(([k, r]) => `${k}: page ${r.pg}, box_2d [${[r.y, r.x, r.y + r.h, r.x + r.w].map(v => Math.round(Math.max(0, Math.min(1, v)) * 1000)).join(', ')}]`).join('; ');
  }
  // قراءة النموذج الأخف تُقبل فقط إن كانت كاملة ومتسقة، وإلا يعيد النموذج الأدق القراءة ويصحح القالب
  const aiWeak = (d, q) => !d.invoice_number || !d.invoice_date || d.total == null || d.total === '' || !d.vendor_tax_number || P.checks(d, q).length > 0;
  async function aiSmart(list, q, text, say) {
    const qv = q ? P.normDigits(String(q.vat_number || '')).replace(/\D/g, '') : '';
    const tk = qv.length === 15 && zones['vat:' + qv] && Object.keys(zones['vat:' + qv].fields || {}).length ? 'vat:' + qv : '';
    if (tk) {
      say('جارٍ القراءة السحابية بمساعدة قالب المورد…');
      try { const d = await aiRead(list, q, text, { tier: 'light', hint: tplHint(zones[tk]) }); if (!aiWeak(d, q)) return d; }
      catch (e) { if (!aiReady()) throw e; }
      say('القراءة ناقصة، جارٍ القراءة بالنموذج الأدق وتصحيح القالب…');
      const d = await aiRead(list, q, text, { tier: 'best' }); d._fix = true; return d;
    }
    return aiRead(list, q, text, { tier: 'best' });
  }
  // النموذج الأدق ينشئ قالب المورد الجديد أو يصحح أماكنه التي حددها الذكاء السحابي (لا يمس ما حدده المستخدم بيده)
  const sameV = (k, a, b) => { if (blank(a) || blank(b)) return false;
    if (k === 'total' || k === 'tax_amount') return Math.abs(+n2(a) - +n2(b)) < 0.01;
    if (k === 'vendor_tax_number' || k === 'invoice_date') return dgt(a) === dgt(b);
    if (k === 'vendor_name') return nameKey(a).length >= 2 && nameKey(a) === nameKey(b);
    const A = aln(a) || nameKey(a); return !!A && A === (aln(b) || nameKey(b)); };
  function aiTemplate(x, d, n, force) {
    if (d._via !== 'ai' || d._tier !== 'best' || !d._loc) return '';
    const key = zoneFor(x) || vendorKey(x); if (!key) return '';
    const t0 = zones[key], fresh = !t0 || !Object.keys(t0.fields || {}).length;
    // بالزر: نعتمد فقط الأماكن التي قرأ منها النموذج نفس القيمة الموجودة في الفاتورة (بعد مراجعتك)
    const ks = Object.keys(d._loc).filter(k => !blank(x[k]) && !(k === 'vendor_tax_number' && P.blockedVat(x[k])) && (!force || sameV(k, d[k], x[k])));
    if (!ks.length) return '';
    const t = zones[key] = t0 || { fields: {} }; t.fields = t.fields || {};
    let ch = 0;
    ks.forEach(k => {
      const f = t.fields[k]; if (f && !f.ai && !force) return; // مكان حدده المستخدم: لا نغيّره تلقائيًا
      if (f && !fresh && !d._fix && !force) return; // قالب سليم: لا نعدّله إلا إن احتاج تصحيحًا
      const r = d._loc[k];
      t.fields[k] = { pg: pgFor(k, r.pg, n), x: +r.x.toFixed(4), y: +r.y.toFixed(4), w: +r.w.toFixed(4), h: +r.h.toFixed(4), ai: 1 }; ch++;
    });
    if (!ch) return '';
    Object.assign(t, { name: x.vendor_name || t.name || '', vat: vatOf(x) || t.vat || '', nameKey: nameKey(x.vendor_name) || t.nameKey || '', at: new Date().toISOString() });
    saveZones(); zMark(key);
    return force ? { key, ks: ks.filter(k => t.fields[k] && t.fields[k].ai) } : fresh ? 'new' : 'fix';
  }
  // ---------- ✨ الذكاء الاصطناعي عند الطلب لفاتورة واحدة (قرار المستخدم 16 ديسمبر) ----------
  // يملأ الخانات الفارغة فقط، والخانة التي تختلف فيها قراءته عن القراءة الحالية تظهر بالأحمر لتختار. ما كتبته بيدك وما جاء من رمز QR لا يتغير
  const AI_REQ = ['invoice_number', 'invoice_date', 'total', 'tax_amount', 'vendor_name', 'vendor_tax_number'];
  const aiMissing = x => AI_REQ.some(k => blank(x[k]) || (k === 'vendor_tax_number' && !vatShort(x[k])));
  const ai1 = new Set(); let aiQ = Promise.resolve();
  async function aiPages(id, x) { const rec = await getRec(id, x); if (!rec || !(rec.pages || []).length) return null;
    const c = { rec, pages: rec.pages, src: [] }, n = Math.min(5, rec.pages.length), pl = []; for (let i = 0; i < n; i++) pl.push(await loadSrc(c, i)); return pl; }
  function aiMerge(x, d) { let filled = 0, diff = 0;
    F.forEach(([k]) => {
      if (locked(x, k) || (x.edited && x.edited[k])) return;
      let v = d[k]; if (k === 'payment_method') v = payNorm(v); if (blank(v) || (k === 'vendor_tax_number' && P.blockedVat(v))) return;
      if (blank(x[k])) { x[k] = v; if (x.zsrc) delete x.zsrc[k]; filled++; return; }
      if ((k === 'vendor_name' && regOf(x)) || (x.qr_raw && k !== 'invoice_number')) return; // اسم المورد المسجل وقيم رمز QR لا تُقارن
      if (!misSame(k, v, x[k])) { (x.mis = x.mis || {})[k] = { ai: v, tpl: x[k], cur: 1 }; diff++; }
    });
    x.loc = Object.assign({}, x.loc || {}, d._loc || {}); return { filled, diff }; }
  const aiErrMsg = () => ai.state === 'limit' ? 'انتهت الحصة المجانية للذكاء الاصطناعي مؤقتًا. حاول بعد دقيقة' : ai.state === 'nokey' || ai.state === 'badkey' ? 'الذكاء الاصطناعي غير مفعل في الإقرار: ضع مفتاح Gemini المجاني من «⚙ الذكاء الاصطناعي» تحت منطقة الرفع' : ai.state === 'old' ? 'حدّث كود الإقرار (Code.gs) ثم أعد المحاولة' : 'تعذّرت القراءة بالذكاء الاصطناعي. حاول مرة أخرى';
  async function aiOne(id, auto) {
    let x = list.find(y => y.id === id); if (!x || ai1.has(id) || x.verified || upl(x)) return;
    if (!gs || !GURL) { if (!auto) toast('اربط التطبيق بالإقرار أولًا'); return; }
    if (!navigator.onLine) { if (!auto) toast('لا يوجد اتصال بالإنترنت'); return; }
    if (auto && !aiReady()) return;
    ai1.add(id); if (ipd.open && ipd.cur === id) ipdDraw(true);
    try {
      if (!auto) ai.pauseUntil = 0;
      const pl = await aiPages(id, x); if (!pl) { if (!auto) toast('لا توجد صورة لهذه الفاتورة'); return; }
      const d = await aiRead(pl, null, '', { tier: 'best' });
      x = list.find(y => y.id === id); if (!x || x.verified || upl(x)) return; // حُذفت أو اعتُمدت أثناء القراءة
      const r = aiMerge(x, d); x.aiAt = new Date().toISOString(); save(); draw(); if (ipd.open) ipdDraw(true);
      if (!auto) toast(r.filled || r.diff ? `✨ الذكاء الاصطناعي: ${r.filled ? `ملأ ${r.filled} خانة فارغة` : ''}${r.filled && r.diff ? '، و' : ''}${r.diff ? `اختلف في ${r.diff} خانة: اختر القيمة الصحيحة (الخانات الحمراء)` : ''}` : '✨ قرأها الذكاء الاصطناعي: لا خانات جديدة، والقراءة مطابقة');
    } catch (e) { console.warn('ai1', e); if (!auto) toast(aiErrMsg()); }
    finally { ai1.delete(id); if (ipd.open && ipd.cur === id) ipdDraw(true); }
  }
  function aiMissQ(x) { if (ai.mode !== 'miss' || !x || !aiMissing(x)) return; const id = x.id; aiQ = aiQ.then(() => aiOne(id, true)).catch(() => { }); } // واحدة بعد الأخرى في الخلفية، والقراءة داخل الجهاز لا تنتظرها
  // زر «تحديث القالب بالذكاء السحابي»: النموذج الأدق يقرأ الفاتورة ويحدد أماكن خاناتها في قالب المورد
  async function aiTplUpdate(id, btn) {
    const x = list.find(y => y.id === id); if (!x) return;
    if (!gs || !GURL) { toast('اربط التطبيق بالإقرار أولًا (قسم «قوالب الموردين»)'); return; }
    const old = btn && btn.textContent; if (btn) { btn.disabled = true; btn.textContent = '✨ جارٍ تحديث القالب…'; }
    try {
      const rec = await getRec(id, x); if (!rec || !(rec.pages || []).length) { toast('لا توجد صورة لهذه الفاتورة'); return; }
      const c = { rec, pages: rec.pages, src: [] }, n = Math.min(5, rec.pages.length), pl = [];
      for (let i = 0; i < n; i++) pl.push(await loadSrc(c, i));
      ai.pauseUntil = 0;
      const d = await aiRead(pl, null, '', { tier: 'best' });
      let filled = 0;
      F.forEach(([k]) => { if (blank(x[k]) && !blank(d[k]) && !(k === 'vendor_tax_number' && P.blockedVat(d[k]))) { x[k] = k === 'payment_method' ? payNorm(d[k]) : d[k]; filled++; } });
      const r = aiTemplate(x, d, n, true);
      x.loc = Object.assign({}, x.loc || {}, d._loc || {}); save();
      if (!r || !r.ks.length) { toast('لم يجد الذكاء السحابي أماكن تطابق قيم هذه الفاتورة. استخدم «تحديث القالب يدويًا»'); draw(); if (ipd.open) ipdDraw(); return; }
      const others = list.filter(y => y !== x && zoneFor(y) === r.key).length;
      if (others) rrS[x.id] = { state: 'offer', key: r.key, ks: r.ks };
      draw(); if (ipd.open) ipdDraw();
      toast(`✨ حُدّث القالب: ${r.ks.map(label).join('، ')}${filled ? ` · وأُكملت ${filled} خانة ناقصة` : ''}`);
    } catch (e) { console.warn(e); toast(ai.state === 'limit' ? 'انتهت الحصة المجانية مؤقتًا، حاول بعد دقيقة' : 'تعذّر تحديث القالب بالذكاء السحابي'); }
    finally { if (btn && document.contains(btn)) { btn.disabled = false; btn.textContent = old; } }
  }

  // ---------- معالجة فاتورة واحدة ----------
  async function processFile(file, say) {
    await libs();
    const isPdf = file.type === 'application/pdf' || /\.pdf$/i.test(file.name || '');
    let list, img = null, doc = null;
    if (isPdf) { const r = await pdfPages(file); list = r.pages; doc = r.doc; if (r.total > 6) toast(`ستُقرأ أول 5 صفحات والصفحة الأخيرة (${r.total})`); }
    else {
      const url = URL.createObjectURL(file);
      try { img = await loadImg(url); list = [{ canvas: toCanvas(img, 2400), text: '' }]; } finally { URL.revokeObjectURL(url); }
    }
    say('جارٍ البحث عن رمز QR الضريبي…'); setProg(0.06);
    const qr = await findQR(file, img, list, doc), q = qr && qr.zatca, qRaw = qr && qr.raw; img = null;
    const fin = d => { d.qr_raw = qRaw || ''; d._qr = q; d.file = pathOf(file) || 'صورة من الكاميرا'; d.file_name = file.name || ''; return d; };
    const hasText = list.every(p => (p.text || '').replace(/\s/g, '').length >= 40);
    let local = null;
    if (hasText) { // ملف PDF رقمي: القراءة المحلية فورية، ونستخدم السحابة فقط إن كانت ناقصة
      const t = list.map(p => p.text).join('\n\n'); local = P.parseInvoice(t, q); local._raw = t.slice(0, 20000);
      if (good(local) || !aiAuto()) return { d: fin(local), pages: list.map(p => toUrl(p.canvas)), src: list, plines: list.map(p => [pdfLines(p.items)]) };
    }
    if (aiAuto()) {
      say('جارٍ القراءة السحابية…'); setProg(0.3);
      try {
        const d = await aiSmart(list, q, hasText ? list.map(p => p.text).join('\n\n') : '', say);
        if (local) Object.keys(local).forEach(k => { if (k !== 'items' && k !== 'src' && k[0] !== '_' && (d[k] === '' || d[k] == null) && local[k] !== '' && local[k] != null) { d[k] = local[k]; d.src[k] = local.src[k]; } });
        d._raw = local ? local._raw : '';
        setProg(0.95);
        return { d: fin(d), pages: list.map(p => toUrl(p.canvas)), src: list, plines: hasText ? list.map(p => [pdfLines(p.items)]) : list.map(() => []) };
      } catch (e) {
        console.warn('cloud', e);
        if (!aiWarned) { aiWarned = true; toast(ai.state === 'limit' ? 'انتهت حصة القراءة السحابية مؤقتًا: القراءة داخل المتصفح' : 'تعذّرت القراءة السحابية: القراءة داخل المتصفح'); }
      }
    }
    if (local) return { d: fin(local), pages: list.map(p => toUrl(p.canvas)), src: list, plines: list.map(p => [pdfLines(p.items)]) };
    // قراءة سريعة: رمز QR الضريبي يعطي المورد والتاريخ والمبالغ، وقالب المورد يعطي رقم الفاتورة من مكانه، فلا حاجة لقراءة الصفحة كاملة
    if (q && !deep) { const d0 = P.parseInvoice('', q), zk = zoneFor({ vendor_tax_number: d0.vendor_tax_number || '', vendor_name: d0.vendor_name || '' });
      if (zk && zones[zk] && zones[zk].fields && zones[zk].fields.invoice_number) { say('رمز QR وقالب المورد: قراءة سريعة…'); d0._raw = ''; return { d: fin(d0), pages: list.map(p => toUrl(p.canvas)), src: list, plines: list.map(() => []) }; } }
    const texts = [], extras = [], plines = [], fs = [];
    for (let i = 0; i < list.length; i++) {
      const p = list[i];
      if ((p.text || '').replace(/\s/g, '').length >= 40) { texts.push(p.text); plines.push([pdfLines(p.items)]); continue; }
      if (q && !deep && i > 0) { texts.push(''); plines.push([]); continue; } // مع رمز QR تكفي قراءة الصفحة الأولى (المبالغ والمورد من الرمز)
      say(list.length > 1 ? `جارٍ قراءة الصفحة ${i + 1} من ${list.length}…` : 'جارٍ قراءة نص الفاتورة…');
      const b = await ppPage(p.canvas, say);
      if (b) { fs.push(b.f); if (!deep) { texts.push(b.text); plines.push(b.words); continue; } }
      const o = await ocrPage(p.canvas, q, say);
      if (b) { texts.push(b.text); plines.push(b.words); if (list.length === 1) extras.push(o.best, ...o.extra); continue; }
      texts.push(o.best); plines.push(o.lines || []); if (list.length === 1) extras.push(...o.extra);
    }
    const raw = texts.join('\n\n');
    const d = P.parseInvoice(raw, q); if (fs.length) mergeFields(d, fs);
    extras.forEach(t => { // ملء الحقول الناقصة من المحاولات الأخرى
      const o = P.parseInvoice(t, q);
      Object.keys(o).forEach(k => { if (k !== 'items' && k !== 'src' && k[0] !== '_' && (d[k] === '' || d[k] == null) && o[k] !== '' && o[k] != null) { d[k] = o[k]; d.src[k] = o.src[k]; } });
    });
    // اسم المورّد: نختار أنظف مرشّح من كل المحاولات (أكثر حروفًا وأقل رموزًا)
    if (d.src.vendor_name !== 'qr' && !fs.some(f => f.vendor_name)) {
      const clean = v => { v = v || ''; return (v.match(/[A-Za-z\u0621-\u064A]/g) || []).length - 3 * (v.match(/[^A-Za-z\u0621-\u064A\u064B-\u0652\s&'.-]/g) || []).length - 2 * (v.match(/(^|\s)\S(?=\s|$)/g) || []).length; };
      const cands = [d.vendor_name, ...extras.map(t => P.parseInvoice(t, q).vendor_name)].filter(Boolean);
      const v = cands.sort((a, b) => clean(b) - clean(a))[0]; if (v) d.vendor_name = v;
    }
    d.qr_raw = qRaw || ''; d._qr = q; d._raw = raw.slice(0, 20000);
    d.file = pathOf(file) || 'صورة من الكاميرا'; d.file_name = file.name || '';
    return { d, pages: list.map(p => toUrl(p.canvas)), src: list, plines };
  }
  function toUrl(c) { // صورة للعرض فقط، بحجم أصغر لتوفير الذاكرة
    const r = Math.min(1, 1600 / Math.max(c.width, c.height));
    if (r === 1) return c.toDataURL('image/jpeg', 0.82);
    const s = document.createElement('canvas'); s.width = Math.round(c.width * r); s.height = Math.round(c.height * r);
    s.getContext('2d').drawImage(c, 0, 0, s.width, s.height); return s.toDataURL('image/jpeg', 0.82);
  }


  // ---------- الحفظ: البيانات في localStorage، والصور والملف الأصلي في IndexedDB ----------
  const KEY = 'invoice-simple-v1';
  // حالة لوحة المراجعة (الجدول)
  const mf = { id: null, ks: [], i: 0, v: null, d: {}, skip: {} }; // لوحة «✍️ أكمل الخانات الناقصة»
  const ipd = { pend: new Set(), chain: Promise.resolve(), open: false, cur: null, tab: 'rev', filt: '', q: '', v: null, vid: null, k: '', armed: false, busy: false, rej: null, mode: 'brw' };
  let list = [];
  var listBad = false; try { list = JSON.parse(localStorage.getItem(KEY)) || []; } catch { list = []; listBad = true; }
  const TK = 'invoice-simple-trash-v1';
  let trash; try { trash = JSON.parse(localStorage.getItem(TK)) || []; } catch { trash = []; listBad = true; }
  const saveTrash = () => { try { localStorage.setItem(TK, ser(trash)); } catch { saveFail(); } try { flSoon(); } catch { } };
  // النص الخام للقراءة (_raw، حتى 20 ألف حرف لكل فاتورة) لا يُحتاج بعد القراءة: لا يُحفظ في ذاكرة المتصفح (كان يملؤها)
  function ser(a) { return JSON.stringify(a, (k, v) => k === '_raw' ? undefined : v); }
  // فشل الحفظ (ذاكرة المتصفح ممتلئة): تنبيه واضح مرة في كل فتح، ولا يُحذف أي ملف فاتورة من الجهاز في التنظيف حتى ينجح الحفظ
  var saveBad = 0, saveWarned = false;
  function saveFail() { saveBad = Date.now(); if (saveWarned) { toast('⚠ لم يُحفظ آخر تغيير: ذاكرة المتصفح ممتلئة'); return; } saveWarned = true;
    setTimeout(() => { try { alertBox('⚠ ذاكرة المتصفح ممتلئة، فلم يُحفظ آخر تغيير على هذا الجهاز. لا تُغلق الصفحة قبل أن ترفع الفواتير المعتمدة إلى الإقرار، واحذف نهائيًا ما لا تحتاجه من «🗑 الفواتير المحذوفة». لا تُضف فواتير جديدة الآن.'); } catch (e) { toast('⚠ ذاكرة المتصفح ممتلئة: لم يُحفظ آخر تغيير'); } }, 0); }
  const trOpen = {}; let trAsk = null, delAsk = null;
  let saveT = 0, dupIdx = null;
  const save = () => { clearTimeout(saveT); saveT = 0; dupIdx = null; memoReset(); try { localStorage.setItem(KEY, ser(list)); saveBad = 0; } catch { saveFail(); } devSoon(); try { upSoon(); } catch { } try { memDraw(); } catch { } try { flSoon(); } catch { } };
  // بعد كل تغيير يخبر الجهاز الإقرار بعدد فواتيره غير المرفوعة (بعد 5 ثوانٍ، ولا يُرسل إن لم يتغير شيء)، أيًّا كان التبويب المفتوح
  function devSoon() { clearTimeout(devSoon.t); devSoon.t = setTimeout(() => { try { hmDevSync(false); } catch { } }, 5000); }
  // أثناء الكتابة في الخانات: الحفظ بعد توقف الكتابة بثلث ثانية (وفورًا عند إغلاق الصفحة أو الانتقال لتطبيق آخر)
  const saveSoon = () => { dupIdx = null; memoReset(); clearTimeout(saveT); saveT = setTimeout(save, 300); };
  const flushSave = () => { if (saveT) save(); };
  addEventListener('pagehide', flushSave); document.addEventListener('visibilitychange', () => { if (document.hidden) flushSave(); });
  const DB = (name, store) => {
    let p = null;
    const db = () => p || (p = new Promise((ok, no) => { try { const r = indexedDB.open(name, 1); r.onupgradeneeded = () => r.result.createObjectStore(store); r.onsuccess = () => ok(r.result); r.onerror = () => no(r.error); } catch (e) { no(e); } }));
    const tx = async (mode, fn) => { const d = await db(); return new Promise((ok, no) => { const t = d.transaction(store, mode), r = fn(t.objectStore(store)); t.oncomplete = () => ok(r && r.result); t.onerror = () => no(t.error); }); };
    return { put: (k, v) => tx('readwrite', s => s.put(v, k)).catch(() => { }), put2: (k, v) => tx('readwrite', s => s.put(v, k)).then(() => true, e => { console.warn(e); return false; }), get: k => tx('readonly', s => s.get(k)).catch(() => null), del: k => tx('readwrite', s => s.delete(k)).catch(() => { }), keys: () => tx('readonly', s => s.getAllKeys()).catch(() => []), clear: () => tx('readwrite', s => s.clear()).catch(() => { }) };
  };
  const IMG0 = DB('invoice-simple-files', 'f'), OLD = DB('invoice-reader-img', 'img');
  // سفاري (آيباد/آيفون) قد يرفض حفظ كائن «ملف» في IndexedDB فيضيع السجل كله بصمت،
  // لذلك نحفظ الملف الأصلي كبيانات خام (ArrayBuffer)، وإن فشل نحفظ صور الصفحات وحدها وننبّه المستخدم
  let storeWarned = false;
  const storeWarn = m => { if (storeWarned) return; storeWarned = true; toast(m); };
  const IMG = {
    get: async k => { const r = await IMG0.get(k); if (r && r.buf && !r.blob) { try { r.blob = new File([r.buf], r.name || 'invoice', { type: r.type || '' }); } catch { r.blob = new Blob([r.buf], { type: r.type || '' }); } if (r.qr) r.blob.qr = r.qr; } return r; },
    put: async (k, rec) => {
      const v = { pages: (rec && rec.pages) || [], at: Date.now() }; // at: عمر الملف (التنظيف لا يحذف ملفًا حديثًا)
      if (rec && rec.blob) { try { v.buf = await rec.blob.arrayBuffer(); v.type = rec.blob.type || ''; v.name = rec.blob.name || ''; if (rec.blob.qr) v.qr = rec.blob.qr; /* رمز QR الذي قرأه الماسح: لا يضيع عند إعادة القراءة */ } catch (e) { console.warn(e); } }
      if (await IMG0.put2(k, v)) return true;
      if (v.buf) { delete v.buf; if (await IMG0.put2(k, v)) { storeWarn('حُفظت صور الفواتير بدون الملف الأصلي: مساحة المتصفح لا تكفي'); return true; } }
      storeWarn('تعذّر حفظ صورة الفاتورة في هذا المتصفح. يمكنك إرفاق الملف لاحقًا من «مراجعة الفاتورة»'); return false;
    },
    del: k => IMG0.del(k), keys: () => IMG0.keys(), clear: () => IMG0.clear()
  };

  // أول تشغيل: نأخذ الفواتير الموجودة من النسخة الكاملة حتى لا تضيع
  let firstRun = false; try { firstRun = localStorage.getItem(KEY) === null; } catch { }
  if (firstRun) {
    try {
      const old = JSON.parse(localStorage.getItem('invoice-reader-history-v1')) || [];
      list = old.map(x => ({ id: x._id, at: x._at || '', file: x.file || '', invoice_number: x.invoice_number || '', invoice_date: x.invoice_date || '', total: x.total ?? '', tax_amount: x.tax_amount ?? '', vendor_name: x.vendor_name || '', vendor_tax_number: x.vendor_tax_number || '', payment_method: x.payment_method || '', note: x.note || '', old: true }));
    } catch { list = []; }
    save();
  }

  // ---------- طريقة الدفع: قائمة ثابتة، وأي قيمة مقروءة تُحوَّل لأقرب خيار ----------
  // طريقة الدفع = قيم عمود PayType في الإقرار (قرار المستخدم 9 ديسمبر). القيمة المقروءة من الفاتورة لا تُستعمل إلا إن طابقت قيمة منها
  // طرق الدفع ثابتة (قاعدة المستخدم 10 ديسمبر)، تُكتب في عمود Paymethod. لا تُؤخذ من قيم الإقرار
  const PAYS = Object.freeze(['حوالة', 'بطاقة', 'مدين', 'دائن (مقدم)', 'نقدي']);
  try { localStorage.removeItem('invoice-simple-pays-v2'); } catch { }
  function setPays() { }
  const payNorm = v => { const t = String(v ?? '').trim(); return PAYS.includes(t) ? t : ''; };

  // ---------- الخانات ----------
  const F = [
    ['invoice_number', 'رقم الفاتورة', 'text'], ['invoice_date', 'تاريخ الفاتورة', 'date'],
    ['total', 'المبلغ الإجمالي', 'num'], ['tax_amount', 'مبلغ الضريبة', 'num'],
    ['vendor_name', 'اسم المورد', 'text'], ['vendor_tax_number', 'الرقم الضريبي للمورد', 'vat'],
    ['payment_method', 'طريقة الدفع', 'pay']];
  const blank = v => v === '' || v == null;
  // بعد الرفع إلى الإقرار: رقم الفاتورة والمورد والتاريخ لا تتغير (قاعدة المستخدم 7 ديسمبر). الإقرار يرفض تغييرها أيضًا
  const LOCKK = ['invoice_number', 'invoice_date', 'vendor_name', 'vendor_tax_number'];
  const upl = x => !!x && !x.srvGone && !x.drvCopyDel && !!((x.srvKey && x.srvKey.inv) || x._drvInv || x.sentInvId || (x.drvCopy && x.drvCopy.serial && !x.drvCopy.nofile));
  // في طابور الرفع على الخادم (upQd): لا يتغير شيء فيها حتى تُسحب من الطابور أو تُرفع (حتى لا يرفع الخادم بيانات قديمة)
  const locked = (x, k) => !!x && ((LOCKK.includes(k) && upl(x)) || !!x.upQd);
  const QD_MSG = '⏱ الفاتورة في طابور الرفع على الخادم: لا تُعدَّل ولا تُحذف الآن. اضغط «⏱ اسحبها من الطابور» على بطاقتها أولًا، أو انتظر رفعها';
  const lockMsg = x => x && x.upQd ? QD_MSG : LOCK_MSG;
  const qdBlock = x => { if (x && x.upQd) { toast(QD_MSG); return true; } return false; };
  const upId = x => (x.srvKey && x.srvKey.inv) || x.sentInvId || x._drvInv || (x.drvCopy && x.drvCopy.serial) || '';
  // الرقم المؤقت (قرار المستخدم 9 ديسمبر): يُحفظ 9000000+N ويظهر «م-N»؛ رقم InvID النهائي يُعطى عند الدمج في ExpensesT
  const ltrId = t => /-/.test(t) ? '\u2066' + t + '\u2069' : t; // رقم مثل 0017-FA يُعرض كما هو (من اليسار لليمين) داخل النص العربي، ولا ينقلب إلى FA-0017
  const idNum = v => { const m = /^\s*(\d+)/.exec(String(v ?? '')); return m ? +m[1] : 0; }; // ترتيب InvID بالرقم الذي في أوله (3095-A7 → 3095)
  const TB = 9000000, isTmp = n => Number(n) >= TB, idT = n => isTmp(n) ? 'م-' + (Number(n) - TB) : ltrId(String(n == null ? '' : n)), idL = n => isTmp(n) ? 'م' + (Number(n) - TB) : String(n);
  const pendUp = x => !!x.verified && !upl(x); // معتمدة في التطبيق ولم تُرفع إلى الإقرار بعد
  const LOCK_MSG = 'الفاتورة مرفوعة في الإقرار: لا يتغير رقم الفاتورة ولا المورد ولا التاريخ. لتغييرها احذف الفاتورة من الإقرار ثم ارفعها من جديد';
  const n2 = v => { if (blank(v)) return ''; let s0 = P.normDigits(String(v)).trim(); if (/^\d+,\d{1,2}$/.test(s0)) s0 = s0.replace(',', '.'); /* «12,5» = 12.5 (الفاصلة هنا عشرية لا فاصلة آلاف) */ const s = s0.replace(/[٬,\s]/g, '').replace('٫', '.'); return s !== '' && isFinite(+s) ? +s : String(v); };
  const money = v => blank(v) ? '' : (isFinite(+v) ? (+v).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) : String(v));

  // ملاحظات البرنامج عن الفاتورة (تتحدث مع كل تعديل)
  // البيانات الأساسية التي لا تُعتمد فاتورة بدونها (قاعدة المستخدم، والإقرار يفحصها أيضًا):
  // رقم الفاتورة، التاريخ، المبلغ، الضريبة (لا فاتورة بلا ضريبة)، اسم المورد ورقمه الضريبي. يمكن الاعتماد بدون: طريقة الدفع، المشروع، المنتج، الملاحظات
  // نتائج الفحص تُحفظ مؤقتًا داخل التحديث الواحد للشاشة (تُمسح بعده مباشرة) بدل إعادة حسابها لكل عدّاد وفلتر وبطاقة
  var memo = null; function memoReset() { memo = null; } const memoOf = () => { if (!memo) { memo = { must: new Map(), iss: new Map() }; queueMicrotask(() => { memo = null; }); } return memo; };
  function must(x) { const c = memoOf().must; if (!c.has(x)) c.set(x, must0(x)); return c.get(x); }
  function must0(x) {
    const m = [], num = v => { const t = n2(v); return typeof t === 'number' && isFinite(t) ? t : null; }, T = num(x.total), V = num(x.tax_amount);
    const vat = P.normDigits(String(x.vendor_tax_number ?? '')).replace(/\.0+$/, '').replace(/\D/g, '');
    if (blank(x.invoice_number) || !String(x.invoice_number).trim()) m.push('رقم الفاتورة');
    if (!/^\d{4}-\d{2}-\d{2}$/.test(x.invoice_date || '') || isNaN(new Date(x.invoice_date + 'T00:00:00').getTime())) m.push('تاريخ الفاتورة');
    if (!(T > 0)) m.push('مبلغ الفاتورة');
    if (!(V > 0)) m.push('مبلغ الضريبة'); else if (T > 0 && V >= T) m.push('مبلغ الضريبة (أكبر من مبلغ الفاتورة أو يساويه)');
    if (!String(x.vendor_name || '').trim()) m.push('اسم المورد');
    if (P.blockedVat(x.vendor_tax_number)) m.push('الرقم الضريبي للمورد (المكتوب رقمنا كمشترٍ)'); else if (!/^3\d{13}3$/.test(vat)) m.push('الرقم الضريبي للمورد');
    if (!x.verified && x.mis && Object.keys(x.mis).length) m.push('اختيار القيمة الصحيحة حيث اختلف القالب عن القراءة السحابية (الخانات الحمراء)');
    if (!x.verified && twinsOf(x).length) m.push(DUP_M); // مكررة داخل التطبيق: لا تُعتمد أبدًا حتى تُعدّل أو تُحذف
    return m;
  }
  const DUP_M = 'مكررة';
  const mustMsg = m => { const o = m.filter(t => t !== DUP_M);
    return m.includes(DUP_M) ? '⛔ لا يمكن اعتمادها: فاتورة أخرى بنفس المورد ونفس رقم الفاتورة. عدّل رقمها أو احذفها' + (o.length ? '، واستكمل: ' + o.join('، ') : '') : '⛔ لا يمكن اعتمادها قبل استكمال: ' + o.join('، '); };
  function issues(x) { const c = memoOf().iss; if (!c.has(x)) c.set(x, issues0(x)); return c.get(x); }
  // الضريبة بالأحمر إذا كانت نسبتها من المبلغ قبل الضريبة خارج 14%–16% (15% ± 1، طلب المستخدم 9 ديسمبر)
  // الإقرار: الضريبة لا تطابق المحسوبة من المبلغ (فرق أقل من ريال = تقريب المورد)
  const vatBad = (t, v) => { t = n2(t); v = n2(v); return typeof t === 'number' && t > 0 && !(typeof v === 'number' && v > 0 && Math.abs(t * 15 / 115 - v) < 1); };
  const vatOff = (t, v) => { t = n2(t); v = n2(v); return typeof t === 'number' && typeof v === 'number' && v > 0 && t > v && Math.abs(v / (t - v) - 0.15) > 0.01; };
  const vatPct = (t, v) => { t = n2(t); v = n2(v); return typeof t === 'number' && typeof v === 'number' && t > v && v > 0 ? (v / (t - v) * 100).toFixed(1) + '%' : ''; };
  function issues0(x) {
    const w = [];
    const miss = F.filter(([k]) => k !== 'payment_method' && blank(x[k])).map(f => f[1]);
    if (miss.length) w.push('لم تُقرأ: ' + miss.join('، '));
    const vm = P.checkVat(x.vendor_tax_number); if (vm) w.push(vm);
    if (P.blockedVat(x.vendor_tax_number)) w.push('الرقم الضريبي ' + x.vendor_tax_number + ' لا يُقبل كرقم للمورد (رقمنا كمشترٍ). صحّحه إلى رقم المورد.');
    const T = +x.total, V = +x.tax_amount;
    if (!blank(x.tax_amount) && isFinite(V) && V <= 0) w.push('لا تُعتمد فاتورة بلا ضريبة (مبلغ الضريبة صفر).');
    if (!blank(x.total) && !blank(x.tax_amount) && isFinite(T) && isFinite(V) && V > 0) {
      if (V >= T) w.push('مبلغ الضريبة أكبر من الإجمالي أو يساويه.');
      else if (vatOff(T, V)) w.push(`نسبة الضريبة ${vatPct(T, V)} وليست 15% (المتوقع تقريبًا ${money(Math.round(T / 1.15 * 0.15 * 100) / 100)}).`);
    }
    if (x.invoice_date && !/^\d{4}-\d{2}-\d{2}$/.test(x.invoice_date)) w.push('تاريخ الفاتورة غير واضح.');
    const tw = twinsOf(x);
    if (tw.length) w.push(`مكررة: نفس المورد ونفس رقم الفاتورة (${x.invoice_number}) في ${tw.length === 1 ? 'فاتورة أخرى' : tw.length + ' فواتير أخرى'}: ${tw.map(y => y.file || 'بدون اسم').join('، ')}`);
    return w;
  }
  // مفتاح المورد: أول 10 أرقام من الرقم الضريبي إن كان صحيحًا، وإلا الاسم بعد التوحيد
  const vNameKey = s => P.normDigits(String(s || '')).toLowerCase().replace(/[إأآا]/g, 'ا').replace(/ة/g, 'ه').replace(/ى/g, 'ي').replace(/[^\p{L}\p{N}]+/gu, '');
  function vKey(x) {
    const d = P.normDigits(String(x.vendor_tax_number ?? '')).replace(/\.0+$/, '').replace(/\D/g, '').slice(0, 10);
    if (/^3\d{9}$/.test(d) && !P.blockedVat(d)) return 'v:' + d;
    const n = vNameKey(x.vendor_name); return n ? 'n:' + n : '';
  }
  // رقم الفاتورة للمقارنة: نفس القاعدة في الإقرار (أرقام عربية ← إنجليزية، بدون رموز ومسافات، بدون أصفار في أوله)
  const invKey = v => P.normDigits(String(v ?? '')).toUpperCase().replace(/[^\p{L}\p{N}]+/gu, '').replace(/^0+(?=.)/, '');
  const dupKey = x => { const v = vKey(x), n = invKey(x.invoice_number); return v && n ? v + '|' + n : ''; };
  // فهرس المكررات: يُبنى مرة واحدة لكل عملية (بدل مقارنة كل فاتورة بكل الفواتير في كل مرة) ويُمسح عند الحفظ وبعد انتهاء العملية الحالية
  const dupMap = () => {
    if (dupIdx && dupIdx.list === list && dupIdx.n === list.length) return dupIdx.m;
    const m = new Map(); list.forEach(y => { const k = dupKey(y); if (k) (m.get(k) || m.set(k, []).get(k)).push(y); });
    dupIdx = { list, n: list.length, m }; queueMicrotask(() => { dupIdx = null; }); return m;
  };
  const twinsOf = x => { const k = dupKey(x); if (!k) return []; const a = dupMap().get(k) || []; return a.length < 2 ? [] : a.filter(y => y !== x); }; // المكررة لا تُستثنى أبدًا (لا «ليست مكررة»)
  // مجموعات الفواتير المكررة (نفس المورد ونفس رقم الفاتورة)
  function dupGroups() {
    const m = dupMap();
    return [...m.entries()].filter(([, a]) => a.length > 1).map(e => e[1]);
  }
  const noteOf = x => [x.note, ...issues(x)].filter(Boolean).join(' | ');

  // ---------- العرض ----------
  const misShow = (k, v) => k === 'total' || k === 'tax_amount' ? money(v) : String(v ?? '');
  const misHtml = (x, k) => { const m = x.mis && x.mis[k]; if (!m) return '';
    const tn = m.cur ? 'القراءة الحالية' : 'القالب', an = m.cur ? 'الذكاء الاصطناعي' : 'القراءة السحابية';
    return `<div class="misb" role="alert"><small>⚠ اختلفت القراءتان: ${tn} «<bdi>${esc(misShow(k, m.tpl))}</bdi>» و${an} «<bdi>${esc(misShow(k, m.ai))}</bdi>»</small><button type="button" data-mis="${esc(x.id)}" data-mk="${k}" data-mv="tpl">✓ ${m.cur ? 'القيمة الحالية' : 'قيمة القالب'}</button><button type="button" data-mis="${esc(x.id)}" data-mk="${k}" data-mv="ai">✓ ${an}</button></div>`; };
  document.addEventListener('click', e => { const b = e.target.closest && e.target.closest('[data-mis]'); if (!b) return; const x = list.find(y => y.id === b.dataset.mis), k = b.dataset.mk, m = x && x.mis && x.mis[k]; if (!m) return;
    if (locked(x, k)) { toast(lockMsg(x)); return; }
    x[k] = b.dataset.mv === 'ai' ? m.ai : m.tpl; (x.edited = x.edited || {})[k] = 1; if (b.dataset.mv === 'ai' && x.zsrc) delete x.zsrc[k];
    delete x.mis[k]; if (!Object.keys(x.mis).length) delete x.mis; save(); draw(); if (ipd.open) ipdDraw(); toast('اختيرت ' + (b.dataset.mv === 'ai' ? 'القراءة السحابية' : 'قيمة القالب')); });
  const PICK_ICON = '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="M4 8V4h4M16 4h4v4M20 16v4h-4M8 20H4v-4"/><circle cx="12" cy="12" r="2.2" fill="currentColor"/></svg>';
  const fieldHtml = (x, [k, label, type]) => {
    const v = x[k] ?? '', miss = blank(v) && k !== 'payment_method';
    const attrs = `data-id="${esc(x.id)}" data-k="${k}" id="f-${esc(x.id)}-${k}"${locked(x, k) ? ' readonly aria-readonly="true" title="🔒 لا يتغير بعد الرفع إلى الإقرار"' : ''}`;
    let input;
    if (type === 'date') input = `<input type="date" ${attrs} value="${esc(/^\d{4}-\d{2}-\d{2}$/.test(v) ? v : '')}">`;
    else if (type === 'pay') input = `<select ${attrs}><option value="">${blank(v) ? 'اختر طريقة الدفع' : '✕ إلغاء الاختيار'}</option>${(blank(v) || PAYS.includes(v) ? PAYS : [v, ...PAYS]).map(o => `<option${o === v ? ' selected' : ''}>${esc(o)}</option>`).join('')}</select>`;
    else input = `<input ${attrs} value="${esc(type === 'num' && !blank(v) && isFinite(+v) ? money(v) : v)}"${type !== 'text' ? ' inputmode="decimal" class="num"' : ''} placeholder="${miss ? 'لم يُقرأ — أدخله' : ''}">`;
    return `<div class="f f-${k}${miss ? ' miss' : ''}${x.mis && x.mis[k] ? ' mis' : ''}${k === 'tax_amount' && vatOff(x.total, x.tax_amount) ? ' vbad' : ''}${(k === 'vendor_tax_number' || k === 'vendor_name') && noSup(x) ? ' nosup' : ''}${rv.cur[x.id] === k && isOpen(x.id) ? ' cur' : ''}"><span class="fh"><label for="f-${esc(x.id)}-${k}">${label}${locked(x, k) ? ' 🔒' : ''}</label></span>${input}${misHtml(x, k)}</div>`;
  };
  // الموردون المسجلون في SuppliersT (أرقامهم المختصرة) من Google Sheet، لتنبيه المورد غير المسجل
  const SUPK = 'invoice-simple-sup-v1';
  let supVats = null, supNames = {}; try { const o = JSON.parse(localStorage.getItem(SUPK) || 'null'); if (o && Array.isArray(o.v)) supVats = new Set(o.v); if (o && o.n) supNames = o.n; } catch (e) { }
  const vatShort = v => { const d = P.normDigits(String(v ?? '')).replace(/\.0+$/, '').replace(/\D/g, '').slice(0, 10); return /^3\d{9}$/.test(d) ? d : ''; };
  const noSup = x => P.blockedVat(x.vendor_tax_number) || !!(supVats && vatShort(x.vendor_tax_number) && !supVats.has(vatShort(x.vendor_tax_number)));
  // اسم المورد: إذا عُرف المورد برقمه الضريبي في SuppliersT يُعتمد اسمه المسجل افتراضيًا، ويُحفظ الاسم المكتوب في الفاتورة (x.invName) لعلامة حمراء عند الاختلاف.
  // تغيير اسم المورد لا يكون من الفاتورة أبدًا: فقط بتعديل SuppliersT يدويًا (قرار المستخدم 10 ديسمبر)
  const nmKey = s => String(s ?? '').toLowerCase().replace(/[ً-ْـ]/g, '').replace(/[أإآ]/g, 'ا').replace(/ة/g, 'ه').replace(/ى/g, 'ي').replace(/[^\p{L}\p{N}]+/gu, '');
  const regOf = x => { const k = vatShort(x.vendor_tax_number); return (k && supNames[k]) || ''; };
  const regName = x => { // يضع الاسم المسجل مكان المقروء (لا يلمس اسمًا عدّله المستخدم ولا فاتورة مرفوعة)
    if (!x || (x.verified && upl(x)) || (x.edited && x.edited.vendor_name)) return false; const r = regOf(x); if (!r || nmKey(r) === nmKey(x.vendor_name)) return false;
    if (!blank(x.vendor_name)) x.invName = x.vendor_name; x.vendor_name = r; delete x.updName; return true; };
  const nameDiff = x => { const r = regOf(x); return r && !blank(x.vendor_name) && nmKey(r) !== nmKey(x.vendor_name) ? r : ''; };
  const invNameDiff = x => { const r = regOf(x); return r && x.invName && nmKey(r) === nmKey(x.vendor_name) && nmKey(r) !== nmKey(x.invName) ? x.invName : ''; };
  // تنبيه للعلم فقط (لا يوقف الاعتماد ولا الرفع): سطر واحد قصير
  const nameDiffHtml = x => { const r = nameDiff(x), w = !r && invNameDiff(x);
    return r ? `<p class="nmdiff" role="note">⚠ الاسم المسجل: ${esc(r)} <button type="button" class="lnkb" data-usename="${esc(x.id)}">استعمله</button></p>`
      : w ? `<p class="nmdiff" role="note">⚠ الاسم في الفاتورة يختلف عن المسجل: ${esc(w)}</p>` : ''; };
  const noSupHtml = x => P.blockedVat(x.vendor_tax_number) ? '' : noSup(x) ? `<p class="nosupline" role="note">⚠ الرقم الضريبي ${esc(vatShort(x.vendor_tax_number))} غير مسجل في قائمة الموردين في الإقرار: مورد جديد، سيُضاف عند الرفع.</p>` : nameDiffHtml(x);
  document.addEventListener('click', e => { const b = e.target.closest && e.target.closest('[data-usename]'); if (!b) return; const x = list.find(y => y.id === b.dataset.usename), r = x && nameDiff(x); if (!r) return;
    if (x.verified && upl(x)) { toast('الفاتورة مرفوعة: عدّلها أولًا'); return; } if (!x.invName) x.invName = x.vendor_name; x.vendor_name = r; delete x.updName; if (x.edited) delete x.edited.vendor_name; save(); draw(); if (ipd.open) ipdDraw(); });
  async function supSync() {
    if (!gs || !GURL) return;
    try {
      // أرقام الموردين فقط (طلب خفيف). الإقرار القديم لا يعرفه: نرجع للطريقة السابقة
      let v, j = await gsPost({ action: 'sup' });
      if (j && j.ok && Array.isArray(j.vats)) { v = j.vats.map(vatShort).filter(Boolean); if (j.names) supNames = j.names; }
      else {
        const r = await fetch(GURL + (GURL.includes('?') ? '&' : '?') + 'email=' + encodeURIComponent(gs.email) + '&token=' + encodeURIComponent(gs.token), { redirect: 'follow' });
        j = await r.json(); if (!j.ok || !j.sheets || !j.sheets.SuppliersT) return;
        const t = j.sheets.SuppliersT, h = (t[0] || []).map(v => String(v).trim().toLowerCase()), c = h.indexOf('vatid'); if (c < 0) return;
        v = t.slice(1).map(r => vatShort(r[c])).filter(Boolean);
      }
      v = [...new Set(v)];
      supVats = new Set(v); try { localStorage.setItem(SUPK, JSON.stringify({ at: Date.now(), v, n: supNames })); } catch (e) { }
      draw();
    } catch (e) { console.warn(e); }
  }
  const imgCache = new Map();
  const loadPageImg = u => { if (!imgCache.has(u)) { if (imgCache.size > 40) imgCache.clear(); imgCache.set(u, loadImg(u).catch(() => null)); } return imgCache.get(u); };
  function card(x, tr, opt) {
    const hide = (opt && opt.hide) || [], showF = F.filter(([k]) => !hide.includes(k));
    const w = issues(x);
    if (tr) return `<article class="inv trash" id="c-${esc(x.id)}" aria-label="فاتورة محذوفة">
      <header><div><b>${esc(x.vendor_name || 'مورد غير معروف')}</b><small class="fp">📄 ${esc(x.file || '')}</small>${copyBadge(x)}${sentBadge(x)}</div><span class="amt">${esc(money(x.total))}</span></header>
      <fieldset disabled><div class="grid">${F.map(f => fieldHtml(x, f)).join('')}${projHtml(x)}
        <label class="f wide"><span>ملاحظات</span><textarea rows="2">${esc(x.note || '')}</textarea></label></div></fieldset>
      ${w.length ? `<ul class="warn">${w.map(t => `<li>${esc(t)}</li>`).join('')}</ul>` : ''}
      ${rvHtml(x)}</article>`;
    const dup = twinsOf(x).length > 0, ed = x.verified ? edA[x.id] : null, y = ed ? Object.assign({}, x, ed) : x;
    // الفاتورة المعتمدة: خاناتها للقراءة فقط، وزر «تعديل» يفتحها في مسودة تُحفظ أو تُتجاهل
    let grid = `${showF.map(f => fieldHtml(y, f)).join('')}${hide.includes('project') ? '' : projHtml(y)}
        <label class="f wide"><span>ملاحظات</span><textarea data-id="${esc(x.id)}" data-k="note" rows="2" placeholder="اكتب أي إشكالية في الفاتورة">${esc(y.note || '')}</textarea></label>`;
    if (ed) grid = grid.replace(/data-id="/g, 'data-ed="').replace(/data-proj="([^"]*)"/g, 'data-ed="$1" data-k="project"');
    grid = x.verified && !ed ? `<fieldset class="ro" disabled><div class="grid">${grid}</div></fieldset>` : `<div class="grid">${grid}</div>`;
    return `<article class="inv${dup ? ' isdup' : ''}${ed ? ' editing' : ''}${opt && opt.odd ? ' odd' : ''}" id="c-${esc(x.id)}">
      <header><div>${hide.includes('vendor_name') ? '' : `<b>${esc(x.vendor_name || 'مورد غير معروف')}</b>`}<small class="fp">📄 ${esc(x.file || '')}</small>${dupBadge(x)}${copyBadge(x)}${hide.includes('sent') ? '' : sentBadge(x)}</div><span class="hr"><span class="amt">${esc(money(x.total))}</span>${verSeg(x)}</span></header>
      ${x.vNote ? `<p class="vnote">${esc(x.vNote)}</p>` : ''}${x.srvMiss && upl(x) ? missNote(x) : ''}
      ${dupLive(x) ? `<p class="dupn">⛔ مكررة للفاتورة رقم ${esc(dupLive(x).ids.join('، '))} في الإقرار، فلا يمكن اعتمادها. <button type="button" data-dupshow="${esc(x.id)}">عرض الأصلية</button></p>` : ''}${dupAppHtml(x)}
      ${grid}${x.verified ? `<div class="edbar" id="eb-${esc(x.id)}">${edBarHtml(x)}</div>` : ''}
      <div class="nosupbox">${noSupHtml(x)}</div>${w.length ? `<ul class="warn">${w.map(t => `<li>${esc(t)}</li>`).join('')}</ul>` : '<p class="okline">✓ البيانات الأساسية مكتملة</p>'}
      ${rrHtml(x)}
      <footer class="cft">${x.verified ? '' : `<button type="button" data-openipd="${esc(x.id)}">📋 فتح مع الصورة</button>`}<span class="fsp"></span>${rowOpen === x.id && vw.mode !== 'cards' ? `<button type="button" data-rowclose="1">▲ طيّ إلى صف</button>` : ''}${moreHtml(x)}</footer>
      ${delAsk === x.id ? `<div class="delask" role="alert"><b>سبب حذف هذه الفاتورة (إلزامي)</b>${rsnHtml('dr-' + x.id)}
        <textarea id="dr-${esc(x.id)}" data-delwhy="${esc(x.id)}" rows="2" placeholder="اكتب السبب" aria-label="السبب" hidden></textarea>
        ${srcOptHtml(x)}<small>تنتقل الفاتورة إلى «الفواتير المحذوفة» أسفل الصفحة مع السبب، ويمكن استرجاعها.${x.sentInvId ? ` وتُحذف من الإقرار (InvoiceT، رقم ${esc(x.sentInvId)}) ويبقى رقمها محجوزًا.` : ''}</small>
        <div class="zbtns"><button type="button" class="del" data-delok="${esc(x.id)}" disabled>احذف الفاتورة</button><button type="button" data-delno="">تراجع</button></div></div>` : ''}
    </article>`;
  }
  // قائمة «⋯ المزيد» في البطاقة: تحديد الخانات على الصورة، إعادة القراءة، الحذف (بدل أربعة أزرار ظاهرة)
  const moreHtml = x => `<details class="more"><summary class="btn">⋯ المزيد</summary><div class="pop">
      <button type="button" data-rvw="${esc(x.id)}" data-rm="inv">🧾 تحديد خانات الفاتورة على الصورة</button><button type="button" data-rvw="${esc(x.id)}" data-rm="ven">🏢 تحديد بيانات المورد على الصورة</button>
      <button type="button" data-reread="${esc(x.id)}"${live[x.id] ? ' disabled' : ''}>${live[x.id] ? (live[x.id].status === 'working' ? 'جارٍ إعادة القراءة…' : 'بانتظار إعادة القراءة…') : '🔄 إعادة القراءة'}</button>
      ${x.verified ? '' : `<button type="button" class="del" data-del="${esc(x.id)}">🗑 حذف الفاتورة</button>`}</div></details>`;
  // ---------- تعديل فاتورة معتمدة: مسودة (edA) لا تمس الفاتورة حتى «حفظ التعديل» ----------
  const edA = {}, edBusy = {}, edErr = {}, edGone = {}, edWipeAsk = {}; // edBusy: الحفظ جارٍ (يبقى ظاهرًا حتى لو أُعيد رسم البطاقة)، edErr: سبب فشل آخر حفظ (يبقى ظاهرًا)
  const edChanged = x => Object.keys(edA[x.id] || {}).length;
  const edBarHtml = x => !edA[x.id] ? (pendUp(x) ? `<button type="button" class="edgo" data-ver="${esc(x.id)}" data-v="0">↩ تراجع عن الاعتماد للتعديل (لم تُرفع بعد)</button>` : `<button type="button" class="edgo" data-edgo="${esc(x.id)}">✏️ تعديل الفاتورة</button>`)
    : `<span class="edt">✏️ وضع التعديل${edChanged(x) ? ` · عدّلت ${edChanged(x)} خانة` : ''}. التعديل لا يُحفظ في الإقرار ومجلد الوجهة إلا بعد «حفظ التعديل».</span>
      ${edErr[x.id] ? `<p class="ederr" role="alert">⚠ لم يُحفظ التعديل: ${esc(edErr[x.id])}</p>` : ''}
      ${edGone[x.id] && !edBusy[x.id] ? `<div class="edgone" role="alert"><b>سجل هذه الفاتورة غير موجود في الإقرار. ماذا تريد؟</b>
        <span class="zbtns"><button type="button" class="vgo" data-edadd="${esc(x.id)}">➕ أضفها إلى الإقرار كفاتورة جديدة</button><button type="button" class="del" data-edwipe="${esc(x.id)}">${edWipeAsk[x.id] ? '⚠ اضغط مرة أخرى للتأكيد: حذف نهائي' : '🗑 احذفها نهائيًا'}</button></span>
        <small>الإضافة: تُكتب في InvoiceT برقم InvID جديد ويُعاد تسمية ملفها في مجلد الوجهة بالرقم الجديد (بعد التحقق من الحقول الإلزامية وعدم التكرار). الحذف النهائي: تُحذف من التطبيق ويُحذف ملفها من مجلد الوجهة، ولا تُنقل إلى «الفواتير المحذوفة».</small></div>` : ''}
      <span class="zbtns"><button type="button" class="vgo" data-edsave="${esc(x.id)}"${edChanged(x) && !edBusy[x.id] ? '' : ' disabled'}>${edBusy[x.id] ? '⏳ جارٍ الحفظ في الإقرار…' : '💾 حفظ التعديل'}</button><button type="button" data-edno="${esc(x.id)}">↩ تجاهل التعديلات</button>
        <details class="more"><summary class="btn">⋯</summary><div class="pop"><button type="button" data-ver="${esc(x.id)}" data-v="0">↩ تراجع عن الاعتماد (تعود «تحت المراجعة»)</button><button type="button" class="del" data-del="${esc(x.id)}">🗑 حذف الفاتورة</button></div></details></span>`;
  const edBar = x => { const b = $('eb-' + x.id); if (b) b.innerHTML = edBarHtml(x); };
  function edInput(el) {
    const x = list.find(y => y.id === el.dataset.ed), k = el.dataset.k, d = x && edA[x.id]; if (!d || !k) return;
    if (locked(x, k)) { el.value = x[k] ?? ''; toast(lockMsg(x)); return; }
    if (k === 'project' && /^__/.test(el.value)) { el.value = d.project ?? x.project ?? ''; return; }
    let v = k === 'project' ? el.value : el.value.trim();
    if (k === 'total' || k === 'tax_amount') v = n2(v);
    if (k === 'vendor_tax_number') v = P.normDigits(v).replace(/\s/g, '');
    if (String(x[k] ?? '') === String(v ?? '')) delete d[k]; else d[k] = v;
    edBar(x);
  }
  async function edSave(x, b) {
    const d = edA[x.id]; if (!d || !Object.keys(d).length || b.disabled || edBusy[x.id]) return;
    const fail = m => { edErr[x.id] = m; edBar(x); toast('⚠ لم يُحفظ التعديل: ' + m); };
    const y = Object.assign({}, x, d), mm = must(y); if (mm.length) { fail(mustMsg(mm).replace(/^⛔\s*/, '')); return; }
    const idChg = ['invoice_number', 'vendor_tax_number'].some(k => k in d); // فحص التكرار فقط إن تغيّر رقم الفاتورة أو الرقم الضريبي
    if (idChg && list.some(z => z !== x && dupKey(z) && dupKey(z) === dupKey(y))) { fail('فاتورة أخرى في التطبيق بنفس المورد ونفس رقم الفاتورة'); return; }
    const old = {}; Object.keys(d).forEach(k => { old[k] = x[k]; });
    if (srvOn()) {
      edBusy[x.id] = 1; delete edErr[x.id]; edBar(x);
      // تعديل: نفس InvID دائمًا، والإقرار يتحقق أنه صفها من رقم الفاتورة والرقم الضريبي قبل التعديل
      const edit = x.srvGone ? null : { invId: (x.srvKey && x.srvKey.inv) || x._drvInv || (x.drvCopy && x.drvCopy.serial) || x.sentInvId || x.serial || '', no: String(x.invoice_number || ''), vat: String(x.vendor_tax_number || '') };
      Object.assign(x, d);
      try { await drvApprove(x, edit, true); }
      catch (e) { delete edBusy[x.id]; Object.assign(x, old); delete x.dupOrig; if (e && e.code === 'edit') edGone[x.id] = 1; save(); fail((e && e.message) || 'تعذّر الاتصال بالإقرار'); return; }
      delete edBusy[x.id]; delete edErr[x.id]; delete edGone[x.id];
      drvSent(x);
    } else { fail('اربط التطبيق بالإقرار أولًا: تعديل الفاتورة المعتمدة يُحفظ في الإقرار مباشرة'); return; }
    Object.keys(d).forEach(k => { (x.edited = x.edited || {})[k] = 1; if (x.zsrc) delete x.zsrc[k]; });
    delete edA[x.id]; save(); draw(); toast('✓ حُفظ التعديل' + (srvOn() ? ' في الإقرار ومجلد الوجهة' : ''));
  }
  // سجلها غير موجود في الإقرار: إضافتها كفاتورة جديدة (رقم InvID جديد، ونفس ملفها في مجلد الوجهة يُعاد تسميته)
  async function edAdd(x) {
    if (edBusy[x.id] || !srvOn()) { if (!srvOn()) fiNeed(); return; }
    const d = edA[x.id] || {}, fail = m => { edErr[x.id] = m; edBar(x); toast('⚠ لم تُضف إلى الإقرار: ' + m); };
    const y = Object.assign({}, x, d), mm = must(y); if (mm.length) { fail(mustMsg(mm).replace(/^⛔\s*/, '')); return; }
    if (list.some(z => z !== x && dupKey(z) && dupKey(z) === dupKey(y))) { fail('فاتورة أخرى في التطبيق بنفس المورد ونفس رقم الفاتورة'); return; }
    const keys = ['srvGone', 'srvKey', '_drvInv', 'sentInvId'], old = {}; Object.keys(d).concat(keys).forEach(k => { old[k] = x[k]; });
    edBusy[x.id] = 1; delete edErr[x.id]; delete edWipeAsk[x.id]; edBar(x);
    Object.assign(x, d); x.srvGone = true; ['srvKey', '_drvInv', 'sentInvId'].forEach(k => delete x[k]);
    try { await drvApprove(x, null, true); }
    catch (e) { delete edBusy[x.id]; Object.keys(old).forEach(k => { if (old[k] === undefined) delete x[k]; else x[k] = old[k]; }); save(); fail((e && e.message) || 'تعذّر الاتصال بالإقرار'); return; }
    delete edBusy[x.id]; delete edErr[x.id]; delete edGone[x.id]; drvSent(x);
    Object.keys(d).forEach(k => { (x.edited = x.edited || {})[k] = 1; if (x.zsrc) delete x.zsrc[k]; });
    delete edA[x.id]; save(); draw(); toast('✓ أُضيفت إلى الإقرار برقم ' + idT(x.sentInvId || x.serial || ''));
  }
  // سجلها غير موجود في الإقرار: حذفها نهائيًا من التطبيق، ويُحذف ملفها من مجلد الوجهة (رقمها يبقى محجوزًا)
  async function edWipe(x) {
    if (edBusy[x.id] || !srvOn()) { if (!srvOn()) fiNeed(); return; }
    edBusy[x.id] = 1; edBar(x);
    try {
      const c = x.drvCopy || {};
      const j = await fiCall({ action: 'fiUndo', keep: true, id: x.id, why: 'حُذفت نهائيًا: سجلها غير موجود في الإقرار', inv: invOf(x), serial: c.serial || x.serial || x.sentInvId || '', url: c.url || '' });
      if (!j.ok) throw new Error(j.error || 'تعذّر الحذف');
    } catch (e) { delete edBusy[x.id]; delete edWipeAsk[x.id]; edErr[x.id] = 'لم تُحذف: ' + ((e && e.message) || 'تعذّر الاتصال'); edBar(x); return; }
    const i = list.indexOf(x); if (i >= 0) list.splice(i, 1);
    [edA, edBusy, edErr, edGone, edWipeAsk, rvPages, rrS].forEach(o => { delete o[x.id]; }); IMG.del(x.id);
    save(); draw(); if (ipd.open) ipdDraw(); toast('🗑 حُذفت الفاتورة نهائيًا من التطبيق وحُذف ملفها من مجلد الوجهة');
  }
  document.addEventListener('click', e => {
    const b = e.target.closest('[data-edgo],[data-edsave],[data-edno],[data-edadd],[data-edwipe]'); if (!b) return;
    const id = b.dataset.edgo || b.dataset.edsave || b.dataset.edno || b.dataset.edadd || b.dataset.edwipe, x = list.find(y => y.id === id); if (!x) return;
    if (b.dataset.edadd) { edAdd(x); return; }
    if (b.dataset.edwipe) { if (!edWipeAsk[id]) { edWipeAsk[id] = 1; edBar(x); return; } edWipe(x); return; }
    if (b.dataset.edgo) { if (qdBlock(x)) return; edA[id] = {}; draw(); const f = document.querySelector(`#c-${CSS.escape(id)} [data-ed]`); if (f) f.focus({ preventScroll: true }); return; }
    if (b.dataset.edno) { if (edBusy[id]) return; delete edA[id]; delete edErr[id]; delete edGone[id]; delete edWipeAsk[id]; if (delAsk === id) delAsk = null; draw(); toast('تُجوهلت التعديلات'); return; }
    edSave(x, b);
  });
  // فاتورة معتمدة لم تُرفع: سبب بقائها (إن وُجد) وزر «⬆ ارفع إلى الإقرار الآن»؛ بعد نجاح الرفع تُمسح من الجهاز
  const upWhy = x => { try { if (!srvOn()) return 'التطبيق غير مربوط بالإقرار: افتح ⚙️ الإعدادات'; if (srvOld()) return 'كود الإقرار قديم: الصق Code.gs الجديد في «نموذج الفواتير» وانشر New version'; if (!navigator.onLine) return 'لا يوجد اتصال بالإنترنت';
    const m = must(x); if (m.length) return mustMsg(m).replace(/^⛔\s*/, ''); if (x.upErr) return x.upErr; const w = upWarnLive(x); if (w) return 'تبدو مكررة لفاتورة في الإقرار رقم ' + w.ids.map(idT).join('، '); } catch (e) { } return ''; };
  const upNowHtml = x => { if (!pendUp(x) || x.upQd) return ''; const why = upWhy(x);
    return `<span class="upnow">${up && up.busy ? '<small>⏳ جارٍ الرفع…</small>' : `<button type="button" class="vgo" data-upnow="${esc(x.id)}">⬆ ارفع إلى الإقرار الآن</button>`}${why ? `<small class="bad">⚠ ${esc(why)}</small>` : ''}</span>`; };
  document.addEventListener('click', e => { const b = e.target.closest && e.target.closest('[data-upnow]'); if (!b) return; const x = list.find(y => y.id === b.dataset.upnow); if (!x || !pendUp(x)) return;
    if (up.busy) { toast('⏳ الرفع جارٍ الآن، انتظر قليلًا'); return; } delete x.upErr; delete x._rt; delete x.upTry; up.sel.add(x.id); save(); toast('⬆ جارٍ رفع الفاتورة إلى الإقرار…'); upRun().catch(er => console.warn(er)); });
  // ---------- التدقيق: مدقق / غير مدقق (اللون على الزر فقط) ----------
  const verSeg = x => x.verified
    ? `<span class="vst"><span class="vok">${upl(x) ? '☁ تم الرفع في الإقرار' + (upId(x) ? ' · رقم ' + esc(idT(upId(x))) : '') : (x.upQd ? '⏱ معتمدة · في طابور الرفع على الخادم (تُرفع حتى لو أُغلق الجهاز)' : '✓ معتمدة · بانتظار الرفع إلى الإقرار')}</span>${upNowHtml(x)}${x.upQd && !upl(x) ? `<button type="button" class="lnkb" data-qdpull="${esc(x.id)}">⏱ اسحبها من الطابور (لتعديلها أو حذفها)</button>` : ''}</span>`
    : `<span class="vst"><button type="button" class="vgo" data-ver="${esc(x.id)}" data-v="1">✓ اعتمد البيانات؟</button></span>`;
  // صندوق حوار مستقل يشرح ما سيحدث قبل الاعتماد أو التراجع عنه
  function verAsk(x, v) {
    const d = $('vDlg'), w = v ? issues(x) : [], dup = v && twinsOf(x).length, mm = v ? must(x) : [];
    const up = upl(x);
    const pts = v && !up ? [
      'ستُعلَّم الفاتورة «معتمدة» وتنتقل إلى تبويب «المعتمدة» بانتظار الرفع.',
      'لا تُكتب في الإقرار ولا يُنسخ ملفها الآن: يحدث ذلك عندما تحددها وتضغط «⬆ رفع إلى الإقرار» في تبويب «المعتمدة».',
      'عند الرفع: تأخذ رقمًا مؤقتًا (م-N) ويأخذ رقم InvID النهائي عند الدمج في ExpensesT، ويُحفظ ملفها في مجلد الوجهة (مجلد الربع)، وتُرفض إن كانت مكررة في الإقرار.',
      'قبل الرفع يمكنك التراجع عن اعتمادها بلا أي أثر في الإقرار.'
    ] : !v && !up ? [
      'ستعود الفاتورة «تحت المراجعة» لتتمكن من تعديلها أو حذفها.',
      'لم تُرفع إلى الإقرار بعد، فلا يتغير شيء هناك.'
    ] : v ? [
      'ستُعلَّم الفاتورة «معتمدة» وتُعدّ بياناتها نهائية.',
      GURL ? (x.sentInvId ? `تُحدَّث بياناتها في الإقرار (InvoiceT، رقم ${idT(x.sentInvId)}).` : 'تُكتب مباشرة في الإقرار (InvoiceT) برقم مؤقت (م-N) حتى الدمج، وتفاصيلها الأخرى في ورقة «تفاصيل الفواتير».') : '',
      GURL ? (x.drvCopy && !x.drvCopy.nofile ? 'تُحدَّث نسختها الموجودة في مجلد الوجهة بالبيانات الحالية.' : 'يُحفظ ملفها في مجلد الوجهة في Drive باسم «الرقم الضريبي-مN» حتى الدمج' + (x.drv ? '، ويُحذف ملف المصدر بعد نسخ كل فواتيره.' : '.')) : '',
      'بعد الاعتماد تصبح خاناتها للقراءة فقط، ولتعديلها أو حذفها اضغط «✏️ تعديل الفاتورة».'
    ] : [
      'ستعود الفاتورة «غير معتمدة» لتتمكن من تعديلها أو حذفها.',
      x.drvCopy ? 'نسختها في مجلد الوجهة تبقى كما هي، وتُحدَّث عند اعتمادها من جديد.' : '',
      x.sentInvId ? `تبقى في الإقرار (InvoiceT، رقم ${idT(x.sentInvId)}) كما هي، وتُحدَّث هناك عند اعتمادها من جديد. حذفها لاحقًا يحذفها من الإقرار.` : '',
      'يمكنك اعتمادها مرة أخرى في أي وقت.'
    ];
    $('vDlgT').textContent = v ? 'اعتماد بيانات الفاتورة' : 'التراجع عن الاعتماد';
    $('vDlgB').innerHTML = `<p class="vdv"><b>${esc(x.vendor_name || 'مورد غير معروف')}</b> · فاتورة ${esc(x.invoice_number || 'بدون رقم')} · ${esc(money(x.total))}</p>
      <p>ماذا سيحدث:</p><ul>${pts.filter(Boolean).map(t => `<li>${esc(t)}</li>`).join('')}</ul>
      ${mm.length ? `<div class="dupn">${esc(mustMsg(mm))}.<br>صحّحها من بطاقة الفاتورة أو لوحة المراجعة ثم اعتمدها.</div>` : ''}
      ${w.length || dup ? `<div class="vdw">⚠ انتبه قبل الاعتماد:<ul>${dup ? '<li>مكررة: نفس المورد ونفس رقم الفاتورة. إن كانت الأخرى في الإقرار فلن تُعتمد هذه</li>' : ''}${w.map(t => `<li>${esc(t)}</li>`).join('')}</ul></div>` : ''}`;
    const ok = $('vDlgOk'); ok.textContent = v ? (w.length ? 'نعم، اعتمدها رغم الملاحظات' : 'نعم، اعتمد البيانات') : 'نعم، تراجع عن الاعتماد';
    ok.className = v ? 'vgo' : 'vun'; ok.hidden = mm.length > 0; d.dataset.id = x.id; d.dataset.v = v ? '1' : '0';
    d.showModal(); $('vDlgNo').focus();
  }
  async function verDo(x, v) {
    if (v && capGate(x)) return;
    if (v && must(x).length) { toast(mustMsg(must(x))); return; }
    if (v && !x.verified && upl(x)) { if (!srvOn()) { fiNeed(); return; } // مرفوعة سابقًا: يُحدَّث صفها في الإقرار وملفها مباشرة
      const b = document.querySelector(`[data-ver="${CSS.escape(x.id)}"]`); if (b) { b.disabled = true; b.textContent = '⏳ جارٍ النسخ…'; }
      const r = await drvApproveAll([x]);
      if (r.ok.length) ipdVerify(r.ok, r.msg || 'اعتُمدت الفاتورة', r.fresh); else if (r.err && !r.dup) toast('⚠ لم تُعتمد الفاتورة: ' + r.err); draw(); return; }
    if (v) try { accRec(x); capPosSave(x); } catch (e) { console.warn(e); }
    setVerified(x, v); // اعتماد محلي فوري: الرفع إلى الإقرار خطوة مستقلة
    if (v && x.verified && !upl(x)) upWarnCheck([x]);
  }
  // أي تعديل على فاتورة مدققة يرجعها «غير مدققة» مع إمكانية التراجع
  // حذف فاتورة (مع السبب) إلى «الفواتير المحذوفة». فاتورة «رفع جديد» تُعد مرفوضة: يُنقل ملفها إلى مجلد «مرفوضة» بعد انتهاء مهلة التراجع
  // سبب الحذف: اختيار من «مكررة» / «ليست فاتورة» / «أسباب أخرى» (يظهر حقل النص فقط مع «أسباب أخرى»)
  const RSN = ['مكررة', 'ليست فاتورة', 'صورة غير واضحة'];
  const rsnHtml = inId => `<div class="rsn" role="radiogroup" aria-label="سبب الحذف">${RSN.map(t => `<label><input type="radio" name="rsn-${esc(inId)}" data-rsn="${esc(inId)}" value="${t}"> ${t}</label>`).join('')}<label><input type="radio" name="rsn-${esc(inId)}" data-rsn="${esc(inId)}" value=""> أسباب أخرى</label></div>`;
  document.addEventListener('change', e => { const r = e.target.closest && e.target.closest('[data-rsn]'); if (!r) return; const t = document.getElementById(r.dataset.rsn); if (!t) return;
    t.hidden = !!r.value; t.value = r.value; t.dispatchEvent(new Event('input', { bubbles: true })); if (!r.value) t.focus(); });
  const rsnFirst = inId => { const t = $(inId); return t && !t.hidden ? t : document.querySelector(`[data-rsn="${CSS.escape(inId)}"]`); };
  const rsnSync = t => { const v = t.value, rs = [...document.querySelectorAll(`[data-rsn="${CSS.escape(t.id)}"]`)], r = rs.find(x => x.value === v) || rs.find(x => !x.value); if (r) r.checked = true; t.hidden = RSN.includes(v); }; // يعيد الاختيار بعد إعادة الرسم
  // خيار ملف المصدر عند حذف فاتورة «رفع جديد»: نقله إلى «مرفوضة» (الافتراضي) أو حذفه
  const srcOptHtml = x => { const d = x.drv; if (!d || x.drvCopy || x.drvGone) return '';
    const n = 'dsrc-' + esc(x.id), many = (d.parts || 1) > 1;
    return `<fieldset class="dsrc"><legend>ملف المصدر «${esc(d.name || '')}»${many ? ` (فيه ${d.parts} فواتير)` : ''}</legend>
      <label><input type="radio" name="${n}" value="rej" checked> 📁 انقله إلى مجلد «مرفوضة»</label>
      <label><input type="radio" name="${n}" value="del"> 🗑 ${d.local ? 'احذفه من مجلد الكمبيوتر نهائيًا (لا يُسترجع)' : 'احذفه (إلى سلة Google Drive)'}</label>
      ${many ? '<small>يُحذف الملف بعد الانتهاء من كل فواتيره (اعتمادًا أو حذفًا).</small>' : ''}</fieldset>`; };
  const srcOptVal = x => { const r = document.querySelector(`input[name="dsrc-${CSS.escape(x.id)}"]:checked`); if (r && r.value === 'del') x.drvDelSrc = true; else delete x.drvDelSrc; };
  function trashInv(x, why, i, onUndo) {
    if (qdBlock(x)) return;
    if (i == null) i = list.indexOf(x); if (i < 0) return;
    x.delReason = why; list.splice(i, 1); x.deletedAt = new Date().toISOString(); trash.unshift(x); delete rrS[x.id]; save(); saveTrash(); draw(); if (ipd.open) ipdDraw();
    undoBar(x.drv ? 'رُفضت الفاتورة ونُقلت إلى «الفواتير المحذوفة»، و' + (x.drvDelSrc ? 'سيُحذف ملفها المصدر' : 'سيُنقل ملفها إلى مجلد «مرفوضة»') : `نُقلت الفاتورة إلى «الفواتير المحذوفة» أسفل الصفحة`,
      () => { trash.splice(trash.indexOf(x), 1); delete x.deletedAt; delete x.delReason; delete x.drvDelSrc; if (onUndo) onUndo(); list.splice(Math.min(i, list.length), 0, x); save(); saveTrash(); draw(); if (ipd.open) ipdDraw(); },
      () => { if (!x.deletedAt) return; if (x.drvCopy || delPending(x)) drvDropCopy(x); else if (x.drv) drvReject(x); });
  }
  // تقسيم مشكوك فيه: ملف قُسّم إلى فواتير لكن البيانات تقول إن التقسيم خطأ
  const spParts = o => list.filter(y => y.spl && y.spl.o === o);
  function spWhy(o) {
    const ps = spParts(o); if (!ps.length) return '';
    if (queue.some(j => j.spl && j.spl.o === o)) return ''; // ما زالت أجزاؤه تُقرأ
    if (ps.some(y => (y.spl.mq || 0) > 1)) return ps.length > 1 ? 'في إحدى الفواتير صفحات لأكثر من فاتورة (أكثر من رمز QR)' : 'الملف قُرئ فاتورة واحدة لكن فيه رموز QR لأكثر من فاتورة';
    if (ps.length > 1) {
      const nil = y => blank(y.invoice_number) && blank(y.total) && blank(y.vendor_name);
      if (ps.some(nil)) return 'جزء منه بلا رقم ولا مبلغ ولا مورد: ربما صفحة تكملة لفاتورة قبلها';
      if (ps.some(y => y.noQr) && ps.some(y => !y.noQr)) return 'بعض فواتيره فيها رمز QR وبعضها بلا رمز: ربما صفحات تكملة لفاتورة واحدة';
      const k = y => blank(y.invoice_number) ? '' : vatShort(y.vendor_tax_number) + '|' + String(y.invoice_number).trim();
      const ks = ps.map(k).filter(Boolean); if (new Set(ks).size < ks.length) return 'جزآن بنفس رقم الفاتورة ونفس المورد: يبدو أنهما فاتورة واحدة';
    }
    return '';
  }
  const spBad = () => [...new Set(list.filter(y => y.spl).map(y => y.spl.o))].map(o => ({ o, why: spWhy(o), ps: spParts(o) })).filter(r => r.why);
  const spRowHtml = r => `<div class="spbad"><span>⚠ «${esc(r.ps[0].spl.nm)}» (${r.ps.length > 1 ? r.ps.length + ' فواتير' : 'فاتورة واحدة'}): ${esc(r.why)}</span><button type="button" data-spredo="${esc(r.o)}">↺ احذف فواتيره وأعد اختيار التقسيم</button></div>`;
  function spRedo(o) {
    const ps = spParts(o); if (!ps.length) return;
    if (queue.some(j => j.spl && j.spl.o === o) || ps.some(y => live[y.id])) { toast('انتظر حتى تنتهي قراءة فواتير هذا الملف'); return; }
    const ver = ps.filter(y => y.verified || upl(y)); if (ver.length) { toast(`فيه ${ver.length} فاتورة معتمدة. تراجع عن اعتمادها أولًا ثم أعد اختيار التقسيم.`); return; }
    if (ps.some(y => y.drv)) { toast('هذا الملف من مجلد Drive: احذف فواتيره ثم أعده إلى مجلد المصدر'); return; }
    const f = SPO[o]; if (!f) { toast('الملف الأصلي لم يعد في الذاكرة (أُغلق التطبيق بعد قراءته). احذف فواتيره ثم ارفع الملف من جديد.'); return; }
    if (!ps.every(y => y.spAsk)) { ps.forEach(y => y.spAsk = 1); toast(`اضغط الزر مرة ثانية للتأكيد: تُنقل ${ps.length} فاتورة إلى «الفواتير المحذوفة» ويُعاد سؤالك عن طريقة تقسيم الملف`); setTimeout(() => ps.forEach(y => delete y.spAsk), 6000); return; }
    const at = new Date().toISOString();
    ps.forEach(y => { delete y.spAsk; const i = list.indexOf(y); if (i < 0) return; y.delReason = 'إعادة اختيار التقسيم'; list.splice(i, 1); y.deletedAt = at; trash.unshift(y); delete rrS[y.id]; });
    if (ipd.open && ps.some(y => y.id === ipd.cur)) ipd.cur = null;
    save(); saveTrash(); delete SPO[o]; addFiles([f], false, 'files', null, true);
    toast('حُذفت فواتير الملف. اختر طريقة التقسيم من جديد');
  }
  document.addEventListener('click', e => { const b = e.target.closest && e.target.closest('[data-spredo]'); if (b) spRedo(b.dataset.spredo); });
  // «🏷 من المورد؟»: فاتورة بلا رمز QR → اختيار المورد من القائمة ببحث سريع، ثم قراءة الفارغ فقط بقالبه
  const arN = s => P.normDigits(String(s || '')).normalize('NFKC').toLowerCase().replace(/[ً-ٰٟـ]/g, '').replace(/[أإآٱ]/g, 'ا').replace(/ة/g, 'ه').replace(/ى/g, 'ي').replace(/ؤ/g, 'و').replace(/ئ/g, 'ي').replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
  function setFld(x, k, v) { const t = document.createElement('input'); t.type = 'hidden'; t.dataset.iid = x.id; t.dataset.ik = k; t.value = v; $('ipdF').appendChild(t); t.dispatchEvent(new Event('change', { bubbles: true })); t.remove(); }
  const spk = { id: null };
  function spkList() {
    const m = new Map(); Object.entries(supNames || {}).forEach(([v, n]) => { if (n && !P.blockedVat(v)) m.set(v, { v, n: String(n), r: 0 }); });
    if (PR && PR.sups) PR.sups.forEach(z => { const v = vatShort(z.vat); if (v && !m.has(v) && z.name && !P.blockedVat(v)) m.set(v, { v, n: String(z.name), r: 0 }); });
    list.concat(trash).forEach(y => { const v = vatShort(y.vendor_tax_number); if (v && m.has(v)) { const e = m.get(v), t = Date.parse(y.at || '') || 1; if (t > e.r) e.r = t; } }); // الأحدث استخدامًا أولًا
    return [...m.values()].map(e => Object.assign(e, { k: arN(e.n) }));
  }
  function spkDraw() {
    const q = arN($('spkQ').value), qd = P.normDigits($('spkQ').value).replace(/\D/g, ''), all = spk.all || [];
    const ws = q ? q.split(' ') : [], hit = all.filter(e => (!ws.length || ws.every(w => e.k.includes(w))) || (qd.length >= 3 && e.v.includes(qd)));
    hit.sort((a, b) => (q && b.k.startsWith(q)) - (q && a.k.startsWith(q)) || b.r - a.r || a.n.localeCompare(b.n, 'ar'));
    $('spkL').innerHTML = hit.slice(0, 60).map(e => `<li><button type="button" data-spkv="${esc(e.v)}"><b>${esc(e.n)}</b><small dir="ltr">${esc(e.v)}…${e.r ? ' · استُخدم مؤخرًا' : ''}</small></button></li>`).join('') || `<li class="spke">لا يوجد مورد بهذا الاسم. اكتب اسمه في خانة «اسم المورد» يدويًا.</li>`;
    $('spkC').textContent = q || qd ? `${hit.length} نتيجة` : `${all.length} مورد · الأحدث استخدامًا أولًا`;
  }
  function spkOpen(id, cb) {
    const x = cb ? null : list.find(y => y.id === id); if (!x && !cb) return; spk.id = id; spk.cb = cb || null;
    let d = $('spkDlg'); if (!d) { d = document.createElement('dialog'); d.id = 'spkDlg'; d.className = 'spkdlg'; d.setAttribute('aria-labelledby', 'spkT');
      d.innerHTML = `<div class="spkh"><h3 id="spkT">🏷 من المورد؟</h3><button type="button" class="spkx" data-spkx aria-label="إغلاق">✕</button></div><p class="spkn">اكتب جزءًا من الاسم أو الرقم الضريبي. بعد الاختيار يملأ التطبيق اسم المورد ورقمه، ثم يقرأ الخانات الفارغة فقط بقالب المورد (ما كتبته أنت لا يتغير).</p><input type="search" id="spkQ" placeholder="بحث: اسم المورد أو رقمه الضريبي" autocomplete="off" enterkeyhint="search"><small id="spkC" class="spkc"></small><ul id="spkL" class="spkl"></ul>`;
      (ipd.open ? $('ipd') : document.body).appendChild(d);
      d.addEventListener('input', e => { if (e.target.id === 'spkQ') spkDraw(); });
      d.addEventListener('click', e => { if (e.target === d || e.target.closest('[data-spkx]')) { d.close(); return; } const b = e.target.closest('[data-spkv]'); if (b) spkPick(b.dataset.spkv); }); }
    else { const par = ipd.open ? $('ipd') : document.body; if (d.parentNode !== par) par.appendChild(d); }
    spk.all = spkList(); $('spkQ').value = ''; spkDraw(); d.showModal(); try { $('spkQ').focus(); } catch (e) { }
  }
  function spkPick(v) {
    const d = $('spkDlg'); if (d) d.close();
    const e = (spk.all || []).find(z => z.v === v); if (!e) return;
    if (spk.cb) { const f = spk.cb; spk.cb = null; f(e); return; }
    const x = list.find(y => y.id === spk.id); if (!x) return;
    if (locked(x, 'vendor_name') || locked(x, 'vendor_tax_number')) { toast(lockMsg(x)); return; }
    if (vatShort(x.vendor_tax_number) !== v) setFld(x, 'vendor_tax_number', v + '00003');
    if (x.vendor_name !== e.n) setFld(x, 'vendor_name', e.n);
    const empty = F.filter(([k]) => k !== 'payment_method' && (blank(x[k]) || String(x[k]).trim() === '')).length;
    if (!empty) { toast(`✓ المورد: ${e.n}`); return; }
    if (zoneFor(x) || aiAuto()) { toast(`✓ المورد: ${e.n}. جارٍ قراءة الخانات الفارغة بقالبه…`); reread(x.id, true); }
    else toast(`✓ المورد: ${e.n}. لا يوجد قالب لهذا المورد والقراءة السحابية غير متاحة: أكمل الخانات يدويًا`);
  }
  document.addEventListener('click', e => { const b = e.target.closest && e.target.closest('[data-spk]'); if (b) spkOpen(b.dataset.spk); });
  // ② «كل ملفات هذا المجلد من المورد…»: سؤال اختياري بعد اختيار المجلد وقبل القراءة
  // تأكيد قبل قراءة مجموعة ملفات (مجلد، أو عدة ملفات، أو مجلد Drive/الكمبيوتر، أو سحب مجلد) — طلب المستخدم 17 ديسمبر: تجنّب الرفع بالخطأ. الزر الافتراضي «إلغاء»
  // تأكيد رفع مجموعة ملفات للقراءة (18 ديسمبر: أُزيل اختيار المورد بطلب المستخدم؛ كل ملف يُتعرّف على مورده تلقائيًا)
  function fvAsk(files, kind, after) {
    const fs = [...files]; let d = $('fvDlg'); kind = kind || 'dir';
    if (!d) { d = document.createElement('dialog'); d.id = 'fvDlg'; d.className = 'spkdlg'; d.setAttribute('aria-labelledby', 'fvT'); document.body.appendChild(d); }
    const n = fs.filter(isInv).length;
    if (n && fs.some(f => !f.drv && isInv(f))) upfServer().catch(() => { }); // جلب مسبق لأسماء الملفات المرفوعة أثناء قراءة النافذة
    d.innerHTML = `<div class="spkh"><h3 id="fvT">📂 تأكيد رفع ${n} ملف للقراءة</h3><button type="button" class="spkx" data-fvx aria-label="إلغاء">✕</button></div>
        <p><b>هل تريد إضافة ${n} ملف إلى التطبيق وقراءتها الآن؟</b>${fs.length > n ? ` <small>(${fs.length - n} ملف ليس صورة ولا PDF يُتجاهل)</small>` : ''}</p>
        <div class="twnav"><button type="button" data-fvx>✕ إلغاء</button><span></span><button type="button" class="pri" data-fvgo>✓ نعم، ارفع ${n} ملف</button></div>`;
    d.onclick = e => { const b = e.target.closest('button'); if (e.target === d || (b && b.hasAttribute('data-fvx'))) { d.close(); return; } if (!b) return;
      if (b.hasAttribute('data-fvgo')) { d.close(); addFiles(fs, false, kind); if (after) after(); } };
    d.onchange = null;
    d.showModal(); const c = d.querySelector('.twnav [data-fvx]'); if (c) c.focus();
  }
  // ضريبة مقترحة 15% من الإجمالي (الإجمالي ÷ 115 × 15): زر «استخدمها» فقط، لا تُكتب تلقائيًا
  const taxSug = x => { if (!blank(x.tax_amount) && String(x.tax_amount).trim() !== '' && !vatOff(x.total, x.tax_amount) && !(+n2(x.tax_amount) >= +n2(x.total))) return ''; const t = +n2(x.total); return t > 0 ? (Math.round(t * 15 / 115 * 100) / 100).toFixed(2) : ''; };
  document.addEventListener('click', e => { const b = e.target.closest && e.target.closest('[data-taxsug]'); if (!b) return; const x = list.find(y => y.id === b.dataset.taxsug); if (!x) return; const v = taxSug(x); if (v) { setFld(x, 'tax_amount', v); toast('✓ كُتبت الضريبة ' + v + '. تأكد أنها تطابق الفاتورة'); } });
  // ======== قوالب الموردين للفواتير التي بلا باركود (16 ديسمبر) ========
  // بيانات إضافية للقالب: meta = { fp: بصمة نصية من رأس الفاتورة, fx: {name, vat, pay, tax15} قيم ثابتة, acc: {خانة: '1101…' آخر 10 اعتمادات} }
  // تُرسل إلى الإقرار داخل خانة وهمية _meta (في عمود النص المرجعي) فلا يحتاج الخادم أي تعديل
  const zMeta = k => { const t = zones[k]; return t ? (t.meta = t.meta || {}) : null; };
  function zIn() { for (const k in zones) { const t = zones[k], f = t && t.fields && t.fields._meta; if (!f) continue; if (f.a && f.a.m) t.meta = Object.assign({}, f.a.m, t.meta && t.meta.acc ? { acc: Object.assign({}, f.a.m.acc || {}, t.meta.acc) } : {}); delete t.fields._meta; } }
  const zOut = t => !t || !t.meta || !Object.keys(t.meta).length ? t : Object.assign({}, t, { fields: Object.assign({}, t.fields, { _meta: { pg: 0, x: 0, y: 0, w: 0, h: 0, a: { t: 'meta', off: 1, m: t.meta } } }) });
  const fpN = s => P.normDigits(String(s || '')).normalize('NFKC').replace(/[ً-ٰٟـ]/g, '').replace(/[أإآٱ]/g, 'ا').replace(/ة/g, 'ه').replace(/ى/g, 'ي').replace(/[^\p{L}\p{N}]+/gu, '').toLowerCase();
  async function fpFind(d, src) { // نبحث عن بصمة أي مورد في نص الفاتورة ثم في رأس الصفحة الأولى
    const ks = Object.keys(zones).filter(k => zones[k].meta && fpN(zones[k].meta.fp).length >= 4); if (!ks.length) return '';
    const hit = t => t && ks.find(k => t.includes(fpN(zones[k].meta.fp)));
    let k = hit(fpN(d && d._raw)); if (k) return k;
    if (src && src[0]) try { k = hit(fpN((await regionWords(src[0], { x: 0, y: 0, w: 1, h: 0.4 })).map(w => w.s).join(' '))); } catch (e) { console.warn(e); }
    return k || '';
  }
  function fpApply(x, k, why) { // المورد من البصمة (أو من اختيار المجلد) + القيم الثابتة
    const t = zones[k]; if (!t) return; const fx = (t.meta && t.meta.fx) || {};
    if (t.vat && fx.vat !== false && !(x.edited && x.edited.vendor_tax_number) && vatShort(x.vendor_tax_number) !== vatShort(t.vat)) { x.vendor_tax_number = t.vat; (x.zsrc = x.zsrc || {}).vendor_tax_number = 'tpl'; }
    if (fx.name !== false && !(x.edited && x.edited.vendor_name)) { const n = regOf(x) || t.name; if (n && x.vendor_name !== n) { x.vendor_name = n; (x.zsrc = x.zsrc || {}).vendor_name = 'tpl'; } }
    if (fx.pay && blank(x.payment_method)) { x.payment_method = fx.pay; (x.zsrc = x.zsrc || {}).payment_method = 'tpl'; }
    x.fpKey = k; x.fpWhy = why || 'fp';
  }
  function fxAfter(x) { // الضريبة 15% داخل الإجمالي إن لم تُقرأ (تُعلَّم لتراجعها)
    const k = zoneFor(x), fx = k && zones[k] && zones[k].meta && zones[k].meta.fx; if (!fx || !fx.tax15) return;
    const t = +n2(x.total); if (!(t > 0) || !(blank(x.tax_amount) || String(x.tax_amount).trim() === '' || +n2(x.tax_amount) >= t)) return;
    x.tax_amount = Math.round(t * 15 / 115 * 100) / 100; (x.zsrc = x.zsrc || {}).tax_amount = 'tpl'; x.taxCalc = 1;
  }
  function tplAfter(x) { fxAfter(x); const z = x.zsrc || {}, r = {}; TW_F.forEach(k => { if (z[k] === 'tpl' && !(x.edited && x.edited[k])) r[k] = 1; }); if (Object.keys(r).length) { x.tplRd = r; delete x.accDone; } }
  async function vkApply(x, vk, d, src) { // «كل ملفات هذا المجلد من المورد…»
    const q = d && d._qr, qv = q && vatShort(q.vat_number);
    if (qv && qv !== vk.v) { x.vkWarn = `اخترت أن ملفات المجلد من «${vk.n}»، لكن رمز QR في هذه الفاتورة لمورد آخر${q.seller ? ' («' + q.seller + '»)' : ''}، فأُخذ المورد من الرمز.`; return; }
    if (vk.k && zones[vk.k]) {
      const m = zones[vk.k].meta; if (m && m.fp && !q) { const fk = await fpFind(d, src); if (fk !== vk.k) x.vkWarn = `لا تظهر في هذه الفاتورة بصمة «${vk.n}». تأكد أنها من نفس المورد.`; }
      fpApply(x, vk.k, 'dir'); return;
    }
    if (!(x.edited && x.edited.vendor_tax_number)) { x.vendor_tax_number = vk.v + '00003'; (x.zsrc = x.zsrc || {}).vendor_tax_number = 'tpl'; }
    if (!(x.edited && x.edited.vendor_name)) { x.vendor_name = vk.n; (x.zsrc = x.zsrc || {}).vendor_name = 'tpl'; }
    x.fpWhy = 'dir';
  }
  // دقة القالب: عند الاعتماد، كل خانة قرأها القالب ولم تغيّرها = صحيحة
  function accRec(x) {
    if (!x || x.accDone || !x.tplRd) return; const k = zoneFor(x); if (!k || !zones[k]) return; const m = zMeta(k), a = m.acc = m.acc || {};
    Object.keys(x.tplRd).forEach(f => { a[f] = ((a[f] || '') + (x.edited && x.edited[f] ? '0' : '1')).slice(-10); });
    x.accDone = 1; zones[k].at = new Date().toISOString(); saveZones(); zMark(k);
  }
  const accOf = (k, f) => { const s = zones[k] && zones[k].meta && zones[k].meta.acc && zones[k].meta.acc[f]; return s ? [s.split('').filter(c => c === '1').length, s.length] : null; };
  const accPct = k => { const fs = Object.keys((zones[k] && zones[k].meta && zones[k].meta.acc) || {}); let g = 0, n = 0; fs.forEach(f => { const a = accOf(k, f); g += a[0]; n += a[1]; }); return n ? Math.round(100 * g / n) : null; };
  // ---------- ① معالج «📐 إنشاء قالب لهذا المورد» ----------
  const TW_F = ['invoice_number', 'invoice_date', 'total', 'tax_amount'], TW_S = ['المورد', 'بصمة المورد', 'قيم ثابتة', 'حدد الخانات', 'جرّب واحفظ'];
  const tw = { id: null, step: 0, lines: null, lid: null, d: {}, ai: null };
  // ✨ اقتراحات الذكاء في معالج القالب: تُرسم على الصورة قبل قبولها (المختارة فقط)، ولا تُكتب في القالب إلا بـ«✓ استخدم المختار»، ولا تُحفظ إلا بـ«✓ حفظ القالب»
  function twPrevBox(x, k) { const a = tw.ai; if (!a || a.st !== 'done' || a.id !== x.id) return null; const p = a.props.find(z => z.f === k && z.on); return p ? p.r : null; }
  function twOpen(id) { if (tw.snap && tw.id && tw.id !== id) twCancel(true); tw.snap = JSON.stringify(zones); tw.ex = null; tw.id = id; tw.step = 0; tw.ai = null; tw.tried = 0; tw.lines = null; tw.lid = null; tw.d = {}; if (ipd.open) { ipdMode('brw'); ipdDraw(); } const el = $('ipdTw'); if (el) el.scrollIntoView({ block: 'start', behavior: 'smooth' }); }
  function twKey(x) { return vendorKey(x) || zoneFor(x); }
  async function twLines(x) { // أسطر رأس الفاتورة (مرشحات البصمة)
    if (tw.lid === x.id && tw.lines) return; tw.lid = x.id; tw.lines = 'wait'; ipdDraw();
    let out = [];
    try { const rec = await getRec(x.id, x), c = { rec, pages: (rec && rec.pages) || [], src: [], pdf: null }; const s = await loadSrc(c, 0);
      const ws = s ? await regionWords(s, { x: 0, y: 0, w: 1, h: 0.4 }) : []; const rows = [];
      ws.slice().sort((a, b) => a.y - b.y).forEach(w => { const r = rows.find(r => Math.abs(r.y - w.y) < Math.max(0.006, w.h * 0.6)); if (r) r.ws.push(w); else rows.push({ y: w.y, ws: [w] }); });
      out = rows.map(r => r.ws.sort((a, b) => b.x - a.x).map(w => w.s).join(' ').trim()).filter(t => fpN(t).length >= 4 && !/\d[\d,]*\.\d{2}/.test(P.normDigits(t)) && !/^\W*\d{1,4}[\/.\-]\d{1,2}[\/.\-]\d{1,4}\W*$/.test(P.normDigits(t))).slice(0, 8); // بلا مبالغ ولا تواريخ (تتغير من فاتورة لأخرى)
    } catch (e) { console.warn(e); }
    if (tw.lid === x.id) { tw.lines = out; ipdDraw(); }
  }
  function twHtml(x) {
    if (tw.id !== x.id) return '';
    const k = twKey(x), t = k && zones[k], m = (t && t.meta) || {}; if (tw.ex == null && t && tw.snap && JSON.parse(tw.snap)[k]) tw.ex = 1; const fx = Object.assign({ name: true, vat: true, pay: '', tax15: true }, m.fx || {}, tw.d.fx || {});
    const st = `<div class="twst">${TW_S.map((s, i) => `<span class="${i === tw.step ? 'on' : i < tw.step ? 'done' : ''}">${i < tw.step ? '✓ ' : ''}${i + 1} ${s}</span>`).join('')}</div>`;
    const nav = (back, next, ok) => `<div class="twnav">${back ? `<button type="button" data-tws="${tw.step - 1}">→ السابق</button>` : ''}<span></span>${next ? `<button type="button" class="pri" data-tws="${tw.step + 1}"${ok ? '' : ' disabled'}>${next} ←</button>` : ''}</div>`;
    let b = '';
    if (tw.step === 0) {
      const v = vatShort(x.vendor_tax_number), nm = regOf(x) || x.vendor_name;
      const ex = v && k && zones[k] && (Object.keys(zones[k].fields || {}).length || (zones[k].meta && (zones[k].meta.fp || zones[k].meta.fx))) ? zones[k] : null;
      const sm = ex ? [Object.keys(ex.fields || {}).length ? 'الخانات: ' + Object.keys(ex.fields).map(f => label(f)).join('، ') : '', ex.meta && ex.meta.fp ? `البصمة: «${esc(ex.meta.fp)}»` : 'بلا بصمة', accPct(k) != null ? `الدقة: ${accPct(k)}%` : ''].filter(Boolean).join(' · ') : '';
      b = `<p>اختر مورد هذه الفاتورة أولًا. القالب يُحفظ له، ويُستعمل لكل فواتيره القادمة.</p>
        <div class="twv">${v ? `<b>${esc(nm || '')}</b> <bdi dir="ltr">${esc(x.vendor_tax_number)}</bdi>` : '<b class="bad">لم يُحدَّد المورد</b>'} <button type="button" data-spk="${esc(x.id)}">🏷 ${v ? 'غيّر المورد' : 'من المورد؟'}</button></div>
        ${!v ? '' : ex ? `<div class="twex"><b>📐 لهذا المورد قالب محفوظ.</b><small>${sm}</small><span>هل تريد تعديله؟ لن يتغير شيء حتى تضغط «✓ حفظ القالب» في الخطوة الأخيرة.</span></div>` : '<div class="twnew"><b>🆕 لا يوجد قالب لهذا المورد بعد.</b><span>سيُنشأ قالب جديد عند «✓ حفظ القالب» في الخطوة الأخيرة.</span></div>'}`
        + (ex ? `<div class="twnav"><button type="button" id="twCancel">↩ تراجع</button><span></span><button type="button" class="pri" data-tws="1">✏️ تعديل القالب ←</button></div>` : nav(0, 'التالي: بصمة المورد', !!v));
    } else if (tw.step === 1) {
      if (tw.lid !== x.id || !tw.lines) twLines(x);
      const fp = tw.d.fp != null ? tw.d.fp : (m.fp || '');
      b = `<p>اختر نصًا ثابتًا يظهر في رأس كل فواتير هذا المورد. عند قراءة فاتورة بلا رمز QR يبحث التطبيق عنه فيعرف المورد وقالبه. الأرقام (السجل التجاري، الجوال، الرقم الضريبي) أدق من الاسم.</p>
        ${tw.lines === 'wait' ? '<p class="mini">⏳ جارٍ قراءة رأس الفاتورة…</p>' : (tw.lines || []).length ? `<div class="twl">${tw.lines.map((l, i) => `<button type="button" data-twfp="${i}" aria-pressed="${fpN(l) === fpN(fp)}">${esc(l)}</button>`).join('')}</div>` : '<p class="mini">لم يُقرأ نص واضح من رأس الفاتورة. اكتب البصمة بنفسك.</p>'}
        <label class="twin"><span>البصمة (يمكنك تقصيرها لجزء ثابت، مثل رقم السجل فقط)</span><input type="text" id="twFp" value="${esc(fp)}" autocomplete="off" placeholder="مثال: 1010456789"></label>
        ${fp && fpN(fp).length < 4 ? '<p class="bad mini">البصمة قصيرة جدًا: 4 أحرف أو أرقام على الأقل.</p>' : fp && !/\d{5}/.test(P.normDigits(fp)) ? '<p class="mini">⚠ الاسم وحده قد يتشابه مع موردين آخرين أو يُقرأ بأخطاء. الرقم أدق.</p>' : ''}` + nav(1, 'التالي: القيم الثابتة', true);
    } else if (tw.step === 2) {
      b = `<p>ما يتكرر في كل فواتير المورد يُحفظ في القالب ولا يُقرأ من الصورة، فيبقى على القراءة رقم الفاتورة والتاريخ والإجمالي.</p>
        <label class="twck"><input type="checkbox" data-twfx="name"${fx.name ? ' checked' : ''}> اسم المورد: <b>${esc(regOf(x) || x.vendor_name || '')}</b></label>
        <label class="twck"><input type="checkbox" data-twfx="vat"${fx.vat ? ' checked' : ''}> الرقم الضريبي: <bdi dir="ltr">${esc(x.vendor_tax_number || '')}</bdi></label>
        <label class="twck"><input type="checkbox" data-twfx="tax15"${fx.tax15 ? ' checked' : ''}> الضريبة 15% داخل الإجمالي (تُحسب إن لم تُقرأ، وتُعلَّم لتتأكد منها)</label>
        <label class="twin"><span>طريقة الدفع المعتادة</span><select data-twfx="pay"><option value="">بدون (تُختار لكل فاتورة)</option>${PAYS.map(p => `<option${p === fx.pay ? ' selected' : ''}>${esc(p)}</option>`).join('')}</select></label>` + nav(1, 'التالي: حدد الخانات', true);
    } else if (tw.step === 3) {
      const done = TW_F.filter(f => tplHas(x, f));
      b = `<p>اضغط «⌖ حدّد» لكل خانة ثم ارسم مربعًا حول قيمتها على الصورة. يحفظ التطبيق مكانها <b>بجوار عنوانها المطبوع</b> (مثل «الإجمالي»)، فيجدها حتى لو اختلف طول الفاتورة.</p>
        <div class="twf">${TW_F.map(f => `<div class="${tplHas(x, f) ? 'ok' : ''}"><span>${tplHas(x, f) ? '✓' : '○'} ${esc(label(f))}</span><b dir="ltr">${esc(blank(x[f]) ? '—' : x[f])}</b>${tplHas(x, f) && zones[k].fields[f].a ? '<small>بجوار العنوان ✓</small>' : '<small></small>'}<button type="button" data-twpk="${f}">⌖ ${tplHas(x, f) ? 'عدّل' : 'حدّد'}</button></div>`).join('')}</div>
        ${fx.tax15 && !tplHas(x, 'tax_amount') ? '<p class="mini">الضريبة اختيارية هنا: تُحسب 15% من الإجمالي إن لم تحددها.</p>' : ''}${twAiHtml(x, k)}` + nav(1, 'التالي: جرّب القالب', done.filter(f => f !== 'tax_amount' || !fx.tax15).length >= (fx.tax15 ? 3 : 4));
    } else {
      const others = list.filter(y => y.id !== x.id && !y.verified && !upl(y) && (zoneFor(y) === k || (m.fp && y.noQr && !vatShort(y.vendor_tax_number)))); // فواتير المورد، وفواتير بلا مورد قد يتعرّف عليها التطبيق بالبصمة
      const y0 = tw.tried && x.fpKey === k ? `<p class="fphit">✓ هذه الفاتورة قُرئت بالقالب${x.fpWhy === 'fp' ? ' وتعرّف التطبيق على المورد من البصمة' : ''}. راجع خاناتها في الأسفل.</p>` : tw.tried ? '<p class="vkwarn">⚠ لم يتعرّف التطبيق على بصمة المورد في هذه الفاتورة. جرّب بصمة أقصر (رقم ثابت) من الخطوة 2.</p>' : '';
      b = y0 + `<p>جرّب القالب على فاتورة أخرى لنفس المورد: يعيد التطبيق قراءتها بالقالب وتراها أمامك. ما كتبته بيدك لا يتغير.</p>
        ${others.length ? `<div class="twl">${others.slice(0, 6).map(y => `<button type="button" data-twtry="${esc(y.id)}">جرّب على: ${esc(y.invoice_number || y.file || 'فاتورة')} ${blank(y.total) ? '' : '· ' + esc(money(y.total))}</button>`).join('')}</div>` : '<p class="mini">لا توجد الآن فاتورة أخرى لهذا المورد تحت المراجعة. سيُطبَّق القالب على فواتيره القادمة تلقائيًا.</p>'}
        <div class="twnav"><button type="button" data-tws="3">→ عدّل الأماكن</button><span></span><button type="button" class="pri" id="twSave">✓ حفظ القالب</button></div>`;
    }
    return `<section class="tw" aria-label="إنشاء قالب للمورد"><div class="twh"><b>📐 ${tw.ex ? 'تعديل قالب هذا المورد' : 'إنشاء قالب لهذا المورد'}</b><button type="button" class="twx" id="twX" aria-label="إلغاء: يعود القالب كما كان">✕ إلغاء</button></div>${st}${b}</section>`;
  }
  function twAiHtml(x, k) {
    const a = tw.ai && tw.ai.id === x.id ? tw.ai : null, t = k && zones[k];
    if (!gs || !GURL) return '';
    if (!a || a.st === 'err') return `<div class="twai"><button type="button" class="aigo" id="twAiGo">✨ حسّن القالب بالذكاء الاصطناعي</button><p>يقرأ هذه الفاتورة ويقترح بصمة المورد وأماكن الخانات، وترسم الاقتراحات على الصورة. تختار ما تقبله، ولا يتغير القالب حتى تضغط «✓ حفظ القالب».</p>${a && a.msg ? `<p class="bad">${esc(a.msg)}</p>` : ''}</div>`;
    if (a.st === 'busy') return '<div class="twai"><button type="button" class="aigo" disabled>⏳ جارٍ قراءة الفاتورة واقتراح أماكن الخانات…</button></div>';
    const n = a.props.filter(p => p.on).length + (a.fp && a.fpOn ? 1 : 0);
    const cur = f => t && t.fields && t.fields[f];
    return `<div class="twai"><p><b>✨ اقتراحات الذكاء الاصطناعي</b> (المختارة مرسومة على الصورة). اختر ما تقبله:</p>
      ${a.fp ? `<label><input type="checkbox" data-twai="fp"${a.fpOn ? ' checked' : ''}><span><b>بصمة المورد: «${esc(a.fp)}»</b><small>نص ثابت في رأس فواتيره يتعرّف به التطبيق على المورد في الفواتير بلا باركود.${m0fp(k) ? ` البصمة الحالية: «${esc(m0fp(k))}».` : ''}</small></span></label>` : ''}
      ${a.props.map(p => `<label><input type="checkbox" data-twai="${p.f}"${p.on ? ' checked' : ''}><span><b>${esc(label(p.f))}${p.user ? ' 🔒' : ''}: <bdi dir="ltr">${esc(blank(p.v) ? '—' : misShow(p.f, p.v))}</bdi></b><small>${p.user ? 'مكان حددتَه بيدك: لا يتغير إلا إن اخترت هذا الاقتراح.' : cur(p.f) ? 'يستبدل المكان الحالي في القالب.' : 'مكان جديد: لم تكن في القالب.'}</small></span></label>`).join('') || '<p>لم يحدد الذكاء أماكن واضحة لخانات القالب في هذه الفاتورة.</p>'}
      <div class="twnav"><button type="button" id="twAiNo">✕ تجاهل الاقتراحات</button><span></span><button type="button" class="pri" id="twAiUse"${n ? '' : ' disabled'}>✓ استخدم المختار (${n}) ←</button></div></div>`;
  }
  const m0fp = k => (k && zones[k] && zones[k].meta && zones[k].meta.fp) || '';
  async function twAi(x) {
    if (tw.ai && tw.ai.st === 'busy') return; const id = x.id;
    tw.ai = { id, st: 'busy' }; ipdDraw();
    try {
      ai.pauseUntil = 0; const pl = await aiPages(id, x); if (!pl) throw Object.assign(new Error('nopg'), { m: 'لا توجد صورة لهذه الفاتورة' });
      const d = await aiRead(pl, null, '', { tier: 'best', fp: 1 }); if (!tw.ai || tw.ai.id !== id) return;
      const k = twKey(x), t = k && zones[k], n = pl.length;
      const props = TW_F.filter(f => d._loc && d._loc[f]).map(f => { const c = t && t.fields && t.fields[f], user = !!(c && !c.ai), r = d._loc[f]; return { f, v: d[f], user, on: !user, r: { pg: r.pg, x: r.x, y: r.y, w: r.w, h: r.h }, z: { pg: pgFor(f, r.pg, n), x: +r.x.toFixed(4), y: +r.y.toFixed(4), w: +r.w.toFixed(4), h: +r.h.toFixed(4), ai: 1 } }; });
      const fp = d._fp && fpN(d._fp).length >= 4 && fpN(d._fp) !== fpN(m0fp(k)) ? d._fp : '';
      tw.ai = { id, st: 'done', d, props, fp, fpOn: !!fp };
    } catch (e) { console.warn('twAi', e); if (tw.ai && tw.ai.id === id) tw.ai = { id, st: 'err', msg: (e && e.m) || aiErrMsg() }; }
    if (tw.id === id) { ipdDraw(); ipdMarks(); }
  }
  function twAiUse(x) {
    const a = tw.ai; if (!a || a.st !== 'done' || a.id !== x.id) return; const k = twKey(x); if (!k) { toast('حدّد المورد أولًا (الخطوة 1)'); return; }
    const on = a.props.filter(p => p.on), t = zones[k] = zones[k] || { fields: {} }; t.fields = t.fields || {};
    on.forEach(p => { t.fields[p.f] = Object.assign({}, p.z); if (x.zrect) delete x.zrect[p.f]; });
    if (on.length) { Object.assign(t, { name: t.name || regOf(x) || x.vendor_name || '', vat: t.vat || vatOf(x) || '', nameKey: t.nameKey || nameKey(regOf(x) || x.vendor_name) || '', at: new Date().toISOString() }); saveZones(); zMark(k); }
    if (a.fp && a.fpOn) tw.d.fp = a.fp;
    const r = aiMerge(x, a.d); save(); tw.ai = null;
    tw.step = 4; ipdMode('brw'); ipdDraw(); draw();
    toast(`✓ أُضيفت اقتراحات الذكاء إلى القالب (${on.length} خانة${a.fp && a.fpOn ? ' والبصمة' : ''})${r.filled ? ` · امتلأت ${r.filled} خانة فارغة` : ''}. جرّبه ثم «✓ حفظ القالب»`);
  }
  document.addEventListener('change', e => { const f = e.target.dataset && e.target.dataset.twai; if (!f || !tw.ai || tw.ai.st !== 'done') return;
    if (f === 'fp') tw.ai.fpOn = e.target.checked; else { const p = tw.ai.props.find(z => z.f === f); if (p) p.on = e.target.checked; }
    ipdDraw(); ipdMarks(); });
  function twCancel(quiet) { // يعيد كل القوالب كما كانت عند فتح المعالج
    if (tw.snap) { let old = {}; try { old = JSON.parse(tw.snap); } catch (e) { } const ks = new Set([...Object.keys(old), ...Object.keys(zones)]);
      ks.forEach(k => { if (JSON.stringify(old[k] || null) !== JSON.stringify(zones[k] || null)) { if (old[k]) zones[k] = old[k]; else delete zones[k]; zMark(k); } }); saveZones(); }
    tw.snap = null; tw.id = null; tw.d = {}; tw.ex = null; tw.ai = null; if (ipd.mode === 'fix') ipdMode('brw'); if (!quiet) { ipdDraw(); toast('أُلغي: القالب كما كان'); } }
  function twSaveMeta(x) { // يحفظ البصمة والقيم الثابتة في قالب المورد (ويُنشئه إن لم يوجد)
    const k = twKey(x); if (!k) return '';
    const t = zones[k] = zones[k] || { fields: {} }; Object.assign(t, { name: regOf(x) || x.vendor_name || t.name || '', vat: vatOf(x) || t.vat || '', nameKey: nameKey(regOf(x) || x.vendor_name) || t.nameKey || '', at: new Date().toISOString() });
    const m = zMeta(k); if (tw.d.fp != null) { if (fpN(tw.d.fp).length >= 4) m.fp = tw.d.fp.trim(); else delete m.fp; }
    if (tw.d.fx) m.fx = Object.assign({ name: true, vat: true, pay: '', tax15: true }, m.fx || {}, tw.d.fx);
    saveZones(); zMark(k); return k;
  }
  document.addEventListener('click', e => {
    const b = e.target.closest && e.target.closest('[data-tw],[data-tws],[data-twfp],[data-twpk],[data-twtry],#twX,#twSave,#twCancel,[data-twback],#twAiGo,#twAiUse,#twAiNo'); if (!b) return;
    if (b.dataset.twback) { if (list.some(y => y.id === tw.id)) ipdSel(tw.id); else twCancel(); return; }
    if (b.dataset.tw) { twOpen(b.dataset.tw); return; }
    const x = list.find(y => y.id === tw.id); if (!x) { tw.id = null; return; }
    if (b.id === 'twX' || b.id === 'twCancel') { twCancel(); return; }
    if (b.id === 'twAiGo') { twAi(x); return; }
    if (b.id === 'twAiUse') { twAiUse(x); return; }
    if (b.id === 'twAiNo') { tw.ai = null; ipdDraw(); ipdMarks(); toast('تُجوهلت اقتراحات الذكاء: القالب كما هو'); return; }
    if (b.dataset.tws) { if (tw.ai && tw.ai.st !== 'busy') tw.ai = null; tw.step = Math.max(0, Math.min(4, +b.dataset.tws)); if (tw.step === 3 && !$('ipd').classList.contains('m-fix')) ipdMode('fix'); else if (tw.step !== 3) ipdMode('brw'); ipdDraw(); return; }
    if (b.dataset.twfp) { tw.d.fp = tw.lines[+b.dataset.twfp]; ipdDraw(); return; }
    if (b.dataset.twpk) { const t = document.createElement('button'); t.type = 'button'; t.hidden = true; t.dataset.pick = x.id; t.dataset.pk = b.dataset.twpk; document.body.appendChild(t); t.click(); t.remove(); return; }
    if (b.dataset.twtry) { const id = b.dataset.twtry; twSaveMeta(x); reread(id); toast('جارٍ قراءة الفاتورة بالقالب… ستُفتح أمامك'); const w = setInterval(() => { if (!live[id]) { clearInterval(w); tw.id = id; tw.step = 4; tw.tried = (tw.tried || 0) + 1; ipdSel(id); } }, 700); setTimeout(() => clearInterval(w), 90000); return; }
    if (b.id === 'twSave') { const k = twSaveMeta(x); tw.id = null; tw.snap = null; tw.ai = null; ipdDraw(); toast(k ? `✓ حُفظ قالب «${(zones[k] && zones[k].name) || 'المورد'}». فواتيره القادمة تُقرأ به، ويُتعرَّف عليها بالبصمة` : 'تعذّر حفظ القالب: حدّد المورد'); return; }
  });
  document.addEventListener('input', e => { if (e.target.id === 'twFp') { tw.d.fp = e.target.value; } });
  document.addEventListener('change', e => { const f = e.target.dataset && e.target.dataset.twfx; if (!f) return; tw.d.fx = tw.d.fx || {}; tw.d.fx[f] = e.target.type === 'checkbox' ? e.target.checked : e.target.value; if (e.target.id === 'twFp') return; });
  function unverify(x, undoFn) {
    if (!x || !x.verified || qdBlock(x)) return;
    x.verified = false; x.vNote = 'عُدّلت بعد الاعتماد، فرجعت «غير معتمدة». اعتمدها من جديد.'; save();
    undoBar('عدّلت فاتورة معتمدة فرجعت غير معتمدة', () => { if (undoFn) undoFn(); x.verified = true; x.vNote = ''; save(); draw(); });
  }
  function setVerified(x, v) {
    const prev = { verified: !!x.verified, vNote: x.vNote || '' }; if (prev.verified === v) return;
    x.verified = v; x.vNote = ''; delete x.upErr; if (v && !upl(x)) { x.verAt = new Date().toISOString(); upKeep(); } save(); draw();
    const w = v ? issues(x) : [];
    // قرار المستخدم 18 ديسمبر: لا زر «تراجع» بعد الاعتماد (الرفع إلى الإقرار يبدأ فورًا). التراجع بعد الرفع من تبويب «📊 الإقرار» ← «↩ التراجع عن الرفع»
    if (v) toast(w.length ? '⚠ اعتُمدت وفيها ملاحظات: ' + w[0] : 'اعتُمدت الفاتورة · تُرفع إلى الإقرار الآن');
    else undoBar('أُلغي اعتماد الفاتورة' + (x.drvCopy ? '. نسختها في مجلد الوجهة باقية' : ''), () => { Object.assign(x, prev); save(); draw(); });
    const n = document.querySelector(`[data-ver="${CSS.escape(x.id)}"]`); if (n) n.focus({ preventScroll: true });
  }
  // تحذير المكررة داخل التطبيق: لا تُعتمد ولا تُصدَّر، والمتاح تعديل رقمها أو حذفها فقط
  const dupAppHtml = x => !x.verified && twinsOf(x).length ? `<p class="dupn">⛔ مكررة: ${twinsOf(x).length === 1 ? 'فاتورة أخرى' : twinsOf(x).length + ' فواتير أخرى'} في التطبيق بنفس المورد ونفس رقم الفاتورة${twinsOf(x).some(y => y.verified) ? ' (منها معتمدة)' : ''}. لا تُعتمد ولا تُصدَّر حتى تعدّل رقم الفاتورة أو الرقم الضريبي، أو تحذفها.<span class="zbtns"><button type="button" data-openipd="${esc(x.id)}">✏️ تعديل مع الملف</button><button type="button" data-reread="${esc(x.id)}"${live[x.id] ? ' disabled' : ''}>🔄 إعادة قراءة الملف</button><button type="button" class="del" data-del="${esc(x.id)}">🗑 حذف هذه الفاتورة</button></span></p>` : '';
  const dupBadge = x => twinsOf(x).length ? `<small class="db">⚠ مكررة: نفس المورد ونفس رقم الفاتورة</small>` : '';
  // ---------- التجميع (المورد، المشروع، طريقة الدفع، الشهر، التصدير) والترتيب ----------
  const VK = 'invoice-simple-view-v2';
  let vw = { group: '', sort: 'new', show: '', mode: 'rows' }; try { Object.assign(vw, JSON.parse(localStorage.getItem(VK) || '{}')); } catch { }
  const saveVw = () => { try { localStorage.setItem(VK, JSON.stringify(vw)); } catch { } };
  const vLabel = x => x.vendor_name || vatShort(x.vendor_tax_number) || 'مورد غير معروف';
  const cmpAr = (a, b) => String(a).localeCompare(String(b), 'ar', { numeric: true, sensitivity: 'base' });
  const MONTHS = ['يناير', 'فبراير', 'مارس', 'أبريل', 'مايو', 'يونيو', 'يوليو', 'أغسطس', 'سبتمبر', 'أكتوبر', 'نوفمبر', 'ديسمبر'];
  const dOf = x => /^\d{4}-\d{2}-\d{2}$/.test(x.invoice_date || '') ? x.invoice_date : '';
  const vendorName = k => { if (k === '?') return 'مورد غير معروف'; const c = new Map(); list.forEach(z => { if ((vKey(z) || '?') === k) { const n = vLabel(z); c.set(n, (c.get(n) || 0) + 1); } }); return [...c.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] || 'مورد غير معروف'; };
  // لكل تجميع: مفتاح المجموعة، اسمها، والخانات التي تظهر في رأس المجموعة فلا تتكرر في كل فاتورة
  const GR = {
    vendor: { k: x => vKey(x) || '?', name: k => vendorName(k), meta: k => k.startsWith('v:') ? 'الرقم الضريبي ' + ((list.find(z => vKey(z) === k) || {}).vendor_tax_number || '') : '', hide: ['vendor_name', 'vendor_tax_number'], order: (a, b) => a === '?' ? 1 : b === '?' ? -1 : cmpAr(vendorName(a), vendorName(b)) },
    project: { k: x => x.project || '?', name: k => k === '?' ? 'بدون مشروع' : (projLabel(k) === k ? 'المشروع ' + k : projLabel(k)), hide: [], order: (a, b) => a === '?' ? 1 : b === '?' ? -1 : cmpAr(a, b) },
    pay: { k: x => x.payment_method || '?', name: k => k === '?' ? 'بدون طريقة دفع' : k, hide: ['payment_method'], order: (a, b) => a === '?' ? 1 : b === '?' ? -1 : (PAYS.indexOf(a) + 1 || 99) - (PAYS.indexOf(b) + 1 || 99) || cmpAr(a, b) },
    month: { k: x => dOf(x).slice(0, 7) || '?', name: k => k === '?' ? 'بدون تاريخ' : MONTHS[+k.slice(5, 7) - 1] + ' ' + k.slice(0, 4), hide: [], order: (a, b) => a === '?' ? 1 : b === '?' ? -1 : cmpAr(b, a) },
    ver: { k: x => x.verified ? '1' : '0', name: k => k === '1' ? '✓ المعتمدة' : '✗ غير المعتمدة', hide: [], order: (a, b) => cmpAr(a, b) },
  };
  // الاعتماد = النقل إلى الإقرار الآن، فدُمج «في الإقرار» مع «المعتمدة»
  if (vw.group === 'sent') vw.group = 'ver';
  if (['sent', 'unsent', 'ver', 'unver'].includes(vw.show)) vw.show = '';
  if (vw.group && !GR[vw.group]) vw.group = '';
  const gClosed = new Set();
  if (vw.mode !== 'cards') vw.mode = 'rows';
  let rowOpen = null; // في عرض الصفوف: فاتورة مفتوحة كبطاقة كاملة في مكانها (من «فتح الفاتورة في القائمة»)
  // صف مختصر: المورد ورقم الفاتورة، التاريخ، المبلغ، الضريبة، الحالة. الضغط يفتحه في صفحة المراجعة مع الصورة
  const rowChip = x => x.verified ? (!upl(x) ? (upWarnLive(x) ? (upWarnLive(x).merged ? '<span class="chip bad">⚠ مدموجة سابقًا؟</span>' : '<span class="chip bad">⚠ مكررة في الإقرار؟</span>') : x.upErr ? '<span class="chip bad">⚠ تعذّر الرفع</span>' : x.upQd ? '<span class="chip w">⏱ في طابور الرفع على الخادم</span>' : '<span class="chip w">⏳ بانتظار الرفع</span>')
      : x.srvMerged ? '<span class="chip ok">🏁 مدموجة في ExpensesT</span>' : x.srvMiss ? '<span class="chip bad">⛔ ليست في الإقرار</span>' : x.drvCopy && x.drvCopy.nofile ? '<span class="chip w">☁ بلا ملف</span>' : `<span class="chip ok">☁ في الإقرار${upId(x) ? ' ' + esc(idT(upId(x))) : ''}</span>`)
    : upl(x) ? `<span class="chip w">☁ في الإقرار${upId(x) ? ' ' + esc(idT(upId(x))) : ''} · عُدّلت</span>` // مرفوعة ثم أُلغي اعتمادها: سجلها باقٍ في الإقرار حتى تُعتمد من جديد
    : dupLive(x) || twinsOf(x).length ? '<span class="chip bad">⛔ مكررة</span>' : must(x).length ? '<span class="chip bad">⛔ ناقصة</span>' : issues(x).length ? '<span class="chip w">ملاحظات</span>' : '<span class="chip n">جاهزة</span>';
  const rowHtml = (x, hideV) => `<button type="button" class="r" id="c-${esc(x.id)}" data-row="${esc(x.id)}"><span class="rvn">${hideV ? '' : `<b>${esc(vLabel(x))}</b>`}<small>رقم <bdi>${esc(x.invoice_number || '—')}</bdi></small></span><span class="rd">${esc(dOf(x) || '—')}</span><span class="rn">${esc(money(x.total))}</span><span class="rn rx">${esc(money(x.tax_amount))}</span>${rowChip(x)}</button>`;
  const rowsHead = '<div class="r hd" aria-hidden="true"><span>المورد · رقم الفاتورة</span><span>التاريخ</span><span class="rn">المبلغ</span><span class="rn rx">الضريبة</span><span>الحالة</span></div>';
  // يُعرض كبطاقة كاملة: في عرض البطاقات، أو أثناء تعديل فاتورة معتمدة، أو طلب حذفها، أو فتحها من صفحة المراجعة
  const asCard = x => vw.mode === 'cards' || edA[x.id] || delAsk === x.id || rowOpen === x.id;
  function itemsHtml(xs, hide) {
    if (vw.mode === 'cards') return xs.map((x, i) => card(x, false, { odd: i % 2, hide })).join('');
    let h = '', run = [];
    const flush = () => { if (run.length) h += `<div class="rows">${rowsHead}${run.map(x => rowHtml(x, hide && hide.includes('vendor_name'))).join('')}</div>`; run = []; };
    xs.forEach(x => { if (asCard(x)) { flush(); h += card(x, false, { hide }); } else run.push(x); }); flush();
    return h + '<p class="rhint">اضغط أي فاتورة لفتحها في صفحة المراجعة (الصورة والخانات معًا).</p>';
  }
  // تبويبان للفواتير: «تحت المراجعة» (غير المعتمدة) و«المعتمدة»، ولكل منهما فلاتره
  let curTab = 'i'; // التبويب الحالي (i: تحت المراجعة، v: المعتمدة، u، d، s، z)
  const isVerTab = () => curTab === 'v';
  const partList = () => list.filter(x => !!x.verified === isVerTab());
  const SHOWS = { rev: ['', 'must', 'iss'], ver: ['', 'pend', 'uperr', 'up', 'srvmiss', 'nofile'] };
  const SHOWF = { must: x => must(x).length, iss: x => issues(x).length, dup: x => twinsOf(x).length, dupsrv: x => dupLive(x), srvmiss: x => x.verified && upl(x) && x.srvMiss, nofile: x => x.verified && upl(x) && x.drvCopy && x.drvCopy.nofile,
    pend: x => pendUp(x), up: x => x.verified && upl(x), uperr: x => pendUp(x) && !!(x.upErr || upWarnLive(x)) };
  // كل فاتورة مكررة (مع الإقرار أو داخل التطبيق) تظهر في قسم «🔁 الفواتير المكررة» فقط، لا في القوائم
  const isDupX = x => !!(dupLive(x) || (pendUp(x) && !x.upQd && upWarnLive(x)) || twinsOf(x).length);
  function viewList() {
    let a = partList().filter(x => !isDupX(x));
    if (!SHOWS[isVerTab() ? 'ver' : 'rev'].includes(vw.show)) vw.show = '';
    if (vw.show) a = a.filter(x => SHOWF[vw.show](x));
    if (vw.sort === 'date') a.sort((p, q) => (dOf(q) ? 1 : 0) - (dOf(p) ? 1 : 0) || cmpAr(dOf(q), dOf(p)));
    else if (vw.sort === 'amount') a.sort((p, q) => (+q.total || 0) - (+p.total || 0));
    else if (vw.sort === 'no') a.sort((p, q) => cmpAr(invKey(p.invoice_number), invKey(q.invoice_number)));
    else if (vw.sort === 'old') a.reverse();
    // الفواتير المكررة (نفس المورد ونفس الرقم) تأتي متتالية: كل نسخة تلي أول ظهور لها
    const put = new Set(), out = [];
    a.forEach(x => { if (put.has(x)) return; put.add(x); out.push(x);
      if (twinsOf(x).length) { const k = dupKey(x); a.forEach(y => { if (!put.has(y) && dupKey(y) === k) { put.add(y); out.push(y); } }); } });
    return out;
  }
  const sumOf = a => ({ n: a.length, t: a.reduce((s, x) => s + (+x.total || 0), 0), v: a.reduce((s, x) => s + (+x.tax_amount || 0), 0) });
  const statsHtml = s => `<span>${s.n} فاتورة</span><span>الإجمالي <b>${esc(money(s.t))}</b></span><span>الضريبة <b>${esc(money(s.v))}</b></span>`;
  function drawBar() {
    const P0 = partList(), V = isVerTab(), bar = $('lbar'), tot = $('ltot'); if (!bar) return; bar.hidden = !P0.length && !vw.show && !vw.group;
    const cnt = k => P0.filter(x => SHOWF[k](x)).length, nv = list.filter(x => x.verified).length;
    if (vw.show && !cnt(vw.show)) vw.show = '';
    if (vw.group === 'ver') vw.group = '';
    const o = (v, t, cur) => `<option value="${esc(v)}"${v === cur ? ' selected' : ''}>${esc(t)}</option>`;
    const act = document.activeElement && ['vwGroup', 'vwSort', 'vwShow'].includes(document.activeElement.id) ? document.activeElement.id : '';
    bar.innerHTML = `<span class="vmode" role="group" aria-label="طريقة العرض"><span class="vml">طريقة العرض</span><span class="seg"><button type="button" data-vmode="rows" aria-pressed="${vw.mode !== 'cards'}">☰ صفوف</button><button type="button" data-vmode="cards" aria-pressed="${vw.mode === 'cards'}">▦ بطاقات</button></span></span><label><span>تجميع حسب</span><select id="vwGroup">${o('vendor', 'المورد', vw.group)}${o('project', 'المشروع', vw.group)}${o('pay', 'طريقة الدفع', vw.group)}${o('month', 'شهر الفاتورة', vw.group)}${o('', 'بدون تجميع', vw.group)}</select></label>
      <label><span>${vw.group ? 'الترتيب داخل المجموعة' : 'الترتيب'}</span><select id="vwSort">${o('new', 'الأحدث إضافة', vw.sort)}${o('old', 'الأقدم إضافة', vw.sort)}${o('date', 'تاريخ الفاتورة (الأحدث)', vw.sort)}${o('amount', 'المبلغ (الأكبر)', vw.sort)}${o('no', 'رقم الفاتورة', vw.sort)}</select></label>
      <label><span>عرض</span><select id="vwShow">${o('', (V ? 'كل المعتمدة (' : 'كل الفواتير تحت المراجعة (') + P0.length + ')', vw.show)}${(V
        ? [['pend', '⏳ بانتظار الرفع إلى الإقرار'], ['uperr', '⚠ تعذّر رفعها أو تبدو مكررة'], ['up', '☁ تم الرفع في الإقرار'], ['srvmiss', '⛔ مرفوعة لكنها غير موجودة في الإقرار'], ['nofile', 'مرفوعة بلا ملف في مجلد الوجهة']]
        : [['must', '⛔ بياناتها الأساسية ناقصة'], ['iss', 'فيها ملاحظات']]).map(([k, t]) => { const n = cnt(k); return n ? o(k, t + ' (' + n + ')', vw.show) : ''; }).join('')}</select></label>`;
    if (act) $(act).focus({ preventScroll: true });
    if (tot) { const a = viewList(), ds = a.map(dOf).filter(Boolean).sort(); tot.hidden = !list.length;
      tot.innerHTML = `<span>المعروض:</span>${statsHtml(sumOf(a))}${ds.length ? `<span>تاريخ أول فاتورة <b>${ds[0]}</b></span><span>تاريخ آخر فاتورة <b>${ds[ds.length - 1]}</b></span>` : ''}${V ? (cnt('srvmiss') ? `<span class="vr">⛔ ليست في الإقرار ${cnt('srvmiss')}</span>` : '') : (cnt('must') ? `<span class="vr">⛔ ناقصة ${cnt('must')}</span>` : '')}`; }
  }
  // نسخ مطابقة تمامًا: نفس اسم الملف ونفس البيانات. نُبقي واحدة (المرسلة أو المعدّلة أولًا) وننقل الباقي إلى المحذوفات
  const copyKey = x => JSON.stringify([String(x.file || '').toLowerCase(), invKey(x.invoice_number), x.invoice_date || '', String(x.total ?? ''), vKey(x)]);
  function exactCopies() {
    const m = new Map(); list.forEach(x => { if (!x.file) return; const k = copyKey(x); (m.get(k) || m.set(k, []).get(k)).push(x); });
    const extra = [];
    m.forEach(a => { if (a.length < 2) return; const keep = a.slice().sort((p, q) => (q.sentAt ? 2 : 0) + (q.edited ? 1 : 0) - (p.sentAt ? 2 : 0) - (p.edited ? 1 : 0) || String(p.at).localeCompare(String(q.at)))[0]; a.forEach(x => { if (x !== keep) extra.push(x); }); });
    return extra;
  }
  let copyAsk = false;
  document.addEventListener('click', e => {
    const b = e.target.closest('button'); if (!b) return;
    if (b.id === 'cpDel') { copyAsk = true; drawDups(); const n = $('cpNo'); if (n) n.focus(); }
    if (b.id === 'cpNo') { copyAsk = false; drawDups(); }
    if (b.id === 'cpOk') {
      copyAsk = false; const ex = exactCopies(); if (!ex.length) return drawDups();
      const pos = ex.map(x => [x, list.indexOf(x)]), now = new Date().toISOString();
      ex.forEach(x => { list.splice(list.indexOf(x), 1); x.deletedAt = now; x.delReason = 'نسخة مكررة من نفس الملف (حُذفت تلقائيًا)'; trash.unshift(x); delete rrS[x.id]; });
      save(); saveTrash(); draw();
      undoBar(`نُقلت ${ex.length} نسخة مكررة إلى «الفواتير المحذوفة»`, () => { pos.sort((a, b) => a[1] - b[1]).forEach(([x, i]) => { trash.splice(trash.indexOf(x), 1); delete x.deletedAt; delete x.delReason; list.splice(i, 0, x); }); save(); saveTrash(); draw(); }, () => { });
    }
  });
  function drawDups() {
    { const el = $('dupBox'); if (el) el.hidden = true; } try { dg.last = ''; dgDraw(); } catch (e) { } return; // صار جزءًا من قسم «🔁 الفواتير المكررة»
    const el = $('dupBox'); if (!el) return; const g = dupGroups(); el.hidden = !g.length; if (!g.length) return;
    const nc = exactCopies().length;
    const n = g.reduce((s, a) => s + a.length, 0);
    el.innerHTML = `<b>⚠ تنبيه: ${g.length === 1 ? 'توجد فواتير مكررة' : g.length + ' مجموعات من الفواتير المكررة'} (${n} فاتورة لها نفس المورد ونفس رقم الفاتورة)</b>
      <ul>${g.map(a => { const same = a.every(x => x.file && x.file === a[0].file), sp = !same && a.every(x => x.sig && x.sig === a[0].sig);
        return `<li><span><b>${esc(vLabel(a[0]))}</b> · فاتورة رقم <bdi>${esc(a[0].invoice_number)}</bdi> · ${a.length} مرات${same ? ' (نفس الملف أُضيف أكثر من مرة)' : ''}${sp ? ' (كلها من نفس الملف المقسّم: قد يكون الرقم مقروءًا خطأ في إحداها، أو تكون الصفحات من فاتورة واحدة)' : ''}:</span> ${a.map(x => `<button type="button" class="dupgo" data-go="${esc(x.id)}">📄 ${esc(x.file || 'بدون اسم')}${x.invoice_date ? ' · ' + esc(x.invoice_date) : ''}${!blank(x.total) ? ' · ' + esc(money(x.total)) : ''}</button>`).join('')}</li>`; }).join('')}</ul>
      ${nc ? (copyAsk ? `<div class="cpask" role="alert"><b>نقل ${nc} نسخة مكررة إلى «الفواتير المحذوفة»؟</b> هذه نسخ من نفس الملف بنفس البيانات تمامًا. تبقى نسخة واحدة من كل فاتورة (المرسلة إلى الإقرار أو المعدّلة إن وجدت)، ويمكن استرجاع المحذوف.<div class="zbtns"><button type="button" class="del" id="cpOk">نعم، انقلها</button><button type="button" id="cpNo">تراجع</button></div></div>`
        : `<div class="zbtns"><button type="button" class="del" id="cpDel">🗑 حذف النسخ المطابقة تمامًا (${nc})</button><small>نفس الملف ونفس البيانات، أُضيف أكثر من مرة.</small></div>`) : ''}
      <div class="zbtns">${vw.show !== 'dup' ? '<button type="button" id="dupOnly">عرض المكررة فقط</button>' : ''}<small>راجعها واحذف المكرر (مع ذكر السبب)، أو صحّح رقم الفاتورة إن كان مقروءًا خطأ.</small></div>`;
  }
  document.addEventListener('change', e => {
    const t = e.target; if (!['vwSort', 'vwGroup', 'vwShow'].includes(t.id)) return;
    vw[{ vwSort: 'sort', vwGroup: 'group', vwShow: 'show' }[t.id]] = t.value; saveVw(); draw(); const n = $(t.id); if (n) n.focus();
  });
  document.addEventListener('click', e => {
    const b = e.target.closest('button'); if (!b) return;
    if (b.id === 'dupOnly') { vw.show = 'dup'; vw.group = 'vendor'; saveVw(); draw(); }
    if (b.dataset.vmode) { vw.mode = b.dataset.vmode; rowOpen = null; saveVw(); draw(); const n = document.querySelector(`[data-vmode="${vw.mode}"]`); if (n) n.focus({ preventScroll: true }); return; }
    if (b.dataset.row) { rowOpen = null; revGo(b.dataset.row); return; }
    if (b.dataset.rowclose) { const id = rowOpen; rowOpen = null; draw(); const r = id && $('c-' + id); if (r) r.focus({ preventScroll: true }); return; }
    if (b.dataset.grp) { const id = b.dataset.grp; gClosed.has(id) ? gClosed.delete(id) : gClosed.add(id); draw(); const n = document.querySelector(`[data-grp="${CSS.escape(id)}"]`); if (n) n.focus({ preventScroll: true }); }
    if (b.dataset.go) { let c = $('c-' + b.dataset.go);
      if (!c) { const x = list.find(y => y.id === b.dataset.go); if (x && !!x.verified !== isVerTab()) showTab(x.verified ? 'v' : 'i'); vw.show = ''; gClosed.clear(); saveVw(); draw(); c = $('c-' + b.dataset.go); }
      if (c) { c.scrollIntoView({ block: 'start', behavior: RM ? 'auto' : 'smooth' }); c.classList.add('flash'); setTimeout(() => c.classList.remove('flash'), 1600); } }
  });
  function listHtml() {
    const a = viewList();
    if (!a.length) return list.length ? `<p class="empty">${vw.show ? 'لا توجد فواتير تطابق الاختيار الحالي.' : isVerTab() ? 'لا توجد فواتير معتمدة بعد.' : 'لا توجد فواتير تحت المراجعة. كلها معتمدة ✓'}</p>` : '';
    if (!vw.group) return `<div class="flat">${itemsHtml(a)}</div>`;
    const G = GR[vw.group], m = new Map(); a.forEach(x => { const k = G.k(x); (m.get(k) || m.set(k, []).get(k)).push(x); });
    return [...m.keys()].sort(G.order).map(k => { const xs = m.get(k), id = vw.group + ':' + k, c = gClosed.has(id), meta = G.meta ? G.meta(k) : '';
      const hide = k === '?' || (vw.group === 'sent' && k === '0') ? [] : G.hide;
      return `<section class="grp${c ? ' closed' : ''}"><button type="button" class="gh" data-grp="${esc(id)}" aria-expanded="${!c}"><span class="ar" aria-hidden="true">${c ? '◀' : '▼'}</span><span class="gn">${esc(G.name(k))}</span>${meta ? `<span class="gm">${esc(meta)}</span>` : ''}<span class="gs">${statsHtml(sumOf(xs))}</span></button>
        <div class="gb">${c ? '' : itemsHtml(xs, hide)}</div></section>`; }).join('');
  }
  // أثناء القراءة في الخلفية: تحديث واحد كل 0.7 ثانية على الأكثر، ولا يُعاد بناء خانات المراجعة وأنت تكتب
  let bgT = 0; function drawBg() { if (bgT) return; bgT = setTimeout(() => { bgT = 0; draw(true); }, 700); }
  function draw(bg) {
    if (!bg && bgT) { clearTimeout(bgT); bgT = 0; }
    { let ch = false; list.forEach(x => { if (regName(x)) ch = true; }); if (ch) save(); } // الاسم المسجل افتراضيًا
    const dw = delAsk && $('dr-' + delAsk), keepWhy = dw ? dw.value : '';
    const qi = Object.fromEntries(queue.map((j, i) => [j.id, i]));
    const pend = Object.entries(live).filter(([, v]) => !v.reread).map(([id, v]) => ({ ...v, id })).sort((a, b) => (qi[a.id] ?? -1) - (qi[b.id] ?? -1));
    { const nv = list.filter(x => x.verified).length, nr = list.length - nv, V = isVerTab(); $('count').textContent = (V ? nv : nr) ? `(${V ? nv : nr})` : '';
      $('lTn').textContent = V ? 'الفواتير المعتمدة' : 'الفواتير تحت المراجعة'; $('tRevN').textContent = nr ? `(${nr})` : ''; $('tVerN').textContent = nv ? `(${nv})` : ''; try { nvSync(); } catch (e) { } }
    const nIss = isVerTab() ? 0 : partList().filter(x => issues(x).length).length;
    $('sum').textContent = isVerTab() || !partList().length ? '' : nIss ? `${nIss} فاتورة فيها ملاحظات أو بيانات ناقصة` : 'كل الفواتير تحت المراجعة مكتملة البيانات';
    const pb = v => v.status === 'split' || v.status === 'spwait' || v.cancel || v.status === 'working' ? '' : `<span class="pbtn">${v.status === 'working' ? '' : `<button type="button" data-skip="${esc(v.id)}" data-how="del">✕ حذف</button>`}</span>`;
    if (curTab === 'i' || curTab === 'v') $('list').innerHTML = pend.map(v => `<article class="inv pend"><b>📄 ${esc(v.file)}</b> <span>${v.status === 'working' ? (v.cancel ? 'سيُنقل أو يُحذف بعد انتهاء قراءته' : 'جارٍ القراءة…') : v.status === 'split' ? 'بانتظار اختيار طريقة قراءة الملف' : v.status === 'spwait' ? 'ملف متعدد الصفحات: ينتظر اختيار التقسيم (الشريط الأصفر في صفحة المراجعة)' : v.later ? 'مؤجل إلى الآخر' : 'بالانتظار'}</span>${pb(v)}</article>`).join('')
      + (listHtml() || (pend.length ? '' : '<p class="empty">لا توجد فواتير بعد. ارفع فاتورة أو صوّرها للبدء.</p>'));
    upDraw(); { const cb = $('chkBar'); if (cb) cb.hidden = !isVerTab() || !srvOn() || !list.some(x => x.verified && upl(x)); const cx = $('clrBox'); if (cx && !isVerTab() && clr) { clr = null; cx.hidden = true; } }
    drawBar(); drawDups(); drawZones(); drawTrash(); rvAllLabel(); mountViewers(); hmDevSoon(); if (typeof drawU === 'function') try { drawU(); } catch (e) { }
    if (ipd.open) ipdDraw(bg === true); rdDraw(); try { if (upSum) drawSum(); } catch (e) { }
    if (keepWhy) { const t = $('dr-' + delAsk), ok = document.querySelector(`[data-delok="${CSS.escape(delAsk)}"]`); if (t) { t.value = keepWhy; rsnSync(t); } if (ok) ok.disabled = !keepWhy.trim(); }
  }
  const trSel = new Set(); let trBulkAsk = false;
  document.addEventListener('change', e => { const t = e.target; if (!t || !t.matches) return;
    if (t.matches('[data-trsel]')) { if (t.checked) trSel.add(t.dataset.trsel); else trSel.delete(t.dataset.trsel); trBulkAsk = false; drawTrash(); return; }
    if (t.id === 'trAll') { trSel.clear(); if (t.checked) trash.forEach(x => trSel.add(x.id)); trBulkAsk = false; drawTrash(); } });
  document.addEventListener('click', e => { const b = e.target.closest && e.target.closest('#trBack,#trBulk,#trBulkOk,#trBulkNo'); if (!b) return;
    if (b.id === 'trBulk') { trBulkAsk = true; drawTrash(); const n = $('trBulkNo'); if (n) n.focus(); return; }
    if (b.id === 'trBulkNo') { trBulkAsk = false; drawTrash(); return; }
    const xs = trash.filter(x => trSel.has(x.id)); if (!xs.length) return; trBulkAsk = false;
    if (b.id === 'trBack') { xs.forEach(x => { trash.splice(trash.indexOf(x), 1); if (x.drvCopyDel || x.sentInvId || x.srvKey) x.srvGone = true; delete x.srvKey; delete x.deletedAt; delete x.delReason; delete trOpen[x.id]; list.unshift(x); });
      trSel.clear(); save(); saveTrash(); draw(); toast(`↩ استُرجعت ${xs.length} فاتورة إلى القائمة`); return; }
    const wait = xs.filter(syncPending), go = xs.filter(x => !syncPending(x)); if (wait.length) { drvPending(); toast(`⚠ ${wait.length} لم يصل حذفها إلى الإقرار بعد فبقيت. احذفها نهائيًا بعد اكتماله`); }
    if (!go.length) { drawTrash(); return; }
    const pos = go.map(x => [x, trash.indexOf(x)]); go.forEach(x => { trash.splice(trash.indexOf(x), 1); trSel.delete(x.id); delete trOpen[x.id]; }); saveTrash(); draw();
    undoBar(`حُذفت ${go.length} فاتورة نهائيًا`, () => { pos.sort((a, c) => a[1] - c[1]).forEach(([x, i]) => trash.splice(Math.min(i, trash.length), 0, x)); saveTrash(); draw(); }, () => go.forEach(x => IMG.del(x.id))); });
  let trShow = false; // فُتح القسم من زر «③ المرفوضة والمحذوفة»
  document.addEventListener('click', e => { const b = e.target.closest && e.target.closest('[data-rejshow],[data-rej]'); if (!b) return;
    if (b.dataset.rejshow) { if (curTab !== 'i') showTab('i'); vw.show = b.dataset.rejshow; saveVw(); draw(); const l = $('list'); if (l) l.scrollIntoView({ block: 'start' }); return; }
    if (curTab !== 'i' && curTab !== 'v') nvGo('rev'); trShow = true; draw(); setTimeout(() => { const d = $('dupCmp'), t = d && !d.hidden ? d : $('trSec'); if (t && !t.hidden) t.scrollIntoView({ block: 'start', behavior: 'smooth' }); }, 30); });
  function drawTrash() {
    // المرفوضة: مكررة رفضها الإقرار (dupsrv) أو مكررة داخل التطبيق، وتبقى تحت المراجعة حتى تُعدَّل أو تُحذف
    let rj = 0, rd = 0; try { rj = list.filter(x => !x.verified && dupLive(x)).length; rd = list.filter(x => !x.verified && !dupLive(x) && twinsOf(x).length).length; } catch (e) { }
    $('trSec').hidden = !(trash.length || trShow) || (curTab !== 'i' && curTab !== 'v'); $('trCount').textContent = trash.length ? `(${trash.length})` : '';
    trSel.forEach(id => { if (!trash.some(y => y.id === id)) trSel.delete(id); }); const ns = trSel.size;
    $('trRej').innerHTML = trash.length > 1 ? `<div class="trbulk"><label><input type="checkbox" id="trAll"${ns && ns === trash.length ? ' checked' : ''}> تحديد الكل (${trash.length})</label>
      <button type="button" id="trBack"${ns ? '' : ' disabled'}>↩ استرجاع المحددة${ns ? ' (' + ns + ')' : ''}</button><button type="button" class="del" id="trBulk"${ns ? '' : ' disabled'}>🗑 حذف نهائي للمحددة${ns ? ' (' + ns + ')' : ''}</button>
      ${trBulkAsk && ns ? `<div class="trask" role="alert"><b>حذف ${ns} فاتورة نهائيًا؟</b>ستُحذف بياناتها وصورها من المتصفح ولا تظهر هنا بعد ذلك. يمكنك التراجع خلال ثوانٍ.<div class="zbtns"><button type="button" class="del" id="trBulkOk">نعم، احذف ${ns} نهائيًا</button><button type="button" id="trBulkNo">تراجع</button></div></div>` : ''}</div>` : ''; // المكررة (التي رفضها الإقرار أو المكررة داخل التطبيق) في قسم «🔁 الفواتير المكررة» أعلى القائمة
    $('trEmpty').hidden = !!trash.length;
    const d = s => { try { return new Date(s).toLocaleString('ar-SA-u-nu-latn', { dateStyle: 'medium', timeStyle: 'short' }); } catch { return ''; } };
    $('trList').innerHTML = trash.map(x => { const id = esc(x.id), o = !!trOpen[x.id];
      return `<li><div class="trrow">${trash.length > 1 ? `<input type="checkbox" class="trck" data-trsel="${id}" aria-label="تحديد"${trSel.has(x.id) ? ' checked' : ''}>` : ''}<span class="trn"><b>📄 ${esc(x.file || x.file_name || 'بدون اسم')}</b><small>${esc(x.vendor_name || 'مورد غير معروف')}${x.total !== '' && x.total != null ? ' · ' + esc(money(x.total)) : ''}${x.deletedAt ? ' · حُذفت ' + esc(d(x.deletedAt)) : ''}</small>${x.delReason ? `<span class="trwhy">سبب الحذف: ${esc(x.delReason)}</span>` : ''}${copyBadge(x)}${sentBadge(x)}</span>
        <button type="button" data-trview="${id}" aria-expanded="${o}">${o ? 'إغلاق' : 'مراجعة'}</button><button type="button" data-trback="${id}">↩ استرجاع</button><button type="button" class="del" data-trdel="${id}">حذف نهائي</button>
        ${trAsk === x.id ? `<div class="trask" role="alert"><b>حذف هذه الفاتورة نهائيًا؟</b>ستُحذف بياناتها وصورتها من المتصفح ولا تظهر هنا بعد ذلك.<div class="zbtns"><button type="button" class="del" data-trok="${id}">نعم، احذف نهائيًا</button><button type="button" data-trno="">تراجع</button></div></div>` : ''}</div>
        ${o ? card(x, true) : ''}</li>`; }).join('');
  }
  // تحديث ملاحظات وحالة بطاقة واحدة بدون إعادة رسم (حتى لا يضيع مكان الكتابة)
  // peers: الفواتير التي قد تتغير حالة تكرارها فقط (بدون تحديد: كل الفواتير)
  function refreshCard(x, only, peers) {
    const c = $('c-' + x.id); if (!c || c.classList.contains('r')) return;
    c.classList.toggle('isdup', twinsOf(x).length > 0);
    { const hd = c.querySelector('header > div'), od = hd && hd.querySelector('.db'); if (od) od.remove(); if (hd) hd.querySelector('.fp').insertAdjacentHTML('afterend', dupBadge(x)); }
    if (!only) { (peers || list).forEach(y => { if (y !== x) refreshCard(y, true); }); drawDups(); }
    const w = issues(x), box = c.querySelector('.warn, .okline');
    const html = w.length ? `<ul class="warn">${w.map(t => `<li>${esc(t)}</li>`).join('')}</ul>` : '<p class="okline">✓ البيانات الأساسية مكتملة</p>';
    box.outerHTML = html;
    { const hb = c.querySelector('header b'); if (hb) hb.textContent = x.vendor_name || 'مورد غير معروف'; }
    c.querySelector('.amt').textContent = money(x.total);
    const hd = c.querySelector('header > div'); if (hd) { const ob = hd.querySelector('.sb'); if (ob) { ob.remove(); hd.insertAdjacentHTML('beforeend', sentBadge(x)); } const oc = hd.querySelector('.cpb'); if (oc) { const t = document.createElement('div'); t.innerHTML = copyBadge(x); if (t.firstChild) oc.replaceWith(t.firstChild); else oc.remove(); } } if (!only) { sendLabel(); drawBar(); }
    const ns = noSup(x), nb = c.querySelector('.nosupbox'); if (nb) nb.innerHTML = noSupHtml(x);
    F.forEach(([k]) => { const el = $(`f-${x.id}-${k}`); if (!el) return; const f = el.closest('.f'), m = blank(x[k]) && k !== 'payment_method';
      if (k === 'vendor_tax_number' || k === 'vendor_name') f.classList.toggle('nosup', ns);
      f.classList.toggle('miss', m); if (k === 'tax_amount') f.classList.toggle('vbad', vatOff(x.total, x.tax_amount)); const pb = f.querySelector('.pkb'); if (pb) pb.classList.toggle('need', m);
      if (!(x.zsrc && x.zsrc[k])) { const zb = f.querySelector('.zb'); if (zb) zb.remove(); } });
    const nIss = list.filter(y => issues(y).length).length;
    $('sum').textContent = nIss ? `${nIss} فاتورة فيها ملاحظات أو بيانات ناقصة` : 'كل الفواتير مكتملة';
  }
  // المبالغ تُعرض بفاصلة الآلاف ورقمين عشريين، وتُحفظ رقمًا: نعيد التنسيق عند الخروج من الخانة
  // وأثناء الكتابة تظهر فاصلة الآلاف مباشرة في كل خانات المبلغ والضريبة (طلب المستخدم 31 ديسمبر). للعرض فقط: القراءة تتجاهل الفاصلة
  const isAmt = el => { if (!el || el.tagName !== 'INPUT' || el.type === 'hidden') return false; const d = el.dataset;
    return ['total', 'tax_amount'].includes(d.k || d.ik || d.min || d.mk) || d.vrx === 'am' || d.vrx === 'vt' || ['miT', 'miV', 'dfA1', 'dfA2'].includes(el.id) || el.id === 'pkVal' && ['total', 'tax_amount'].includes(pk.k); };
  document.addEventListener('input', e => { const el = e.target; if (!isAmt(el) || el.readOnly || e.isComposing) return;
    if (!el.value) { delete el.dataset.rawn; return; }
    if (/[,٬،]/.test(e.data || '') || /Paste|Drop/i.test(e.inputType || '')) el.dataset.rawn = 1; // فاصلة كتبها المستخدم أو نص ملصوق: قد تكون عشرية (12,5)، فلا نغيّرها حتى الخروج من الخانة
    if (el.dataset.rawn) return;
    const t = P.normDigits(el.value).replace(/[,\s]/g, ''), m = t.match(/^(\d+)(\.\d*)?$/); if (!m) return;
    const v = m[1].replace(/\B(?=(\d{3})+$)/g, ',') + (m[2] || ''); if (v === el.value) return;
    let n = el.value.slice(0, el.selectionStart ?? el.value.length).replace(/[,٬\s]/g, '').length, c = 0; while (n > 0 && c < v.length) if (v[c++] !== ',') n--; // المؤشر يبقى بعد الرقم نفسه
    el.value = v; if (document.activeElement === el) try { el.setSelectionRange(c, c); } catch { } }, true);
  document.addEventListener('focusout', e => { const el = e.target; if (!isAmt(el)) return; delete el.dataset.rawn;
    const n = n2(el.value); if (typeof n === 'number') el.value = /^dfA/.test(el.id) ? n.toLocaleString('en-US', { maximumFractionDigits: 2 }) : money(n); });
  document.addEventListener('input', e => {
    if (e.target.dataset && e.target.dataset.ed) { edInput(e.target); return; }
    if (e.target.dataset.delwhy) { const ok = document.querySelector(`[data-delok="${CSS.escape(e.target.dataset.delwhy)}"]`); if (ok) ok.disabled = !e.target.value.trim(); return; }
    const el = e.target, id = el.dataset.id, k = el.dataset.k; if (!id || !k) return;
    const x = list.find(y => y.id === id); if (!x) return;
    if (locked(x, k)) { el.value = x[k] ?? ''; toast(lockMsg(x)); return; }
    const k0 = dupKey(x);
    let v = el.value.trim();
    if (k === 'total' || k === 'tax_amount') v = n2(v);
    if (k === 'vendor_tax_number') v = P.normDigits(v).replace(/\s/g, '');
    if (x.verified && String(x[k] ?? '') !== String(v ?? '')) { const old = x[k], oe = !!(x.edited && x.edited[k]);
      unverify(x, () => { x[k] = old; if (!oe && x.edited) delete x.edited[k]; });
      x[k] = v; (x.edited = x.edited || {})[k] = 1; if (x.zsrc) delete x.zsrc[k]; save(); draw(); const f = document.querySelector(`[data-id="${CSS.escape(id)}"][data-k="${CSS.escape(k)}"]`); if (f) { f.focus({ preventScroll: true }); try { f.setSelectionRange(f.value.length, f.value.length); } catch { } } return; }
    x[k] = v; (x.edited = x.edited || {})[k] = 1; if (x.zsrc) delete x.zsrc[k]; if (x.mis && x.mis[k]) { delete x.mis[k]; if (!Object.keys(x.mis).length) delete x.mis; const fb = el.closest('.f'); if (fb) { fb.classList.remove('mis'); const mb = fb.querySelector('.misb'); if (mb) mb.remove(); } } saveSoon();
    const k1 = dupKey(x); refreshCard(x, false, list.filter(y => { const d = dupKey(y); return d && (d === k0 || d === k1); }));
  });
  document.addEventListener('click', async e => {
    const b = e.target.closest('button'); if (!b) return;
    if (b.dataset.ver) { const x = list.find(y => y.id === b.dataset.ver); if (!x || b.disabled) return; verAsk(x, b.dataset.v === '1'); return; }
    if (b.id === 'vDlgNo') { $('vDlg').close(); return; }
    if (b.id === 'vDlgOk') { const d = $('vDlg'), x = list.find(y => y.id === d.dataset.id), v = d.dataset.v === '1'; d.close(); if (x && !!x.verified !== v) verDo(x, v); return; }
    if (b.dataset.del) {
      const x = list.find(y => y.id === b.dataset.del); if (!x) return;
      if (x.verified && !edA[x.id]) { toast('لحذف فاتورة معتمدة اضغط «✏️ تعديل الفاتورة» ثم «🗑 حذف الفاتورة»'); return; }
      delAsk = x.id; draw(); const t = rsnFirst('dr-' + x.id); if (t) { t.focus({ preventScroll: true }); t.scrollIntoView({ block: 'center', behavior: RM ? 'auto' : 'smooth' }); }
    }
    if (b.dataset.delno !== undefined) { const id = delAsk; delAsk = null; draw(); const d = document.querySelector(`[data-del="${CSS.escape(id || '')}"]`); if (d) d.focus({ preventScroll: true }); }
    if (b.dataset.delok) {
      const x = list.find(y => y.id === b.dataset.delok); if (!x || qdBlock(x)) return;
      const why = ($('dr-' + x.id) || {}).value; if (!why || !why.trim()) { const t = rsnFirst('dr-' + x.id); if (t) t.focus(); return; }
      srcOptVal(x); delAsk = null; const i = list.indexOf(x);
      if (x.verified) { delete edA[x.id]; x.verified = false; x.vNote = ''; trashInv(x, why.trim(), i, () => { x.verified = true; }); } // حذف فاتورة معتمدة: تُحذف من الإقرار ومجلد الوجهة ويبقى رقمها محجوزًا
      else trashInv(x, why.trim(), i);
    }
    if (b.dataset.openipd) { revGo(b.dataset.openipd); return; }
    if (b.dataset.view) view(b.dataset.view);
    if (b.dataset.rvw) openReview(b.dataset.rvw, b.dataset.rm);
    if (b.dataset.pick && locked(list.find(y => y.id === b.dataset.pick), b.dataset.pk)) { toast(lockMsg(list.find(y => y.id === b.dataset.pick))); return; }
    if (b.dataset.pick) { const k = b.dataset.pk, m = MR.inv.ks.includes(k) ? 'inv' : MR.ven.ks.includes(k) ? 'ven' : ''; if (m) openReview(b.dataset.pick, m, k); else openPick(b.dataset.pick, k); }
    if (b.id === 'tlkLock') { tplLock(); return; }
    if (b.dataset.zdel) { zConfirm = b.dataset.zdel; drawZones(); const n = document.querySelector('[data-zno]'); if (n) n.focus(); }
    if (b.dataset.zno !== undefined) { const k = zConfirm; zConfirm = null; drawZones(); const d = document.querySelector(`[data-zdel="${CSS.escape(k || '')}"]`); if (d) d.focus(); }
    if (b.dataset.zok) {
      const k = b.dataset.zok, t = zones[k]; if (!t) return;
      delete zones[k]; zConfirm = null; saveZones(); zMark(k); drawZones();
      undoBar(`حُذف قالب «${t.name || 'المورد'}»`, () => { zones[k] = t; saveZones(); zMark(k); drawZones(); }, () => { });
    }
    if (b.dataset.reread) reread(b.dataset.reread);
    if (b.dataset.trview) { const id = b.dataset.trview; trOpen[id] = !trOpen[id]; if (trOpen[id]) rv.open[id] = true; draw(); }
    if (b.dataset.trback) {
      const x = trash.find(y => y.id === b.dataset.trback); if (!x) return;
      trash.splice(trash.indexOf(x), 1); if (x.drvCopyDel || x.sentInvId || x.srvKey) x.srvGone = true; delete x.srvKey; delete x.deletedAt; delete x.delReason; delete trOpen[x.id]; list.unshift(x); save(); saveTrash(); draw();
      toast('استُرجعت الفاتورة إلى القائمة'); const c = $('c-' + x.id); if (c) c.scrollIntoView({ block: 'start', behavior: RM ? 'auto' : 'smooth' });
    }
    if (b.dataset.trdel) { trAsk = b.dataset.trdel; draw(); const n = document.querySelector('[data-trno]'); if (n) n.focus(); }
    if (b.dataset.trno !== undefined) { const id = trAsk; trAsk = null; draw(); const d = document.querySelector(`[data-trdel="${CSS.escape(id || '')}"]`); if (d) d.focus(); }
    if (b.dataset.trok) {
      const x = trash.find(y => y.id === b.dataset.trok); if (!x) return;
      if (syncPending(x)) { trAsk = null; draw(); toast('لم يصل حذف هذه الفاتورة إلى الإقرار بعد. أعدت المحاولة الآن، احذفها نهائيًا بعد اكتماله'); drvPending(); return; }
      const i = trash.indexOf(x); trash.splice(i, 1); trAsk = null; delete trOpen[x.id]; saveTrash(); draw();
      undoBar('حُذفت الفاتورة نهائيًا', () => { trash.splice(i, 0, x); saveTrash(); draw(); }, () => IMG.del(x.id));
    }
    if (b.dataset.rvtg) { const id = b.dataset.rvtg; rv.open[id] = !isOpen(id); draw(); const t = document.querySelector(`[data-rvtg="${CSS.escape(id)}"]`); if (t) t.focus({ preventScroll: true }); }
    if (b.id === 'rvAll') { rv.hideAll = !rv.hideAll; rv.open = {}; draw(); }
    if (b.dataset.cz) { // تكبير: نفتح صورة الفاتورة في البطاقة على موضع الخانة
      const id = b.dataset.cz, k = b.dataset.ck; rv.open[id] = true; rv.cur[id] = k; draw();
      const h = $('rvh-' + id); if (h) { h.scrollIntoView({ block: 'center', behavior: RM ? 'auto' : 'smooth' }); setTimeout(() => { if (rvLive[id]) rvLive[id].focus(k); }, 350); }
    }
    if (b.dataset.rr) rerunVendor(b.dataset.rr);
    if (b.dataset.rrno) { delete rrS[b.dataset.rrno]; draw(); }
    if (b.dataset.rrundo) undoRerun(b.dataset.rrundo);
  });

  // ---------- عرض الملف ----------
  let pages = [], pIdx = 0, zoom = 1, fileUrl = null;
  async function view(id) {
    const x = list.find(y => y.id === id); if (!x) return;
    let rec = await IMG.get(id);
    if (!rec && x.old) { const u = await OLD.get(id); if (u && u.length) rec = { pages: u.map(v => typeof v === 'string' ? v : URL.createObjectURL(v)) }; }
    pages = (rec && rec.pages) || []; pIdx = 0; zoom = 1;
    if (fileUrl) { URL.revokeObjectURL(fileUrl); fileUrl = null; }
    if (rec && rec.blob) fileUrl = URL.createObjectURL(rec.blob);
    $('lbT').textContent = x.file || '';
    $('lbOrig').hidden = !fileUrl; if (fileUrl) { $('lbOrig').href = fileUrl; $('lbOrig').download = x.file_name || 'invoice'; }
    $('lbNone').hidden = !!pages.length;
    showPage(); $('lb').hidden = false; document.body.style.overflow = 'hidden'; $('lbClose').focus();
  }
  function showPage() {
    $('lbImg').hidden = !pages.length; if (pages.length) $('lbImg').src = pages[pIdx];
    $('lbImg').style.width = (zoom * 100) + '%';
    $('lbPg').textContent = pages.length > 1 ? `صفحة ${pIdx + 1} من ${pages.length}` : '';
    $('lbPrev').hidden = $('lbNext').hidden = pages.length < 2; $('lbZ').textContent = Math.round(zoom * 100) + '%';
  }
  const closeLb = () => { $('lb').hidden = true; document.body.style.overflow = ''; };
  $('lbClose').onclick = closeLb;
  $('lb').addEventListener('click', e => { if (e.target === $('lb')) closeLb(); });
  document.addEventListener('keydown', e => { if (e.key === 'Escape' && !$('lb').hidden) closeLb(); });
  $('lbIn').onclick = () => { zoom = Math.min(4, zoom + 0.5); showPage(); };
  $('lbOut').onclick = () => { zoom = Math.max(1, zoom - 0.5); showPage(); };
  $('lbPrev').onclick = () => { pIdx = (pIdx - 1 + pages.length) % pages.length; showPage(); };
  $('lbNext').onclick = () => { pIdx = (pIdx + 1) % pages.length; showPage(); };

  // ---------- الرفع والقراءة ----------
  const queue = [], live = {}; let busy = false;
  // شريط القراءة في صفحة المراجعة مع إيقاف مؤقت: الإيقاف يبدأ بعد انتهاء الملف الذي تُقرأ صفحاته الآن
  const rd = { pause: false, wake: null, done: 0, n: 0 };
  function rdDraw() { const el = $('ipdRd'); if (!el) return; if (!busy || !rd.n) { el.hidden = true; return; } el.hidden = false;
    const pct = Math.round(Math.min(1, rd.done / rd.n) * 100);
    el.innerHTML = (rd.pause ? `⏸ القراءة متوقفة مؤقتًا (${rd.done} من ${rd.n})` : `⏳ جارٍ قراءة ${Math.min(rd.done + 1, rd.n)} من ${rd.n}`) + `<span class="pr" aria-hidden="true"><i style="width:${pct}%"></i></span><button type="button" id="rdTog">${rd.pause ? '▶ متابعة القراءة' : '⏸ إيقاف مؤقت'}</button>`; }
  // ملفات متعددة الصفحات أُجّل سؤال تقسيمها لأن صفحة المراجعة كانت مفتوحة. الضغط على الشريط (أو إغلاق المراجعة) يعيدها إلى أول القائمة،
  // ويُسأل عن كل ملف وحده كالمعتاد (لا «تطبيق على الكل»)
  const spWait = [];
  function spwDraw() { const b = $('spwBar'); if (!b) return; const n = spWait.length; b.hidden = !n; try { nvSync(); } catch (e) { } if (n) b.textContent = `📄 ${n === 1 ? 'ملف متعدد الصفحات ينتظر' : n === 2 ? 'ملفان متعددا الصفحات ينتظران' : n + ' ملفات متعددة الصفحات تنتظر'} اختيار التقسيم`; }
  function spwGo(quiet) { if (!spWait.length) return; const js = spWait.splice(0); js.forEach(j => { j.spGo = true; if (live[j.id]) live[j.id].status = 'queued'; }); queue.unshift(...js); spwDraw(); drawBg();
    if (!quiet) toast(busy && curJob && !js.includes(curJob) ? '⏳ يظهر سؤال التقسيم بعد انتهاء قراءة الملف الحالي' : '📄 سؤال التقسيم لكل ملف على حدة'); if (!busy) pump(); }
  document.addEventListener('click', e => { if (e.target.closest && e.target.closest('#spwBar')) spwGo(); });
  function rdToggle() { rd.pause = !rd.pause; if (!rd.pause && rd.wake) { const w = rd.wake; rd.wake = null; w(); } rdDraw();
    toast(rd.pause ? '⏸ تتوقف القراءة بعد الملف الحالي. اضغط «▶ متابعة القراءة» متى شئت' : '▶ تُستأنف القراءة'); }
  document.addEventListener('click', e => { if (e.target.closest && e.target.closest('#rdTog')) rdToggle(); });
  const sig = f => String(pathOf(f)).trim().toLowerCase();
  const fkeyOf = f => String(f.name || '').trim().toLowerCase() + '|' + (f.size || 0); // نفس الملف حتى لو رُفع من مجلد آخر // منع التكرار: نفس الملف بنفس المسار (ملفان بنفس الاسم في مجلدين فرعيين مختلفين لا يُعدّان تكرارًا)
  // ملخص آخر عملية رفع: عدد الملفات، وما أُضيف، والمكرر، وغير المدعوم، ونتيجة القراءة
  let upSum = null; const SPO = {}; // الملف الأصلي لكل ملف قُسّم (في هذه الجلسة فقط) لإعادة اختيار التقسيم
  const isInv = f => /^image\//.test(f.type) || /\.(pdf|jpe?g|png|webp|heic|bmp|gif)$/i.test(f.name || '') || f.type === 'application/pdf';
  // منع إعادة قراءة الملفات المرفوعة (طلب المستخدم 16 ديسمبر): عند قراءة مجلد أو ملفات مرة أخرى لا يُضاف ملف
  // ① رُفعت فاتورته إلى الإقرار من هذا الجهاز (سجل محلي بمسار الملف واسمه وحجمه، يُكتب لحظة إزالة الفاتورة المرفوعة من الجهاز)
  // ② أو اسمه في «🗂 سجل الملفات» بالإقرار: في الإقرار/مُرحَّلة من أي جهاز، أو تحت المراجعة في جهاز آخر (مقارنة بالاسم فقط)
  // ③ أو موجود في قائمة هذا الجهاز أو قيد القراءة (الفحص القديم). يبقى زر «اقرأها رغم ذلك» للحالات النادرة
  const UPF_K = 'invoice-upfiles-v1', UPF_MAX = 8000; let UPF = null;
  const upfMap = () => { if (!UPF) { try { UPF = JSON.parse(localStorage.getItem(UPF_K) || '{}') || {}; } catch { UPF = {}; } } return UPF; };
  function upfAdd(x) {
    if (!x || !upl(x)) return; const m = upfMap(), v = { i: String(upId(x) || ''), t: Date.now() };
    [x.sig, x.fkey].filter(Boolean).forEach(k => { m[k] = v; });
    clearTimeout(upfAdd.t); upfAdd.t = setTimeout(() => { const ks = Object.keys(m); if (ks.length > UPF_MAX) ks.sort((a, b) => m[a].t - m[b].t).slice(0, ks.length - UPF_MAX).forEach(k => delete m[k]);
      try { localStorage.setItem(UPF_K, JSON.stringify(m)); } catch (e) { console.warn(e); } }, 0);
  }
  const upfSrv = { at: 0, idx: null };
  const flBase = n => String(n || '').trim().toLowerCase().replace(/\.[a-z0-9]{2,5}$/i, '');
  function upfServer() { // طلب واحد في نفس الوقت: الجلب المسبق من نافذة التأكيد يُنتظر بدل طلب جديد (18 ديسمبر)
    if (!srvOn() || !navigator.onLine) return Promise.resolve(null); if (upfSrv.idx && Date.now() - upfSrv.at < 120000) return Promise.resolve(upfSrv.idx);
    if (!upfSrv.p) upfSrv.p = upfServer0().finally(() => { upfSrv.p = null; }); return upfSrv.p;
  }
  async function upfServer0() { // أسماء الملفات من «سجل الملفات» (قراءة فقط، تُحفظ دقيقتين)
    try { const j = await gsPost({ action: 'flogList' }, { ms: 20000, noRetry: true }); if (!j || !j.ok || !Array.isArray(j.rows)) return null;
      const me = String((flDev() || {}).id || '').replace(/[^A-Za-z0-9]/g, '').slice(0, 16), idx = {};
      j.rows.forEach(r => { const st = r.Status, other = String(r.DeviceID || '') !== me;
        if (!(st === 'saved' || st === 'moved' || (other && /^(review|approved|dup)$/.test(st)))) return;
        const fn = String(r.FileName || '').trim().toLowerCase(); if (!fn) return;
        const v = { st, inv: String(r.InvID || ''), dev: other ? String(r.DeviceName || 'جهاز آخر') : '' };
        const mm = fn.match(/^(.*?) - فاتورة \d+( - |\.pdf$)/); // جزء من ملف قُسّم: اسمه يبدأ باسم الملف الأصلي
        [fn, flBase(fn), mm && flBase(mm[1])].filter(Boolean).forEach(k => { if (!idx[k] || idx[k].st !== 'saved') idx[k] = v; }); });
      upfSrv.idx = idx; upfSrv.at = Date.now(); return idx; } catch (e) { console.warn('upf', e); return null; }
  }
  function upfWhy(f, s, fk, idx) {
    const m = upfMap(), l = m[s] || m[fk]; if (l) return 'رُفعت إلى الإقرار' + (l.i ? ' برقم ' + idT(l.i) : '');
    if (!idx) return ''; const n = String(f.name || '').trim().toLowerCase(), r = idx[n] || idx[flBase(n)]; if (!r) return '';
    return r.st === 'saved' ? 'في الإقرار' + (r.inv ? ' برقم ' + idT(r.inv) : '') + ' (بنفس الاسم)' : r.st === 'moved' ? 'رُحِّلت إلى سجلات المشاريع (بنفس الاسم)' : 'تحت المراجعة في «' + r.dev + '» (بنفس الاسم)';
  }
  // فاتورة أُعيدت من الإقرار («↩ التراجع عن الرفع»): تُملأ خاناتها بما كان في الإقرار، وتبقى تحت المراجعة حتى تُعتمد من جديد
  function pullApply(x, p) { if (!p) return; const v = (k, t) => { if (t !== '' && t != null) x[k] = t; };
    v('invoice_number', p.no); v('invoice_date', p.date); v('total', p.total); v('tax_amount', p.vat); v('vendor_name', p.vendor); v('vendor_tax_number', p.vatId);
    if (p.pay) x.payment_method = payNorm(p.pay) || p.pay; if (p.project) x.project = String(p.project); if (p.product) x.productId = String(p.product);
    x.note = p.note || ''; x.vNote = `↩ أُعيدت من الإقرار (كان رقمها ${p.invId})${p.why ? ': ' + p.why : ''}. راجعها ثم اعتمدها لتُرفع برقم جديد`; x.pulled = { invId: p.invId, at: new Date().toISOString() }; }
  // مؤشر عائم ظاهر في كل الصفحات (طلب المستخدم 18 ديسمبر): تجهيز الملفات، ثم قراءتها، ثم الرفع إلى الإقرار
  const gb = { prep: 0 };
  function gbDraw() {
    let el = $('gBusy'); if (!el) { el = document.createElement('div'); el.id = 'gBusy'; el.setAttribute('role', 'status'); el.setAttribute('aria-live', 'polite'); document.body.appendChild(el); }
    const nLive = Object.keys(live).filter(k => !live[k].reread).length, b = upSum;
    let t = '';
    if (typeof up !== 'undefined' && up && up.busy) t = up.prog || '⏳ جارٍ الرفع إلى الإقرار…';
    else if (gb.prep) t = `⏳ جارٍ تجهيز ${gb.prep} ملف للقراءة…`;
    else if (nLive) t = b && b.added && b.read + b.failed < b.added ? `⏳ جارٍ قراءة ${Math.min(b.read + b.failed + 1, b.added)} من ${b.added}` : `⏳ جارٍ قراءة ${nLive} ملف`;
    if ($('devDlg').open) t = ''; // مركز الرفع يعرض التقدم نفسه
    const dl = [...document.querySelectorAll('dialog[open]')].pop(), par = dl || document.body; if (el.parentNode !== par) par.appendChild(el);
    if (el.hidden !== !t) el.hidden = !t; if (t && el.textContent !== t.replace(/^⏳\s*/, "")) el.innerHTML = `<i aria-hidden="true"></i><button type="button" title="فتح مركز الرفع">${esc(t.replace(/^⏳\s*/, ""))}</button>`;
  }
  document.addEventListener('click', e => { if (e.target.closest && e.target.closest('#gBusy') && !document.querySelector('dialog[open]')) devOpen(); });
  setInterval(() => { try { gbDraw(); } catch (e) { } }, 600);
  async function addFiles(files, fromCam, kind, vk, force) {
    const fs = [...(files || [])]; // نسخة فورية: بعض المصادر تُفرَّغ بعد الاستدعاء
    let idx = null;
    if (!fromCam && !force && fs.some(f => !f.drv && isInv(f))) { gb.prep = fs.filter(isInv).length; gbDraw(); try { idx = await upfServer(); } finally { gb.prep = 0; } }
    addFiles0(fs, fromCam, kind, vk, force, idx);
  }
  function addFiles0(files, fromCam, kind, vk, force, idx) {
    // نقارن بما في القائمة وما في الانتظار وما يُقرأ الآن (ومنه ملف ينتظر اختيار طريقة التقسيم)
    const seen = new Set(list.flatMap(x => [x.sig, String(x.file || '').toLowerCase(), x.fkey]).filter(Boolean)
      .concat(queue.flatMap(j => [j.sig0 || sig(j.file), j.fkey0 || fkeyOf(j.file)]), Object.values(live).flatMap(v => [v.sig, v.fkey]).filter(Boolean)));
    const all = [...(files || [])].filter(f => !/(^|\/)\./.test(pathOf(f))); // نتجاهل الملفات والمجلدات المخفية مثل .DS_Store
    const b = { kind: fromCam ? 'cam' : kind || 'files', total: all.length, added: 0, dups: [], prev: [], other: [], read: 0, failed: 0, vk, name: all.length === 1 ? pathOf(all[0]) || all[0].name || '' : '', okF: new Set(), bad: [], skip: [] };
    const sub = new Set(all.map(f => pathOf(f).split('/')).filter(a => a.length > 2).map(a => a.slice(0, -1).join('/')));
    b.subDirs = sub.size; b.subFiles = all.filter(f => pathOf(f).split('/').length > 2).length;
    all.forEach((f, i) => {
      if (!isInv(f)) { b.other.push(pathOf(f)); return; }
      const s = sig(f), fk = fkeyOf(f); if (!fromCam && !f.drv && (seen.has(s) || seen.has(fk))) { b.dups.push(pathOf(f)); return; }
      if (!fromCam && !f.drv && !force) { const w = upfWhy(f, s, fk, idx); if (w) { b.prev.push({ f, n: pathOf(f), w }); return; } }
      seen.add(s); seen.add(fk);
      const id = Date.now().toString(36) + '-' + i + '-' + Math.random().toString(36).slice(2, 6);
      queue.push({ id, file: f, batch: b, drv: f.drv, split: f.scanOne || f.pullPre ? true : undefined, vk: vk || undefined, pre: f.pullPre || undefined }); /* ملف ممسوح بعدة صفحات = فاتورة واحدة فلا نسأل عن التقسيم */ live[id] = { status: 'queued', file: pathOf(f) || 'صورة من الكاميرا', sig: fromCam ? '' : s, fkey: fromCam ? '' : fk }; b.added++;
    });
    b.files = b.added; // عدد الملفات التي دخلت القراءة (قبل تقسيم أي ملف إلى عدة فواتير)
    if (!fromCam || b.dups.length || b.other.length || b.prev.length) upSum = b;
    drawSum(); draw(); pump();
  }
  // نتيجة كل ملف في ملخص الرفع: قُرئ بنجاح / تعذّرت قراءته (مع السبب) / حُذف قبل قراءته
  const jKey = j => j.spl ? j.spl.o : j.id, jName = j => pathOf(j.file) || (j.file && j.file.name) || (live[j.id] && live[j.id].file) || '';
  function bOk(j) { const b = j.batch; if (!b) return; b.read++; if (b.okF) b.okF.add(jKey(j)); if (b === upSum) drawSum(); }
  function bBad(j, w) { const b = j.batch; if (!b) return; b.failed++; if (b.bad) b.bad.push({ k: jKey(j), n: jName(j), w }); if (b === upSum) drawSum(); }
  function bSkip(j, w) { const b = j.batch; if (!b) return; b.skipped = (b.skipped || 0) + 1; b.added--; if (b.skip) b.skip.push({ n: jName(j), w }); if (b === upSum) drawSum(); }
  function errWhy(e) {
    const n = (e && e.name) || '', m = String((e && e.message) || ''), ar = /[\u0600-\u06FF]/.test(m);
    if (n === 'PasswordException' || /password/i.test(m)) return 'الملف محمي بكلمة مرور';
    if (n === 'InvalidPDFException' || /invalid pdf|pdf structure|corrupt/i.test(m)) return 'ملف PDF تالف أو غير صالح';
    if (m === 'img') return 'تعذّر فتح الصورة: قد تكون تالفة أو بصيغة لا يدعمها المتصفح (مثل HEIC)';
    if (n === 'QuotaExceededError') return 'مساحة التخزين في المتصفح ممتلئة';
    if (ar) return m;
    return 'تعذّرت قراءة الملف' + (m ? ' (' + m.slice(0, 80) + ')' : '');
  }
  const NODATA = 'لم تُستخرج منه أي بيانات: قد لا يكون فاتورة أو الصورة غير واضحة';
  function sumRes(b) { // أرقام الملخص على مستوى الملفات
    const ok = b.okF ? b.okF.size : b.read, badK = new Set((b.bad || []).map(r => r.k).filter(k => !(b.okF && b.okF.has(k))));
    const groups = [], add = (w, it) => { let g = groups.find(x => x.w === w); if (!g) groups.push(g = { w, a: [] }); g.a.push(it); };
    b.dups.forEach(n => add('مكرر: الملف نفسه موجود في القائمة أو قيد القراءة', { n }));
    b.prev.forEach(p => add('رُفع من قبل (في الإقرار أو تحت المراجعة في جهاز آخر)', { n: p.n, s: p.w, prev: 1 }));
    b.other.forEach(n => add('ليس صورة أو PDF', { n }));
    (b.skip || []).forEach(r => add(r.w, { n: r.n }));
    (b.bad || []).forEach(r => add('تعذّرت القراءة: ' + r.w, { n: r.n }));
    const rej = b.dups.length + b.prev.length + b.other.length + (b.skip || []).length + badK.size;
    return { ok, rej, badN: badK.size, groups };
  }
  function drawSum() {
    const el = $('upSum'), b = upSum; el.hidden = !b; if (!b) return;
    const where = b.kind === 'drive' ? 'عدد الملفات الجديدة في مجلد المصدر' : b.kind === 'dir' ? 'عدد الملفات في المجلد' : b.kind === 'drop' ? 'عدد الملفات المسحوبة' : b.kind === 'paste' ? 'عدد الملفات الملصقة' : b.kind === 'cam' ? 'عدد الصور من الكاميرا' : 'عدد الملفات المختارة';
    const left = b.added - b.read - b.failed;
    const names = (t, a) => a.length ? `<details><summary>${t} (${a.length})</summary><ul>${a.map(n => `<li>${esc(n)}</li>`).join('')}</ul></details>` : '';
    const od = el.querySelector('.usdet'), wasOpen = od ? od.open : null;
    const fin = b.read + b.failed, pc = b.added ? Math.round(100 * fin / b.added) : 100, bad = spBad(), R = sumRes(b);
    const bar = `<div class="usbar" role="progressbar" aria-valuenow="${pc}" aria-valuemin="0" aria-valuemax="100"><i style="width:${pc}%"></i></div>`, X = `<button type="button" class="usx" id="upSumX" aria-label="إغلاق الملخص">✕</button>`;
    const prevBtn = `<button type="button" id="upPrevGo">📥 اقرأها رغم ذلك (${b.prev.length})</button> <small>استعمله فقط إن حُذفت فاتورتها من الإقرار أو كان الملف مختلفًا وله الاسم نفسه</small>`;
    if (b.total === 1) { // ملف واحد: نجحت القراءة أو فشلت مع السبب فقط
      const g = R.groups[0], nm = esc(b.name || 'الملف');
      let t, cls = 'usone';
      if (left > 0) t = `⏳ جارٍ قراءة الملف «${nm}»…`;
      else if (R.ok) { cls += ' ok'; t = `✓ تمت قراءة الملف «${nm}» بنجاح` + (b.added > 1 ? ` (${b.read} فواتير)` : ''); }
      else if (g) { cls += ' bad'; t = `✕ ${R.badN ? 'فشلت قراءة' : 'لم يُقرأ'} الملف «${nm}»<br><small>السبب: ${esc(g.w.replace(/^تعذّرت القراءة: /, ''))}${g.a[0] && g.a[0].s ? ' · ' + esc(g.a[0].s) : ''}</small>`; }
      else t = 'ملخص آخر رفع';
      const extra = R.ok && R.groups.length ? `<ul class="usrsn">${R.groups.map(g => `<li>${esc(g.w)} <small>(${g.a.map(i => esc(i.n)).join('، ')})</small></li>`).join('')}</ul>` : '';
      el.innerHTML = `<div class="ushead"><b class="${cls}">${t}</b>${X}</div>${left > 0 ? bar : ''}${bad.map(spRowHtml).join('')}${extra}
        ${R.badN && left <= 0 ? '<small>أُضيف إلى «تحت المراجعة» لتدخل بياناته يدويًا أو تحذفه.</small>' : ''}${b.prev.length && left <= 0 ? '<div>' + prevBtn + '</div>' : ''}`;
      return;
    }
    const where0 = b.kind === 'dir' || b.kind === 'drive' ? 'عدد الملفات في المجلد' : where;
    const main = `<ul class="usn usmain"><li><span>${where0}</span><b>${b.total}</b></li>
        <li class="ok"><span>${left > 0 ? 'قُرئت بنجاح حتى الآن' : 'قُرئت بنجاح'}</span><b>${R.ok} ملف${b.read !== R.ok ? ` <small>(${b.read} فاتورة)</small>` : ''}</b></li>
        ${left > 0 ? `<li><span>قيد القراءة</span><b>${left} <small>فاتورة</small></b></li>` : ''}
        <li class="${R.rej ? 'bad' : ''}"><span>رُفضت أو تعذّرت قراءتها</span><b>${R.rej} ملف</b></li></ul>
      ${R.groups.length ? `<div class="usrsn"><b>الأسباب:</b>${R.groups.map(g => `<details><summary>${esc(g.w)} <b>(${g.a.length})</b></summary><ul>${g.a.map(i => `<li>${esc(i.n)}${i.s ? ` <small>· ${esc(i.s)}</small>` : ''}</li>`).join('')}</ul>${g.a[0].prev ? prevBtn : ''}</details>`).join('')}</div>` : ''}
      ${R.badN && left <= 0 ? '<small>الملفات التي تعذّرت قراءتها أُضيفت إلى «تحت المراجعة» لتدخل بياناتها يدويًا أو تحذفها.</small>' : ''}`;
    el.innerHTML = `<div class="ushead"><b>${left > 0 ? `جارٍ قراءة ${Math.min(fin + 1, b.added)} من ${b.added}` : b.added ? `✓ انتهت القراءة: ${b.read} فاتورة${b.failed ? ` (وتعذّرت ${b.failed})` : ''}` : 'ملخص آخر رفع'}</b><button type="button" class="usx" id="upSumX" aria-label="إغلاق الملخص">✕</button></div>
      ${b.added ? `<div class="usbar" role="progressbar" aria-valuenow="${pc}" aria-valuemin="0" aria-valuemax="100"><i style="width:${pc}%"></i></div>` : ''}
      ${bad.map(spRowHtml).join('')}${main}
      <details class="usdet"${(wasOpen == null ? false : wasOpen) ? ' open' : ''}><summary>تفاصيل إضافية</summary><ul class="usn"><li><span>${where}</span><b>${b.total}</b></li>
        <li class="ok"><span>أُضيفت للقراءة</span><b>${b.added}</b></li>
        ${b.subDirs ? `<li><span>منها في المجلدات الفرعية (${b.subDirs} مجلد فرعي)</span><b>${b.subFiles}</b></li>` : ''}
        <li class="${b.dups.length ? 'bad' : ''}"><span>لم تُضف لأنها مكررة (نفس الملف موجود في القائمة أو قيد القراءة)</span><b>${b.dups.length}</b></li>
        ${b.prev.length ? `<li class="bad"><span>لم تُضف لأنها رُفعت من قبل (في الإقرار أو تحت المراجعة في جهاز آخر)</span><b>${b.prev.length}</b></li>` : ''}
        ${b.splitFiles ? `<li><span>ملفات قُسّمت إلى عدة فواتير</span><b>${b.splitFiles}</b></li>` : ''}
        ${b.skipped ? `<li><span>ملفات تم تخطيها</span><b>${b.skipped}</b></li>` : ''}
        ${b.other.length ? `<li><span>ليست صورة أو PDF فتم تجاهلها</span><b>${b.other.length}</b></li>` : ''}
        ${b.added ? `<li><span>${left > 0 ? 'قُرئت حتى الآن' : 'قُرئت'}</span><b>${b.read}${b.failed ? ` <small>(وتعذّرت قراءة ${b.failed})</small>` : ''}${left > 0 ? ` <small>من ${b.added}</small>` : ''}</b></li>` : ''}</ul>
      </details>`;
  }
  document.addEventListener('click', e => { if (e.target.closest('#upSumX')) { upSum = null; drawSum(); }
    if (e.target.closest('#upPrevGo') && upSum && upSum.prev.length) { const b = upSum, fs = b.prev.map(p => p.f); b.prev = []; addFiles0(fs, false, b.kind, b.vk, true, null); } });
  async function reread(id, fill) {
    const x = list.find(y => y.id === id); if (!x || live[id]) return;
    if (x.verified) { toast('هذه الفاتورة معتمدة فلا تتغير. تراجع عن اعتمادها أولًا ثم أعد قراءتها.'); return; }
    if (upl(x)) { toast(LOCK_MSG); return; }
    const rec = await IMG.get(id);
    let file = rec && rec.blob;
    if (!file) { // فواتير منقولة من النسخة السابقة: نعيد القراءة من الصورة المحفوظة
      let pg = rec && rec.pages && rec.pages[0];
      if (!pg && x.old) { const u = await OLD.get(id); pg = u && u[0]; }
      if (pg) file = typeof pg === 'string' ? await (await fetch(pg)).blob() : pg;
    }
    if (!file) { toast('لا يوجد ملف محفوظ لهذه الفاتورة. ارفعها من جديد.'); return; }
    if (!(file instanceof File)) file = new File([file], x.file_name || x.file || 'invoice.jpg', { type: file.type || 'image/jpeg' });
    queue.push({ id, file, reread: true, fill: !!fill }); live[id] = { status: 'queued', file: x.file, reread: true };
    draw(); pump();
  }
  // الملفات التي فيها أكثر من صفحة تُقرأ أولًا، والتي أُجّلت («لاحقًا») في الآخر
  let curJob = null; const aiTpl = { new: 0, fix: 0 };
  async function pdfCount(f) {
    try { const d = await pdfjsLib.getDocument({ data: new Uint8Array(await f.arrayBuffer()) }).promise; const n = d.numPages; d.destroy(); return n; } catch (e) { return 1; }
  }
  async function orderQueue() {
    await libs(); // عدد صفحات PDF وسؤال التقسيم يحتاجان قارئ PDF
    for (const j of queue) if (j.pages == null) j.pages = !j.reread && window.pdfjsLib && /\.pdf$|application\/pdf/i.test((j.file.name || '') + ' ' + (j.file.type || '')) ? await pdfCount(j.file) : 1;
    const rank = j => j.reread ? -1 : j.later ? 2 : j.pages > 1 ? 0 : 1;
    const o = queue.map((j, i) => [rank(j), i, j]).sort((a, b) => a[0] - b[0] || a[1] - b[1]).map(a => a[2]);
    queue.length = 0; queue.push(...o);
  }
  // «الملفات المستبعدة» أُلغيت: ما بقي منها من نسخ سابقة يعود تلقائيًا (الفواتير المقروءة إلى القائمة، وغير المقروءة إلى قائمة القراءة)
  (async () => {
    await null; // بعد اكتمال تهيئة الصفحة
    const EXK = 'invoice-simple-excluded-v1'; let old; try { old = JSON.parse(localStorage.getItem(EXK)); } catch { }
    if (!Array.isArray(old)) return; localStorage.removeItem(EXK);
    let inv = 0, files = 0;
    for (const e of old) {
      try {
        if (e.kind === 'inv' && e.x) { if (!list.some(y => y.id === e.x.id)) { list.unshift(e.x); inv++; } continue; }
        const r = await IMG0.get('ex-' + e.id); IMG0.del('ex-' + e.id);
        if (!r || !r.buf) continue;
        let f; try { f = new File([r.buf], r.name || e.name || 'invoice', { type: r.type || e.type || '' }); } catch { f = new Blob([r.buf], { type: r.type || e.type || '' }); f.name = e.name; }
        const nid = Date.now().toString(36) + '-x-' + Math.random().toString(36).slice(2, 6);
        queue.push({ id: nid, file: f, sig0: e.sig, fkey0: e.fkey, drv: e.drv }); live[nid] = { status: 'queued', file: e.file, sig: e.sig, fkey: e.fkey }; files++;
      } catch (er) { console.warn(er); }
    }
    if (inv) save();
    if (inv || files) { draw(); if (files) pump(); toast('أُعيدت الملفات المستبعدة سابقًا: ' + [inv ? inv + ' فاتورة إلى القائمة' : '', files ? files + ' ملف إلى قائمة القراءة' : ''].filter(Boolean).join(' و')); }
  })();
  function skipJob(id, how) {
    const i = queue.findIndex(j => j.id === id);
    if (i >= 0) {
      const j = queue[i];
      if (how === 'later') { j.later = true; queue.splice(i, 1); queue.push(j); live[id].later = true; draw(); toast('أُجّل الملف إلى آخر القائمة'); return; }
      queue.splice(i, 1); bSkip(j, 'حذفته من قائمة القراءة قبل قراءته'); delete live[id];
      draw(); toast('حُذف الملف من قائمة القراءة'); return;
    }
    if (curJob && curJob.id === id && !curJob.reread) { curJob.cancel = true; live[id].cancel = true; draw(); toast('سيُحذف الملف بعد انتهاء قراءته الحالية'); }
  }
  // التبسيط (10 ديسمبر): أول فاتورة تُقرأ تُفتح وحدها في صفحة المراجعة، وبعد «✓ اعتمد» تُفتح التالية (ipdNext)، فلا حاجة للانتقال يدويًا
  function autoRev(x) { try { if (document.hidden || curTab !== 'i' || document.querySelector('dialog[open]')) return; if (!ipd.open) revGo(x.id); else if (!ipd.cur) ipdSel(x.id); } catch (e) { console.warn(e); } }
  const isCam = j => !!(window.CaptureReview && j && !j.reread && j.batch && j.batch.kind === 'cam');
  async function pump() {
    if (busy) return; busy = true; if (window.PPOcr && !aiAuto() && queue.length) PPOcr.warm();
    aiWarned = false;
    let done = 0;
    aiTpl.new = aiTpl.fix = 0;
    while (queue.length) {
      if (rd.pause) { rd.done = done; rd.n = done + queue.length; rdDraw(); status(`⏸ القراءة متوقفة مؤقتًا: قُرئت ${done} وبقيت ${queue.length}. اضغط «▶ متابعة القراءة» في صفحة المراجعة`); progress(null); await new Promise(r => { rd.wake = r; }); }
      await orderQueue();
      if (!queue.length) break;
      const job = curJob = queue.shift(); live[job.id].status = 'working'; drawBg();
      const N = done + 1 + queue.length; rd.done = done; rd.n = N; rdDraw();
      const say = m => status(N > 1 ? `فاتورة ${done + 1} من ${N}: ${m}` : m);
      progress(0.02);
      if (job.reread) {
        const x = list.find(y => y.id === job.id);
        deep = true;
        try {
          const keep = job.fill && x ? Object.fromEntries(F.map(([k]) => [k, x[k]]).filter(([, v]) => !blank(v) && String(v).trim() !== '')) : null; // «من المورد؟»: نملأ الخانات الفارغة فقط
          const { d, pages, src, plines } = await processFile(job.file, say);
          let changed = 0; if (x) delete x.mis;
          F.forEach(([k]) => { const nv = k === 'total' || k === 'tax_amount' ? (d[k] ?? '') : k === 'payment_method' ? payNorm(d[k]) : (d[k] || ''); if (x && !(x.edited && x.edited[k]) && !blank(nv) && nv !== x[k]) { x[k] = nv; if (x.zsrc) delete x.zsrc[k]; changed++; } });
          if (x) aiTemplate(x, d, src.length);
          if (x && !d._qr && !vatShort(x.vendor_tax_number)) try { const fk = await fpFind(d, src); if (fk) fpApply(x, fk); } catch (e) { console.warn(e); }
          if (x && zoneFor(x)) { say('جارٍ تطبيق قالب المورد…'); try { changed += await applyZones(x, src, plines, d._via === 'ai'); } catch (e) { console.warn(e); } }
          if (x) tplAfter(x);
          if (x && keep) { changed = 0; F.forEach(([k]) => { if (k in keep) { if (x[k] !== keep[k]) { x[k] = keep[k]; if (x.zsrc) delete x.zsrc[k]; } } else if (!blank(x[k])) changed++; }); }
          if (x) { x.loc = Object.assign({}, d._loc || {}, locAll(x, plines)); if (d._via) x.via = d._via; else delete x.via; }
          if (x && !ucNoData(x)) { delete x.rdErr; if (/^تعذّرت قراءة الملف تلقائيًا/.test(x.note || '')) x.note = ''; } else if (x) x.rdErr = NODATA;
          if (x) { save(); delete rvPages[job.id]; IMG.get(job.id).then(r0 => IMG.put(job.id, { pages, blob: (r0 && r0.blob) || job.file })); }
          toast(keep ? (changed ? `✓ قُرئت الفاتورة بقالب المورد: امتلأت ${changed} من الخانات الفارغة` : 'قُرئت الفاتورة ولم تمتلئ خانات جديدة: أكملها يدويًا') : changed ? `أُعيدت القراءة: تحدّثت ${changed} من الخانات` : 'أُعيدت القراءة ولم تتغير البيانات');
        } catch (e) { console.error(e); toast('تعذّرت إعادة القراءة'); if (x && ucNoData(x)) { x.rdErr = errWhy(e); save(); } }
        if (x && ucNoData(x)) x.rdTry = (x.rdTry || 0) + 1;
        deep = false; delete live[job.id]; done++; drawBg(); continue;
      }
      // ملف PDF بأكثر من صفحة: نسأل المستخدم هل هو فاتورة واحدة أو كل صفحة فاتورة أو يحدد بنفسه
      if (!job.split && job.pages === 1) job.split = true; // عدد صفحاته معروف من ترتيب القائمة: ملف بصفحة واحدة لا يحتاج فتحه مرة أخرى لسؤال التقسيم
      // صفحة المراجعة مفتوحة (طلب المستخدم 18 ديسمبر): لا تظهر نافذة التقسيم فتقطع الكتابة. يؤجَّل الملف وتكمل قراءة الباقي، والشريط في أعلى المراجعة يبيّن العدد
      if (!job.split && !job.spGo && (ipd.open || window.CaptureReview && CaptureReview.open) && window.InvoiceSplit && InvoiceSplit.isPdf(job.file)) { spWait.push(job); live[job.id].status = 'spwait'; drawBg(); spwDraw(); continue; }
      if (!job.split && window.InvoiceSplit && InvoiceSplit.isPdf(job.file)) {
        job.split = true; live[job.id].status = 'split'; drawBg(); say('جارٍ فحص صفحات الملف…');
        const more = queue.filter(j => !j.reread && !j.split && InvoiceSplit.isPdf(j.file)).length;
        let r; try { r = await InvoiceSplit.ask(job.file, { more }); } catch (e) { console.warn(e); r = { files: [job.file] }; }
        if (!r) { bSkip(job, 'حذفته عند سؤال تقسيم الملف'); delete live[job.id]; drawBg(); toast('حُذف الملف ولم يُقرأ'); continue; }
        if (r.files.length !== 1 || r.files[0] !== job.file) { // كل فاتورة تصبح ملفًا مستقلًا يُقرأ لوحده
          delete live[job.id];
          SPO[job.id] = job.file; const mt = r.meta || {}, gs = mt.groups || [];
          const subs = r.files.map((f, i) => ({ id: job.id + '-' + (i + 1), file: f, batch: job.batch, split: true, sig0: sig(job.file), fkey0: fkeyOf(job.file), drv: job.drv ? Object.assign({}, job.drv, { part: i + 1, parts: r.files.length }) : undefined,
            vk: job.vk, spl: { o: job.id, nm: job.file.name || '', i: i + 1, n: r.files.length, mode: mt.mode || '', mq: (gs[i] && gs[i].mq) || 0, pg: (gs[i] && gs[i].pages) || [] } }));
          subs.forEach(j => { live[j.id] = { status: 'queued', file: j.file.name, sig: j.sig0, fkey: j.fkey0 }; });
          if (job.batch) { job.batch.added += subs.length - 1; job.batch.splitFiles = (job.batch.splitFiles || 0) + 1; if (job.batch === upSum) drawSum(); }
          queue.unshift(...subs); drawBg(); continue;
        }
        if (r.meta && r.meta.n > 1) { SPO[job.id] = job.file; job.spl = { o: job.id, nm: job.file.name || '', i: 1, n: 1, mode: r.meta.mode || 'one', mq: (r.meta.groups && r.meta.groups[0] && r.meta.groups[0].mq) || 0, pg: (r.meta.groups && r.meta.groups[0] && r.meta.groups[0].pages) || [] }; }
        live[job.id].status = 'working'; drawBg();
      }
      try {
        const { d, pages, src, plines } = await processFile(job.file, say);
        if (job.cancel) { bSkip(job, 'حذفته أثناء قراءته'); delete live[job.id]; drawBg(); continue; }
        const x = { id: job.id, at: new Date().toISOString(), file: d.file, file_name: d.file_name, sig: job.sig0 || sig(job.file), fkey: job.fkey0 || fkeyOf(job.file),
          invoice_number: d.invoice_number || '', invoice_date: d.invoice_date || '', total: d.total ?? '', tax_amount: d.tax_amount ?? '',
          vendor_name: d.vendor_name || '', vendor_tax_number: d.vendor_tax_number || '', payment_method: payNorm(d.payment_method), note: '' };
        drvTag(x, job); if (job.spl) x.spl = job.spl; if (!d._qr) x.noQr = 1; else try { const qx = P.parseInvoice('', d._qr); x.qrF = {}; ['vendor_name', 'vendor_tax_number', 'invoice_date', 'total', 'tax_amount'].forEach(k => { if (!blank(qx[k]) && (k === 'vendor_name' ? nmKey(qx[k]) === nmKey(x[k]) : misSame(k, qx[k], x[k]))) x.qrF[k] = 1; }); } catch (e) { console.warn(e); } // ما أثبته الباركود
        const tm = aiTemplate(x, d, src.length); if (tm) aiTpl[tm]++;
        try { if (job.vk) await vkApply(x, job.vk, d, src); else if (!d._qr) { say('جارٍ البحث عن بصمة المورد…'); const fk = await fpFind(d, src); if (fk) fpApply(x, fk); } } catch (e) { console.warn(e); }
        if (zoneFor(x)) { say('جارٍ تطبيق قالب المورد…'); try { await applyZones(x, src, plines, d._via === 'ai'); } catch (e) { console.warn(e); } }
        tplAfter(x); pullApply(x, job.pre);
        x.loc = Object.assign({}, d._loc || {}, locAll(x, plines)); if (d._via) { x.via = d._via; x.viaTier = d._tier; }
        await IMG.put(job.id, { pages, blob: job.file.size < 25e6 ? job.file : null }); // قبل ظهورها في القائمة حتى تظهر صورتها فورًا
        list.unshift(x); save(); if (!x.invoice_number && blank(x.total) && blank(x.tax_amount) && !x.vendor_name && !x.vendor_tax_number) bBad(job, NODATA); else bOk(job);
        if (isCam(job)) CaptureReview.show(x); else autoRev(x); aiMissQ(x);
      } catch (e) {
        console.error(e);
        if (job.cancel) { delete live[job.id]; drawBg(); continue; }
        const x = { id: job.id, at: new Date().toISOString(), file: live[job.id].file, sig: job.sig0 || sig(job.file), fkey: job.fkey0 || fkeyOf(job.file), invoice_number: '', invoice_date: '', total: '', tax_amount: '', vendor_name: '', vendor_tax_number: '', payment_method: '', note: 'تعذّرت قراءة الملف تلقائيًا: أدخل البيانات يدويًا', rdErr: errWhy(e) };
        drvTag(x, job); if (job.spl) x.spl = job.spl; x.noQr = 1; pullApply(x, job.pre);
        list.unshift(x); save(); const put0 = IMG.put(job.id, { pages: [], blob: job.file }); bBad(job, errWhy(e)); if (isCam(job)) Promise.resolve(put0).catch(() => { }).then(() => CaptureReview.show(x));
      }
      delete live[job.id]; done++; drawBg();
    }
    busy = false; curJob = null; progress(null); rd.n = 0; rd.pause = false; rdDraw();
    const tt = (aiTpl.new ? ` أُنشئ ${aiTpl.new} قالب مورد جديد بالذكاء السحابي.` : '') + (aiTpl.fix ? ` صُحّح ${aiTpl.fix} قالب.` : '');
    status((done ? (done > 1 ? `انتهت القراءة: ${done} فواتير. راجع الخانات الحمراء وأكملها.` : 'تمت القراءة. راجع الخانات وأكمل الناقص.') : '') + tt);
  }
  $('pick').addEventListener('change', e => { const fs = [...(e.target.files || [])]; e.target.value = ''; if (fs.length > 1) fvAsk(fs, 'files'); else if (fs.length) addFiles(fs, false, 'files'); });
  $('dir').addEventListener('change', e => { const n = e.target.files ? e.target.files.length : 0; if (!n) toast('لم يصل أي ملف من المجلد. إن لم يسمح جهازك باختيار مجلد: «📄 رفع ملف فاتورة واحدة» ← افتح المجلد ← «تحديد» ← اختر كل الملفات'); else fvAsk(e.target.files); e.target.value = ''; const m = $('filesMenu'); if (m) { m.hidden = true; $('filesBtn').setAttribute('aria-expanded', 'false'); } });
  // «📷 مسح فاتورة»: ماسح مستندات (اكتشاف الحواف + قص + تصحيح الميل + تبييض الورقة، وعدة صفحات = فاتورة واحدة PDF)
  // بعد المسح تظهر شاشة المراجعة بعد التصوير (capture-review.js)
  const scanDone = fs => { addFiles(fs, true); if (window.CaptureReview && fs && fs.length) CaptureReview.wait(); };
  $('scanBtn').addEventListener('click', () => { if (window.DocScanUI && window.DocScan) DocScanUI.open(scanDone); else $('cam').click(); });
  // كاميرا الجهاز تُفتح فقط إن تعذّرت الكاميرا داخل الصفحة، والصورة تمر أيضًا بالماسح
  $('cam').addEventListener('change', e => { const f = e.target.files[0]; e.target.value = ''; if (!f) return; if (window.DocScanUI && window.DocScan) DocScanUI.addFile(f, scanDone); else addFiles([f], true); });
  const drop = $('drop');
  // مساحة اللصق: صورة أو PDF من الحافظة (⌘V / Ctrl+V، أو لصق على الآيباد)
  function pasteFiles(e) {
    const cd = e.clipboardData; if (!cd) return false;
    let fs = [...(cd.files || [])]; if (!fs.length) fs = [...(cd.items || [])].filter(i => i.kind === 'file').map(i => i.getAsFile()).filter(Boolean);
    if (!fs.length) return false;
    const t = new Date(), st = t.getFullYear() + '-' + String(t.getMonth() + 1).padStart(2, '0') + '-' + String(t.getDate()).padStart(2, '0') + '_' + String(t.getHours()).padStart(2, '0') + String(t.getMinutes()).padStart(2, '0') + String(t.getSeconds()).padStart(2, '0');
    fs = fs.map((f, i) => { const generic = !f.name || /^image\.\w+$/i.test(f.name); if (!generic) return f; const ext = (f.type.split('/')[1] || 'png').replace('jpeg', 'jpg').replace(/\+.*/, ''); try { return new File([f], `ملصق-${st}${fs.length > 1 ? '-' + (i + 1) : ''}.${ext}`, { type: f.type }); } catch { return f; } });
    e.preventDefault(); addFiles(fs, false, 'paste'); return true;
  }
  const pz = $('pz');
  const IOS = /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  if (IOS) document.documentElement.classList.add('ios');
  function pzHelp(types) { // متصفحات الآيباد لا تعطي المواقع ملفات PDF المنسوخة، فنشرح البديل
    const h = $('pzHelp'); const pdf = (types || []).some(t => /pdf/i.test(t));
    h.innerHTML = IOS || pdf
      ? '<b>متصفح الآيباد لا يسمح للمواقع بقراءة ملف PDF منسوخ</b> (يسمح بلصق الصور فقط). بدلًا من النسخ:<ol><li>من قائمة المشاركة اختر <b>«حفظ في الملفات»</b>، ثم اضغط <b>«📄 اختيار ملفات»</b> هنا واختره.</li><li>أو اختر <b>«Drive»</b> واحفظه في مجلد المصدر، ثم اضغط <b>«☁️ رفع جديد»</b>.</li></ol>'
      : 'لا يوجد في الحافظة صورة أو ملف PDF. انسخ الفاتورة أولًا ثم الصقها هنا.';
    h.hidden = false;
  }
  pz.addEventListener('paste', e => { const types = [...((e.clipboardData && e.clipboardData.types) || [])]; if (!pasteFiles(e)) { e.preventDefault(); console.warn('paste types', types); pzHelp(types); } else $('pzHelp').hidden = true; pz.textContent = ''; });
  pz.addEventListener('beforeinput', e => { if (e.inputType !== 'insertFromPaste') e.preventDefault(); });
  pz.addEventListener('input', () => { pz.textContent = ''; });
  pz.addEventListener('drop', () => setTimeout(() => { pz.textContent = ''; }, 0));
  document.addEventListener('paste', e => { // لصق في أي مكان من الصفحة الرئيسية (خارج خانات الكتابة)
    if (e.target === pz || e.target.closest && e.target.closest('input,textarea,select,[contenteditable="true"]') || !$('ipd').hidden) return;
    if (document.querySelector('dialog[open], .pk:not([hidden])')) return;
    pasteFiles(e);
  });
  ['dragenter', 'dragover'].forEach(t => drop.addEventListener(t, e => { e.preventDefault(); drop.classList.add('over'); }));
  ['dragleave', 'drop'].forEach(t => drop.addEventListener(t, e => { e.preventDefault(); drop.classList.remove('over'); }));
  // السحب والإفلات: نقرأ المجلدات وكل المجلدات الفرعية تحتها
  drop.addEventListener('drop', async e => {
    const items = [...(e.dataTransfer.items || [])], ents = items.map(i => i.webkitGetAsEntry && i.webkitGetAsEntry()).filter(Boolean);
    if (!ents.some(en => en.isDirectory)) { const fs = [...(e.dataTransfer.files || [])]; if (fs.length > 1) fvAsk(fs, 'drop'); else addFiles(fs, false, 'drop'); return; }
    status('جارٍ قراءة المجلد والمجلدات الفرعية…');
    const out = [];
    const readAll = r => new Promise(res => { const acc = []; const step = () => r.readEntries(es => { if (!es.length) return res(acc); acc.push(...es); step(); }, () => res(acc)); step(); });
    const walk = async en => {
      if (en.isFile) { try { const f = await new Promise((res, rej) => en.file(res, rej)); Object.defineProperty(f, 'relPath', { value: en.fullPath.replace(/^\//, '') }); out.push(f); } catch { } }
      else if (en.isDirectory && !/^\./.test(en.name)) for (const c of await readAll(en.createReader())) await walk(c);
    };
    for (const en of ents) await walk(en);
    status(''); if (out.length) fvAsk(out, 'dir'); else toast('لم أجد ملفات في المجلد');
  });

  // تنزيل ملف (يُستخدم لتنزيل نسخة الإقرار من تبويب «الإقرار»)
  function download(blob, name) {
    const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = name;
    document.body.append(a); a.click(); setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 4000);
  }

  // ---------- شريط التراجع ----------
  function undoBar(msg, undo, commit, sticky) { // sticky: يبقى ظاهرًا حتى يُستبدل بإشعار آخر (مثل اعتماد الفاتورة التالية)
    const u = $('undo'); clearTimeout(undoBar.t); if (undoBar.c) undoBar.c();
    u.querySelector('span').textContent = msg; u.hidden = false; undoBar.c = commit;
    u.querySelector('button').onclick = () => { clearTimeout(undoBar.t); undoBar.c = null; u.hidden = true; undo(); };
    // إشعار صغير في وسط الشاشة يختفي بعد 10 ثوانٍ دائمًا (طلب المستخدم 12 ديسمبر)، ويمكن سحبه أو إخفاؤه بـ ✕
    u.style.setProperty('--dx', '0px'); u.style.setProperty('--dy', '0px'); undoBar.s = false; undoBar.arm();
  }
  undoBar.hide = () => { const u = $('undo'); clearTimeout(undoBar.t); u.hidden = true; if (undoBar.c) { undoBar.c(); undoBar.c = null; } };
  undoBar.arm = () => { clearTimeout(undoBar.t); undoBar.t = setTimeout(undoBar.hide, 10000); };
  { const u = $('undo'); let d = null;
    u.querySelector('.ux').onclick = () => undoBar.hide();
    u.addEventListener('pointerdown', e => { if (e.target.closest('button')) return; d = { x: e.clientX, y: e.clientY, dx: parseFloat(u.style.getPropertyValue('--dx')) || 0, dy: parseFloat(u.style.getPropertyValue('--dy')) || 0 }; u.setPointerCapture(e.pointerId); u.classList.add('drag'); clearTimeout(undoBar.t); });
    u.addEventListener('pointermove', e => { if (!d) return; u.style.setProperty('--dx', d.dx + e.clientX - d.x + 'px'); u.style.setProperty('--dy', d.dy + e.clientY - d.y + 'px'); });
    const up = () => { if (!d) return; d = null; u.classList.remove('drag'); undoBar.arm(); };
    u.addEventListener('pointerup', up); u.addEventListener('pointercancel', up); }


  // ---------- المشروع المرتبط بالفاتورة ----------
  const PK = 'invoice-simple-projects-v1';
  let projects;
  try { projects = JSON.parse(localStorage.getItem(PK)); } catch { projects = null; }
  if (!Array.isArray(projects)) projects = ['3', '5', '6', '7'].map(name => ({ name, hidden: false }));
  const saveProjects = () => { try { localStorage.setItem(PK, JSON.stringify(projects)); } catch { } };
  const projKey = s => P.normDigits(String(s || '')).trim().toLowerCase();
  // المشاريع من الإقرار (ProjectsT): الفعّالة ورقمها من 0 إلى 99 فقط، كما في تبويب «الإقرار».
  // تُحفظ في الفاتورة برقم المشروع (ProjectID) ويُعرض اسمه. المشروع المحفوظ سابقًا يبقى ظاهرًا ولو لم يعد في القائمة.
  const DPK = 'invoice-simple-decl-projects-v1';
  let dProj = null; try { dProj = JSON.parse(localStorage.getItem(DPK)); } catch { }
  if (!Array.isArray(dProj)) dProj = null;
  const pjOk = p => p.active && p.id >= 0 && p.id <= 99;
  const pjVis = () => dProj ? dProj.filter(pjOk).sort((a, b) => a.id - b.id).map(p => ({ name: String(p.id), label: p.name || String(p.id) })) : projects.filter(p => !p.hidden).map(p => ({ name: p.name, label: p.name }));
  const projLabel = v => { if (blank(v)) return ''; const p = dProj && dProj.find(q => String(q.id) === String(v)); return p && p.name ? p.name : String(v); };
  function setDeclProjects(a) {
    if (!Array.isArray(a)) return; const n = JSON.stringify(a); if (n === JSON.stringify(dProj)) return;
    dProj = a; try { localStorage.setItem(DPK, n); } catch { } draw();
  }
  async function loadDeclProjects() {
    if (!gs || !GURL) return;
    try {
      let j = await gsPost({ action: 'projects' }, { noRetry: true });
      if (!j || !Array.isArray(j.projects)) { j = await gsPost({ action: 'tabData', kind: 'decl', since: '9999-12-31' }, { noRetry: true }); j = { projects: j && j.lists && j.lists.projects, pays: j && j.lists && j.lists.pays }; }
      if (j.pays) setPays(j.pays);
      setDeclProjects(j.projects);
    } catch (e) { }
  }
  const projOpts = cur => { const vis = pjVis();
    return vis.map(p => `<option value="${esc(p.name)}"${p.name === cur ? ' selected' : ''}>${esc(p.label)}</option>`).join('')
      + (cur && !vis.some(p => p.name === cur) ? `<option value="${esc(cur)}" selected>${esc(projLabel(cur))} (غير فعّال)</option>` : ''); };
  function projHtml(x) {
    const cur = x.project || '';
    return `<div class="f f-project${cur ? '' : ' nopj'}"><span class="fh"><label for="pj-${esc(x.id)}">المشروع</label></span>
      <select id="pj-${esc(x.id)}" data-proj="${esc(x.id)}"><option value=""${cur ? '' : ' selected'}>${cur ? '✕ إلغاء الاختيار' : 'اختر'}</option>${projOpts(cur)}</select></div>`;
  }
  document.addEventListener('change', e => {
    const el = e.target; if (!el.dataset || !el.dataset.proj) return;
    const x = list.find(y => y.id === el.dataset.proj); if (!x) return;
    if (el.value === '__add' || el.value === '__manage') { const m = el.value; el.value = x.project || ''; openProj(m === '__add' ? 'add' : 'manage', x.id); return; }
    if (x.verified) { el.value = x.project || ''; toast('الفاتورة معتمدة: لتغيير مشروعها اضغط «✏️ تعديل الفاتورة»'); return; }
    x.project = el.value; save(); { const f = el.closest('.f'); if (f) f.classList.toggle('nopj', !x.project); }
    toast(x.project ? `رُبطت الفاتورة بالمشروع ${projLabel(x.project)}` : 'أُزيل المشروع من الفاتورة');
    if (vw.group === 'project') draw();
  });
  // نافذة إضافة المشاريع وإخفائها، وكل تغيير يمر بخطوة تأكيد
  const pj = { forId: null, ask: null };
  function openProj(mode, forId) {
    pj.forId = forId || null; pj.ask = null; pj.last = document.activeElement;
    $('pjNew').value = ''; drawProj(); $('pj').hidden = false; document.body.style.overflow = 'hidden';
    (mode === 'add' ? $('pjNew') : $('pjClose')).focus();
  }
  function closeProj() { $('pj').hidden = true; document.body.style.overflow = ''; pj.ask = null; if (pj.last && document.contains(pj.last)) pj.last.focus(); }
  function drawProj() {
    const used = n => list.filter(x => x.project === n).length;
    const a = pj.ask;
    $('pjAsk').hidden = !a;
    if (a) {
      $('pjAskT').textContent = a.type === 'add' ? `تأكيد إضافة المشروع «${a.name}» إلى القائمة؟` : a.type === 'hide' ? `تأكيد إخفاء المشروع «${a.name}» من القائمة؟` : `إظهار المشروع «${a.name}» في القائمة من جديد؟`;
      $('pjAskS').textContent = a.type === 'add' ? (pj.forId ? 'سيُضاف للقائمة ويُربط بهذه الفاتورة.' : 'سيظهر في قائمة المشاريع لكل الفواتير.') : a.type === 'hide' ? (used(a.name) ? `لن يظهر عند اختيار مشروع لفاتورة جديدة. الفواتير المرتبطة به (${used(a.name)}) تبقى كما هي.` : 'لن يظهر عند اختيار مشروع. يمكنك إظهاره لاحقًا من هنا.') : 'سيعود للظهور عند اختيار مشروع.';
      $('pjYes').textContent = a.type === 'add' ? 'نعم، أضف' : a.type === 'hide' ? 'نعم، أخفِ' : 'نعم، أظهر';
      $('pjYes').className = a.type === 'hide' ? 'del' : 'primary';
    }
    $('pjList').innerHTML = projects.map((p, i) => `<li class="${p.hidden ? 'off' : ''}"><b>${esc(p.name)}</b><small>${p.hidden ? 'مخفي' : 'ظاهر'}${used(p.name) ? ' · ' + used(p.name) + ' فاتورة' : ''}</small>
      <button data-pjt="${i}"${a ? ' disabled' : ''}>${p.hidden ? 'إظهار' : 'إخفاء'}</button></li>`).join('');
    $('pjAdd').disabled = !!a; $('pjNew').disabled = !!a;
  }
  $('pjForm').addEventListener('submit', e => {
    e.preventDefault();
    const name = P.normDigits($('pjNew').value).trim().replace(/\s+/g, ' ');
    if (!name) { $('pjNew').focus(); return; }
    const ex = projects.find(p => projKey(p.name) === projKey(name));
    if (ex && !ex.hidden) { toast(`المشروع ${ex.name} موجود في القائمة`); return; }
    pj.ask = ex ? { type: 'show', name: ex.name } : { type: 'add', name }; drawProj(); $('pjYes').focus();
  });
  $('pjList').addEventListener('click', e => {
    const b = e.target.closest('[data-pjt]'); if (!b) return;
    const p = projects[+b.dataset.pjt]; pj.ask = { type: p.hidden ? 'show' : 'hide', name: p.name }; drawProj(); $('pjYes').focus();
  });
  $('pjNo').onclick = () => { pj.ask = null; drawProj(); $('pjNew').focus(); };
  $('pjYes').onclick = () => {
    const a = pj.ask; if (!a) return;
    if (a.type === 'add') { projects.push({ name: a.name, hidden: false }); $('pjNew').value = ''; }
    else { const p = projects.find(q => q.name === a.name); if (p) p.hidden = a.type === 'hide'; }
    saveProjects();
    if (a.type !== 'hide' && pj.forId) { const x = list.find(y => y.id === pj.forId); if (x) { x.project = a.name; save(); } }
    pj.ask = null;
    const msg = a.type === 'add' ? `أُضيف المشروع ${a.name}` : a.type === 'hide' ? `أُخفي المشروع ${a.name}` : `ظهر المشروع ${a.name}`;
    if (a.type === 'add' && pj.forId) { closeProj(); draw(); const el = $('pj-' + pj.forId); if (el) { el.scrollIntoView({ block: 'center' }); el.focus({ preventScroll: true }); } }
    else { drawProj(); draw(); }
    toast(msg);
  };
  $('pjClose').onclick = closeProj;
  $('pj').addEventListener('click', e => { if (e.target === $('pj')) closeProj(); });
  document.addEventListener('keydown', e => { if (e.key === 'Escape' && !$('pj').hidden) { if (pj.ask) { pj.ask = null; drawProj(); } else closeProj(); } });
  if ($('pjOpen')) $('pjOpen').onclick = () => openProj('manage');

  // ---------- قوالب الموردين: مكان كل خانة على فاتورة المورد ----------
  // يُحفظ المكان كنسبة من عرض الصفحة وطولها (لا بالبكسل)، مع رقم الصفحة أو «الأخيرة».
  const ZK = 'invoice-simple-zones-v1';
  let zones = {}, zConfirm = null;
  try { zones = JSON.parse(localStorage.getItem(ZK)) || {}; } catch { zones = {}; }
  try { zIn(); } catch (e) { console.warn(e); }
  const saveZones = () => { try { localStorage.setItem(ZK, JSON.stringify(zones)); } catch { toast('تعذّر حفظ القالب: مساحة المتصفح ممتلئة'); } };
  // رمز قوالب الموردين (طلب المستخدم 18 ديسمبر): يُطلب فقط عند الدخول إلى تبويب «الموردون والقوالب»؛ كل ما عداه (أزرار القالب في المراجعة، القالب التلقائي) بلا رمز
  // الرمز لا يُحفظ نصًا: بصمته فقط. يبقى مفتوحًا على الجهاز 8 ساعات
  const TLK_HASH = 'd39b7c029e4b63060e680d8abe71f60849d571fa5d3d48f812222c3bac42589d', TLK = 'invoice-tpl-unlock-v1', TLK_MS = 8 * 3600e3;
  const tplOpen = () => { const t = +localStorage.getItem(TLK) || 0; return t > Date.now() && t - Date.now() <= TLK_MS; };
  async function tlkOk(v) { const t = P.normDigits(String(v || '')).replace(/\s/g, ''); if (!t) return false;
    try { const d = await crypto.subtle.digest('SHA-256', new TextEncoder().encode('invoice-tpl:' + t)); return [...new Uint8Array(d)].map(b => b.toString(16).padStart(2, '0')).join('') === TLK_HASH; } catch { return false; } }
  let tlkP = null;
  function tplUnlock(why) { // يعيد true إن كانت القوالب مفتوحة أو كُتب الرمز الصحيح
    if (tplOpen()) return Promise.resolve(true); if (tlkP) return tlkP;
    const d = $('tlkDlg'); if (!d) return Promise.resolve(false);
    tlkP = new Promise(res => {
      const inp = $('tlkIn'), err = $('tlkE'), ok = $('tlkOk'), no = $('tlkNo');
      $('tlkP').textContent = why || 'الدخول إلى تبويب «🏢 الموردون والقوالب» يحتاج رمز القوالب.';
      inp.value = ''; err.hidden = true;
      const done = r => { ok.onclick = no.onclick = inp.onkeydown = d.oncancel = null; if (d.open) d.close(); tlkP = null; res(r); };
      const go = async () => { if (await tlkOk(inp.value)) { try { localStorage.setItem(TLK, String(Date.now() + TLK_MS)); } catch { } drawZonesSafe(); done(true); } else { err.hidden = false; inp.select(); } };
      ok.onclick = go; no.onclick = () => done(false); d.oncancel = e => { e.preventDefault(); done(false); };
      inp.onkeydown = e => { if (e.key === 'Enter') { e.preventDefault(); go(); } };
      d.showModal(); inp.focus();
    });
    return tlkP;
  }
  const tplLock = () => { try { localStorage.removeItem(TLK); } catch { } toast('🔒 قُفل تبويب الموردين والقوالب على هذا الجهاز'); try { showTab('i', true); window.scrollTo(0, 0); } catch { } };
  const drawZonesSafe = () => { try { if (!$('zSec').hidden) drawZones(); } catch { } };
  const vatOf = x => { const d = P.normDigits(x.vendor_tax_number || '').replace(/\D/g, ''); return d.length === 15 ? d : ''; };
  const nameKey = s => P.normDigits(s || '').normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');
  function vendorKey(x) { const v = vatOf(x); if (v) return 'vat:' + v; const n = nameKey(x.vendor_name); return n.length >= 3 ? 'name:' + n : ''; }
  function zoneFor(x) { // نبحث بالرقم الضريبي أولًا ثم باسم المورد
    const v = vatOf(x); if (v && zones['vat:' + v]) return 'vat:' + v;
    const n = nameKey(x.vendor_name); if (n.length < 3) return '';
    if (zones['name:' + n]) return 'name:' + n;
    return Object.keys(zones).find(k => zones[k].nameKey === n) || '';
  }
  const pgIndex = (pg, n) => pg === 'last' ? n - 1 : (pg < n ? pg : -1);
  // الصفحة الأولى للبيانات العلوية، و«الأخيرة» للمبالغ؛ فيصلح القالب لفاتورة من صفحة أو عدة صفحات
  const pgFor = (k, i, n) => n === 1 ? (['total', 'tax_amount', 'payment_method'].includes(k) ? 'last' : 0) : (i === 0 ? 0 : i === n - 1 ? 'last' : i);
  const pgName = pg => pg === 'last' ? 'الصفحة الأخيرة' : 'صفحة ' + (pg + 1);
  const label = k => (F.find(f => f[0] === k) || [, k])[1];

  // قارئ مستقل للمناطق حتى لا يتداخل مع قراءة الفواتير الجارية
  let zw = null, zq = Promise.resolve();
  async function zoneWorker() {
    await libs();
    if (!zw) zw = Tesseract.createWorker('ara+eng', 1, { workerPath: abs('vendor/worker.min.js'), corePath: abs('vendor/core'), langPath: abs('vendor/lang'), gzip: true, workerBlobURL: false })
      .then(async w => { await w.setParameters({ preserve_interword_spaces: '1' }); return w; });
    try { return await zw; } catch (e) { zw = null; throw e; }
  }
  let zBusy = 0, lastZone = 0;
  const serial = fn => { const run = async () => { zBusy++; try { return await fn(); } finally { zBusy--; lastZone = Date.now(); } }; return (zq = zq.then(run, run)); };
  // قارئ النص يأخذ ذاكرة كبيرة (مهم على الآيباد): نغلقه بعد دقيقتين بلا استخدام، ويُجهَّز من جديد تلقائيًا عند الحاجة
  setInterval(() => {
    const t = Date.now();
    if (!busy && Object.keys(workers).length && t - lastOcr > 120000) for (const k in workers) { const p = workers[k]; delete workers[k]; p.then(w => w.terminate()).catch(() => { }); }
    if (!busy && !zBusy && window.PPOcr) PPOcr.idle(120000);
    if (zw && !zBusy && t - lastZone > 120000) { const p = zw; zw = null; p.then(w => w.terminate()).catch(() => { }); }
  }, 30000);
  // قراءة النص داخل مستطيل: من نص PDF الرقمي إن وُجد، وإلا بقراءة المنطقة المقصوصة فقط
  function readRegion(src, r) {
    if (src.items && src.items.length) {
      const hit = src.items.filter(it => { const cx = it.x + it.w / 2, cy = it.y + it.h / 2; return cx >= r.x && cx <= r.x + r.w && cy >= r.y && cy <= r.y + r.h; });
      if (hit.length) {
        const rows = [];
        hit.sort((a, b) => a.y - b.y).forEach(it => { let row = rows.find(q => Math.abs(q.y - it.y) < it.h * 0.6); if (!row) rows.push(row = { y: it.y, p: [] }); row.p.push(it); });
        return Promise.resolve(rows.map(q => { const rtl = /[؀-ۿ]/.test(q.p.map(i => i.s).join('')); q.p.sort((a, b) => rtl ? b.x - a.x : a.x - b.x); return q.p.map(i => i.s.trim()).join(' '); }).join('\n'));
      }
    }
    return serial(async () => {
      const C = src.canvas, W = C.width, H = C.height, pad = 0.004;
      const sx = Math.max(0, (r.x - pad) * W), sy = Math.max(0, (r.y - pad) * H);
      const sw = Math.min(W, (r.x + r.w + pad) * W) - sx, sh = Math.min(H, (r.y + r.h + pad) * H) - sy;
      if (sw < 4 || sh < 4) return '';
      const k = Math.min(4, Math.max(1, 70 / sh), 2400 / sw), m = 24;
      const c = document.createElement('canvas'); c.width = Math.round(sw * k) + 2 * m; c.height = Math.round(sh * k) + 2 * m;
      const g = c.getContext('2d', { willReadFrequently: true }); g.fillStyle = '#fff'; g.fillRect(0, 0, c.width, c.height);
      g.imageSmoothingQuality = 'high'; g.drawImage(C, sx, sy, sw, sh, m, m, c.width - 2 * m, c.height - 2 * m);
      const d = g.getImageData(0, 0, c.width, c.height), a = d.data;
      for (let i = 0; i < a.length; i += 4) { const y = 0.299 * a[i] + 0.587 * a[i + 1] + 0.114 * a[i + 2]; a[i] = a[i + 1] = a[i + 2] = y; }
      if (window.PPOcr) try { const t = PPOcr.text(await PPOcr.region(c)); if (t.trim()) return t; } catch (e) { console.warn(e); }
      g.putImageData(d, 0, 0);
      const w = await zoneWorker();
      await w.setParameters({ tessedit_pageseg_mode: sh * k < 130 ? '7' : '6' });
      const { data } = await w.recognize(c);
      return data.text || '';
    });
  }
  // استخراج قيمة الخانة من النص المقروء
  // نص بحروف متباعدة (ا س م ا ل م و ر د) يأتي أحيانًا من ملفات PDF: نجمع الحروف
  const unspace = s => { const tk = s.split(' ').filter(Boolean); return tk.length >= 6 && tk.filter(w => [...w].length === 1).length / tk.length > 0.6 ? tk.join('') : s; };
  function extract(k, raw) {
    const t = P.normDigits(raw || '').replace(/[ \t]+/g, ' ').trim(); if (!t) return '';
    if (k === 'total' || k === 'tax_amount') {
      const ns = P.numsIn(t).filter(o => o.n > 0 && !/^\d{1,2}%/.test(t.slice(o.i)));
      if (!ns.length) return '';
      const dec = ns.filter(o => /[.,]\d{2}$/.test(o.raw));
      return Math.round((dec.length ? dec : ns).reduce((a, b) => b.n > a.n ? b : a).n * 100) / 100;
    }
    if (k === 'invoice_date') return P.findDate(t) || '';
    if (k === 'vendor_tax_number') {
      const runs = (t.match(/\d[\d ]{12,}\d/g) || []).map(s => s.replace(/ /g, ''));
      return runs.find(s => /^(3\d{13}3|100\d{12})$/.test(s)) || runs.find(s => s.length === 15) || runs.sort((a, b) => b.length - a.length)[0] || '';
    }
    if (k === 'invoice_number') {
      const c = P.invCands ? P.invCands(t.replace(/\n/g, ' ')) : [];
      const lab = v => v.replace(/^(?:ref|reference|no|num|number|invoice|inv|bill|doc)\s*[.:#]\s*(?=[A-Za-z0-9/-]*\d)/i, '');
      if (c.length) return lab(c.sort((a, b) => b.t.length - a.t.length)[0].t);
      const m = t.match(/[A-Za-z0-9][A-Za-z0-9\-\/]*\d[A-Za-z0-9\-\/]*/g); return m ? m.sort((a, b) => b.length - a.length)[0] : '';
    }
    if (k === 'payment_method') { const p = PAYMAP.find(([re]) => re.test(t)); if (p) return p[1]; }
    return unspace(t.replace(/\n+/g, ' ')).replace(/\n+/g, ' ').replace(/^(اسم\s*)?(المورد|البائع|التاجر|الشركة|طريقة\s*الدفع|الدفع)\s*[:：-]?\s*/, '').replace(/^(vendor|seller|supplier|payment(\s*method)?)(\s*name)?\s*[:：-]?\s*/i, '').trim();
  }
  // ---------- القالب الذكي: النص المجاور للخانة (النص المرجعي) ----------
  // كلمات منطقة من الصفحة بأماكنها (نسبة من الصفحة): من طبقة نص PDF أو بقراءة الصورة
  function regionWords(src, r) {
    const R = { x: Math.max(0, r.x), y: Math.max(0, r.y) }; R.w = Math.min(1, r.x + r.w) - R.x; R.h = Math.min(1, r.y + r.h) - R.y;
    const inR = w => { const cx = w.x + w.w / 2, cy = w.y + w.h / 2; return cx >= R.x && cx <= R.x + R.w && cy >= R.y && cy <= R.y + R.h; };
    if (src.items && src.items.length) return Promise.resolve(src.items.filter(it => it.s && it.s.trim() && inR(it)).map(it => ({ s: it.s.trim(), x: it.x, y: it.y, w: it.w, h: it.h })));
    if (src.words && R.x <= 0.001 && R.w >= 0.998 && R.y <= 0.001 && R.h >= 0.998) return Promise.resolve(src.words);
    return serial(async () => {
      const C = src.canvas, W = C.width, H = C.height, sx = R.x * W, sy = R.y * H, sw = R.w * W, sh = R.h * H;
      if (sw < 8 || sh < 8) return [];
      const k = Math.min(2, 2400 / sw, 3000 / sh), m = 16;
      const c = document.createElement('canvas'); c.width = Math.round(sw * k) + 2 * m; c.height = Math.round(sh * k) + 2 * m;
      const g = c.getContext('2d'); g.fillStyle = '#fff'; g.fillRect(0, 0, c.width, c.height); g.imageSmoothingQuality = 'high'; g.drawImage(C, sx, sy, sw, sh, m, m, c.width - 2 * m, c.height - 2 * m);
      const full = R.x <= 0.001 && R.w >= 0.998 && R.y <= 0.001 && R.h >= 0.998;
      if (window.PPOcr) try { const l = await PPOcr.region(c); if (l.length) { const o = l.flatMap(q => q.words).map(q => ({ s: q.s, x: (sx + (q.x * c.width - m) / k) / W, y: (sy + (q.y * c.height - m) / k) / H, w: q.w * c.width / k / W, h: q.h * c.height / k / H })); if (full) src.words = o; return o; } } catch (e) { console.warn(e); }
      const w = await zoneWorker(); await w.setParameters({ tessedit_pageseg_mode: '11' });
      const { data } = await w.recognize(c, {}, { text: true, blocks: true });
      const out = [];
      (data.blocks || []).forEach(b => (b.paragraphs || []).forEach(p => (p.lines || []).forEach(l => (l.words || []).forEach(o => {
        if (!o.text || !o.text.trim() || !o.bbox) return;
        const X = sx + (o.bbox.x0 - m) / k, Y = sy + (o.bbox.y0 - m) / k;
        out.push({ s: o.text.trim(), x: X / W, y: Y / H, w: (o.bbox.x1 - o.bbox.x0) / k / W, h: (o.bbox.y1 - o.bbox.y0) / k / H });
      }))));
      if (R.x <= 0.001 && R.w >= 0.998 && R.y <= 0.001 && R.h >= 0.998) src.words = out;
      return out;
    });
  }
  const aNorm = s => P.normDigits(String(s).normalize('NFKC')).replace(/[إأآا]/g, 'ا').replace(/ة/g, 'ه').replace(/ى/g, 'ي').replace(/[^\p{L}\p{N}]+/gu, '').toLowerCase();
  const isLabW = w => /\p{L}/u.test(w.s) && !/\d{4,}/.test(P.normDigits(w.s));
  // الكلمات سطرًا سطرًا
  function wLines(ws) {
    const rows = [];
    ws.slice().sort((a, b) => a.y - b.y).forEach(w => { const r = rows.find(q => Math.abs((q.y + q.h / 2) - (w.y + w.h / 2)) < Math.max(q.h, w.h) * 0.6); if (r) r.ws.push(w); else rows.push({ y: w.y, h: w.h, ws: [w] }); });
    return rows.map(r => r.ws.sort((a, b) => b.x - a.x)); // من اليمين لليسار
  }
  const spanBox = g => { const x0 = Math.min(...g.map(w => w.x)), y0 = Math.min(...g.map(w => w.y)); return { t: g.map(w => w.s).join(' '), x: x0, y: y0, w: Math.max(...g.map(w => w.x + w.w)) - x0, h: Math.max(...g.map(w => w.y + w.h)) - y0 }; };
  // عبارات التسميات المتجاورة على السطر (كلمات متتالية فيها حروف)
  function labPhrases(ws) {
    const out = [];
    wLines(ws).forEach(line => { let cur = [];
      const flush = () => { if (cur.length) out.push(spanBox(cur)); cur = []; };
      line.forEach(w => { if (!isLabW(w)) return flush(); const p = cur[cur.length - 1]; if (p && Math.min(Math.abs(p.x - (w.x + w.w)), Math.abs(w.x - (p.x + p.w))) > Math.max(p.h, w.h) * 2.2) flush(); cur.push(w); });
      flush(); });
    return out;
  }
  // يختار النص المرجعي لمستطيل الخانة: أقرب تسمية على نفس السطر، وإلا فوقه. ar = نسبة الطول للعرض للصفحة
  // f = صندوق القيمة نفسها داخل المستطيل (إن عُرف)، لاختيار التسمية الموجودة على سطر القيمة لا على وسط المستطيل
  function pickAnchor(ws, r, ar, f) {
    const v = f || r, cyr = v.y + v.h / 2, inR = p => p.x + p.w / 2 > r.x && p.x + p.w / 2 < r.x + r.w && p.y + p.h / 2 > r.y && p.y + p.h / 2 < r.y + r.h;
    const ps = labPhrases(ws).filter(p => !inR(p) && aNorm(p.t).length >= 2);
    // التسمية العربية تكون يمين القيمة والإنجليزية يسارها: لا نربط بتسمية في الجهة الأخرى (مثل «السجل التجاري» يسار رقم الفاتورة)
    const tol = 0.01, side = p => /[\u0600-\u06FF\uFB50-\uFDFF\uFE70-\uFEFF]/.test(p.t) ? p.x >= v.x + v.w - tol : p.x + p.w <= v.x + tol;
    const same = ps.filter(p => Math.abs(p.y + p.h / 2 - cyr) < Math.max(v.h, p.h) * 0.6 && side(p));
    const above = ps.filter(p => p.y + p.h / 2 < v.y && p.y + p.h / 2 > v.y - Math.max(4 * v.h, 0.06) && p.x < r.x + r.w && p.x + p.w > r.x);
    const d = p => Math.hypot((p.x + p.w / 2 - (v.x + v.w / 2)), (p.y + p.h / 2 - cyr) * ar);
    const a = (same.length ? same : above).sort((p, q) => d(p) - d(q))[0];
    return a ? anchorFrom(a, r, ar) : null;
  }
  // النص المرجعي من تسمية محددة (تلقائيًا أو باختيار المستخدم). b = مكان التسمية للعرض فقط ولا يُحفظ
  function anchorFrom(a, r, ar) {
    if (!a || !(a.h > 0)) return null;
    const u = a.h * ar; // ارتفاع النص المرجعي بوحدة عرض الصفحة
    const n = v => +v.toFixed(3);
    const o = { t: a.t.slice(0, 80), y0: n(a.y), off: { x: n((r.x - a.x) / u), y: n((r.y - a.y) / a.h), w: n(r.w / u), h: n(r.h / a.h) } };
    Object.defineProperty(o, 'b', { value: { x: a.x, y: a.y, w: a.w, h: a.h }, enumerable: false });
    return o;
  }
  function anchorSim(a, b) {
    const toks = s => String(s).split(/\s+/).map(w => aNorm(w).replace(/^ال/, '')).filter(Boolean);
    const chr = (x, y) => { x = aNorm(x); y = aNorm(y); if (!x || !y) return 0; if (x === y) return 1; const m = Array.from({ length: x.length + 1 }, (_, i) => [i]); for (let j = 1; j <= y.length; j++) m[0][j] = j;
      for (let i = 1; i <= x.length; i++) for (let j = 1; j <= y.length; j++) m[i][j] = Math.min(m[i - 1][j] + 1, m[i][j - 1] + 1, m[i - 1][j - 1] + (x[i - 1] === y[j - 1] ? 0 : 1)); return 1 - m[x.length][y.length] / Math.max(x.length, y.length); };
    const ta = toks(a), tb = toks(b), rec = ta.length ? ta.filter(x => tb.some(y => chr(x, y) >= 0.8)).length / ta.length : 0;
    return Math.max(chr(a, b), rec * 0.95);
  }
  // يحدد مكان الخانة في صفحة جديدة بالبحث عن النص المرجعي. يعيد {r, line} أو null
  async function anchorRect(src, z) {
    if (!z || !z.a || !src || !src.canvas) return null;
    const ws = await regionWords(src, { x: 0, y: 0, w: 1, h: 1 }); if (!ws.length) return null;
    const ar = src.canvas.height / src.canvas.width;
    // كل العبارات المتتالية (حتى 7 كلمات) على كل سطر
    const cands = [];
    const L = aNorm(z.a.t).length * 1.4 + 3; // بعض ملفات PDF تكتب كل حرف وحده، فنحدّ العبارة بطول النص لا بعدد الكلمات
    wLines(ws).forEach(line => { for (let i = 0; i < line.length; i++) for (let j = i; j < Math.min(line.length, i + 40); j++) { const g = line.slice(i, j + 1); if (!g.every(isLabW) && j > i) break; if (!isLabW(line[i])) break; const sb = spanBox(g); if (j > i + 6 && aNorm(sb.t).length > L) break; cands.push({ ...sb, line }); } });
    let best = null;
    cands.forEach(c => { const s = anchorSim(z.a.t, c.t); if (s < 0.75) return; const sc = s - Math.abs(c.y - (z.a.y0 ?? c.y)) * 0.3; if (!best || sc > best.sc) best = { ...c, s, sc }; });
    if (!best) return null;
    const u = best.h * ar, o = z.a.off;
    const r = { pg: z.pg, x: best.x + o.x * u, y: best.y + o.y * best.h, w: o.w * u, h: o.h * best.h };
    r.x = Math.max(0, Math.min(0.99, r.x)); r.y = Math.max(0, Math.min(0.99, r.y)); r.w = Math.min(1 - r.x, r.w); r.h = Math.min(1 - r.y, r.h);
    return { r, line: best.line, anchor: best };
  }
  // إن قطع المستطيل قيمة في ملف PDF (حروف وأرقام متفرقة)، نوسّعه على نفس السطر ليشمل بقية القيمة الملاصقة
  function growLine(src, r) {
    if (!src.items || !src.items.length) return r;
    r = { ...r };
    for (let n = 0; n < 40; n++) {
      const cy = r.y + r.h / 2, it = src.items.find(i => i.s && i.s.trim() && Math.abs(i.y + i.h / 2 - cy) < Math.max(i.h, r.h) * 0.5 && i.x < r.x + r.w + i.h * 0.6 && i.x + i.w > r.x - i.h * 0.6 && (i.x < r.x - 1e-4 || i.x + i.w > r.x + r.w + 1e-4) && i.x + i.w / 2 > r.x - i.h && i.x + i.w / 2 < r.x + r.w + i.h);
      if (!it || isLabW({ s: it.s }) && /\p{L}{2,}/u.test(it.s)) break;
      const x0 = Math.min(r.x, it.x), x1 = Math.max(r.x + r.w, it.x + it.w); r.x = x0; r.w = x1 - x0;
    }
    return r;
  }
  // قراءة خانة بالقالب: بالنص المرجعي أولًا، ثم القيمة على نفس السطر، ثم المكان الثابت
  async function readZone(src, k, z) {
    try {
      const A = await anchorRect(src, z);
      if (A) {
        if (k !== 'vendor_name') A.r = growLine(src, A.r);
        let v = extract(k, await readRegion(src, A.r));
        if (!blank(v) && !(k === 'vendor_tax_number' && P.blockedVat(v))) return { v, r: A.r, how: 'anchor' };
        const cx = A.r.x + A.r.w / 2, near = A.line.filter(w => !A.anchor.t.includes(w.s)).sort((p, q) => Math.abs(p.x + p.w / 2 - cx) - Math.abs(q.x + q.w / 2 - cx));
        for (const w of near) { v = extract(k, w.s); if (!blank(v) && !(k === 'vendor_tax_number' && P.blockedVat(v))) return { v, r: { pg: z.pg, x: w.x, y: w.y, w: w.w, h: w.h }, how: 'line' }; }
      }
    } catch (e) { console.warn(e); }
    return { v: extract(k, await readRegion(src, z)), r: { ...z }, how: 'fixed' };
  }
  // تطبيق القالب على فاتورة مقروءة. يعيد عدد الخانات التي أُخذت من القالب.
  const MIS_K = ['invoice_number', 'invoice_date', 'total', 'tax_amount'];
  const misSame = (k, a, b) => { if (k === 'total' || k === 'tax_amount') { const p = n2(a), q = n2(b); return typeof p === 'number' && typeof q === 'number' && Math.abs(p - q) < 0.011; }
    const f = v => P.normDigits(String(v ?? '')).toUpperCase().replace(/[^\p{L}\p{N}]+/gu, ''); return f(a) === f(b); };
  async function applyZones(x, src, plines, onlyBlank) {
    const key = zoneFor(x); if (!key || !src || !src.length) return 0;
    // كلمات الصفحة المقروءة مسبقًا (حتى لا نعيد قراءة الصورة كاملة للبحث عن النص المرجعي)
    if (plines) src.forEach((s, i) => { if (!s.words && !(s.items && s.items.length) && plines[i] && plines[i][0]) s.words = plines[i][0].flat(); });
    let n = 0;
    for (const [k, r] of Object.entries(zones[key].fields || {})) {
      if (x.edited && x.edited[k]) continue;
      // القراءة المزدوجة (قرار المستخدم 9 ديسمبر): بعد القراءة السحابية يُقرأ مكان الخانة في القالب أيضًا؛ إن اختلفت القيمتان تُستعمل قيمة القالب وتظهر الخانة بالأحمر حتى تختار
      const cmp = onlyBlank && !blank(x[k]) && MIS_K.includes(k) && !(x.qr_raw && k !== 'invoice_number');
      if (onlyBlank && !blank(x[k]) && !cmp) continue;
      const i = pgIndex(r.pg, src.length); if (i < 0) continue;
      const o = await readZone(src[i], k, r), v = o.v;
      if (cmp) { if (!blank(v) && !misSame(k, v, x[k])) { (x.mis = x.mis || {})[k] = { ai: x[k], tpl: v }; x[k] = v; n++; (x.zsrc = x.zsrc || {})[k] = 'tpl'; (x.zrect = x.zrect || {})[k] = { pg: r.pg, x: o.r.x, y: o.r.y, w: o.r.w, h: o.r.h }; } continue; }
      // قالب قديم بلا نص مرجعي: نضيفه تلقائيًا من هذه الفاتورة متى قُرئت القيمة من مكانها
      if (!r.a && !r.fx && o.how === 'fixed' && !blank(v) && src[i].canvas) try {
        const up = Math.max(4 * r.h, 0.06), a = pickAnchor(await regionWords(src[i], { x: 0, y: r.y - up, w: 1, h: r.h + up + r.h * 0.5 }), r, src[i].canvas.height / src[i].canvas.width);
        if (a) { r.a = a; saveZones(); zMark(key); }
      } catch (e) { console.warn(e); }
      if (!blank(v) && !(k === 'vendor_tax_number' && P.blockedVat(v))) { if (x[k] !== v) n++; x[k] = v; (x.zsrc = x.zsrc || {})[k] = 'tpl'; (x.zrect = x.zrect || {})[k] = { pg: r.pg, x: o.r.x, y: o.r.y, w: o.r.w, h: o.r.h }; }
    }
    return n;
  }
  function drawZones() {
    const keys = Object.keys(zones).filter(k => Object.keys(zones[k].fields || {}).length);
    $('zSec').hidden = false; $('zCount').textContent = keys.length ? `(${keys.length})` : ''; drawSync();
    const how = '<p class="zhow">➕ <b>لإنشاء قالب لمورد:</b> افتح أي فاتورة له في «📋 مراجعة»، ثم اضغط «⋯ المزيد» بجانب رقم الفاتورة (ليس «المزيد» في الشريط العلوي) ← «📐 إنشاء قالب لهذا المورد». وفي الفاتورة التي بلا رمز QR يظهر الزر أيضًا فوق بياناتها مباشرة.</p>';
    const lk = tplOpen() ? `<p class="zlock">🔓 هذا التبويب مفتوح بالرمز على هذا الجهاز <button type="button" id="tlkLock">🔒 قفل الآن</button></p>` : '';
    if (!keys.length) { $('zList').innerHTML = how + lk + '<p class="note">لا توجد قوالب بعد.</p>'; return; }
    $('zList').innerHTML = how + lk + keys.map(k => { const t = zones[k];
      return `<div class="zc"><b>${esc(t.name || (t.vat ? 'مورد بالرقم الضريبي' : 'مورد'))}</b><small>${t.vat ? 'الرقم الضريبي ' + esc(t.vat) : 'بدون رقم ضريبي، يُعرف بالاسم'}</small>
        <div>${Object.entries(t.fields).map(([f, r]) => { const a = accOf(k, f), p = a ? Math.round(100 * a[0] / a[1]) : null; return `<span class="zchip${p != null && p < 90 ? ' weak' : ''}">${esc(label(f))} · ${pgName(r.pg)}${r.a ? ' · بجوار العنوان' : ''}${a ? ` · <b>${a[0]}/${a[1]}</b>` : ''}</span>`; }).join('')}</div>
        ${t.meta && (t.meta.fp || t.meta.fx) ? `<small class="zmeta">${t.meta.fp ? `🔎 البصمة: «${esc(t.meta.fp)}»` : ''}${t.meta.fx ? ` · ثابت: ${[t.meta.fx.name !== false ? 'الاسم' : '', t.meta.fx.vat !== false ? 'الرقم الضريبي' : '', t.meta.fx.pay || '', t.meta.fx.tax15 ? 'الضريبة 15%' : ''].filter(Boolean).join('، ')}` : ''}</small>` : ''}
        ${accPct(k) != null ? `<small class="zacc${accPct(k) < 90 ? ' weak' : ''}">دقة القالب في آخر الاعتمادات: <b>${accPct(k)}%</b>${accPct(k) < 90 ? ' · الخانة الضعيفة: افتح فاتورة لهذا المورد في صفحة المراجعة ← «⋯ المزيد» ← «📐 تعديل قالب هذا المورد» ← «⌖ عدّل»' : ''}</small>` : ''}
        ${zConfirm === k ? `<div class="zask" role="alert"><b>حذف قالب هذا المورد؟</b>ستعود فواتيره الجديدة للقراءة العادية، وتحتاج لتحديد الخانات من جديد.<div class="zbtns"><button class="del" data-zok="${esc(k)}">نعم، احذف</button><button data-zno="">تراجع</button></div></div>`
          : `<div class="zbtns"><button class="del" data-zdel="${esc(k)}">حذف القالب</button></div>`}</div>`; }).join('');
  }

  // ---------- نافذة تحديد مكان الخانة ----------
  const pk = { x: null, k: null, pages: [], src: [], rec: null, pdf: null, pg: 0, rect: null, zoom: 1, mode: 'draw', tok: 0 };
  const pkVp = $('pkVp'), pkPaper = $('pkPaper'), pkImg = $('pkImg'), pkSel = $('pkSel'), pkPad = $('pkPad');
  async function getRec(id, x) {
    let rec = await IMG.get(id);
    if (!rec && x.old) { const u = await OLD.get(id); if (u && u.length) rec = { pages: u.map(v => typeof v === 'string' ? v : URL.createObjectURL(v)) }; }
    return rec;
  }
  const pageSrc = i => loadSrc(pk, i);
  async function loadSrc(c, i) { // نسخة عالية الدقة من الصفحة للقراءة (تُحمّل عند الحاجة فقط). c = {rec, pages, src, pdf}
    if (c.src[i]) return c.src[i]; await libs();
    const b = c.rec && c.rec.blob;
    let s = null;
    try {
      if (b && (b.type === 'application/pdf' || /\.pdf$/i.test(b.name || '')) && window.pdfjsLib) {
        c.pdf = c.pdf || await pdfjsLib.getDocument({ data: await b.arrayBuffer() }).promise;
        s = await renderPdfPage(c.pdf, c.pdf.numPages > 6 && i === 5 && c.pages.length === 6 ? c.pdf.numPages : i + 1); // الصورة السادسة = الصفحة الأخيرة
      } else if (b && i === 0 && /^image\//.test(b.type || 'image/')) {
        const u = URL.createObjectURL(b); try { s = { canvas: toCanvas(await loadImg(u), 2400) }; } finally { URL.revokeObjectURL(u); }
      }
    } catch (e) { console.warn(e); }
    if (!s) s = { canvas: toCanvas(await loadImg(c.pages[i]), 2400) };
    return (c.src[i] = s);
  }
  async function openPick(id, k) {
    const x = list.find(y => y.id === id); if (!x) return;
    const rec = await getRec(id, x);
    if (!rec || !rec.pages || !rec.pages.length) { // نفتح «مراجعة الفاتورة» وفيها زر لإرفاق الملف
      toast('لا توجد صورة محفوظة لهذه الفاتورة على هذا الجهاز. أرفق ملفها من «مراجعة الفاتورة»');
      rv.open[id] = true; draw(); const h = $('rvh-' + id); if (h) h.scrollIntoView({ block: 'center', behavior: RM ? 'auto' : 'smooth' }); return; }
    Object.assign(pk, { x, k, rec, pages: rec.pages, src: [], pdf: null, rect: null, mode: 'move', last: document.activeElement, multi: '', link: '', cands: null });
    const key = zoneFor(x), z = key && zones[key].fields[k];
    $('pkT').textContent = 'حدد مكان: ' + label(k);
    $('pkP').textContent = 'كبّر الصفحة وحرّكها حتى ترى ' + label(k) + ' بوضوح، ثم اسحب مستطيلًا حول القيمة. لا يضر أن يدخل معها اسم الخانة.';
    $('pkRo').hidden = true; $('pkOk').disabled = true; $('pkVal').value = '';
    const canSave = !!(vendorKey(x) || key);
    $('pkSaveL').hidden = !canSave; $('pkSave').checked = true;
    $('pkSaveT').textContent = 'احفظ هذا المكان لكل فواتير «' + (x.vendor_name || 'هذا المورد') + '»';
    $('pkNo').textContent = canSave ? '' : 'لن يُحفظ المكان قالبًا لأن اسم المورد ورقمه الضريبي غير معروفين. أكملهما أولًا ليُحفظ.';
    $('pk').hidden = false; document.body.style.overflow = 'hidden';
    setMode('move');
    await showPg(z ? Math.max(0, pgIndex(z.pg, pk.pages.length)) : 0);
    pkVp.focus({ preventScroll: true });
  }
  function closePick() { $('pk').hidden = true; document.body.style.overflow = ''; pk.tok++; pk.src = []; pk.pdf = null; $('pk').classList.remove('multi'); $('pkTile').hidden = true; $('mrHint').hidden = true; $('pkMk').innerHTML = ''; pk.link = ''; pk.cands = null; pk.multi = ''; }
  function showPg(i) {
    const n = pk.pages.length; pk.pg = Math.max(0, Math.min(n - 1, i));
    pk.rect = null; pkSel.hidden = true; $('pkRo').hidden = true; $('pkOk').disabled = true;
    $('pkPg').textContent = `صفحة ${pk.pg + 1} من ${n}`; $('pkPrev').hidden = $('pkNext').hidden = false;
    $('pkPrev').disabled = pk.pg === 0; $('pkNext').disabled = pk.pg === n - 1;
    const key = zoneFor(pk.x), z = key && zones[key].fields[pk.k], old = $('pkOld');
    old.hidden = !!pk.multi || !(z && pgIndex(z.pg, n) === pk.pg);
    if (pk.multi) { pk.link = pk.link && pk.d[pk.link].pi === pk.pg ? pk.link : ''; mrMarks(); }
    if (!old.hidden) Object.assign(old.style, { left: z.x * 100 + '%', top: z.y * 100 + '%', width: z.w * 100 + '%', height: z.h * 100 + '%' });
    return new Promise(ok => { pkImg.onload = () => { setZoom(1); pkVp.scrollTop = 0; ok(); }; pkImg.onerror = ok; pkImg.src = pk.pages[pk.pg]; });
  }
  // التكبير والتحريك
  const ZMIN = 1, ZMAX = 6, RM = matchMedia('(prefers-reduced-motion: reduce)').matches;
  const fitW = () => { const a = (pkImg.naturalWidth || 1) / (pkImg.naturalHeight || 1); return Math.max(160, Math.min(pkVp.clientWidth - 24, (pkVp.clientHeight - 24) * a)); };
  function setZoom(z, cx, cy) {
    z = Math.max(ZMIN, Math.min(ZMAX, z));
    const a = pkPaper.getBoundingClientRect();
    if (cx == null) { const v = pkVp.getBoundingClientRect(); cx = v.left + v.width / 2; cy = v.top + v.height / 2; }
    const fx = a.width ? (cx - a.left) / a.width : .5, fy = a.height ? (cy - a.top) / a.height : .5;
    pk.zoom = z; pkPaper.style.width = fitW() * z + 'px';
    const b = pkPaper.getBoundingClientRect();
    pkVp.scrollLeft += b.left + fx * b.width - cx; pkVp.scrollTop += b.top + fy * b.height - cy;
    $('pkZ').textContent = Math.round(z * 100) + '%'; $('pkOut').disabled = z <= ZMIN; $('pkIn').disabled = z >= ZMAX;
  }
  let zAnim = 0, glide = 0, rafId = 0, job = null, spaceHeld = false;
  const frame = fn => { job = fn; if (!rafId) rafId = requestAnimationFrame(() => { rafId = 0; const f = job; job = null; if (f) f(); }); };
  function animZoom(to, cx, cy) {
    to = Math.max(ZMIN, Math.min(ZMAX, to)); cancelAnimationFrame(zAnim);
    if (RM) { setZoom(to, cx, cy); return; }
    const from = pk.zoom, t0 = performance.now();
    const step = t => { const q = Math.min(1, (t - t0) / 170), e = 1 - (1 - q) ** 3; setZoom(from + (to - from) * e, cx, cy); if (q < 1) zAnim = requestAnimationFrame(step); };
    zAnim = requestAnimationFrame(step);
  }
  function startGlide(vx, vy) {
    cancelAnimationFrame(glide); if (RM) return; let last = performance.now();
    const step = t => { const dt = Math.min(32, t - last); last = t; pkVp.scrollLeft -= vx * dt; pkVp.scrollTop -= vy * dt; const f = Math.pow(.94, dt / 16); vx *= f; vy *= f; if (Math.hypot(vx, vy) > .02) glide = requestAnimationFrame(step); };
    glide = requestAnimationFrame(step);
  }
  const effMode = () => spaceHeld ? 'move' : pk.mode;
  function setMode(m) { pk.mode = m; $('pkDraw').setAttribute('aria-pressed', m === 'draw'); $('pkMove').setAttribute('aria-pressed', m === 'move'); pkPad.classList.toggle('move', effMode() === 'move'); if (pk.multi) drawTile(); }
  {
    const pts = new Map(); let st = null, pan = null, pinch = null, hold = false, tmp = null, lastPt = null, edge = 0;
    const pt = c => { const b = pkPad.getBoundingClientRect(); return { x: Math.max(0, Math.min(1, (c.x - b.left) / b.width)), y: Math.max(0, Math.min(1, (c.y - b.top) / b.height)) }; };
    const two = () => { const [a, b] = [...pts.values()]; return { d: Math.hypot(a.x - b.x, a.y - b.y), x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }; };
    const showSel = r => { pkSel.hidden = false; Object.assign(pkSel.style, { left: r.x * 100 + '%', top: r.y * 100 + '%', width: r.w * 100 + '%', height: r.h * 100 + '%' }); };
    const upd = p => { tmp = { x: Math.min(st.x, p.x), y: Math.min(st.y, p.y), w: Math.abs(p.x - st.x), h: Math.abs(p.y - st.y) }; showSel(tmp); };
    function edgeLoop() { // عند الاقتراب من حافة العارض أثناء الرسم تتحرك الصفحة تلقائيًا
      if (!st || !lastPt) { edge = 0; return; }
      const v = pkVp.getBoundingClientRect(), M = 36, sp = d => d < M ? (M - d) / M * 14 : 0;
      const dx = sp(lastPt.x - v.left) - sp(v.right - lastPt.x), dy = sp(lastPt.y - v.top) - sp(v.bottom - lastPt.y);
      if (dx || dy) { pkVp.scrollLeft -= dx; pkVp.scrollTop -= dy; upd(pt(lastPt)); }
      edge = requestAnimationFrame(edgeLoop);
    }
    pkPad.addEventListener('pointerdown', e => {
      cancelAnimationFrame(glide); cancelAnimationFrame(zAnim);
      pkPad.setPointerCapture(e.pointerId); pts.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (pts.size === 2) { if (st) { st = null; cancelAnimationFrame(edge); if (pk.rect) showSel(pk.rect); else pkSel.hidden = true; } pan = null; const t = two(); pinch = { d: t.d, z: pk.zoom, x: t.x, y: t.y }; hold = true; return; }
      if (pts.size > 2 || hold) return;
      e.preventDefault();
      if (effMode() === 'draw' && e.button === 0) { st = pt({ x: e.clientX, y: e.clientY }); lastPt = { x: e.clientX, y: e.clientY }; upd(st); edge = requestAnimationFrame(edgeLoop); }
      else pan = { x: e.clientX, y: e.clientY, l: pkVp.scrollLeft, t: pkVp.scrollTop, h: [{ x: e.clientX, y: e.clientY, t: e.timeStamp }] };
    });
    pkPad.addEventListener('pointermove', e => {
      if (!pts.has(e.pointerId)) return; pts.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (pinch && pts.size === 2) { frame(() => { if (!pinch || pts.size < 2) return; const t = two(); setZoom(pinch.z * t.d / pinch.d, t.x, t.y); pkVp.scrollLeft -= t.x - pinch.x; pkVp.scrollTop -= t.y - pinch.y; pinch.x = t.x; pinch.y = t.y; }); return; }
      if (st) { lastPt = { x: e.clientX, y: e.clientY }; frame(() => { if (st) upd(pt(lastPt)); }); }
      else if (pan) { const c = { x: e.clientX, y: e.clientY }; pan.h.push({ ...c, t: e.timeStamp }); if (pan.h.length > 6) pan.h.shift(); frame(() => { if (!pan) return; pkVp.scrollLeft = pan.l - (c.x - pan.x); pkVp.scrollTop = pan.t - (c.y - pan.y); }); }
    });
    const end = e => {
      pts.delete(e.pointerId);
      if (pinch) { if (pts.size < 2) pinch = null; if (!pts.size) hold = false; return; }
      if (!pts.size) hold = false;
      if (pan) { const h = pan.h, a = h[0], b = h[h.length - 1], dt = b.t - a.t; pan = null; if (e.type === 'pointerup' && dt > 0 && e.timeStamp - b.t < 80) startGlide((b.x - a.x) / dt, (b.y - a.y) / dt); return; }
      if (!st) return;
      cancelAnimationFrame(edge); upd(pt({ x: e.clientX, y: e.clientY })); const r = tmp; st = null; lastPt = null;
      if (r.w < 0.012 || r.h < 0.006) { if (pk.multi) { pkSel.hidden = true; mrTap(r); return; } if (pk.rect) showSel(pk.rect); else pkSel.hidden = true; return; }
      if (pk.multi) { pkSel.hidden = true; mrPicked(r); return; }
      pk.rect = { ...r, pg: pgFor(pk.k, pk.pg, pk.pages.length) };
      readPicked();
    };
    pkPad.addEventListener('pointerup', end); pkPad.addEventListener('pointercancel', end);
    pkPad.addEventListener('contextmenu', e => e.preventDefault());
  }
  async function readPicked() {
    const tok = ++pk.tok, r = pk.rect, k = pk.k;
    $('pkRo').hidden = false; $('pkRoS').textContent = 'جارٍ قراءة المنطقة…'; $('pkVal').value = ''; $('pkOk').disabled = true; $('pkRaw').textContent = ''; $('pkAnc').textContent = '';
    // النص المجاور للخانة: يُحفظ مع القالب ليجد البرنامج الخانة نسبةً له في الفواتير القادمة
    pk.anchor = { rect: r, a: null };
    pk.anchorP = (async () => { try {
      const src = await pageSrc(pk.pg), ar = src.canvas.height / src.canvas.width, up = Math.max(4 * r.h, 0.06);
      const ws = await regionWords(src, { x: 0, y: r.y - up, w: 1, h: r.h + up + r.h * 0.5 });
      const a = pickAnchor(ws, r, ar); if (pk.anchor && pk.anchor.rect === r) pk.anchor.a = a;
      if (tok === pk.tok) $('pkAnc').textContent = a ? `النص المجاور الذي سيُبحث عنه في الفواتير القادمة: «${a.t}»` : 'لم يُوجد نص مجاور، فسيُستخدم المكان كما هو.';
    } catch (e) { console.warn(e); } })();
    try {
      const raw = await readRegion(await pageSrc(pk.pg), r); if (tok !== pk.tok) return;
      const v = extract(k, raw);
      $('pkVal').value = blank(v) ? '' : (typeof v === 'number' ? money(v) : v);
      $('pkRoS').textContent = blank(v) ? 'لم أجد قيمة واضحة داخل المستطيل. ارسمه مرة أخرى، أو اكتب القيمة هنا:' : 'القيمة المقروءة (يمكنك تصحيحها):';
      $('pkRaw').textContent = raw.trim() ? 'النص في المنطقة: ' + raw.replace(/\s+/g, ' ').trim().slice(0, 140) : '';
    } catch (e) { console.error(e); if (tok !== pk.tok) return; $('pkRoS').textContent = 'تعذّرت قراءة المنطقة. اكتب القيمة هنا:'; }
    $('pkOk').disabled = !$('pkVal').value.trim();
    if (tok === pk.tok) $('pkOk').scrollIntoView({ block: 'nearest' });
  }
  $('pkVal').addEventListener('input', () => { $('pkOk').disabled = !$('pkVal').value.trim() || !pk.rect; });
  $('pkOk').onclick = async () => {
    const x = pk.x, k = pk.k, r = pk.rect; if (!x || !r) return;
    if (pk.anchorP && !(pk.anchor && pk.anchor.a)) { $('pkOk').disabled = true; await Promise.race([pk.anchorP, new Promise(res => setTimeout(res, 8000))]); $('pkOk').disabled = false; if (pk.x !== x || pk.rect !== r) return; }
    let v = $('pkVal').value.trim();
    if (k === 'total' || k === 'tax_amount') v = n2(v);
    if (k === 'vendor_tax_number') v = P.normDigits(v).replace(/\D/g, '');
    if (k === 'vendor_tax_number' && P.blockedVat(v)) { toast('هذا الرقم الضريبي لا يُقبل كرقم للمورد (رقمنا كمشترٍ). حدّد رقم المورد.'); $('pkVal').focus(); return; }
    if (k === 'invoice_date') v = P.findDate(v) || v;
    if (k === 'payment_method') v = payNorm(v);
    const oldKey = zoneFor(x);
    if (String(x[k] ?? '') !== String(v ?? '')) { const old = x[k], oe = !!(x.edited && x.edited[k]); unverify(x, () => { x[k] = old; if (!oe && x.edited) delete x.edited[k]; }); }
    x[k] = v; (x.edited = x.edited || {})[k] = 1;
    let saved = false;
    if (!$('pkSaveL').hidden && $('pkSave').checked) {
      const key = vendorKey(x) || oldKey;
      if (key) {
        if (oldKey && oldKey !== key && zones[oldKey]) { zones[key] = { ...zones[oldKey], fields: { ...zones[oldKey].fields, ...((zones[key] || {}).fields || {}) } }; delete zones[oldKey]; zMark(oldKey); }
        const t = zones[key] = zones[key] || { fields: {} };
        Object.assign(t, { name: x.vendor_name || t.name || '', vat: vatOf(x) || t.vat || '', nameKey: nameKey(x.vendor_name) || t.nameKey || '', at: new Date().toISOString() });
        const fld = t.fields[k] = { pg: r.pg, x: +r.x.toFixed(4), y: +r.y.toFixed(4), w: +r.w.toFixed(4), h: +r.h.toFixed(4) }; if (t.meta && t.meta.acc && t.meta.acc[k]) delete t.meta.acc[k]; // مكان جديد: تبدأ دقة الخانة من الصفر
        if (pk.anchor && pk.anchor.rect === r && pk.anchor.a) fld.a = pk.anchor.a;
        saveZones(); zMark(key); saved = true;
        const n = list.filter(y => y !== x && zoneFor(y) === key).length;
        if (n && !(rrS[x.id] && (rrS[x.id].state === 'run' || rrS[x.id].state === 'pick'))) rrS[x.id] = { state: 'offer', key, ks: [...new Set([...((rrS[x.id] && rrS[x.id].state === 'offer' && rrS[x.id].ks) || []), k])] };
      }
    }
    (x.zsrc = x.zsrc || {})[k] = saved ? 'tpl' : 'pick';
    (x.zrect = x.zrect || {})[k] = { pg: r.pg, x: r.x, y: r.y, w: r.w, h: r.h }; rv.cur[x.id] = k;
    save(); closePick(); draw(); backTo(x.id, k);
    toast(saved ? `حُفظ مكان «${label(k)}» لفواتير ${x.vendor_name || 'المورد'} القادمة` : `تم تحديث «${label(k)}»`);
  };
  $('pkCancel').onclick = $('pkX').onclick = () => { const x = pk.x, k = pk.k; closePick(); if (x) backTo(x.id, k); };
  function backTo(id, k) { // العودة للخانة نفسها في بطاقة الفاتورة
    const el = $(`f-${id}-${k}`); if (!el) return;
    const f = el.closest('.f'); f.classList.remove('flash'); void f.offsetWidth; f.classList.add('flash');
    el.scrollIntoView({ block: 'center', behavior: RM ? 'auto' : 'smooth' });
    setTimeout(() => el.focus({ preventScroll: true }), RM ? 0 : 350);
  }
  $('pkDraw').onclick = () => setMode('draw'); $('pkMove').onclick = () => setMode('move');
  $('pkIn').onclick = () => animZoom(pk.zoom * 1.4); $('pkOut').onclick = () => animZoom(pk.zoom / 1.4); $('pkFit').onclick = () => animZoom(1);
  $('pkPrev').onclick = () => showPg(pk.pg - 1); $('pkNext').onclick = () => showPg(pk.pg + 1);
  pkVp.addEventListener('wheel', e => { if (!e.ctrlKey && !e.metaKey) return; e.preventDefault(); cancelAnimationFrame(zAnim); const z = pk.zoom * Math.exp(-e.deltaY * .0025), x = e.clientX, y = e.clientY; frame(() => setZoom(z, x, y)); }, { passive: false });
  new ResizeObserver(() => { if (!$('pk').hidden) pkPaper.style.width = fitW() * pk.zoom + 'px'; }).observe(pkVp);
  document.addEventListener('keydown', e => {
    if ($('pk').hidden) return;
    if (e.key === 'Escape') { closePick(); return; }
    if (e.target.closest('input')) return;
    if (e.code === 'Space' && !e.target.closest('button')) { e.preventDefault(); if (!spaceHeld) { spaceHeld = true; setMode(pk.mode); } return; }
    if (e.key === 'PageDown') { e.preventDefault(); showPg(pk.pg + 1); }
    else if (e.key === 'PageUp') { e.preventDefault(); showPg(pk.pg - 1); }
    else if (e.target === pkVp) {
      const m = { ArrowLeft: [-60, 0], ArrowRight: [60, 0], ArrowUp: [0, -60], ArrowDown: [0, 60] }[e.key];
      if (m) { e.preventDefault(); pkVp.scrollBy({ left: m[0], top: m[1], behavior: RM ? 'auto' : 'smooth' }); }
      else if (e.key === '+' || e.key === '=') { e.preventDefault(); animZoom(pk.zoom * 1.25); }
      else if (e.key === '-') { e.preventDefault(); animZoom(pk.zoom / 1.25); }
      else if (e.key === '0') animZoom(1);
    }
  });

  // ---------- مراجعة بيانات الفاتورة / المورد: الملف كاملًا مع بلاطة عائمة تُسحب بحرية ----------
  const MR = {
    inv: { t: 'مراجعة بيانات الفاتورة', h: 'بيانات الفاتورة', ks: ['invoice_number', 'invoice_date', 'total', 'tax_amount'] },
    ven: { t: 'مراجعة بيانات المورد', h: 'بيانات المورد', ks: ['vendor_name', 'vendor_tax_number'] },
  };
  const MRC = { invoice_number: '#1838b8', invoice_date: '#7a2fb8', total: '#0b6a35', tax_amount: '#b35a00', vendor_name: '#1838b8', vendor_tax_number: '#b3121f' };
  const MRL = { invoice_number: 'رقم الفاتورة', invoice_date: 'تاريخ الفاتورة', total: 'الإجمالي', tax_amount: 'الضريبة', vendor_name: 'اسم المورد', vendor_tax_number: 'الرقم الضريبي' };
  const MRN = { invoice_number: 'رقم فاتورة', invoice_date: 'تاريخًا', total: 'مبلغًا', tax_amount: 'مبلغًا', vendor_name: 'نصًا', vendor_tax_number: 'رقمًا ضريبيًا من 15 رقمًا' };
  const nice = s => unspace(String(s).normalize('NFKC').replace(/\s+/g, ' ').trim());
  const isAr = s => /[\u0600-\u06FF\uFB50-\uFDFF\uFE70-\uFEFF]/.test(s);
  const fmtV = (k, v) => blank(v) ? '' : (k === 'total' || k === 'tax_amount') && typeof n2(v) === 'number' ? money(n2(v)) : k === 'invoice_date' ? (P.findDate(String(v)) || String(v)) : String(v);
  const pkTile = $('pkTile'), pkMk = $('pkMk');
  function mrFind(id) { return list.find(y => y.id === id); }
  async function openReview(id, m, k0) {
    const x = mrFind(id); if (!x) return;
    const rec = await getRec(id, x);
    if (!rec || !rec.pages || !rec.pages.length) {
      toast('لا توجد صورة محفوظة لهذه الفاتورة على هذا الجهاز. أرفق ملفها من «مراجعة الفاتورة»');
      rv.open[id] = true; draw(); const h = $('rvh-' + id); if (h) h.scrollIntoView({ block: 'center', behavior: RM ? 'auto' : 'smooth' }); return; }
    const n = rec.pages.length;
    Object.assign(pk, { x, k: '', rec, pages: rec.pages, src: [], pdf: null, rect: null, mode: 'move', last: document.activeElement, multi: m, link: '', cands: null, d: {} });
    MR[m].ks.forEach(k => { const zr = x.zrect && x.zrect[k], bx = zr ? null : boxFor(x, k, n); // بدون مكان محدد: مكانها من القالب أو حيث قرأها التطبيق
      pk.d[k] = { v: fmtV(k, x[k]), src: '', r: zr ? { ...zr } : bx ? { x: bx.x, y: bx.y, w: bx.w, h: bx.h, pg: bx.pg } : null, pi: zr ? pgIndex(zr.pg, n) : bx ? bx.pg : -1 }; });
    pk.k = MR[m].ks.includes(k0) ? k0 : MR[m].ks.find(k => mrStat(k)[0] === 'bad') || '';
    $('pkT').textContent = MR[m].t;
    $('pk').classList.add('multi'); pkTile.hidden = false; pkTile.classList.remove('min');
    $('pk').hidden = false; document.body.style.overflow = 'hidden';
    setMode(pk.k && pk.k === k0 ? 'draw' : 'move'); drawTile(); tilePlace(); // من «⌖ حدّد على الصورة»: الرسم جاهز مباشرة
    const d = pk.k && pk.d[pk.k], first = MR[m].ks.map(k => pk.d[k].pi).find(i => i >= 0);
    await showPg(d && d.pi >= 0 ? d.pi : first >= 0 ? first : 0);
    if (d && d.r) mrShow(pk.k);
    pkVp.focus({ preventScroll: true });
  }
  function mrStat(k) {
    const d = pk.d[k], v = String(d.v ?? '').trim(), x = pk.x;
    if (d.busy) return ['', d.busy];
    if (k === 'vendor_tax_number' && v) { const s = P.normDigits(v).replace(/\D/g, ''); if (P.blockedVat(s)) return ['bad', '⚠ هذا رقمنا كمشترٍ، لا يُقبل']; if (!/^3\d{13}3$/.test(s)) return ['bad', '⚠ يجب أن يكون 15 رقمًا يبدأ وينتهي بـ 3']; }
    if (k === 'invoice_date' && v && !P.findDate(v)) return ['bad', '⚠ التاريخ غير واضح'];
    if ((k === 'total' || k === 'tax_amount') && v && typeof n2(v) !== 'number') return ['bad', '⚠ ليس رقمًا'];
    if (!v) return ['bad', 'فارغة، حدّد مكانها'];
    if (d.src === 'pick') return ['ok', '✓ قُرئت من المكان المحدد'];
    if (d.src === 'hand') return ['ok', '✎ كتابة يدوية'];
    if (x.zsrc && x.zsrc[k] === 'tpl') return ['', 'من قالب المورد'];
    if (x.edited && x.edited[k]) return ['', 'معدّلة سابقًا'];
    return ['', 'كما قرأها التطبيق'];
  }
  function mrLinkTxt(k) {
    const d = pk.d[k];
    if (pk.link === k) return pk.cands ? '👆 المس العنوان الصحيح على الفاتورة (المحاط بإطار رمادي)' : 'جارٍ قراءة نصوص الصفحة…';
    if (!d.picked) return '';
    if (d.aBusy) return 'جارٍ البحث عن العنوان المجاور…';
    return d.a ? `🔗 مرتبط بالعنوان «${nice(d.a.t)}»` : '📍 بلا عنوان، يُحفظ بمكانه في الصفحة';
  }
  function drawTile() {
    const m = pk.multi; if (!m) return;
    const ks = MR[m].ks, cur = pk.k, focus = !!cur && (pk.mode === 'draw' || pk.link === cur);
    pkTile.classList.toggle('focus', focus);
    const rows = ks.map(k => { const d = pk.d[k], [c, t] = mrStat(k), lk = mrLinkTxt(k);
      const lb = !d.picked || d.aBusy ? '' : pk.link === k ? `<button type="button" class="lkb" data-mnolink="${k}">بلا عنوان</button><button type="button" class="lkb" data-mlinkx="1">إلغاء</button>` : `<button type="button" class="lkb" data-mlink="${k}">✎ ${d.a ? 'غيّر العنوان' : 'اربط بعنوان'}</button>`;
      return `<div class="mr-r${cur === k ? ' on' : ''}" data-mk="${k}" style="--c:${MRC[k]}"><span class="sw"></span>
        <span class="mrlb"><label for="mr-${k}">${MRL[k]}</label> <span class="st ${c}">${esc(t)}</span></span>
        <button type="button" class="pick" data-mpick="${k}" aria-pressed="${cur === k}">${cur === k ? (pk.mode === 'draw' ? '✕ إيقاف' : '▭ ارسم') : d.r && d.pi >= 0 ? '↻ أعد التحديد' : '▭ حدّد'}</button>
        <input id="mr-${k}" data-min="${k}" value="${esc(d.v)}" dir="${k === 'vendor_name' ? 'rtl' : 'ltr'}" inputmode="${k === 'total' || k === 'tax_amount' ? 'decimal' : k === 'vendor_tax_number' ? 'numeric' : 'text'}" autocomplete="off">
        ${lk ? `<span class="lk">${esc(lk)} ${lb}</span>` : ''}</div>`; }).join('');
    const chips = `<div class="mr-ch">خانة أخرى: ${ks.filter(k => k !== cur).map(k => `<button type="button" data-mpick="${k}" style="--c:${MRC[k]}">${MRL[k]}${mrStat(k)[0] === 'bad' ? ' ⚠' : ''}</button>`).join('')}<button type="button" data-mdone="1">☰ كل الخانات</button></div>`;
    let ck = '', bad = false;
    if (m === 'inv') { const t = n2(pk.d.total.v), v = n2(pk.d.tax_amount.v);
      if (typeof t === 'number' && typeof v === 'number' && t > 0 && v > 0) {
        const exp = t * 15 / 115, ok = Math.abs(exp - v) < 0.05, pre = Math.abs(t * 0.15 - v) < 0.05, sug = (t + v).toFixed(2);
        ck = ok ? `✓ الضريبة = 15% من المبلغ قبل الضريبة (${money(t - v)})`
          : pre ? `⚠ الإجمالي (${money(t)}) هو المبلغ قبل الضريبة، والإقرار يحتاج الإجمالي شامل الضريبة = ${money(sug)} <button type="button" class="lkb" data-mfix="${sug}">استخدم ${money(sug)}</button>`
          : `⚠ الضريبة لا تساوي 15% من المبلغ قبل الضريبة (المتوقع ${money(exp)}). راجع الإجمالي والضريبة.`;
        bad = !ok; } }
    else ck = 'الرقم الضريبي للمورد هو المكتوب بجانب «البائع» أو «المورد»، وليس رقمنا كمشترٍ.';
    const x = pk.x, canSave = !!(vendorKey(x) || zoneFor(x) || (m === 'ven' && (nameKey(pk.d.vendor_name.v).length >= 3 || /^3\d{13}3$/.test(P.normDigits(String(pk.d.vendor_tax_number.v)).replace(/\D/g, '')))));
    const nm = (m === 'ven' && String(pk.d.vendor_name.v).trim()) || x.vendor_name || 'هذا المورد';
    const kept = $('mrTpl') ? $('mrTpl').checked : true;
    $('mrH').textContent = MR[m].h;
    $('mrB').innerHTML = rows + chips; $('mrF').innerHTML = `<span class="chk${bad ? ' bad' : ''}">${ck}</span>
      ${canSave ? `<label class="pkchk"><input type="checkbox" id="mrTpl"${kept ? ' checked' : ''}><span>احفظ الأماكن المحددة لكل فواتير «${esc(nm)}»</span></label>` : '<small class="note">لن تُحفظ الأماكن قالبًا لأن اسم المورد ورقمه الضريبي غير معروفين.</small>'}
      <div class="pkbtns"><button type="button" class="primary" id="mrSave">حفظ التعديلات</button><button type="button" id="mrCancel">إلغاء</button></div>`;
    mrMarks(); mrHint(); tileClamp();
  }
  function mrHint() { const h = $('mrHint'); if (h) h.hidden = true; } // أُلغيت فقاعة الإرشاد السوداء بطلب المستخدم
  const pct = r => `left:${r.x * 100}%;top:${r.y * 100}%;width:${r.w * 100}%;height:${r.h * 100}%`;
  function mrMarks() {
    if (!pk.multi) { pkMk.innerHTML = ''; return; }
    let h = '';
    const one = pk.k && (pk.mode === 'draw' || pk.link === pk.k) ? pk.k : null; // أثناء رسم خانة لا تظهر إطارات الخانات الأخرى حتى لا تتداخل أسماؤها
    MR[pk.multi].ks.forEach(k => { const d = pk.d[k]; if (!d.r || d.pi !== pk.pg || (one && k !== one)) return;
      h += `<div class="mk${pk.k === k ? ' cur' : ''}" style="--c:${MRC[k]};${pct(d.r)}"><i>${MRL[k]}</i></div>`;
      if (d.a && d.a.b && pk.link !== k) h += `<div class="mka" style="--c:${MRC[k]};${pct({ x: d.a.b.x - 0.004, y: d.a.b.y - 0.003, w: d.a.b.w + 0.008, h: d.a.b.h + 0.006 })}" title="العنوان المرتبط بـ ${MRL[k]}"><i>🔗</i></div>`; });
    if (pk.link && pk.cands) { const sel = pk.d[pk.link].a && pk.d[pk.link].a.b;
      h += pk.cands.map((p, i) => `<button type="button" class="mkc${sel && Math.abs(sel.x - p.x) < 1e-4 && Math.abs(sel.y - p.y) < 1e-4 ? ' sel' : ''}" data-mcand="${i}" style="--c:${MRC[pk.link]};${pct({ x: p.x - 0.004, y: p.y - 0.003, w: p.w + 0.008, h: p.h + 0.006 })}" aria-label="اجعل «${esc(nice(p.t))}» العنوان"></button>`).join(''); }
    pkMk.innerHTML = h;
  }
  function mrShow(k) { // نحرك العارض إلى مكان الخانة
    const d = pk.d[k]; if (!d || !d.r || d.pi !== pk.pg) return;
    const b = pkPaper.getBoundingClientRect(), v = pkVp.getBoundingClientRect();
    pkVp.scrollTo({ top: pkVp.scrollTop + b.top + d.r.y * b.height - v.top - 70, left: pkVp.scrollLeft + b.left + d.r.x * b.width - v.left - 40, behavior: RM ? 'auto' : 'smooth' });
  }
  async function mrGo(k) { const d = pk.d[k]; if (d.r && d.pi >= 0 && d.pi !== pk.pg) await showPg(d.pi); mrShow(k); }
  const union = ws => { const x0 = Math.min(...ws.map(w => w.x)), y0 = Math.min(...ws.map(w => w.y)); return { x: x0, y: y0, w: Math.max(...ws.map(w => w.x + w.w)) - x0, h: Math.max(...ws.map(w => w.y + w.h)) - y0 }; };
  const lineTxt = ws => wLines(ws).map(l => (isAr(l.map(w => w.s).join('')) ? l : l.slice().reverse()).map(w => w.s).join(' ')).join('\n');
  async function mrPicked(r) {
    const k = pk.k; if (pk.link) return;
    if (!k) { toast('اختر الخانة من البلاطة أولًا، ثم ارسم حولها'); return; }
    const tok = ++pk.tok, d = pk.d[k], prev = { r: d.r, pi: d.pi }, pi = pk.pg;
    const ok = v => !blank(v) && !(k === 'vendor_tax_number' && P.blockedVat(String(v)));
    let rr = { ...r, pg: pgFor(k, pi, pk.pages.length) };
    d.r = rr; d.pi = pi; d.busy = 'جارٍ قراءة المنطقة…'; drawTile();
    let v = '', fb = null, viaLab = null, src = null;
    try {
      src = await pageSrc(pi);
      const ws = await regionWords(src, rr); if (tok !== pk.tok) return;
      v = extract(k, lineTxt(ws));
      const vw = ws.filter(w => ok(extract(k, w.s))); if (vw.length) fb = union(vw);
      if (!ok(v) && !(src.items && src.items.length)) { v = extract(k, await readRegion(src, rr)); if (tok !== pk.tok) return; }
      if (!ok(v) && k !== 'vendor_name') { // حُدد العنوان فقط: نقرأ القيمة التي بجانبه على نفس السطر
        for (const L of labPhrases(ws)) {
          const band = await regionWords(src, { x: 0, y: L.y - L.h, w: 1, h: L.h * 3 }); if (tok !== pk.tok) return;
          const cy = L.y + L.h / 2, ar = isAr(L.t);
          const c = band.filter(w => Math.abs(w.y + w.h / 2 - cy) < Math.max(L.h, w.h) * 0.7 && (ar ? w.x + w.w <= L.x + 0.01 : w.x >= L.x + L.w - 0.01) && ok(extract(k, w.s)))
            .sort((p, q) => Math.abs(p.x + p.w / 2 - (L.x + L.w / 2)) - Math.abs(q.x + q.w / 2 - (L.x + L.w / 2)));
          if (c.length) { const w = c[0]; v = extract(k, w.s); viaLab = L; fb = w;
            rr = d.r = { pg: rr.pg, x: Math.max(0, w.x - 0.006), y: Math.max(0, w.y - 0.004), w: Math.min(1, w.w + 0.012), h: Math.min(1, w.h + 0.008) }; break; }
        }
      }
    } catch (e) { console.error(e); }
    if (tok !== pk.tok) return;
    d.busy = '';
    if (!ok(v)) { Object.assign(d, prev); drawTile();
      toast(k === 'vendor_tax_number' && P.blockedVat(String(v)) ? 'هذا رقمنا كمشترٍ ولا يُقبل رقمًا للمورد. حدّد رقم المورد.' : `لم أجد ${MRN[k]} داخل المستطيل. ارسمه حول القيمة نفسها أو حول عنوانها.`); return; }
    d.v = fmtV(k, v); d.src = 'pick'; d.picked = true; d.nolink = false; d.a = null;
    if (viaLab) toast(`حدّدت العنوان «${nice(viaLab.t)}»، فقرأت القيمة التي بجانبه`);
    // العنوان المجاور: يُحفظ مع القالب ليجد البرنامج الخانة نسبةً له في الفواتير القادمة
    const ar = src.canvas.height / src.canvas.width, at = d.at = (d.at || 0) + 1;
    if (viaLab) d.a = anchorFrom(viaLab, rr, ar);
    else { d.aBusy = true;
      d.aP = (async () => { try { const up = Math.max(4 * rr.h, 0.06); const band = await regionWords(src, { x: 0, y: rr.y - up, w: 1, h: rr.h + up + rr.h * 0.5 });
        if (d.at === at) d.a = pickAnchor(band, rr, ar, fb); } catch (e) { console.warn(e); } finally { if (d.at === at) { d.aBusy = false; d.aP = null; if (pk.multi) drawTile(); } } })(); }
    drawTile();
  }
  function mrTap(r) { // لمس الإطار المتقطع للعنوان المرتبط يفتح تغييره
    if (!pk.multi || pk.link) return;
    const k = MR[pk.multi].ks.find(k => { const d = pk.d[k], b = d.a && d.a.b; return b && d.pi === pk.pg && r.x >= b.x - 0.006 && r.x <= b.x + b.w + 0.006 && r.y >= b.y - 0.006 && r.y <= b.y + b.h + 0.006; });
    if (k) mrLink(k);
  }
  async function mrLink(k) {
    const d = pk.d[k]; if (!d.r) return;
    pk.link = k; pk.k = k; pk.cands = null; d.at = (d.at || 0) + 1; d.aBusy = false;
    if (d.pi !== pk.pg) await showPg(d.pi);
    drawTile();
    try { const src = await pageSrc(pk.pg), ws = await regionWords(src, { x: 0, y: 0, w: 1, h: 1 }); if (pk.link !== k) return;
      const r = d.r, inR = p => p.x + p.w / 2 > r.x && p.x + p.w / 2 < r.x + r.w && p.y + p.h / 2 > r.y && p.y + p.h / 2 < r.y + r.h;
      pk.cands = labPhrases(ws).filter(p => aNorm(p.t).length >= 2 && !inR(p)); pk.ar = src.canvas.height / src.canvas.width;
    } catch (e) { console.error(e); pk.cands = []; }
    drawTile();
  }
  pkMk.addEventListener('click', e => {
    const c = e.target.closest('[data-mcand]'); if (!c || !pk.link || !pk.cands) return;
    const k = pk.link, d = pk.d[k], p = pk.cands[+c.dataset.mcand];
    d.a = anchorFrom(p, d.r, pk.ar); d.nolink = false; pk.link = ''; pk.cands = null; drawTile();
    toast(`رُبطت «${MRL[k]}» بالعنوان «${nice(p.t)}»`);
  });
  pkTile.addEventListener('click', e => {
    const t = e.target, b = t.closest('button');
    if (b && b.dataset.mpick) { const k = b.dataset.mpick; pk.link = ''; pk.cands = null;
      if (pk.k === k && pk.mode === 'draw') pk.k = ''; else { pk.k = k; setMode('draw'); }
      drawTile(); if (pk.k) mrGo(k); return; }
    if (b && b.dataset.mdone) { pk.k = ''; pk.link = ''; pk.cands = null; drawTile(); return; }
    if (b && b.dataset.mlink) { mrLink(b.dataset.mlink); return; }
    if (b && b.dataset.mlinkx) { pk.link = ''; pk.cands = null; drawTile(); return; }
    if (b && b.dataset.mnolink) { const d = pk.d[b.dataset.mnolink]; d.a = null; d.nolink = true; d.at = (d.at || 0) + 1; pk.link = ''; pk.cands = null; drawTile(); toast('أُلغي الربط، سيُحفظ المكان ثابتًا في الصفحة'); return; }
    if (b && b.dataset.mfix) { pk.d.total.v = b.dataset.mfix; pk.d.total.src = 'hand'; drawTile(); return; }
    if (b && b.id === 'mrSave') { mrSave(); return; }
    if (b && b.id === 'mrCancel') { const x = pk.x, k0 = MR[pk.multi].ks[0]; closePick(); if (x) backTo(x.id, k0); return; }
    if (b && b.id === 'mrMin') { const m = pkTile.classList.toggle('min'); b.textContent = m ? '▴ إظهار' : '▾ تصغير'; b.setAttribute('aria-expanded', !m); tileClamp(); return; }
    if (b && b.id === 'mrDock') { tpos = null; tilePlace(); try { localStorage.removeItem(TPK); } catch (e) { } return; }
    const row = t.closest('[data-mk]'); if (row && !b && !t.closest('input,label')) { pk.k = row.dataset.mk; pk.link = ''; drawTile(); mrGo(pk.k); }
  });
  pkTile.addEventListener('input', e => { const i = e.target.closest('[data-min]'); if (!i) return; const k = i.dataset.min, d = pk.d[k]; d.v = i.value; d.src = 'hand';
    const st = i.parentElement.querySelector('.st'), [c, t] = mrStat(k); st.className = 'st ' + c; st.textContent = t; });
  pkTile.addEventListener('change', e => { if (e.target.closest('[data-min]')) drawTile(); });
  pkTile.addEventListener('focusin', e => { const i = e.target.closest('[data-min]'); if (i && pk.k !== i.dataset.min) { pk.k = i.dataset.min; pkTile.querySelectorAll('[data-mk]').forEach(r => r.classList.toggle('on', r.dataset.mk === pk.k)); mrMarks(); mrHint(); mrGo(pk.k); } }); // اختيار خانة يظلل مكانها في الملف
  async function mrSave() {
    const x = pk.x, m = pk.multi, ks = MR[m].ks; if (!x) return;
    const bad = ks.filter(k => pk.d[k].src && mrStat(k)[0] === 'bad');
    if (bad.length) { toast('صحّح أولًا: ' + bad.map(k => MRL[k]).join('، ')); pk.k = bad[0]; drawTile(); return; }
    const pend = ks.map(k => pk.d[k].aP).filter(Boolean);
    if (pend.length) { $('mrSave').disabled = true; $('mrSave').textContent = 'جارٍ حفظ العناوين…'; await Promise.race([Promise.all(pend), new Promise(res => setTimeout(res, 8000))]); if (pk.x !== x) return; }
    const oldKey = zoneFor(x), tplOn = !!($('mrTpl') && $('mrTpl').checked);
    const changed = ks.filter(k => pk.d[k].src);
    const before = Object.fromEntries(ks.map(k => [k, x[k]])), bEd = { ...(x.edited || {}) };
    changed.forEach(k => { let v = String(pk.d[k].v).trim();
      if (k === 'total' || k === 'tax_amount') v = n2(v);
      if (k === 'vendor_tax_number') v = P.normDigits(v).replace(/\D/g, '');
      if (k === 'invoice_date') v = P.findDate(v) || v;
      x[k] = v; (x.edited = x.edited || {})[k] = 1; (x.zsrc = x.zsrc || {})[k] = 'pick'; });
    if (changed.some(k => String(before[k] ?? '') !== String(x[k] ?? ''))) unverify(x, () => { Object.assign(x, before); x.edited = bEd; });
    const picked = ks.filter(k => pk.d[k].picked && pk.d[k].r);
    picked.forEach(k => { const r = pk.d[k].r; (x.zrect = x.zrect || {})[k] = { pg: r.pg, x: r.x, y: r.y, w: r.w, h: r.h }; });
    let saved = 0;
    if (tplOn && picked.length) {
      const key = vendorKey(x) || oldKey;
      if (key) {
        if (oldKey && oldKey !== key && zones[oldKey]) { zones[key] = { ...zones[oldKey], fields: { ...zones[oldKey].fields, ...((zones[key] || {}).fields || {}) } }; delete zones[oldKey]; zMark(oldKey); }
        const t = zones[key] = zones[key] || { fields: {} };
        Object.assign(t, { name: x.vendor_name || t.name || '', vat: vatOf(x) || t.vat || '', nameKey: nameKey(x.vendor_name) || t.nameKey || '', at: new Date().toISOString() });
        picked.forEach(k => { const d = pk.d[k], r = d.r;
          const fld = t.fields[k] = { pg: r.pg, x: +r.x.toFixed(4), y: +r.y.toFixed(4), w: +r.w.toFixed(4), h: +r.h.toFixed(4) }; if (t.meta && t.meta.acc && t.meta.acc[k]) delete t.meta.acc[k]; // مكان جديد: تبدأ دقة الخانة من الصفر
          if (d.a) fld.a = JSON.parse(JSON.stringify(d.a)); else if (d.nolink) fld.fx = 1;
          x.zsrc[k] = 'tpl'; saved++; });
        saveZones(); zMark(key);
        const n = list.filter(y => y !== x && zoneFor(y) === key).length;
        if (n && !(rrS[x.id] && (rrS[x.id].state === 'run' || rrS[x.id].state === 'pick'))) rrS[x.id] = { state: 'offer', key, ks: [...new Set([...((rrS[x.id] && rrS[x.id].state === 'offer' && rrS[x.id].ks) || []), ...picked])] };
      }
    }
    if (changed.length || picked.length) save();
    closePick(); draw(); backTo(x.id, (changed[0] || ks[0]));
    toast(!changed.length && !picked.length ? 'لم يتغير شيء' : saved ? `حُفظت التعديلات، وحُفظ ${saved === 1 ? 'مكان واحد' : saved === 2 ? 'مكانان' : saved + ' أماكن'} في قالب ${x.vendor_name || 'المورد'}` : 'حُفظت التعديلات');
  }
  // سحب البلاطة بحرية من شريط عنوانها؛ إفلاتها قرب أسفل الشاشة يعيدها لمكانها
  const TPK = 'invoice-simple-tile-v1';
  let tpos = null; try { tpos = JSON.parse(localStorage.getItem(TPK) || 'null'); } catch (e) { }
  function tilePlace() { pkTile.classList.toggle('free', !!tpos); $('mrDock').hidden = !tpos; if (!tpos) { pkTile.style.left = pkTile.style.top = ''; return; } tileClamp(); }
  function tileClamp() { if (!tpos || pkTile.hidden) return; const w = pkTile.offsetWidth, h = pkTile.offsetHeight;
    tpos.x = Math.max(4, Math.min(innerWidth - w - 4, tpos.x)); tpos.y = Math.max(4, Math.min(innerHeight - Math.min(h, 56) - 4, tpos.y));
    pkTile.style.left = tpos.x + 'px'; pkTile.style.top = tpos.y + 'px'; }
  {
    const th = $('mrTh'); let tg = null, raf = 0;
    th.addEventListener('pointerdown', e => { if (e.target.closest('button')) return; e.preventDefault(); th.setPointerCapture(e.pointerId);
      const r = pkTile.getBoundingClientRect(); tg = { dx: e.clientX - r.left, dy: e.clientY - r.top };
      if (!tpos) { tpos = { x: r.left, y: r.top }; tilePlace(); } pkTile.classList.add('drag'); });
    th.addEventListener('pointermove', e => { if (!tg) return; tpos.x = e.clientX - tg.dx; tpos.y = e.clientY - tg.dy; cancelAnimationFrame(raf); raf = requestAnimationFrame(tileClamp); });
    const te = () => { if (!tg) return; tg = null; pkTile.classList.remove('drag');
      if (tpos && tpos.y + pkTile.offsetHeight > innerHeight - 24) tpos = null;
      tilePlace(); try { tpos ? localStorage.setItem(TPK, JSON.stringify(tpos)) : localStorage.removeItem(TPK); } catch (e) { } };
    th.addEventListener('pointerup', te); th.addEventListener('pointercancel', te);
    th.addEventListener('dblclick', e => { if (!e.target.closest('button')) $('mrMin').click(); });
    addEventListener('resize', tileClamp);
  }
  document.addEventListener('keyup', e => { if (e.code === 'Space' && spaceHeld) { spaceHeld = false; setMode(pk.mode); } });

  // ---------- مراجعة الفاتورة داخل البطاقة ----------
  // الصور مخفية عند فتح التطبيق، ويمكن إظهارها لكل فاتورة أو للكل
  const rv = { hideAll: true, open: {}, cur: {}, st: {} }, rvPages = {}, rvLive = {};
  const isOpen = id => rv.open[id] ?? !rv.hideAll;
  function rvHtml(x) {
    const o = isOpen(x.id), id = esc(x.id);
    return `<section class="rv${o ? '' : ' off'}" aria-label="مراجعة الفاتورة"><h3><span>مراجعة الفاتورة ${o ? '<small>اضغط أي خانة لترى مكانها على الفاتورة</small>' : ''}</span>
      <button type="button" class="tg" data-rvtg="${id}" aria-expanded="${o}">${o ? 'إخفاء الصورة' : '👁 إظهار صورة الفاتورة'}</button></h3>${o ? `<div class="rvh" id="rvh-${id}"></div>` : ''}</section>`;
  }
  function boxFor(x, k, n) {
    if (!k) return null;
    let r = twPrevBox(x, k) || (x.zrect && x.zrect[k]);
    if (!r && x.zsrc && x.zsrc[k] && x.zsrc[k] !== 'pick') { const key = zoneFor(x); r = key && zones[key].fields && zones[key].fields[k]; }
    if (!r && x.loc) r = x.loc[k];
    if (!r) return null;
    const pg = pgIndex(r.pg, n); if (pg < 0) return null;
    return { x: r.x, y: r.y, w: r.w, h: r.h, pg, tag: label(k) };
  }
  async function rvLoadPages(x) {
    if (rvPages[x.id]) return rvPages[x.id];
    const rec = await getRec(x.id, x);
    const p = (rec && rec.pages) || []; if (p.length) rvPages[x.id] = p; // لا نحفظ «لا توجد صورة» قبل اكتمال حفظها
    return p;
  }
  function mountViewers() {
    for (const id in rvLive) { rvLive[id].ro.disconnect(); delete rvLive[id]; }
    list.concat(trash).forEach(x => { const h = document.getElementById('rvh-' + x.id); if (h) rvLive[x.id] = makeViewer(h, x); });
  }
  // تفضيلات العارض: ملاءمة العرض أو الصفحة كاملة، والتكبير التلقائي على الخانة
  const VPK = 'invoice-simple-viewer-v1';
  let vpref = { fit: 'w', auto: true }; try { Object.assign(vpref, JSON.parse(localStorage.getItem(VPK) || '{}')); } catch { }
  const saveVpref = () => { try { localStorage.setItem(VPK, JSON.stringify(vpref)); } catch { } };
  // صور الصفحات بعد التدوير (للعرض فقط): نسخة لا يزيد ضلعها عن 2400 بكسل في ملف مؤقت (لا نص طويل في الذاكرة)، وأقصى 6 نسخ، حتى لا تزاحم ذاكرة الآيباد أثناء قراءة فواتير في الخلفية
  const rotCache = new Map();
  async function rotSrc(src, r) {
    if (!r) return src; const k = r + '|' + src; if (rotCache.has(k)) { const p = rotCache.get(k); rotCache.delete(k); rotCache.set(k, p); return p; }
    const p = loadImg(src).then(im => new Promise(ok => { const s0 = Math.min(1, 2400 / Math.max(im.naturalWidth, im.naturalHeight, 1)), w = Math.max(1, Math.round(im.naturalWidth * s0)), h = Math.max(1, Math.round(im.naturalHeight * s0));
      const c = document.createElement('canvas'), q = r % 180 !== 0; c.width = q ? h : w; c.height = q ? w : h;
      const g = c.getContext('2d'); if (!g) return ok(src); g.translate(c.width / 2, c.height / 2); g.rotate(r * Math.PI / 180); g.drawImage(im, -w / 2, -h / 2, w, h);
      c.toBlob(b => { c.width = c.height = 0; ok(b && b.size > 100 ? URL.createObjectURL(b) : src); }, 'image/jpeg', .88); })).catch(() => src);
    rotCache.set(k, p); p.then(u => { if (u === src) rotCache.delete(k); });
    while (rotCache.size > 6) { const [k0, p0] = rotCache.entries().next().value; rotCache.delete(k0); p0.then(u => { if (u && u.startsWith('blob:')) setTimeout(() => URL.revokeObjectURL(u), 30000); }); }
    return p;
  }
  // اتجاه كل فاتورة بعد التدوير يُحفظ على هذا الجهاز ويبقى عند الرجوع إليها
  const ROTK = 'invoice-simple-rot-v1'; let rotMem = {}; try { rotMem = JSON.parse(localStorage.getItem(ROTK) || '{}') || {}; } catch { }
  const rotSave = (id, r) => { if (r) rotMem[id] = r; else delete rotMem[id]; const ks = Object.keys(rotMem); if (ks.length > 300) ks.slice(0, ks.length - 300).forEach(z => delete rotMem[z]); try { localStorage.setItem(ROTK, JSON.stringify(rotMem)); } catch { } };
  // تحويل مستطيل الخانة (نسب من الصفحة الأصلية) إلى الصفحة بعد التدوير باتجاه عقارب الساعة
  const rotBox = (b, r) => r === 90 ? { x: 1 - b.y - b.h, y: b.x, w: b.h, h: b.w } : r === 180 ? { x: 1 - b.x - b.w, y: 1 - b.y - b.h, w: b.w, h: b.h } : r === 270 ? { x: b.y, y: 1 - b.x - b.w, w: b.h, h: b.w } : b;
  function makeViewer(host, x) {
    const id = x.id, st = rv.st[id] = rv.st[id] || { pg: 0, zoom: 1, l: 0, t: 0, rot: +rotMem[id] || 0 };
    if (st.rot == null) st.rot = +rotMem[id] || 0;
    host.innerHTML = `<div class="rvtb" role="toolbar" aria-label="أدوات عرض الفاتورة">
      <span class="grp"><button type="button" data-z="-" aria-label="تصغير">−</button><span class="zl">100%</span><button type="button" data-z="+" aria-label="تكبير">+</button></span>
      <button type="button" data-fit="" title="بدّل بين ملاءمة عرض الصفحة وإظهار الصفحة كاملة"></button>
      <button type="button" data-rot="1" aria-label="تدوير الصورة 90 درجة" title="تدوير الصورة (R)">⟳ تدوير</button>
      <button type="button" data-auto="" aria-pressed="false" title="تكبير تلقائي على الخانة عند الضغط عليها">🎯 الخانة</button>
      <button type="button" data-full="" aria-pressed="false" title="عرض الصورة بملء الشاشة (F)" aria-label="ملء الشاشة">⛶</button>
      <span class="sp"></span><span class="grp pgs"><button type="button" data-p="-1" aria-label="الصفحة السابقة">›</button><span class="pg"></span><button type="button" data-p="1" aria-label="الصفحة التالية">‹</button></span>
      <span class="cap" aria-live="polite"></span></div>
      <div class="rvvp" dir="ltr" tabindex="0" aria-label="صورة الفاتورة. اسحب للتحريك، وإصبعان أو نقرتان للتكبير"><div class="rvcv"><div class="rvpaper"><img alt="صفحة الفاتورة"><div class="rvpad"></div></div></div></div>
      <div class="rvthumbs" hidden role="group" aria-label="صفحات الملف"></div>`;
    const vp = host.querySelector('.rvvp'), paper = host.querySelector('.rvpaper'), img = paper.querySelector('img'), pad = paper.querySelector('.rvpad');
    const zl = host.querySelector('.zl'), pgl = host.querySelector('.pg'), cap = host.querySelector('.cap'), bPrev = host.querySelector('[data-p="-1"]'), bNext = host.querySelector('[data-p="1"]');
    const bFit = host.querySelector('[data-fit]'), bAuto = host.querySelector('[data-auto]'), bFull = host.querySelector('[data-full]'), thumbs = host.querySelector('.rvthumbs');
    let pages = [], box = null; const me = {};
    const isW = () => me.fitOv === 'p' && st.zoom <= 1.01 && !box; // شاشة واحدة: زر «الصفحة كاملة» واحد، ويصير «العرض» حين تكون كاملة
    const prefLbl = () => { if (me && me.whole) { bFit.textContent = isW() ? '↔ العرض' : 'الصفحة كاملة'; return; } bFit.textContent = vpref.fit === 'w' ? '⬚ كاملة' : '↔ العرض'; bAuto.setAttribute('aria-pressed', !!vpref.auto); };
    const fitW = () => { const a = (img.naturalWidth || 1) / (img.naturalHeight || 1.3), w = vp.clientWidth - 24; return Math.max(160, (me.fitOv || vpref.fit) === 'w' ? w : Math.min(w, (vp.clientHeight - 24) * a)); };
    const zBtns = z => { zl.textContent = Math.round(z * 100) + '%'; host.querySelector('[data-z="-"]').disabled = z <= 1; host.querySelector('[data-z="+"]').disabled = z >= 8; if (me.whole) prefLbl(); };
    function setZoom(z, cx, cy) {
      z = Math.max(1, Math.min(8, z)); const a = paper.getBoundingClientRect();
      if (cx == null) { const v = vp.getBoundingClientRect(); cx = v.left + v.width / 2; cy = v.top + v.height / 2; }
      const fx = a.width ? (cx - a.left) / a.width : .5, fy = a.height ? (cy - a.top) / a.height : .5;
      st.zoom = z; paper.style.width = fitW() * z + 'px';
      const b = paper.getBoundingClientRect(); vp.scrollLeft += b.left + fx * b.width - cx; vp.scrollTop += b.top + fy * b.height - cy;
      zBtns(z);
    }
    let za = 0, gl = 0, rotBusy = false;
    const anim = (to, cx, cy, done) => { to = Math.max(1, Math.min(8, to)); cancelAnimationFrame(za); if (RM) { setZoom(to, cx, cy); if (done) done(); return; } const f = st.zoom, t0 = performance.now();
      const s = t => { const q = Math.min(1, (t - t0) / 180); setZoom(f + (to - f) * (1 - (1 - q) ** 3), cx, cy); if (q < 1) za = requestAnimationFrame(s); else if (done) done(); }; za = requestAnimationFrame(s); };
    const vbox = () => box && box.pg === st.pg ? rotBox(box, st.rot) : null;
    let mks = null; // [k...]: إطارات منقطة لأماكن الخانات (وضع تصحيح المكان)
    function drawBox() {
      paper.querySelectorAll('.rvbox,.rvmb').forEach(e => e.remove());
      if (mks) mks.forEach(k => { const b0 = boxFor(x, k, pages.length); if (!b0 || b0.pg !== st.pg || (box && box.tag === b0.tag)) return; /* الخانة المظللة لا تتكرر */ const b = rotBox(b0, st.rot), d = document.createElement('div'); d.className = 'rvmb'; d.dataset.k = k;
        Object.assign(d.style, { left: b.x * 100 + '%', top: b.y * 100 + '%', width: b.w * 100 + '%', height: b.h * 100 + '%' }); d.innerHTML = `<span>${esc(label(k))}</span>`; paper.insertBefore(d, pad); });
      const b = vbox(); if (b) { const d = document.createElement('div'); d.className = 'rvbox';
        Object.assign(d.style, { left: (b.x - .006) * 100 + '%', top: (b.y - .004) * 100 + '%', width: (b.w + .012) * 100 + '%', height: (b.h + .008) * 100 + '%' });
        if (box.k) d.dataset.k = box.k; d.innerHTML = `<span>${esc(box.tag)}</span>`; paper.insertBefore(d, pad); }
    }
    function scrollToBox(center) {
      const bx = vbox(); if (!bx) return;
      const b = paper.getBoundingClientRect(), v = vp.getBoundingClientRect();
      const top = b.top + b.height * (bx.y + bx.h / 2) - v.top - (center ? v.height / 2 : v.height / 3);
      const left = b.left + b.width * (bx.x + bx.w / 2) - v.left - v.width / 2;
      if (RM) { vp.scrollTop += top; vp.scrollLeft += left; } else vp.scrollBy({ top, left, behavior: 'smooth' });
    }
    // تكبير يجعل الخانة واضحة: عرضها نحو 70% من العارض، دون أن تتجاوز ثلث ارتفاعه
    function zoomToBox() {
      const bx = vbox(); if (!bx || !img.naturalWidth) return scrollToBox();
      const W = fitW(), H = W * img.naturalHeight / img.naturalWidth;
      const ip = host.id === 'ipdV' || host.id === 'mfV', z = me.whole ? Math.max(1, Math.min(5, Math.max(1.6, vp.clientWidth * 1.12 / W), vp.clientWidth * .85 / (W * Math.max(bx.w, .05)))) : Math.max(1, Math.min(ip ? 2.6 : 4, (vp.clientWidth * (ip ? .5 : .7)) / (W * Math.max(bx.w, .05)), (vp.clientHeight * (ip ? .28 : .33)) / (H * Math.max(bx.h, .01)))); // في صفحة المراجعة تكبير أخف يُبقي ما حول الخانة ظاهرًا
      cancelAnimationFrame(za); setZoom(z); zBtns(z); scrollToBox(true);
    }
    function drawThumbs() {
      const n = pages.length; thumbs.hidden = n < 2; if (n < 2) return;
      thumbs.innerHTML = pages.map((u, i) => `<button type="button" data-tp="${i}" aria-label="صفحة ${i + 1}"${i === st.pg ? ' aria-current="true"' : ''}><img alt="" src="${esc(u)}"><span>${i + 1}</span></button>`).join('');
      if (st.rot) thumbs.querySelectorAll('img').forEach(im => { im.style.transform = `rotate(${st.rot}deg)`; });
    }
    function showPg(i, keep, after) {
      const n = pages.length; st.pg = Math.max(0, Math.min(n - 1, i));
      pgl.textContent = n > 1 ? `صفحة ${st.pg + 1} من ${n}` : ''; host.querySelector('.pgs').hidden = n < 2; bPrev.disabled = st.pg === 0; bNext.disabled = st.pg === n - 1;
      thumbs.querySelectorAll('[data-tp]').forEach(t => t.toggleAttribute('aria-current', +t.dataset.tp === st.pg));
      const want = st.pg, rot = st.rot;
      return rotSrc(pages[st.pg], st.rot).then(src => new Promise(ok => { if (want !== st.pg || rot !== st.rot) return ok();
        img.onload = () => { paper.style.width = fitW() * st.zoom + 'px'; zBtns(st.zoom);
          drawBox(); if (keep) { vp.scrollLeft = st.l; vp.scrollTop = st.t; } else if (after) after(); else { vp.scrollTop = 0; scrollToBox(); } ok(); }; img.onerror = ok;
        if (img.getAttribute('src') === src && img.complete) img.onload(); else img.src = src; }));
    }
    Object.assign(me, {
      marks(ks) { mks = ks; drawBox(); },
      focus(k, force) {
        box = boxFor(x, k, pages.length); if (box) box.k = k;
        cap.textContent = !k ? '' : me.whole ? (box ? '' : `مكان «${label(k)}» غير معروف في هذا الملف. اكتبها، أو حدّدها بالزر الذي بجانبها.`) : box ? `المكان المظلل: ${label(k)}` : host.id === 'ipdV' ? `مكان «${label(k)}» غير معروف في هذا الملف. اكتبها، أو حدد مكانها من «تحديث القراءة يدوي».` : `مكان «${label(k)}» غير معروف بعد. استخدم زر التحديد ⌖ بجانب الخانة.`;
        if (!pages.length) return;
        const go = () => { drawBox(); if (force || vpref.auto) zoomToBox(); else scrollToBox(); };
        if (box && box.pg !== st.pg) showPg(box.pg, false, go); else go();
      }
    }); prefLbl();
    me.frame = b0 => { paper.querySelectorAll('.rvdr').forEach(e => e.remove()); if (!b0) return; const b = rotBox(b0, st.rot), d = document.createElement('div'); d.className = 'rvdr'; Object.assign(d.style, { left: b.x * 100 + '%', top: b.y * 100 + '%', width: b.w * 100 + '%', height: b.h * 100 + '%' }); paper.insertBefore(d, pad); };
    me.page = () => st.pg;
    // الصفحة الأولى (أو الحالية) كاملة أو بعرضها، بلا تكبير، مع إطارات الخانات ks إن وُجدت
    me.reset = (ks, first, fit) => { me.fitOv = fit || null; box = null; mks = ks || null; cap.textContent = '';
      if (!pages.length) { if (first) st.pg = 0; st.zoom = 1; st.l = st.t = 0; return; }
      const go = () => { cancelAnimationFrame(za); st.zoom = 1; paper.style.width = fitW() + 'px'; zBtns(1); vp.scrollTop = 0; vp.scrollLeft = 0; drawBox(); };
      if (first && st.pg !== 0) showPg(0, false, go); else go(); };
    me.ready = rvLoadPages(x).then(p => {
      if (rvLive[id] !== me && ipd.v !== me && mf.v !== me) return; pages = p;
      if (!pages.length) { host.querySelector('.rvtb').hidden = true;
        vp.innerHTML = `<div class="rvnone"><p>لا توجد صورة محفوظة لهذه الفاتورة على هذا الجهاز.</p><p>اختر ملفها (${esc(x.file_name || x.file || 'ملف الفاتورة')}) لإرفاقه، دون تغيير البيانات المقروءة:</p>
          <label class="btn primary">📎 إرفاق ملف الفاتورة<input type="file" accept="image/*,application/pdf" data-attach="${esc(id)}"></label></div>`; return; }
      const k = rv.cur[id]; box = boxFor(x, k, pages.length); if (box) box.k = k;
      if (k) cap.textContent = box ? `المكان المظلل: ${label(k)}` : '';
      drawThumbs(); showPg(st.pg, true);
    });
    vp.addEventListener('scroll', () => { st.l = vp.scrollLeft; st.t = vp.scrollTop; }, { passive: true });
    const setFull = on => { host.classList.toggle('rvfull', on); bFull.setAttribute('aria-pressed', on); bFull.textContent = on ? '✕ خروج' : '⛶'; requestAnimationFrame(() => { paper.style.width = fitW() * st.zoom + 'px'; drawBox(); }); };
    host.addEventListener('click', e => { const b = e.target.closest('button'); if (!b || !host.contains(b)) return;
      if (b.dataset.z) anim(b.dataset.z === '+' ? st.zoom * 1.4 : b.dataset.z === '-' ? st.zoom / 1.4 : 1);
      if (b.dataset.p) { showPg(st.pg + +b.dataset.p); if (me.onPage) me.onPage(); }
      if (b.dataset.tp) { showPg(+b.dataset.tp); if (me.onPage) me.onPage(); }
      if (b.dataset.fit !== undefined && me.whole) { if (isW()) { me.fitOv = 'w'; st.zoom = 1; paper.style.width = fitW() + 'px'; zBtns(1); vp.scrollTop = 0; } else { if (document.activeElement) document.activeElement.blur(); me.whole(); } return; }
      if (b.dataset.fit !== undefined) { vpref.fit = vpref.fit === 'w' ? 'p' : 'w'; saveVpref(); prefLbl(); st.zoom = 1; paper.style.width = fitW() + 'px'; zBtns(1); vp.scrollTop = 0; drawBox(); }
      if (b.dataset.rot) { if (rotBusy) return; rotBusy = true; b.disabled = true; st.rot = (st.rot + 90) % 360; rotSave(id, st.rot); st.zoom = 1; drawThumbs(); const done = () => { rotBusy = false; b.disabled = false; }; showPg(st.pg, false).then(done, done); setTimeout(done, 4000); }
      if (b.dataset.auto !== undefined) { vpref.auto = !vpref.auto; saveVpref(); prefLbl(); if (vpref.auto && vbox()) zoomToBox(); }
      if (b.dataset.full !== undefined) setFull(!host.classList.contains('rvfull'));
    });
    vp.addEventListener('wheel', e => { if (!e.ctrlKey && !e.metaKey) return; e.preventDefault(); cancelAnimationFrame(za); setZoom(st.zoom * Math.exp(-e.deltaY * .0025), e.clientX, e.clientY); }, { passive: false });
    host.addEventListener('keydown', e => { if (e.key === 'Escape' && host.classList.contains('rvfull')) { e.stopPropagation(); setFull(false); } }, true);
    vp.addEventListener('keydown', e => { const m = { ArrowLeft: [-60, 0], ArrowRight: [60, 0], ArrowUp: [0, -60], ArrowDown: [0, 60] }[e.key];
      if (m) { e.preventDefault(); e.stopPropagation(); vp.scrollBy(m[0], m[1]); } else if (e.key === '+' || e.key === '=') { e.preventDefault(); anim(st.zoom * 1.25); }
      else if (e.key === '-') { e.preventDefault(); anim(st.zoom / 1.25); } else if (e.key === '0') anim(1);
      else if (e.key === 'r' || e.key === 'R') host.querySelector('[data-rot]').click(); else if (e.key === 'f' || e.key === 'F') bFull.click();
      else if (e.key === 'PageDown') { e.preventDefault(); showPg(st.pg + 1); if (me.onPage) me.onPage(); } else if (e.key === 'PageUp') { e.preventDefault(); showPg(st.pg - 1); if (me.onPage) me.onPage(); } });
    me.ro = new ResizeObserver(() => { if (img.naturalWidth) paper.style.width = fitW() * st.zoom + 'px'; }); me.ro.observe(vp);
    // سحب للتحريك، وإصبعان للتكبير، ونقرتان للتكبير السريع، مع انزلاق خفيف بعد الإفلات
    let drw = null; const drRect = () => { const a = paper.getBoundingClientRect(), c = (v, l, w) => Math.max(0, Math.min(1, (v - l) / w)), l = c(Math.min(drw.x, drw.X), a.left, a.width), t = c(Math.min(drw.y, drw.Y), a.top, a.height), r = c(Math.max(drw.x, drw.X), a.left, a.width), b = c(Math.max(drw.y, drw.Y), a.top, a.height); return rotBox({ x: l, y: t, w: r - l, h: b - t }, (360 - st.rot) % 360); };
    const pts = new Map(); let pan = null, pinch = null, hold = false, lastTap = null;
    const two = () => { const [a, b] = [...pts.values()]; return { d: Math.hypot(a.x - b.x, a.y - b.y), x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }; };
    vp.addEventListener('pointerdown', e => {
      if (e.pointerType === 'mouse' && e.button !== 0) return;
      if (e.target.closest('.rvnone')) return;
      cancelAnimationFrame(gl); cancelAnimationFrame(za); vp.setPointerCapture(e.pointerId); pts.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (pts.size === 2) { if (drw) { drw = null; me.frame(null); } pan = null; const t = two(); pinch = { d: t.d || 1, z: st.zoom, x: t.x, y: t.y }; hold = true; lastTap = null; return; }
      if (pts.size > 2 || hold) return; e.preventDefault();
      if (me.draw) { drw = { x: e.clientX, y: e.clientY, X: e.clientX, Y: e.clientY }; return; } // تحديد المكان: إصبع واحد يرسم، وإصبعان يكبّران ويحرّكان
      pan = { x: e.clientX, y: e.clientY, l: vp.scrollLeft, t: vp.scrollTop, t0: e.timeStamp, h: [{ x: e.clientX, y: e.clientY, t: e.timeStamp }] };
    });
    vp.addEventListener('pointermove', e => {
      if (!pts.has(e.pointerId)) return; pts.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (pinch && pts.size === 2) { const t = two(); setZoom(pinch.z * t.d / pinch.d, t.x, t.y); vp.scrollLeft -= t.x - pinch.x; vp.scrollTop -= t.y - pinch.y; pinch.x = t.x; pinch.y = t.y; return; }
      if (drw) { drw.X = e.clientX; drw.Y = e.clientY; if (Math.hypot(drw.X - drw.x, drw.Y - drw.y) > 10) me.frame(drRect()); return; }
      if (pan) { pan.h.push({ x: e.clientX, y: e.clientY, t: e.timeStamp }); if (pan.h.length > 6) pan.h.shift(); vp.scrollLeft = pan.l - (e.clientX - pan.x); vp.scrollTop = pan.t - (e.clientY - pan.y); }
    });
    const end = e => {
      pts.delete(e.pointerId);
      if (pinch) { if (pts.size < 2) pinch = null; if (!pts.size) hold = false; return; }
      if (!pts.size) hold = false;
      if (drw) { const d = drw, r = drRect(), tap = Math.hypot(d.X - d.x, d.Y - d.y) < 11; drw = null; if (e.type !== 'pointerup' || !me.draw) { me.frame(null); return; } if (tap) me.draw(r, true, st.pg); else if (r.w > .008 && r.h > .004) me.draw(r, false, st.pg); else me.frame(null); return; }
      if (!pan) return; const h = pan.h, a = h[0], b = h[h.length - 1], dt = b.t - a.t, p0 = pan; pan = null;
      // نقرة سريعة: نقرتان متتاليتان تكبّران عند الموضع أو ترجعان للملاءمة
      if (e.type === 'pointerup' && Math.hypot(e.clientX - p0.x, e.clientY - p0.y) < 10 && e.timeStamp - p0.t0 < 300) {
        if (me.onTap && !lastTap) { const hit = [...paper.querySelectorAll('.rvbox,.rvmb')].find(d => { const r = d.getBoundingClientRect(); return d.dataset.k && e.clientX >= r.left - 6 && e.clientX <= r.right + 6 && e.clientY >= r.top - 6 && e.clientY <= r.bottom + 6; });
          if (hit) { me.onTap(hit.dataset.k); return; } }
        if (lastTap && e.timeStamp - lastTap.t < 320 && Math.hypot(e.clientX - lastTap.x, e.clientY - lastTap.y) < 30) { lastTap = null; anim(st.zoom > 1.3 ? 1 : 2.5, e.clientX, e.clientY); }
        else lastTap = { t: e.timeStamp, x: e.clientX, y: e.clientY };
        return;
      }
      if (RM || e.type !== 'pointerup' || !(dt > 0) || e.timeStamp - b.t > 80) return;
      let vx = (b.x - a.x) / dt, vy = (b.y - a.y) / dt, l = performance.now();
      const s = t => { const d = Math.min(32, t - l); l = t; vp.scrollLeft -= vx * d; vp.scrollTop -= vy * d; const f = Math.pow(.94, d / 16); vx *= f; vy *= f; if (Math.hypot(vx, vy) > .02) gl = requestAnimationFrame(s); };
      gl = requestAnimationFrame(s);
    };
    vp.addEventListener('pointerup', end); vp.addEventListener('pointercancel', end);
    return me;
  }
  // الضغط على خانة يُظهر مكانها على الصورة
  document.addEventListener('focusin', e => {
    const el = e.target.closest('.inv [data-k][data-id]'); if (!el) return;
    const id = el.dataset.id, k = el.dataset.k; if (!F.some(f => f[0] === k)) return;
    const x = list.find(y => y.id === id); if (!x || !isOpen(id)) return;
    const c = $('c-' + id); if (c) c.querySelectorAll('.f.cur').forEach(f => f.classList.remove('cur'));
    el.closest('.f').classList.add('cur'); rv.cur[id] = k;
    if (rvLive[id]) rvLive[id].focus(k);
  });
  const rvAllLabel = () => { const b = $('rvAll'); if (!b) return; b.textContent = rv.hideAll ? '👁 إظهار صور كل الفواتير' : 'إخفاء صور كل الفواتير'; b.setAttribute('aria-pressed', !rv.hideAll); b.hidden = true; };

  // ---------- إعادة قراءة فواتير المورد نفسه بعد تعديل القالب ----------
  const rrS = {};
  const shown = (k, v) => blank(v) ? 'فارغ' : (k === 'total' || k === 'tax_amount') ? money(v) : String(v);
  function rrHtml(x) {
    const r = rrS[x.id]; if (!r) return '';
    const t = zones[r.key], vn = esc((t && t.name) || x.vendor_name || 'المورد'), id = esc(x.id);
    const others = list.filter(y => y !== x && zoneFor(y) === r.key);
    if (r.state === 'offer') {
      if (!others.length) return '';
      return `<div class="rr" role="status"><b>حُفظ مكان ${r.ks.map(k => '«' + esc(label(k)) + '»').join(' و')} في قالب ${vn}</b>
        <p>في القائمة ${others.length === 1 ? 'فاتورة أخرى' : others.length + ' فواتير أخرى'} من نفس المورد. يمكن إعادة قراءتها الآن بالأماكن المحفوظة. الخانات التي عدّلتها بيدك لن تتغير.</p>
        <div class="row"><button type="button" class="primary" data-rr="${id}">أعد قراءة ${others.length === 1 ? 'الفاتورة' : others.length + ' فواتير'} وطبّق التعديل</button><button type="button" data-rrno="${id}">لاحقًا</button></div></div>`;
    }
    if (r.state === 'run') return `<div class="rr" role="status"><b>جارٍ إعادة قراءة فواتير ${vn}… ${r.done} من ${r.n}</b><div class="bar2"><i style="width:${r.n ? r.done / r.n * 100 : 0}%"></i></div></div>`;
    const fn = cid => { const y = list.find(q => q.id === cid); return esc((y && (y.invoice_number || y.file)) || 'محذوفة'); };
    const vv = (k, v) => `<bdi dir="${k === 'vendor_name' ? 'auto' : 'ltr'}">${esc(shown(k, v))}</bdi>`;
    if (r.state === 'pick') {
      const on = r.changes.filter(c => c.on).length, byX = new Map(); r.changes.forEach(c => (byX.get(c.id) || byX.set(c.id, []).get(c.id)).push(c));
      const ks = [...new Set(r.changes.map(c => c.k))], kAll = k => r.changes.filter(c => c.k === k).every(c => c.on);
      return `<div class="rr rrpick" role="group" aria-label="التعديلات المقترحة"><b>أُعيدت قراءة فواتير ${vn}: ${r.changes.length} تعديل مقترح في ${byX.size} ${byX.size === 1 ? 'فاتورة' : 'فواتير'}</b>
        <p>علّم ما تريد تطبيقه فقط. التعديلات غير المعلّمة لا تتغير.</p>
        <div class="chips"><span>حسب الخانة:</span>${ks.map(k => `<button type="button" class="chip" data-rrk="${id}|${k}" aria-pressed="${kAll(k)}">${kAll(k) ? '✓ ' : ''}${esc(label(k))} (${r.changes.filter(c => c.k === k).length})</button>`).join('')}</div>
        <div class="row"><button type="button" data-rrall="${id}">تحديد الكل</button><button type="button" data-rrnone="${id}">إلغاء تحديد الكل</button><button type="button" data-rrrevall="${id}">👁 مراجعة واحدًا واحدًا</button></div>
        ${[...byX.entries()].map(([xid, cs]) => { const y = list.find(q => q.id === xid) || {}, all = cs.every(c => c.on);
          return `<div class="rrinv"><h4>📄 <a href="#c-${esc(xid)}">${esc(y.file || 'فاتورة')}</a> <small>${cs.length} تعديل</small><label><input type="checkbox" data-rrx="${id}|${esc(xid)}"${all ? ' checked' : ''}> كل تعديلات الفاتورة</label></h4>
            ${cs.map((c, i) => `<div class="rrch${c.on ? '' : ' off'}${i % 2 ? ' odd' : ''}"><input type="checkbox" data-rron="${id}|${esc(c.cid)}"${c.on ? ' checked' : ''} aria-label="${esc(label(c.k))}: ${esc(shown(c.k, c.from))} إلى ${esc(shown(c.k, c.to))}">
              <span><span class="rrlb">${esc(label(c.k))}:</span> <s>${vv(c.k, c.from)}</s> ← <ins>${vv(c.k, c.to)}</ins></span>
              <span class="row"><button type="button" class="sm" data-rrrev="${id}|${esc(c.cid)}">👁 مراجعة</button></span>
</div>`).join('')}
            ${r.skipped.filter(s => s.id === xid).map(s => `<div class="rrch sk">${esc(label(s.k))}: ${s.why}</div>`).join('')}</div>`; }).join('')}
        ${r.skipped.filter(s => !byX.has(s.id)).length ? `<ul>${r.skipped.filter(s => !byX.has(s.id)).map(c => `<li class="sk">فاتورة ${fn(c.id)}: ${esc(label(c.k))} ${c.why}</li>`).join('')}</ul>` : ''}
        <div class="row rrapply"><button type="button" class="primary" data-rrapply="${id}"${on ? '' : ' disabled'}>طبّق المحدد (${on} من ${r.changes.length})</button><button type="button" data-rrno="${id}">إغلاق بدون تطبيق</button></div></div>`;
    }
    const ap = r.applied || [];
    return `<div class="rr" role="status"><b>${ap.length ? `طُبّق ${ap.length} من ${r.changes.length} تعديل مقترح` : r.changes.length ? 'لم يُطبّق أي تعديل' : 'انتهت إعادة القراءة: لم تتغير أي خانة'}</b>
      ${ap.length || r.skipped.length ? `<ul>${ap.map(c => `<li><a href="#c-${esc(c.id)}">فاتورة ${fn(c.id)}</a>: ${esc(label(c.k))} <s>${vv(c.k, c.from)}</s> ← <ins>${vv(c.k, c.to)}</ins></li>`).join('')}
        ${r.skipped.map(c => `<li class="sk">فاتورة ${fn(c.id)}: ${esc(label(c.k))} ${c.why}</li>`).join('')}</ul>` : ''}
      <div class="row">${ap.length ? `<button type="button" data-rrundo="${id}">↩ تراجع عن التطبيق</button>` : ''}<button type="button" data-rrno="${id}">إغلاق</button></div></div>`;
  }
  async function rerunVendor(id) {
    const x = list.find(y => y.id === id), r0 = rrS[id]; if (!x || !r0 || r0.state !== 'offer') return;
    const key = r0.key, T = zones[key]; if (!T) return;
    const others = list.filter(y => y !== x && zoneFor(y) === key);
    const r = rrS[id] = { state: 'run', key, n: others.length, done: 0, changes: [], skipped: [], same: [], before: [] }; draw();
    for (const y of others) {
      if (y.verified || upl(y)) { // المعتمدة والمرفوعة لا تتغير أبدًا: نقرأ اقتراح القالب ونعرضه فقط
        try { const rec = await getRec(y.id, y);
          if (rec && rec.pages && rec.pages.length) { const c = { rec, pages: rec.pages, src: [], pdf: null };
            for (const [k, z] of Object.entries(T.fields || {})) { const i = pgIndex(z.pg, c.pages.length); if (i < 0) continue;
              const v = (await readZone(await loadSrc(c, i), k, z)).v;
              if (!blank(v) && String(v) !== String(y[k] ?? '')) r.skipped.push({ id: y.id, k, why: '🔒 لم يتغير لأن الفاتورة معتمدة. اقترح القالب: ' + esc(shown(k, v)) }); }
            if (c.pdf) try { c.pdf.destroy(); } catch { } } } catch (e) { console.warn(e); }
        r.done++; if (rrS[id] === r) draw(); continue; }
      r.before.push({ id: y.id, vals: Object.fromEntries(F.map(([k]) => [k, y[k]])), zsrc: { ...(y.zsrc || {}) }, zrect: JSON.parse(JSON.stringify(y.zrect || {})) });
      try {
        const rec = await getRec(y.id, y);
        if (!rec || !rec.pages || !rec.pages.length) r.skipped.push({ id: y.id, k: Object.keys(T.fields)[0], why: 'لا توجد صورة محفوظة لها' });
        else {
          const c = { rec, pages: rec.pages, src: [], pdf: null };
          for (const [k, z] of Object.entries(T.fields || {})) {
            if (y.edited && y.edited[k]) { r.skipped.push({ id: y.id, k, why: 'لم يتغير لأنك عدّلته بيدك' }); continue; }
            const i = pgIndex(z.pg, c.pages.length); if (i < 0) continue;
            const o = await readZone(await loadSrc(c, i), k, z), v = o.v;
            if (blank(v)) { r.skipped.push({ id: y.id, k, why: 'لم تُقرأ قيمة واضحة في المكان المحفوظ، فبقيت كما هي' }); continue; }
            // اقتراح فقط: لا يتغير شيء حتى يختار المستخدم التعديلات ويضغط «طبّق المحدد»
            if (String(v) !== String(y[k] ?? '')) r.changes.push({ cid: y.id + ':' + k, id: y.id, k, from: y[k], to: v, z: { pg: z.pg, x: o.r.x, y: o.r.y, w: o.r.w, h: o.r.h }, pg: i, on: true });
            else r.same.push({ id: y.id, k, z: { pg: z.pg, x: o.r.x, y: o.r.y, w: o.r.w, h: o.r.h } });
          }
          if (c.pdf) try { c.pdf.destroy(); } catch { }
        }
      } catch (e) { console.warn(e); r.skipped.push({ id: y.id, k: Object.keys(T.fields)[0], why: 'تعذّرت قراءتها' }); }
      r.done++; if (rrS[id] === r) draw();
    }
    // الخانات التي قرأها القالب بنفس قيمتها: نحفظ مكانها فقط (لا تغيير في القيم)
    r.same.forEach(o => { const y = list.find(q => q.id === o.id); if (!y) return; (y.zrect = y.zrect || {})[o.k] = o.z; (y.zsrc = y.zsrc || {})[o.k] = y.zsrc[o.k] === 'new' ? 'new' : 'tpl'; });
    r.state = r.changes.length ? 'pick' : 'done'; save(); draw();
    toast(r.changes.length ? `اقتُرح ${r.changes.length} تعديلًا: اختر ما تريد تطبيقه` : 'انتهت إعادة القراءة ولم تتغير البيانات');
  }
  function applyPicked(id) {
    const r = rrS[id]; if (!r || r.state !== 'pick') return;
    const on = r.changes.filter(c => c.on);
    on.forEach(c => { const y = list.find(q => q.id === c.id); if (!y) return; y[c.k] = c.to; (y.zsrc = y.zsrc || {})[c.k] = 'new'; (y.zrect = y.zrect || {})[c.k] = c.z; });
    r.applied = on; r.state = 'done'; save(); draw();
    toast(on.length ? `طُبّق ${on.length} من ${r.changes.length} تعديل` : 'لم يُطبّق أي تعديل');
  }
  // مقتطع خانة من صفحة الفاتورة
  async function cropChange(cv, c, maxW) {
    const y = list.find(q => q.id === c.id); if (!y) return;
    const pages = await rvLoadPages(y), u = pages[c.pg]; if (!u) return;
    const im = await loadPageImg(u); if (!im || !cv.isConnected) return;
    const W = im.naturalWidth, H = im.naturalHeight, b = c.z, px = 0.012, py = 0.006;
    const sx = Math.max(0, b.x - px) * W, sy = Math.max(0, b.y - py) * H, sw = Math.min(W - sx, (b.w + 2 * px) * W), sh = Math.min(H - sy, (b.h + 2 * py) * H);
    if (sw < 2 || sh < 2) return;
    const sc = Math.min(3, maxW / sw); cv.width = Math.round(sw * sc); cv.height = Math.round(sh * sc);
    const g = cv.getContext('2d'); g.imageSmoothingQuality = 'high'; g.drawImage(im, sx, sy, sw, sh, 0, 0, cv.width, cv.height); return true;
  }
  // نافذة مراجعة كل تعديل مع ملفه
  let rvw = null;
  async function openRvw(id, i) {
    const r = rrS[id]; if (!r || r.state !== 'pick') return; const c = r.changes[i]; if (!c) return;
    rvw = { id, i }; const y = list.find(q => q.id === c.id) || {};
    $('rwT').textContent = label(c.k); $('rwS').textContent = '📄 ' + (y.file || '');
    $('rwO').textContent = shown(c.k, c.from); $('rwN').textContent = shown(c.k, c.to);
    $('rwA').setAttribute('aria-pressed', c.on); $('rwR').setAttribute('aria-pressed', !c.on);
    $('rwPos').textContent = `${i + 1} من ${r.changes.length}`; $('rwPrev').disabled = i === 0; $('rwNext').textContent = i === r.changes.length - 1 ? 'إنهاء المراجعة' : 'التالي ←';
    const h = $('rwH'); h.style.left = c.z.x * 100 + '%'; h.style.top = c.z.y * 100 + '%'; h.style.width = c.z.w * 100 + '%'; h.style.height = c.z.h * 100 + '%';
    const img = $('rwImg'), cv = $('rwC'); img.removeAttribute('src'); img.parentNode.hidden = true; cv.parentNode.hidden = true;
    $('rw').hidden = false; document.body.style.overflow = 'hidden'; $('rwA').focus();
    cv.width = 1; cv.height = 1; cropChange(cv, c, 640).then(ok => { if (ok && rvw && rvw.i === i) cv.parentNode.hidden = false; });
    const pages = await rvLoadPages(y); if (rvw && rvw.i === i && pages[c.pg]) { img.onload = () => { img.parentNode.hidden = false; }; img.src = pages[c.pg]; }
  }
  const closeRvw = () => { $('rw').hidden = true; document.body.style.overflow = ''; const id = rvw && rvw.id; rvw = null; draw(); const b = id && document.querySelector(`[data-rrall="${CSS.escape(id)}"]`); if (b) b.scrollIntoView({ block: 'center' }); };
  const stepRvw = d => { const r = rvw && rrS[rvw.id]; if (!r) return closeRvw(); const n = rvw.i + d; if (n >= r.changes.length) return closeRvw(); openRvw(rvw.id, Math.max(0, n)); };
  $('rwA').onclick = () => { const r = rrS[rvw.id]; r.changes[rvw.i].on = true; stepRvw(1); };
  $('rwR').onclick = () => { const r = rrS[rvw.id]; r.changes[rvw.i].on = false; stepRvw(1); };
  $('rwPrev').onclick = () => stepRvw(-1); $('rwNext').onclick = () => stepRvw(1); $('rwX').onclick = closeRvw;
  $('rw').addEventListener('click', e => { if (e.target === $('rw')) closeRvw(); });
  document.addEventListener('keydown', e => { if (e.key === 'Escape' && !$('rw').hidden) closeRvw(); });
  const rrFocus = sel => { const n = document.querySelector(sel); if (n) n.focus({ preventScroll: true }); };
  document.addEventListener('change', e => {
    const t = e.target, d = t.dataset;
    if (d.rron) { const [id, cid] = d.rron.split('|'), r = rrS[id], c = r && r.changes.find(q => q.cid === cid); if (!c) return; c.on = t.checked; draw(); rrFocus(`[data-rron="${CSS.escape(d.rron)}"]`); }
    if (d.rrx) { const [id, xid] = d.rrx.split('|'), r = rrS[id]; if (!r) return; r.changes.filter(c => c.id === xid).forEach(c => c.on = t.checked); draw(); rrFocus(`[data-rrx="${CSS.escape(d.rrx)}"]`); }
  });
  document.addEventListener('click', e => {
    const b = e.target.closest('button'); if (!b) return; const d = b.dataset;
    if (d.rrk) { const [id, k] = d.rrk.split('|'), r = rrS[id]; if (!r) return; const a = r.changes.filter(c => c.k === k), v = !a.every(c => c.on); a.forEach(c => c.on = v); draw(); rrFocus(`[data-rrk="${CSS.escape(d.rrk)}"]`); }
    if (d.rrall) { const r = rrS[d.rrall]; if (r) { r.changes.forEach(c => c.on = true); draw(); rrFocus(`[data-rrall="${CSS.escape(d.rrall)}"]`); } }
    if (d.rrnone) { const r = rrS[d.rrnone]; if (r) { r.changes.forEach(c => c.on = false); draw(); rrFocus(`[data-rrnone="${CSS.escape(d.rrnone)}"]`); } }
    if (d.rrrev) { const [id, cid] = d.rrrev.split('|'), r = rrS[id]; if (r) openRvw(id, r.changes.findIndex(c => c.cid === cid)); }
    if (d.rrrevall) openRvw(d.rrrevall, 0);
    if (d.rrapply) applyPicked(d.rrapply);
    if (d.notdup) { const k = d.notdup; list.forEach(y => { if (dupKey(y) === k) y.notDup = k; }); save(); draw(); toast('عُلّمت «ليست مكررة». إن تغيّر الرقم أو المورد يعود الفحص تلقائيًا'); }
  });
  function undoRerun(id) {
    const r = rrS[id]; if (!r || r.state !== 'done') return;
    r.before.forEach(b => { const y = list.find(q => q.id === b.id); if (!y) return; F.forEach(([k]) => { y[k] = b.vals[k]; }); y.zsrc = b.zsrc; y.zrect = b.zrect; });
    delete rrS[id]; save(); draw(); toast('أُعيدت الفواتير كما كانت قبل التطبيق');
  }

  // ---------- مزامنة قوالب الموردين مع Google Sheet (ورقة VendorTemplates) ----------
  // رابط الشيت من config.js، والبريد والرمز يُدخلهما المستخدم مرة واحدة (نفس الربط في النسخة الكاملة)
  const GKEY = 'invoice-reader-gsheet-v1', ZPK = 'invoice-simple-zones-pending-v1';
  const GURL = String((window.APP_CONFIG || {}).gsheetUrl || '').trim();
  let gs = null; try { gs = JSON.parse(localStorage.getItem(GKEY)); } catch { }
  if (!gs || !gs.email || !gs.token || !GURL) gs = null;
  let zpend = {}; try { zpend = JSON.parse(localStorage.getItem(ZPK)) || {}; } catch { }
  const zst = { busy: false, err: '', at: '' };
  let zTimer = 0;
  function zMark(k) { if (!k) return; zpend[k] = 1; try { localStorage.setItem(ZPK, JSON.stringify(zpend)); } catch { } clearTimeout(zTimer); if (gs) zTimer = setTimeout(zSync, 8000); drawSync(); }
  async function gsCall(cfg, body) {
    const bad = 'رد غير متوقع من الإقرار. تأكد أن Apps Script حُدّث بالنسخة الجديدة';
    const j = await gsPost(body || { action: 'zonesGet' }, { cfg, bad });
    if (!j.ok) throw new Error(j.error || 'تعذّر الاتصال بالإقرار');
    if (!j.zones) throw new Error('الإقرار لا يدعم القوالب بعد: حدّث كود Apps Script وانشر نسخة جديدة');
    return j;
  }
  function zMerge(j) { // يدمج القوالب: الأحدث يفوز، والتعديلات المحلية غير المرسلة لها الأولوية
    const put = {}, R = j.zones || {}, Dl = j.deleted || {};
    for (const k in Dl) if (zones[k] && !zpend[k] && (zones[k].at || '') <= (Dl[k] || '')) delete zones[k];
    for (const k in R) { if (zpend[k]) continue; if (!zones[k] || (R[k].at || '') > (zones[k].at || '')) {
      const old = zones[k]; zones[k] = R[k];
      if (old) for (const f in R[k].fields || {}) { const a = old.fields && old.fields[f], b = R[k].fields[f]; if (a && a.a && !b.a && Math.abs(a.x - b.x) < 1e-3 && Math.abs(a.y - b.y) < 1e-3) b.a = a.a; } } }
    for (const k in zones) if (!R[k] || zpend[k]) put[k] = zones[k];
    for (const k in zpend) if (!(k in put)) put[k] = zones[k] || null;
    return put;
  }
  async function zSync() {
    if (!gs || zst.busy) return; clearTimeout(zTimer);
    zst.busy = true; zst.err = ''; drawSync();
    try {
      const sent = { ...zpend };
      let j = await gsCall(gs);
      srvVer(j.ver);
      if (j.ai === false) ai.state = 'nokey'; else if (j.ai === undefined) ai.state = 'old'; else if (ai.state === 'nokey' || ai.state === 'old') ai.state = '';
      const put = zMerge(j); zIn();
      if (Object.keys(put).length) j = await gsCall(gs, { action: 'zones', put: Object.fromEntries(Object.entries(put).map(([k, t]) => [k, zOut(t)])) });
      for (const k in sent) delete zpend[k];
      try { localStorage.setItem(ZPK, JSON.stringify(zpend)); } catch { }
      saveZones(); zst.at = new Date().toLocaleTimeString('ar-SA-u-nu-latn', { hour: 'numeric', minute: '2-digit' });
    } catch (e) { console.warn(e); zst.err = (e && e.message) || 'تعذّر الاتصال بالإقرار'; }
    zst.busy = false; draw();
    if (Object.keys(zpend).length && !zst.err) { clearTimeout(zTimer); zTimer = setTimeout(zSync, 3000); }
  }
  function drawSync() {
    aiLine();
    const b = $('zSync'); if (!b) return;
    if (!GURL) { b.innerHTML = ''; return; }
    const n = Object.keys(zpend).length;
    if (!gs) {
      if (b.querySelector('form')) return; // لا نمسح ما يكتبه المستخدم
      b.innerHTML = `<p><b>القوالب محفوظة في هذا المتصفح فقط.</b> اربط التطبيق بالإقرار لتُحفظ القوالب دائمًا وتظهر على كل أجهزتك، ولتتمكن من إرسال الفواتير إلى الإقرار، وللقراءة السحابية الأسرع والأدق.</p>
        <form id="zsForm" class="zsform"><input id="zsEmail" type="email" autocomplete="email" placeholder="البريد الإلكتروني" required><input id="zsToken" autocomplete="off" placeholder="رمز الدخول" required><button class="primary" id="zsGo">ربط بالإقرار</button></form>
        <small>البريد والرمز من قائمة «قارئ الفواتير» ← «إضافة مستخدم مسموح له» في الإقرار.</small>`;
      return;
    }
    b.innerHTML = `<p class="zson">☁️ <b>القوالب محفوظة في الإقرار</b> باسم ${esc(gs.email)}${zst.busy ? ' · جارٍ المزامنة…' : zst.err ? '' : zst.at ? ' · آخر مزامنة ' + esc(zst.at) : ''}${n && !zst.busy ? ` · ${n} تعديل بانتظار الإرسال` : ''}</p>
      ${zst.err ? `<p class="zserr" role="alert">تعذّرت المزامنة: ${esc(zst.err)}. القوالب باقية في هذا المتصفح وستُرسل لاحقًا.</p>` : ''}
      <div class="zbtns"><button type="button" id="zsNow"${zst.busy ? ' disabled' : ''}>🔄 مزامنة الآن</button><button type="button" id="zsOff">إلغاء الربط</button></div>
      ${aiHtml()}`;
  }
  function aiLine() {
    const l = $('aiLine'); if (!l) return;
    if (!GURL || !gs) { l.hidden = true; return; }
    l.hidden = false;
    const bad = ['nokey', 'old', 'badkey', 'limit'].includes(ai.state);
    l.innerHTML = `✨ الذكاء الاصطناعي: <b>${AI_MN[ai.mode]}</b>${bad ? ' (غير متاح الآن)' : ''}. ${ai.mode === 'all' ? 'كل فاتورة تمر به (أبطأ).' : 'الفواتير تُقرأ داخل الجهاز بالقوالب.'}` + '<button type="button" id="aiSet">الإعداد</button>';
  }
  function aiHtml() {
    const O = [['ask', 'موصى به · الأسرع', 'تُقرأ الفواتير داخل الجهاز بالقوالب ورمز QR. تضغط «✨ اقرأها بالذكاء الاصطناعي» للفاتورة الصعبة فقط، فتبقى الحصة المجانية لها.'],
      ['miss', '', 'بعد القراءة داخل الجهاز، إن بقيت خانة إلزامية فارغة (رقم الفاتورة، التاريخ، الإجمالي، الضريبة، المورد، الرقم الضريبي) تُرسل تلك الفاتورة وحدها للذكاء في الخلفية.'],
      ['all', 'أبطأ', 'كل فاتورة تمر بالذكاء الاصطناعي. أدق للفواتير بلا باركود، لكنها تنتظر ردًا لكل فاتورة وتستهلك الحصة أسرع.']];
    const tog = `<p><b>متى يُستعمل الذكاء الاصطناعي (Gemini المجاني)؟</b></p><div class="aimode" role="radiogroup">${O.map(([k, tag, d]) => `<label><input type="radio" name="aimode" value="${k}"${ai.mode === k ? ' checked' : ''}><span><b>${AI_MN[k]}</b>${tag ? ` <small style="display:inline">· ${tag}</small>` : ''}<small>${d}</small></span></label>`).join('')}</div>
      <small>في كل الحالات: زر «✨ اقرأها بالذكاء الاصطناعي» لكل فاتورة في صفحة المراجعة، وزر «✨ حسّن القالب بالذكاء الاصطناعي» في معالج قالب المورد. رمز QR يبقى الأدق ولا يغيّر الذكاء قيمه.</small>`;
    const msg = {
      nokey: 'القراءة السحابية غير مفعلة في الإقرار بعد. ضع مفتاح Gemini المجاني هنا مرة واحدة.',
      old: 'لتفعيل القراءة السحابية: حدّث كود Apps Script في الإقرار بالنسخة الجديدة وانشر نسخة جديدة.',
      badkey: 'مفتاح Gemini المحفوظ في الإقرار مرفوض. ضع مفتاحًا جديدًا هنا.',
      limit: 'انتهت الحصة المجانية مؤقتًا. الفواتير تُقرأ داخل المتصفح الآن، وتعود القراءة السحابية بعد دقيقة.'
    }[ai.state];
    return `<div class="aibox">${tog}${!msg && ai.n ? `<p>قُرئت بالذكاء الاصطناعي ${ai.n} فاتورة منذ فتح التطبيق.</p>` : ''}
      ${msg ? `<p class="zserr">${esc(msg)}</p>` : ''}
      ${ai.state === 'nokey' || ai.state === 'badkey' ? `<form id="aiKeyForm" class="zsform"><input id="aiKey" type="password" autocomplete="off" placeholder="مفتاح Gemini (يبدأ بـ AQ. أو AIza)" required><button class="primary" id="aiKeyGo">حفظ المفتاح في الإقرار</button></form>
      <small>يُحفظ المفتاح داخل الإقرار فقط ولا يبقى في هذا المتصفح. المفتاح المجاني من aistudio.google.com/apikey.</small>` : ''}
      <small>تُرسل صور الفواتير إلى Google Gemini (المستوى المجاني) لقراءتها. في المستوى المجاني قد تستخدم Google المحتوى لتحسين خدماتها، فاختر «عند الطلب فقط» ولا تضغط الزر إن كانت الفاتورة سرية.</small></div>`;
  }
  document.addEventListener('change', e => { if (e.target.name !== 'aimode') return; ai.mode = e.target.value; if (ai.state !== 'ok') ai.state = ''; ai.pauseUntil = 0; try { localStorage.setItem(AIM, ai.mode); } catch { } drawSync(); zxDraw(); toast('✨ الذكاء الاصطناعي: ' + AI_MN[ai.mode]); });
  document.addEventListener('submit', async e => {
    if (e.target.id !== 'aiKeyForm' || !gs) return; e.preventDefault();
    const key = $('aiKey').value.trim(), go = $('aiKeyGo'); if (!key) return;
    go.disabled = true; go.textContent = 'جارٍ الحفظ والاختبار…';
    try {
      const j = await gsPost({ action: 'setAiKey', key });
      if (j.ok && j.model) { ai.state = 'ok'; ai.pauseUntil = 0; drawSync(); toast('تم حفظ المفتاح ويعمل ✓'); return; }
      if (j.ok) { ai.state = 'old'; drawSync(); toast('حدّث كود Apps Script في الإقرار أولًا'); return; }
      toast(j.error || 'تعذّر حفظ المفتاح');
    } catch (er) { toast('تعذّر الاتصال بالإقرار'); }
    const g = $('aiKeyGo'); if (g) { g.disabled = false; g.textContent = 'حفظ المفتاح في الإقرار'; }
  });
  // الربط بالإقرار: التحقق من البريد والرمز في الإقرار أولًا، ثم حفظهما على الجهاز
  async function lnkDo(email, token) {
    await gsCall({ email, token }); gs = { url: GURL, email, token }; try { localStorage.setItem(GKEY, JSON.stringify(gs)); } catch { }
    $('zSync').innerHTML = ''; toast('تم الربط بالإقرار ✓'); zSync();
    if (curTab === 'd') loadTab('d', true); else if (curTab === 's') loadTab('s', true);
  }
  // نافذة الربط: تفتح من أي مكان يحتاج الربط بلا رمز القوالب (كان النموذج داخل تبويب «الموردون والقوالب» المقفل فقط)
  function lnkOpen() {
    if (!GURL) { toast('رابط الإقرار غير مضبوط في التطبيق'); return; }
    const d = $('lnkDlg'); $('lnkE').hidden = true; if (!d.open) d.showModal(); setTimeout(() => $('lnkEmail').focus(), 50);
  }
  $('lnkNo').onclick = () => $('lnkDlg').close();
  $('lnkForm').addEventListener('submit', async e => {
    e.preventDefault(); const go = $('lnkGo'), er = $('lnkE'); if (go.disabled) return;
    const email = $('lnkEmail').value.trim().toLowerCase(), token = $('lnkToken').value.trim();
    er.hidden = true; go.disabled = true; go.textContent = 'جارٍ الربط…';
    try { await lnkDo(email, token); $('lnkToken').value = ''; $('lnkDlg').close(); }
    catch (x) { er.textContent = '⚠ ' + ((x && x.message) || 'تعذّر الربط'); er.hidden = false; }
    go.disabled = false; go.textContent = 'ربط بالإقرار';
  });
  document.addEventListener('submit', async e => {
    if (e.target.id !== 'zsForm') return; e.preventDefault();
    const email = $('zsEmail').value.trim().toLowerCase(), token = $('zsToken').value.trim();
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email) || !token) { toast('اكتب البريد ورمز الدخول'); return; }
    $('zsGo').disabled = true; $('zsGo').textContent = 'جارٍ الربط…';
    try { await lnkDo(email, token); }
    catch (er) { toast((er && er.message) || 'تعذّر الربط'); const g = $('zsGo'); if (g) { g.disabled = false; g.textContent = 'ربط بالإقرار'; } }
  });
  document.addEventListener('click', e => {
    const b = e.target.closest('button'); if (!b) return;
    if (b.id === 'zsNow') zSync();
    if (b.dataset.lnk) lnkOpen();
    if (b.dataset.skip) skipJob(b.dataset.skip, b.dataset.how);
    if (b.id === 'aiSet') { showTab('z'); setTimeout(() => { const x = document.querySelector('.aibox'); if (x) x.scrollIntoView({ block: 'center' }); }, 50); }

    if (b.id === 'zsOff') { const old = gs; gs = null; try { localStorage.setItem(GKEY, JSON.stringify({ url: GURL })); } catch { } drawSync();
      undoBar('أُلغي الربط مع الإقرار. القوالب باقية في هذا المتصفح', () => { gs = old; try { localStorage.setItem(GKEY, JSON.stringify(old)); } catch { } drawSync(); }, () => { }); }
  });
  if (gs) setTimeout(zSync, 1500);
  if (gs) setTimeout(supSync, 2500);
  if (gs) setTimeout(loadDeclProjects, 2000);
  // ما لم يكتمل نقله (أُغلقت الصفحة قبل النقل أو انقطع الاتصال) يُعاد تلقائيًا عند فتح التطبيق وعند عودة الإنترنت
  const resync = () => { if (!gs || !GURL) return; drvPending().catch(e => console.warn(e)); };
  setTimeout(resync, 4000); addEventListener('online', () => setTimeout(resync, 1500));
  // تخزين دائم: يطلب من المتصفح ألا يمسح بيانات التطبيق تلقائيًا (Safari على الآيباد يمسحها بعد 7 أيام بلا استخدام)
  (async () => {
    try {
      const S = navigator.storage; let kept = S && S.persisted ? await S.persisted() : false;
      if (S && S.persist && !kept) kept = await S.persist();
      const ios = /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
      const home = matchMedia('(display-mode: standalone)').matches || navigator.standalone;
      if (ios && !home && !kept && localStorage.getItem('invoice-simple-home-tip') !== '1' && list.length) {
        const t = document.createElement('div'); t.className = 'hometip'; t.setAttribute('role', 'note');
        t.innerHTML = '<span>📌 على الآيباد: أضف التطبيق إلى الشاشة الرئيسية (زر المشاركة ← «إضافة إلى الشاشة الرئيسية») حتى لا يمسح Safari الفواتير غير المعتمدة بعد 7 أيام بلا استخدام.</span><button type="button" class="ghost">فهمت</button>';
        t.querySelector('button').onclick = () => { t.remove(); try { localStorage.setItem('invoice-simple-home-tip', '1'); } catch { } };
        document.body.prepend(t);
      }
      if (S && S.estimate) { const e = await S.estimate(); if (e.quota && e.usage / e.quota > 0.8) toast('⚠ مساحة المتصفح شبه ممتلئة: أزل الفواتير المعتمدة من تبويب «المعتمدة» (🧹)'); }
    } catch (e) { console.warn(e); }
  })();

  // ---------- نقل الفواتير المعتمدة إلى الإقرار: مباشرة في InvoiceT، وتفاصيلها في «تفاصيل الفواتير» ----------
  const sentSig = x => JSON.stringify([x.invoice_number, x.invoice_date, x.total, x.tax_amount, x.vendor_name, x.vendor_tax_number, x.payment_method, x.project || '', noteOf(x), x.file || '', !!x.deletedAt, x.delReason || '']) + (x.verified ? '|v' : '');
  const sendState = x => !x.sentAt ? (x.sendErr ? 'err' : 'new') : x.sentSig === sentSig(x) ? 'ok' : 'dirty';
  // حالة نسخ ملف فاتورة «رفع جديد» إلى مجلد الوجهة (تظهر في القائمة وفي الفواتير المحذوفة)
  function copyBadge(x) {
    const d = x.drv; if (!d && !x.drvCopy && !x.drvCopyDel) return '';
    const where = 'مجلد الوجهة';
    if (x.deletedAt && (x.drvCopy || x.drvCopyDel)) return x.drvCopyDel ? `<small class="cpb rej">📁 حُذفت نسختها من ${where} (${esc(x.drvCopyDel)})، ورقمها محجوز</small>` : x.drvErr ? `<small class="cpb no">⚠ لم تُحذف نسختها من ${where} بعد: ${esc(x.drvErr)}</small>` : `<small class="cpb wait">📁 ستُحذف نسختها من ${where}</small>`;
    if (x.deletedAt) return !d ? '' : x.drvRej ? (x.drvDelSrc ? '<small class="cpb rej">🗑 حُذف الملف المصدر</small>' : '<small class="cpb rej">📁 نُقل الملف إلى «مرفوضة»</small>') : x.drvErr ? `<small class="cpb no">⚠ لم يُنقل الملف إلى «مرفوضة» بعد: ${esc(x.drvErr)}</small>` : (x.drvDelSrc ? '<small class="cpb wait">🗑 سيُحذف الملف المصدر</small>' : '<small class="cpb wait">📁 سيُنقل الملف إلى «مرفوضة»</small>');
    const c = x.drvCopy;
    if (!c) return d ? `<small class="cpb no">📁 لم يُنسخ إلى ${where} بعد (يُنسخ عند الاعتماد)</small>` : '';
    if (c.nofile) return `<small class="cpb no">⚠ لا يوجد ملف محفوظ لهذه الفاتورة في المتصفح، فاعتُمدت بلا نسخة في ${where}. أرفق ملفها ثم اعتمدها من جديد</small>`;
    const nm = `<bdi dir="ltr">${esc(c.name)}</bdi>`, ln = c.url && /^https:/.test(c.url) ? ` <a href="${esc(c.url)}" target="_blank" rel="noopener">فتح</a>` : '';
    if (!x.verified) return `<small class="cpb wait">📁 نُسخت إلى ${where} باسم ${nm}، ثم عُدّلت: اعتمدها لتحديث النسخة${ln}</small>`;
    return `<small class="cpb ok">📁 نُسخت إلى ${where} باسم ${nm}${ln}</small>`;
  }
  function sentBadge(x) {
    if (!GURL && !x.sentAt) return '';
    const st = sendState(x);
    const when = x.sentAt ? ' · ' + sentWhen(x.sentAt) : '', row = x.sentInvId ? ' · رقم ' + idT(x.sentInvId) : '';
    if (st === 'ok') return x.verified && x.sentInvId ? '' : `<small class="sb ok">✓ في الإقرار${esc(row + when)}</small>`;
    if (st === 'dirty') return `<small class="sb dirty">⟳ في الإقرار${esc(row)} ثم عُدّلت: تُحدَّث هناك عند اعتمادها</small>`;
    if (st === 'err') return `<small class="sb err">لم تُنقل إلى الإقرار: ${esc(String(x.sendErr))}</small>`;
    return '';
  }
  function sentWhen(t) { try { return new Date(t).toLocaleString('ar-SA-u-nu-latn-ca-gregory', { dateStyle: 'medium', timeStyle: 'short' }); } catch { return ''; } }
  // تُنقل المعتمدة فقط (وغير المعتمدة تبقى في التطبيق)، والمحذوفة التي نُقلت سابقًا تُحذف من الإقرار
  // ما ينتظر النقل: معتمدة جديدة أو عُدّلت (ومنها فواتير «رفع جديد» بعد نسخها، مثل تغيير المشروع)،
  // ومعتمدة سابقًا أُلغي اعتمادها (تصير «قيد المراجعة» في الإقرار)، ومحذوفة نُقلت سابقًا (تُحذف من الإقرار)
  // حذف فاتورة نُقلت إلى الإقرار بالطريقة القديمة (قبل الاعتماد عبر مجلد الوجهة) ولم يصل حذفها بعد
  const delPending = x => !!x.deletedAt && !!x.sentAt && !!x.sentInvId && !x.drv && !x.drvCopy && !x.drvCopyDel && sendState(x) === 'dirty';


  // تقرير الإرسال والنقل (يبقى ظاهرًا حتى يُغلق)
  function showRep(t, bad) {
    const b = $('gsRep'); if (!b) { toast(t); return; }
    b.hidden = false; b.classList.toggle('bad', !!bad);
    b.innerHTML = `<div class="gsrep-h"><b>${bad ? 'نتيجة النقل إلى الإقرار' : 'تم النقل إلى الإقرار'}</b><button type="button" class="ghost" id="gsRepX" aria-label="إغلاق">✕ إغلاق</button></div><div class="gsrep-b">${esc(t)}</div>`;
    $('gsRepX').onclick = () => { b.hidden = true; };
    b.scrollIntoView({ block: 'nearest', behavior: RM ? 'auto' : 'smooth' });
  }

  // إرفاق ملف لفاتورة موجودة ليس لها صورة محفوظة (لا يعيد القراءة ولا يغير البيانات)
  document.addEventListener('change', async e => {
    const inp = e.target; if (!inp.dataset || !inp.dataset.attach) return;
    const id = inp.dataset.attach, f = inp.files && inp.files[0]; inp.value = ''; if (!f) return;
    const x = list.find(y => y.id === id) || trash.find(y => y.id === id); if (!x) return;
    toast('جارٍ تجهيز صفحات الفاتورة…');
    try {
      let pg;
      if (f.type === 'application/pdf' || /\.pdf$/i.test(f.name || '')) pg = (await pdfPages(f)).pages.map(p => p.canvas);
      else { const u = URL.createObjectURL(f); try { pg = [toCanvas(await loadImg(u), 2400)]; } finally { URL.revokeObjectURL(u); } }
      const ok = await IMG.put(id, { pages: pg.map(toUrl), blob: f.size < 25e6 ? f : null });
      delete rvPages[id]; draw(); if (ok) toast('أُرفق ملف الفاتورة');
    } catch (er) { console.error(er); toast('تعذّر فتح هذا الملف'); }
  });


  // ---------- لوحة المراجعة حسب المورد (عرض مقسوم: الموردون | صورة الفاتورة | الخانات) — مناسبة للآيباد ----------
  // الخانات المرتبطة بكل ملاحظة (لتلوينها بالأحمر)
  function ipdBad(x) {
    const b = new Set();
    F.forEach(([k]) => { if (k !== 'payment_method' && blank(x[k])) b.add(k); });
    if (P.checkVat(x.vendor_tax_number) || P.blockedVat(x.vendor_tax_number)) b.add('vendor_tax_number');
    const T = +x.total, V = +x.tax_amount;
    if (!blank(x.total) && !blank(x.tax_amount) && isFinite(T) && isFinite(V) && (V >= T || (T - V > 0 && Math.abs(V - (T - V) * 0.15) > Math.max(0.05, T * 0.002)))) { b.add('total'); b.add('tax_amount'); }
    if (x.invoice_date && !/^\d{4}-\d{2}-\d{2}$/.test(x.invoice_date)) b.add('invoice_date');
    if (twinsOf(x).length) b.add('invoice_number');
    must(x).forEach(t => b.add({ 'رقم الفاتورة': 'invoice_number', 'تاريخ الفاتورة': 'invoice_date', 'مبلغ الفاتورة': 'total', 'اسم المورد': 'vendor_name' }[t] || (/الضريبة/.test(t) ? 'tax_amount' : 'vendor_tax_number')));
    if (noSup(x) && !P.blockedVat(x.vendor_tax_number)) { b.add('vendor_tax_number'); b.add('vendor_name'); } // مورد غير موجود في جدول الموردين
    return b;
  }
  // تبويبان كما في الصفحة الرئيسية: «تحت المراجعة» و«المعتمدة»، ولكل منهما فلاتره (ipd.filt)
  const IPSUB = { rev: [['', 'كل الفواتير تحت المراجعة'], ['must', '⛔ بياناتها الأساسية ناقصة'], ['iss', 'فيها ملاحظات'], ['dup', 'مكررة داخل التطبيق'], ['dupsrv', '⛔ مكررة لفاتورة في الإقرار']], ver: [['', 'كل المعتمدة'], ['pend', '⏳ بانتظار الرفع إلى الإقرار'], ['uperr', '⚠ تعذّر رفعها أو تبدو مكررة'], ['up', '☁ تم الرفع في الإقرار'], ['srvmiss', '⛔ مرفوعة لكنها غير موجودة في الإقرار'], ['nofile', 'مرفوعة بلا ملف في مجلد الوجهة']] };
  const ipdTab = x => !!x.verified === (ipd.tab === 'ver');
  const ipdShown = x => {
    if (!ipdTab(x)) return false;
    if (ipd.filt && SHOWF[ipd.filt] && !SHOWF[ipd.filt](x)) return false;
    if (!ipd.q) return true;
    const q = P.normDigits(ipd.q).toLowerCase();
    return [x.invoice_number, x.vendor_name, x.vendor_tax_number, money(x.total), x.total, x.file, x.invoice_date, x.project, projLabel(x.project)].some(v => P.normDigits(String(v ?? '')).toLowerCase().includes(q));
  };
  function ipdGroups() {
    const m = new Map(); list.forEach(x => { const k = vKey(x) || '?'; (m.get(k) || m.set(k, []).get(k)).push(x); });
    return [...m.keys()].sort(GR.vendor.order).map(k => {
      const xs = m.get(k).slice().sort((a, b) => cmpAr(dOf(a), dOf(b)) || cmpAr(invKey(a.invoice_number), invKey(b.invoice_number)));
      const vat = k.startsWith('v:') ? ((xs.find(z => vKey(z) === k) || {}).vendor_tax_number || '') : '';
      return { k, name: vendorName(k), vat, xs, shown: xs.filter(ipdShown), done: xs.filter(x => x.verified).length, bad: xs.filter(x => !x.verified && issues(x).length).length, t: xs.reduce((s, x) => s + (+x.total || 0), 0) };
    });
  }
  const ipdOrder = () => ipdGroups().flatMap(g => g.shown);
  const ipdProj = (x, cls) => { const cur = x.project || '';
    return `<select data-proj="${esc(x.id)}" id="ipf-project" class="${cls || ''}"><option value=""${cur ? '' : ' selected'}>${cur ? '✕ إلغاء الاختيار' : 'اختر المشروع'}</option>${projOpts(cur)}</select>`; };
  // اختيار المنتج أُزيل من صفحة المراجعة حسب المورد (طلب المستخدم 2026-12-11)؛ يُحدَّد من تبويب «📊 الإقرار»
  const SHARED = ['vendor_name', 'vendor_tax_number', 'payment_method', 'project'];
  // من أين جاءت القيمة: قالب المورد، أو عدّلها المستخدم، أو قُرئت من الفاتورة (رمز QR أو النص)
  function ipdSrc(x, k) { if (k === 'project') return ''; if (x.zsrc && x.zsrc[k]) return 's-tpl'; if (x.edited && x.edited[k]) return 's-man'; return blank(x[k]) ? '' : 's-doc'; }
  const tplHas = (x, k) => { const z = zoneFor(x); return !!(z && zones[z] && zones[z].fields && zones[z].fields[k]); };
  function ipdField(x, [k, lb, type], bad, many) {
    const v = x[k] ?? '', a = `data-iid="${esc(x.id)}" data-ik="${k}" id="ipf-${k}" class="${bad.has(k) ? 'bad' : ''}"${locked(x, k) ? ' readonly aria-readonly="true" title="🔒 لا يتغير بعد الرفع إلى الإقرار"' : ''}`;
    let inp;
    if (type === 'date') { const iso = /^\d{4}-\d{2}-\d{2}$/.test(v), lk = locked(x, k); // نص يُكتب بلوحة الأرقام، ومختار التاريخ يفتح فقط من زر التقويم
      inp = `<span class="dtw"><input ${a} value="${esc(iso ? v.split('-').reverse().join('/') : v)}" inputmode="numeric" dir="ltr" enterkeyhint="next" autocomplete="off" placeholder="يوم/شهر/سنة">${lk ? '' : `<span class="cal" title="اختر من التقويم"><svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true"><rect x="3" y="5" width="18" height="16" rx="2" fill="none" stroke="currentColor" stroke-width="2"/><path d="M3 10h18M8 3v4M16 3v4" stroke="currentColor" stroke-width="2"/><rect x="7" y="13" width="4" height="4" fill="currentColor"/></svg><input type="date" data-dp="${esc(x.id)}" tabindex="-1" aria-label="اختر التاريخ من التقويم" value="${esc(iso ? v : '')}"></span>`}</span>`; }
    else if (type === 'pay') inp = `<select ${a}><option value="">${blank(v) ? 'اختر طريقة الدفع' : '✕ إلغاء الاختيار'}</option>${(blank(v) || PAYS.includes(v) ? PAYS : [v, ...PAYS]).map(o => `<option${o === v ? ' selected' : ''}>${esc(o)}</option>`).join('')}</select>`;
    else if (type === 'proj') inp = ipdProj(x);
    else inp = `<input ${a} value="${esc(type === 'num' && !blank(v) && isFinite(+v) ? money(v) : v)}"${type !== 'text' ? ' inputmode="decimal" dir="ltr"' : ''} autocomplete="off" enterkeyhint="next" placeholder="${blank(v) && k !== 'payment_method' ? 'لم يُقرأ — أدخله' : ''}">`;
    const cp = '';
    const sc = ipdSrc(x, k), zb = sc ? `<em class="sic" title="${{ 's-doc': 'من الفاتورة', 's-tpl': 'من قالب المورد', 's-man': 'عدّلتها أنت' }[sc]}">${{ 's-doc': '📄', 's-tpl': '📐', 's-man': '✍️' }[sc]}</em>` : '';
    const ac = sc === 's-tpl' && zoneFor(x) ? accOf(zoneFor(x), k) : null, zw = ac && ac[1] >= 3 && ac[0] / ac[1] < 0.9 ? `<em class="sacc" title="قُرئت هذه الخانة صحيحة ${ac[0]} من ${ac[1]} مرات بقالب المورد: راجعها بعناية">⚠ ${ac[0]}/${ac[1]}</em>` : '';
    const has = tplHas(x, k), pk = one() ? (k === 'project' || locked(x, k) || x.verified ? '' : `<button type="button" class="pk1" data-pk1="${k}" aria-pressed="${ipd.p1 === k}" aria-label="حدّد مكان ${esc(lb)} على الصورة" title="حدّد مكانها على الصورة">${P1_ICON}</button>`) + wasHtml(x, k) : k === 'project' ? '' : locked(x, k) ? '<span class="pkw lk">🔒 مرفوعة في الإقرار: لا تُصحَّح</span>' : `<button type="button" class="pkw" data-pick="${esc(x.id)}" data-pk="${k}" aria-label="حدّد مكان ${esc(lb)} على صورة الفاتورة وحدّث قالب المورد">⌖ حدّد على الصورة <small title="${has ? 'مكانها محفوظ في قالب المورد' : 'مكانها غير محفوظ في القالب'}">${has ? '✓' : '○'}</small></button>`;
    return `<div class="f${k === 'vendor_name' || k === 'vendor_tax_number' ? ' w' : ''} ${sc}${x.mis && x.mis[k] ? ' mis' : ''}${k === 'tax_amount' && vatOff(x.total, x.tax_amount) ? ' vbad' : ''}"><span class="fl"><label for="ipf-${k}">${esc(lb)}</label>${zb}${zw}<span class="fsp"></span>${cp}</span>${inp}${k === 'tax_amount' && !x.verified && !locked(x, k) && taxSug(x) ? `<small class="taxsug">المقترحة 15%: <b dir="ltr">${taxSug(x)}</b> <button type="button" data-taxsug="${esc(x.id)}">استخدمها</button></small>` : ''}${misHtml(x, k)}${pk}</div>`;
  }
  function ipdVendors(G, x) { // شريط علوي: قائمة منسدلة للموردين وبجانبها قائمة منسدلة لفواتير المورد المختار
    const gk = x ? (vKey(x) || '?') : '';
    const gs = G.filter(g => g.shown.length || g.k === gk);
    if (!gs.length) return '<p class="iempty">لا توجد فواتير بهذا الاختيار.</p>';
    const g = gs.find(z => z.k === gk) || gs[0];
    const nw = y => ipd.seen && !ipd.seen.has(y.id) && y.id !== ipd.cur, nN = gs.reduce((a, z) => a + z.xs.filter(nw).length, 0); // 🆕 قُرئت أثناء المراجعة ولم تُفتح بعد
    const vo = z => `<option value="${esc(z.k)}"${z.k === g.k ? ' selected' : ''}>${z.xs.some(nw) ? '🆕 ' : ''}${z.done === z.xs.length ? '✓ ' : z.bad ? '⚠ ' : ''}${esc(z.name)} (${z.done}/${z.xs.length})</option>`;
    const io = y => `<option value="${esc(y.id)}"${y.id === ipd.cur ? ' selected' : ''}>${nw(y) ? '🆕 ' : ''}${y.verified ? '✓' : ipd.pend.has(y.id) ? '⏳' : issues(y).length ? '⚠' : '○'} ${esc(y.invoice_number || 'بدون رقم')} · ${esc(money(y.total))}</option>`;
    const iv = g.shown.some(y => y.id === ipd.cur) ? g.shown : (x ? [x] : []).concat(g.shown);
    const o = ipdOrder(), j = x ? o.indexOf(x) : -1; // سهما ‹ › بجانب الفاتورة: نفس «السابقة / التالية» أسفل اللوحة
    return `<label class="ivf ivv"><span>المورد (${gs.length}) · ✓ ${g.done} من ${g.xs.length}${g.bad ? ` · <b class="bad">${g.bad} فيها ملاحظات</b>` : ''}${nN ? ` · <b>🆕 ${nN} جديدة</b>` : ''}</span><select id="ipdVs">${gs.map(vo).join('')}</select><span class="pr"><i style="width:${g.xs.length ? g.done / g.xs.length * 100 : 0}%"></i></span></label>
      <span class="ivi"><button type="button" class="ivar" data-ipgo="-1" aria-label="الفاتورة السابقة"${j > 0 ? '' : ' disabled'}>‹</button><label class="ivf"><span>الفاتورة (${iv.length})</span><select id="ipdIs">${iv.map(io).join('')}</select></label><button type="button" class="ivar" data-ipgo="1" aria-label="الفاتورة التالية"${j >= 0 && j < o.length - 1 ? '' : ' disabled'}>›</button></span>`;
  }
  function ipdInfo(x, g) {
    const w = issues(x), ns = noSup(x) && !P.blockedVat(x.vendor_tax_number), i = g.xs.indexOf(x);
    $('ipdT').innerHTML = `<bdi dir="ltr">${esc(x.invoice_number || 'بدون رقم')}</bdi>`; // رأس اللوحة: رقم الفاتورة كبير، والموقع في سطر الملخص
    $('ipdSt').innerHTML = x.srvMerged && upl(x) ? '<span class="ipill ok">🏁 مدموجة في ExpensesT</span>' : x.srvMiss && upl(x) ? '<span class="ipill bad">⛔ ليست في الإقرار</span>' : x.verified ? (upl(x) ? '<span class="ipill ok">☁ في الإقرار</span>' : '<span class="ipill ok">✓ معتمدة · بانتظار الرفع</span>' + upNowHtml(x)) : upl(x) ? `<span class="ipill w">☁ في الإقرار${upId(x) ? ' ' + esc(idT(upId(x))) : ''} · عُدّلت</span>` : w.length ? `<span class="ipill bad">${w.length} ملاحظة</span>` : accNeed(x).length ? '<span class="ipill w">تحتاج تأكيدك</span>' : '<span class="ipill">جاهزة للاعتماد</span>';
    if (x.upQd && !upl(x)) $('ipdSt').insertAdjacentHTML('beforeend', ` <span class="ipill">⏱ في طابور الخادم</span> <button type="button" class="lnkb" data-qdpull="${esc(x.id)}">اسحبها من الطابور</button>`);
    { const vt = P.normDigits(String(x.vendor_tax_number ?? '')).trim(); // الرقم الضريبي بجانب اسم المورد في الأعلى
      $('ipdSum').innerHTML = `<span class="ipsv"><b>${esc(g.name)}</b>${vt ? ` <bdi dir="ltr" class="ipvat">${esc(vt)}</bdi>` : ''}</span><span class="ipsn"><span>الإجمالي <b dir="ltr">${esc(blank(x.total) ? '—' : money(x.total))}</b></span><span>الضريبة <b dir="ltr">${esc(blank(x.tax_amount) ? '—' : money(x.tax_amount))}</b></span><span>فاتورة ${i + 1} من ${g.xs.length} للمورد${g.xs.length > 1 ? ` · مجموعها <b dir="ltr">${esc(money(g.t))}</b>` : ''}</span><span id="ipdPos2"></span></span>`; }
    $('ipdFn').innerHTML = `<bdi>${esc(x.file || '')}</bdi>` + (x.drv ? ` <small class="drvt">☁️ من «رفع جديد»${x.drv.parts > 1 ? ` · فاتورة ${x.drv.part} من ${x.drv.parts} في الملف` : ''}</small>` : '');
    $('ipdSib').innerHTML = sibHtml(x); $('ipdSib').hidden = !$('ipdSib').innerHTML;
    $('ipdUnv').hidden = true; // التراجع عن الاعتماد صار داخل «✏️ تعديل الفاتورة»
    { // «⋯ المزيد»: المكان الوحيد للحذف في صفحة المراجعة (بعيدًا عن زر الاعتماد)
      const id = esc(x.id), canDel = !x.verified && !ipd.pend.has(x.id), canRr = !x.verified && !upl(x);
      const h = (canRr && vatShort(x.vendor_tax_number) && !noSup(x) ? `<button type="button" data-spk="${id}">🏷 غيّر المورد</button>` : '') + (canRr ? `<button type="button" data-tw="${id}">📐 ${zoneFor(x) ? 'تعديل قالب هذا المورد' : 'إنشاء قالب لهذا المورد'}</button>` : '') + (canRr ? `<button type="button" data-reread="${id}"${live[x.id] ? ' disabled' : ''}>🔄 إعادة القراءة من الملف</button>` : '') + (one() && canRr && zoneFor(x) ? '<button type="button" data-aitpl="1">✨ تحديث أماكن القالب بالذكاء</button>' : '') + (canDel ? (canRr ? '<hr>' : '') + '<button type="button" class="del" id="ipdRej">🗑 حذف الفاتورة…</button>' : '');
      const m = $('ipdMore'); if ($('ipdMoreP').dataset.h !== h) { $('ipdMoreP').innerHTML = h; $('ipdMoreP').dataset.h = h; } m.hidden = !h; if (!h) m.open = false; }
    const rj = ipd.rej === x.id; $('ipdDel').hidden = !rj; $('ipd').classList.toggle('rejon', rj);
    if (rj) { if (!$('ipdDelB').firstChild || $('ipdDelB').dataset.id !== x.id) { $('ipdDelB').innerHTML = delHtml(x); $('ipdDelB').dataset.id = x.id; } } else if ($('ipdDelB').firstChild) { $('ipdDelB').innerHTML = ''; $('ipdDelB').dataset.id = ''; }
    $('ipdW').innerHTML = (w.length ? `<ul class="warn">${w.map(t => `<li>${esc(t)}</li>`).join('')}</ul>` : '<p class="okline">✓ البيانات الأساسية مكتملة</p>') + (ns ? `<p class="nosupline">⚠ مورد غير موجود في جدول الموردين</p>` : '') + (x.vNote ? `<p class="vnote">${esc(x.vNote)}</p>` : '') + (dupLive(x) ? `<p class="dupn">⛔ مكررة للفاتورة رقم ${esc(dupLive(x).ids.join('، '))} في الإقرار، فلا يمكن اعتمادها. <button type="button" data-dupshow="${esc(x.id)}">عرض الأصلية</button></p>` : '') + dupAppHtml(x).replace(/<button type="button" data-openipd[^>]*>[^<]*<\/button>/, '').replace(/<button type="button" class="del"[^>]*>[^<]*<\/button>/, '') + rrHtml(x);
    { const h = (tw.snap && tw.id && tw.id !== x.id ? `<p class="vkwarn">📐 تعديل قالب لم يُحفظ بعد. <button type="button" data-twback="1">عودة إليه</button> <button type="button" id="twCancel">✕ إلغاء</button></p>` : '') + (x.fpKey && x.fpWhy === 'fp' && zones[x.fpKey] ? `<p class="fphit">🔎 تعرّف التطبيق على المورد من بصمته «${esc((zones[x.fpKey].meta || {}).fp || '')}». <button type="button" data-spk="${esc(x.id)}">غيّر المورد</button></p>` : '') + (x.vkWarn && !x.verified ? `<p class="vkwarn">⚠ ${esc(x.vkWarn)}</p>` : '') + (x.taxCalc && !(x.edited && x.edited.tax_amount) && !x.verified ? '<p class="fphit">🧮 الضريبة محسوبة 15% من الإجمالي حسب قالب المورد: تأكد أنها تطابق الفاتورة.</p>' : '') + (tw.id === x.id ? '' : ''+ (!x.verified && !upl(x) && (x.noQr || !vatShort(x.vendor_tax_number) || noSup(x)) ? `<p class="spkline">${x.noQr ? 'لا يوجد رمز QR في هذه الفاتورة.' : 'المورد غير معروف.'} <button type="button" data-spk="${esc(x.id)}">🏷 من المورد؟</button></p>` : '') + (x.spl && spWhy(x.spl.o) ? spRowHtml({ o: x.spl.o, why: spWhy(x.spl.o), ps: spParts(x.spl.o) }) : '') ); if ($('ipdHint').dataset.h !== h) { $('ipdHint').innerHTML = h; $('ipdHint').dataset.h = h; } }
    { const el = $('ipdTw'); if (el && document.activeElement !== $('twFp')) { const h = twHtml(x); if (el.dataset.h !== h) { el.innerHTML = h; el.dataset.h = h; } el.hidden = !h; } }
    $('ipdD').innerHTML = drvHtml(x) + (live[x.id] ? '<p class="iprr">⏳ جارٍ إعادة القراءة…</p>' : ''); // زر إعادة القراءة في «⋯ المزيد» فقط
    { const o = ipdOrder(), j = o.indexOf(x), pv = o[j - 1], nx = o[j + 1], nm = y => esc(String(regOf(y) || y.vendor_name || 'بدون مورد').slice(0, 26)); // التنقل: الموقع «n من N» واسم مورد الفاتورة التالية
      $('ipdPrev').disabled = !pv; $('ipdNx').disabled = !nx;
      $('ipdPrev').innerHTML = `→ السابقة${pv ? `<small>${nm(pv)}</small>` : ''}`;
      $('ipdNx').innerHTML = `التالية ←<small>${nx ? nm(nx) : 'لا توجد'}</small>`;
      $('ipdPos').textContent = j >= 0 ? `${j + 1} من ${o.length}` : ''; if (j >= 0 && o.length > 1 && $('ipdPos2')) $('ipdPos2').textContent = `${j + 1} من ${o.length} في القائمة`; }
    const b = $('ipdOk'); ipd.armed = false; b.classList.remove('arm');
    const more = ipdLeft(x); // الزر الأخضر يعمل فقط إن بقيت فواتير للمراجعة (أو تحذير مكررة ينتظر «إنهاء»)
    b.disabled = x.verified && !more && !r0dup(x);
    const incomplete = !x.verified && issues(x).length > 0; b.classList.toggle('warn', incomplete); // لون أصفر من البداية إن كانت بياناتها ناقصة
    if (ipd.pend.has(x.id)) { b.disabled = true; b.classList.remove('warn'); b.textContent = '⏳ جارٍ النسخ…'; }
    else b.textContent = !x.verified ? (must(x).includes(DUP_M) ? '⛔ مكررة: عدّلها أو احذفها' : must(x).length ? '⛔ بياناتها الأساسية ناقصة' : accNeed(x).length ? `⚠ أكّد ${accNeed(x).length === 1 ? 'خانة واحدة' : accNeed(x).length === 2 ? 'خانتين' : accNeed(x).length + ' خانات'} أولًا` : incomplete ? '⚠ فيها ملاحظات: اعتمد البيانات؟' : '✓ اعتمد البيانات؟') : more ? '✓ معتمدة' : r0dup(x) ? '✓ إنهاء والعودة للقائمة' : '✓ لا توجد فواتير أخرى';
    const bad = ipdBad(x); F.forEach(([k]) => { const el = $('ipf-' + k); if (el) el.classList.toggle('bad', bad.has(k)); });
    { const el = $('ipf-vendor_tax_number'); if (el) { let n = el.parentNode.querySelector('.ipfnote'); const on = noSup(x) && !P.blockedVat(x.vendor_tax_number); // ملاحظة قصيرة تحت خانة الرقم الضريبي
      if (on && !n) { n = document.createElement('small'); n.className = 'ipfnote'; n.textContent = '⚠ غير موجود في جدول الموردين'; el.insertAdjacentElement('afterend', n); } else if (!on && n) n.remove(); } }
    { const el = $('ipf-vendor_name'); if (el) { let n = el.parentNode.querySelector('.ipfnm'); const h = (noSup(x) ? '' : nameDiffHtml(x)) + softHtml(x);
      if (h && !n) { n = document.createElement('div'); n.className = 'ipfnm'; el.insertAdjacentElement('afterend', n); } if (n) { if (h) n.innerHTML = h; else n.remove(); } } }
  }
  function ipdSetTab(t) { ipd.tab = t; ipd.filt = ''; const x = list.find(y => y.id === ipd.cur); if (x && !ipdShown(x)) ipd.cur = null; ipdDraw(); }
  function ipdTabsDraw() {
    $('ipd').querySelectorAll('[data-ipt]').forEach(z => z.setAttribute('aria-pressed', z.dataset.ipt === ipd.tab));
    const nv = list.filter(y => y.verified).length; $('ipdRn').textContent = `(${list.length - nv})`; $('ipdVn').textContent = `(${nv})`;
    const P0 = list.filter(ipdTab), opts = IPSUB[ipd.tab].map(([k, t]) => [k, t, k ? P0.filter(y => SHOWF[k](y)).length : P0.length]).filter(([k, , n]) => !k || n || k === ipd.filt);
    const s = $('ipdSub'), h = opts.map(([k, t, n]) => `<option value="${k}"${k === ipd.filt ? ' selected' : ''}>${esc(t)} (${n})</option>`).join('');
    if (s.dataset.h !== h) { s.innerHTML = h; s.dataset.h = h; }
  }
  function ipdDraw(bg) {
    if (ipd.mute) return; // تعديل خانة من شاشة المراجعة بعد التصوير: صفحة المراجعة مغلقة فلا تُرسم
    ipdTabsDraw();
    if (ipd.cur && !list.some(x => x.id === ipd.cur)) ipd.cur = null;
    if (!ipd.cur) { const o = ipdOrder(); const n = o.find(x => !x.verified) || o[0]; ipd.cur = n ? n.id : null; ipd.k = ''; }
    const G = ipdGroups(), x = ipd.cur && list.find(y => y.id === ipd.cur); if (x && ipd.seen) ipd.seen.add(x.id);
    { const fe = document.activeElement; // تحديث من الخلفية وأنت تكتب أو تختار: لا نلمس الخانات ولا القوائم ولا الصورة، ونكمل بعد خروجك من الخانة
      if (bg && x && ipd.fid === x.id && fe && fe !== document.body && $('ipd').contains(fe) && fe.matches('input:not([type=radio]):not([type=checkbox]),select,textarea') && fe.id !== 'ipdQ') { ipd.stale = true; return; } }
    const sc = $('ipdVl').scrollTop; $('ipdVl').innerHTML = ipdVendors(G, x); $('ipdVl').scrollTop = sc;
    const n = list.length, ok = list.filter(y => y.verified).length;
    $('ipdCnt').textContent = ''; // العدد صار على التبويبين
    $('ipdMain').hidden = !x; $('ipdNone').hidden = !!x;
    if (!x) { $('ipdNone').textContent = list.length ? (ipd.filt ? 'لا توجد فواتير بهذا الاختيار.' : ipd.tab === 'ver' ? 'لا توجد فواتير معتمدة تنتظر الرفع. الفواتير المرفوعة تُحذف من الجهاز وتجدها في «📊 في الإقرار».' : 'لا توجد فواتير تحت المراجعة. كلها معتمدة ✓') : 'لا توجد فواتير بعد. ارفع فواتير ثم افتح اللوحة.'; if (ipd.v) { ipd.v.ro.disconnect(); ipd.v = null; } ipd.vid = null; return; }
    ipd.stale = false;
    const dirty = ipd.fid === x.id ? [...$('ipdF').querySelectorAll('input[data-ik]')].filter(i => !i.readOnly && i.value !== i.defaultValue).map(i => [i.id, i.value, i.defaultValue, i.selectionStart, i.selectionEnd]) : []; // ما كتبته ولم يُحفظ بعد لا يضيع
    const g = G.find(z => z.k === (vKey(x) || '?')), bad = ipdBad(x), act = document.activeElement && document.activeElement.id && document.activeElement.id.startsWith('ipf-') ? document.activeElement.id : '';
    const Fx = Object.fromEntries(F.map(f => [f[0], f])), many = g.xs.length > 1, f1 = k => ipdField(x, k === 'project' ? ['project', 'المشروع', 'proj'] : Fx[k], bad, many);
    $('ipdF').innerHTML = (x.srvMiss && upl(x) ? missNote(x) : '') + (!x.verified && upl(x) && !x.srvMiss ? `<p class="edt ipro">☁ هذه الفاتورة مرفوعة في الإقرار${upId(x) ? ' برقم ' + esc(idT(upId(x))) : ''}، ثم أُلغي اعتمادها للتعديل. سجلها باقٍ في الإقرار كما هو حتى تضغط «اعتمد البيانات؟» فيُحدَّث نفس السجل. رقم الفاتورة والمورد وتاريخها لا تتغير بعد الرفع. ${wdBtn(x)}</p>` : '') + (x.verified ? (pendUp(x) ? `<p class="edt ipro">✓ معتمدة · بانتظار الرفع إلى الإقرار. <button type="button" data-ver="${esc(x.id)}" data-v="0">${one() ? '✏️ تعديل الفاتورة' : '↩ تراجع عن الاعتماد للتعديل'}</button></p>` : x.srvMiss ? '' : `<p class="edt ipro">☁ مرفوعة في الإقرار${upId(x) ? ' برقم ' + esc(idT(upId(x))) : ''}: خاناتها للقراءة فقط. <button type="button" data-ipedit="${esc(x.id)}">✏️ تعديل الفاتورة</button> ${wdBtn(x)}</p>`) + '<fieldset class="ro" disabled>' : '') + f1('vendor_name') + f1('vendor_tax_number') + f1('invoice_number') + f1('invoice_date') + f1('total') + f1('tax_amount') + f1('payment_method') + f1('project') + (x.verified ? '</fieldset>' : '') + (many && !x.verified ? `<p class="cpline"><button type="button" data-ipcpall="1">⧉ نسخ المورد والدفع والمشروع لكل فواتير المورد</button></p>` : '');
    ipd.fid = x.id; dirty.forEach(([id, v, d0, a, b]) => { const el = $(id); if (el && el.defaultValue === d0) { el.value = v; } });
    ipdInfo(x, g);
    accDraw(x);
    { const ks = mfKeys(x); $('ipdMf').innerHTML = (!x.verified && ks.length ? `<button type="button" class="mfgo" id="mfGo">✍️ أكمل الخانات الناقصة (${ks.length})</button>` : '')
      + (!x.verified && !upl(x) && !one() ? `<span class="ipas">${gs && GURL ? `<button type="button" class="aigo" id="aiGo" title="اقرأها بالذكاء الاصطناعي: للفاتورة الصعبة فقط"${ai1.has(x.id) ? ' disabled' : ''}>${ai1.has(x.id) ? '⏳ جارٍ القراءة…' : '✨ بالذكاء'}</button>` : ''}<button type="button" class="twgo" data-tw="${esc(x.id)}">${zoneFor(x) ? '📐 تعديل القالب<small>لهذا المورد قالب محفوظ</small>' : '📐 إنشاء قالب<small>لا يوجد قالب لهذا المورد</small>'}</button></span>` : ''); }
    $('ipdAi1').innerHTML = one() && !x.verified && !upl(x) && gs && GURL ? `<button type="button" class="aigo" id="aiGo" title="اقرأها بالذكاء الاصطناعي: للفاتورة الصعبة فقط"${ai1.has(x.id) ? ' disabled' : ''}>${ai1.has(x.id) ? '⏳ جارٍ القراءة…' : '✨ بالذكاء'}</button>` : '';
    $('ipd').classList.toggle('ro1', one() && !!x.verified); if (one()) $('ipdHd').textContent = x.verified ? 'اضغط أي قيمة لترى مكانها في الفاتورة' : 'اضغط خانة لترى مكانها وتصحّحها، أو زر التحديد بجانبها لقراءتها من الصورة';
    { const n = F.filter(([k]) => tplHas(x, k)).length, s = $('ipdTcS'); $('ipdTcN').textContent = `(${n}/${F.length})`;
      s.textContent = n ? `✓ يعرف التطبيق مكان ${n} من ${F.length} خانات لهذا المورد، وتُقرأ بها فواتيره القادمة.` : 'لا يعرف التطبيق بعد أماكن الخانات لهذا المورد. استخدم «تصحيح» أو «اقتراح ذكي».'; s.className = 'iptst' + (n ? '' : ' no');
      $('ipdTcC').innerHTML = F.map(([k, lb]) => `<span class="${tplHas(x, k) ? 'y' : ''}">${tplHas(x, k) ? '✓' : '○'} ${esc(lb)}</span>`).join(''); }
    ipdPane();
    if (ipd.vid !== x.id) { p1End(); if (ipd.v) ipd.v.ro.disconnect(); ipd.vid = x.id; if (ipd.k) rv.cur[x.id] = ipd.k; else delete rv.cur[x.id];
      const fnEl = $('ipdFn'); $('ipdMain').querySelector('.iphd').prepend(fnEl); // اسم الملف يُنقل إلى شريط أدوات الصورة (يُعاد قبل إعادة بنائه حتى لا يضيع)
      ipd.v = makeViewer($('ipdV'), x); if (one()) { ipd.v.whole = ipdShowAll; ipd.v.fitOv = 'p'; } { const tb = $('ipdV').querySelector('.rvtb'); if (tb) tb.prepend(fnEl); }
      ipd.v.onTap = ipdTapK; ipd.v.onPage = () => { if (one()) { if (!ipd.p1) ipdShowAll(); } else if (ipd.mode !== 'brw') ipdMode('brw'); else ipd.v.reset(null, false, 'p'); }; // التنقل بين الصفحات يعيد «تصفح» والصفحة كاملة
      if (ipd.mode === 'brw') ipd.v.reset(null, true, 'p'); else if (!ipd.k) ipd.v.reset(ipd.mode === 'chk' || ipd.mode === 'fix' ? F.map(([k]) => k) : null, true, one() ? 'p' : ''); }
    $('ipdAll').hidden = ipd.mode !== 'chk' || !ipd.k;
    { const bd = ipdBad(x), SRC_T = { 's-doc': 'من الفاتورة', 's-tpl': 'من القالب', 's-man': 'عدّلتها أنت' }, Pv = (k, v, lt, opt) => { const sc = blank(v) ? '' : ipdSrc(x, k), ac = sc === 's-tpl' && zoneFor(x) ? accOf(zoneFor(x), k) : null, wk = ac && ac[1] >= 3 && ac[0] / ac[1] < 0.9 ? ` · ⚠ ${ac[0]}/${ac[1]}` : ''; return `<div class="${blank(v) ? (opt ? 'emp' : 'mis') : bd.has(k) ? 'chk' : ''}"${one() ? ` role="button" tabindex="0" data-see="${k}"` : ''}><span>${esc(label(k) || k)}${wk ? ` <i class="bacc">${wk.slice(3)}</i>` : ''}</span>${sc ? `<i class="bsrc ${sc}" title="${SRC_T[sc]}" aria-label="${SRC_T[sc]}"></i>` : '<i class="bsrc"></i>'}<b${lt ? ' dir="ltr" class="num"' : ' dir="auto"'}>${esc(blank(v) ? (opt ? '—' : 'لم تُقرأ') : v)}</b></div>`; }; // ملخص واضح للقراءة فقط في وضع «تصفح»: عنوان كل خانة وقيمتها كاملة، والناقصة بالأحمر
      const dt = /^\d{4}-\d{2}-\d{2}$/.test(x.invoice_date || '') ? x.invoice_date.split('-').reverse().join('/') : x.invoice_date;
      $('ipdBrw').innerHTML = Pv('vendor_name', x.vendor_name) + Pv('vendor_tax_number', x.vendor_tax_number, 1) + Pv('invoice_number', x.invoice_number, 1) + Pv('invoice_date', dt, 1) + Pv('total', blank(x.total) ? '' : money(x.total), 1) + Pv('tax_amount', blank(x.tax_amount) ? '' : money(x.tax_amount), 1) + Pv('payment_method', x.payment_method, 0, 1) + `<div class="${x.project ? '' : 'emp'}"><span>المشروع</span><b dir="auto">${esc(x.project ? projLabel(x.project) : '—')}</b><i class="bsrc"></i></div><p class="iplg ipbl"><span><i class="bsrc s-doc"></i>من الفاتورة</span><span><i class="bsrc s-tpl"></i>من القالب</span><span><i class="bsrc s-man"></i>عدّلتها أنت</span></p>`; }
    if (one()) ipdK1(); ipdMarks();
    if (act && $(act)) { ipd.refocus = true; $(act).focus({ preventScroll: true }); ipd.refocus = false; const t = dirty.find(z => z[0] === act); if (t && t[3] != null) try { $(act).setSelectionRange(t[3], t[4]); } catch (e) { } } // إعادة التركيز بعد إعادة الرسم لا تحرّك الصورة ولا تغيّر تكبيرها
    const cur = $('ipdVl').querySelector('[aria-current]'); if (cur) cur.scrollIntoView({ block: 'nearest' });
  }
  // ---------- ✍️ أكمل الخانات الناقصة: لوحة ثابتة خانةً خانة، مكان الخانة مكبّرًا فوقها، ولا تتأثر بالقراءة في الخلفية ----------
  const MFK = 'invoice-mf-draft-v1';
  function mfKeys(x) { const bad = ipdBad(x); return F.filter(([k]) => k !== 'payment_method' && !locked(x, k) && bad.has(k)).map(([k]) => k); } // طريقة الدفع ليست خانة أساسية (طلب المستخدم 18 ديسمبر)
  const mfX = () => list.find(y => y.id === mf.id);
  function mfOpen(id) {
    const x = list.find(y => y.id === id); if (!x) return; const ks = mfKeys(x); if (!ks.length) { toast('✓ لا توجد خانات ناقصة في هذه الفاتورة'); return; }
    mf.id = id; mf.ks = ks; mf.i = 0; mf.skip = {}; mf.d = {}; try { const o = JSON.parse(localStorage.getItem(MFK) || 'null'); if (o && o.id === id && o.d) mf.d = o.d; } catch { }
    $('mfSub').textContent = [x.vendor_name || 'مورد غير معروف', blank(x.total) ? '' : 'فاتورة ' + money(x.total)].filter(Boolean).join(' · '); $('mfMsg').textContent = '';
    if (mf.v) mf.v.ro.disconnect(); mf.v = makeViewer($('mfV'), x);
    const d = $('mfDlg'); if (!d.open) d.showModal(); mfDraw(true);
  }
  function mfDraw(focus) {
    const x = mfX(); if (!x) { mfClose(); return; } const k = mf.ks[mf.i], f = F.find(z => z[0] === k), last = mf.i === mf.ks.length - 1;
    $('mfPos').textContent = `الخانة ${mf.i + 1} من ${mf.ks.length}`; $('mfL').textContent = f[1];
    const cur = k in mf.d ? mf.d[k] : k === 'invoice_date' && /^\d{4}-\d{2}-\d{2}$/.test(x[k] || '') ? x[k].split('-').reverse().join('/') : f[2] === 'num' ? money(x[k]) : String(x[k] ?? '');
    const a = `id="mfIn" data-mk="${k}" autocomplete="off" enterkeyhint="${last ? 'done' : 'next'}"`;
    $('mfW').innerHTML = f[2] === 'pay' ? `<select ${a}><option value="">اختر طريقة الدفع</option>${PAYS.map(o => `<option${o === cur ? ' selected' : ''}>${esc(o)}</option>`).join('')}</select>`
      : `<input ${a} value="${esc(cur)}" dir="${f[2] === 'text' && k === 'vendor_name' ? 'auto' : 'ltr'}" inputmode="${f[2] === 'num' ? 'decimal' : f[2] === 'date' || f[2] === 'vat' ? 'numeric' : 'text'}" placeholder="${f[2] === 'date' ? 'يوم/شهر/سنة' : f[2] === 'num' ? '0.00' : f[2] === 'vat' ? '15 رقمًا' : ''}">`;
    $('mfSt').innerHTML = mf.ks.map((z, i) => { const has = z in mf.d ? !blank(mf.d[z]) : !blank(x[z]) && !ipdBad(x).has(z); return `<button type="button" data-mfi="${i}"${i === mf.i ? ' aria-current="true"' : ''} class="${has ? 'ok' : ''}">${has ? '✓' : mf.skip[z] ? '–' : '○'} ${esc(label(z))}</button>`; }).join('');
    $('mfPrev').disabled = mf.i === 0; $('mfNext').textContent = last ? '✓ حفظ الخانات' : 'التالية ←';
    if (mf.v) { if (mf.v.ready) mf.v.ready.then(() => { if (mf.v && mfX() === x && mf.ks[mf.i] === k) mf.v.focus(k, true); }); }
    if (focus) { const el = $('mfIn'); if (el) try { el.focus({ preventScroll: true }); } catch (e) { } } // داخل ضغطة المستخدم نفسها حتى تفتح لوحة المفاتيح على الآيباد
  }
  function mfKeep() { try { localStorage.setItem(MFK, JSON.stringify({ id: mf.id, d: mf.d })); } catch { } }
  function mfApply(k) { // نفس مسار الحفظ في صفحة المراجعة (التحقق، القفل بعد الرفع، التراجع)
    const x = mfX(); if (!x || !(k in mf.d)) return; const v = String(mf.d[k] ?? '').trim(); if (!v) return;
    const t = document.createElement('input'); t.type = 'hidden'; t.dataset.iid = x.id; t.dataset.ik = k; t.value = v; $('ipdF').appendChild(t); t.dispatchEvent(new Event('change', { bubbles: true })); t.remove();
    delete mf.d[k]; mfKeep();
  }
  function mfBad(k) { // صيغة القيمة قبل حفظها: الأرقام أرقام، والتاريخ يوم/شهر/سنة، والرقم الضريبي 15 رقمًا
    const v = P.normDigits(String(mf.d[k] ?? '')).replace(/\s/g, ''); if (!(k in mf.d) || !v) return '';
    if ((k === 'total' || k === 'tax_amount') && !/^\d[\d,]*(\.\d+)?$/.test(v)) return 'اكتب المبلغ بالأرقام فقط، مثل 1150.00';
    if (k === 'invoice_date' && !/^\d{1,2}[\/.\-]\d{1,2}[\/.\-]\d{4}$|^\d{4}[\/.\-]\d{1,2}[\/.\-]\d{1,2}$/.test(v)) return 'اكتب التاريخ هكذا: يوم/شهر/سنة، مثل 24/11/2026';
    if (k === 'vendor_tax_number' && !/^\d{15}$/.test(v)) return 'الرقم الضريبي 15 رقمًا';
    return ''; }
  function mfErr(m) { const el = $('mfMsg'); el.textContent = m ? '⚠ ' + m : ''; el.classList.toggle('bad', !!m); return !!m; }
  function mfGo(i) { if (i !== mf.i && mfErr(mfBad(mf.ks[mf.i]))) { const el = $('mfIn'); if (el) el.focus(); return; } mfApply(mf.ks[mf.i]); mf.i = Math.max(0, Math.min(mf.ks.length - 1, i)); mfDraw(true); }
  function mfClose() { const d = $('mfDlg'); if (d.open) d.close(); if (mf.v) { mf.v.ro.disconnect(); mf.v = null; } $('mfV').innerHTML = ''; const id = mf.id; mf.id = null;
    if (!Object.keys(mf.d).length) try { localStorage.removeItem(MFK); } catch { }
    if (ipd.open && ipd.vid === id) { ipd.vid = null; ipdDraw(); } } // العارضان يتشاركان حالة الصفحة والتكبير: نعيد رسم عارض المراجعة
  $('mfDlg').addEventListener('input', e => { const k = e.target.dataset && e.target.dataset.mk; if (!k) return; mf.d[k] = e.target.value; mfKeep(); mfErr(''); });
  $('mfDlg').addEventListener('change', e => { const k = e.target.dataset && e.target.dataset.mk; if (!k) return; mf.d[k] = e.target.value; mfKeep(); });
  $('mfDlg').addEventListener('keydown', e => { if (e.key === 'Enter' && e.target.id === 'mfIn') { e.preventDefault(); $('mfNext').click(); } });
  $('mfDlg').addEventListener('cancel', e => { e.preventDefault(); mfClose(); });
  $('mfDlg').addEventListener('click', e => { const b = e.target.closest('button'); if (!b) return;
    if (b.id === 'mfX') { if (!mfBad(mf.ks[mf.i])) mfApply(mf.ks[mf.i]); mfClose(); return; } // قيمة بصيغة خاطئة تبقى مسودة ولا تُحفظ
    if (b.dataset.mfi) { mfGo(+b.dataset.mfi); return; }
    if (b.id === 'mfPrev') { mfGo(mf.i - 1); return; }
    if (b.id === 'mfSkip') { const k = mf.ks[mf.i]; mf.skip[k] = 1; delete mf.d[k]; mfKeep(); if (mf.i < mf.ks.length - 1) { mf.i++; mfDraw(true); } else mfDraw(); return; }
    if (b.id === 'mfNext') { if (mf.i < mf.ks.length - 1) { mfGo(mf.i + 1); return; }
      if (mfErr(mfBad(mf.ks[mf.i]))) { const el = $('mfIn'); if (el) el.focus(); return; } mfApply(mf.ks[mf.i]); const x = mfX(); const left = x ? mfKeys(x).filter(k => !mf.skip[k]) : [];
      if (!left.length) { mfClose(); toast(x && !mfKeys(x).length ? '✓ حُفظت الخانات. الفاتورة جاهزة للاعتماد' : '✓ حُفظت الخانات. بقيت خانات تجاوزتها'); return; }
      mf.ks = mfKeys(x); mf.i = Math.max(0, mf.ks.indexOf(left[0])); mfDraw(true); $('mfMsg').textContent = '✓ حُفظ ما كتبته. بقيت خانات تحتاج قيمة صحيحة: ' + left.map(label).join('، '); } });
  document.addEventListener('click', e => { if (e.target.closest && e.target.closest('#mfGo') && ipd.cur) mfOpen(ipd.cur); });
  document.addEventListener('click', e => { const b = e.target.closest && e.target.closest('#aiGo'); if (b && ipd.cur && !b.disabled) aiOne(ipd.cur); });

  // ---------- ⬆ مركز الرفع (طلب المستخدم 23 ديسمبر): «الآن» = تقدم القراءة والرفع وما يحتاج إجراءً وما وصل اليوم، و«السابق» = دفعات الإضافة ----------
  const uc = { tab: 'now', html: '' }, UDK = 'invoice-upday-v1';
  const udAll = () => { try { const a = JSON.parse(localStorage.getItem(UDK) || '[]'), d = new Date().toDateString(); return Array.isArray(a) ? a.filter(r => r && new Date(r.t).toDateString() === d) : []; } catch { return []; } };
  const udSet = a => { try { localStorage.setItem(UDK, JSON.stringify(a.slice(0, 300))); } catch (e) { console.warn(e); } };
  const ucName = x => { const f = String(x.file_name || x.file || 'ملف').split('/').pop(); return ucNoData(x) ? f : vLabel(x) + ' · ' + (x.invoice_number ? 'فاتورة ' + x.invoice_number : f); };
  function udPut(n, id) { ucFree(); const inv = String(id || ''); if (inv) udSet([{ n, inv, t: Date.now() }].concat(udAll().filter(r => r.inv !== inv))); }
  function udAdd(x) { udPut(ucName(x), upId(x)); }
  const udMan = (q, r) => udPut(q.un || q.lbl, r.invId || r.serial); // فاتورة يدوية حُفظت في الإقرار
  function udDel(inv) { udSet(udAll().filter(r => r.inv !== String(inv))); } // «↩ التراجع عن الرفع»
  const ucNoData = x => !x.verified && blank(x.total) && !x.invoice_number && !x.vendor_name && !x.vendor_tax_number;
  // ما يوقف الرفع كله (توقيت الإقرار، المجلد…): سبب واحد في أعلى المركز بدل خطأ على فاتورة وانتظار بلا سبب على الباقي (31 ديسمبر)
  const UHK = 'invoice-uphalt-v1'; try { uc.halt = JSON.parse(localStorage.getItem(UHK) || 'null'); } catch { uc.halt = null; }
  function ucStop(x, e) { delete x.upHalt; if (!e || !/^(folders|exp|tgt|pw)$/.test(e.code || '')) return; x.upHalt = 1;
    uc.halt = { m: String(e.message || '').replace(/^⛔\s*/, '').replace(/^توقف (الحفظ|الرفع): /, ''), tz: /توقيت/.test(e.message || '') ? 1 : 0 }; try { localStorage.setItem(UHK, JSON.stringify(uc.halt)); } catch (er) { console.warn(er); } }
  function ucFree() { if (!uc.halt) return; uc.halt = null; try { localStorage.removeItem(UHK); } catch { } list.forEach(x => { if (x.upHalt) { delete x.upHalt; delete x.upErr; } }); upSoon(4000); } // حُفظت فاتورة: زال سبب التوقف
  const ucPend = () => list.filter(x => pendUp(x) && !x.upQd && !(x.lateAsk && !x.lateQ) && !must(x).length && !isDupX(x));
  function ucHalt() {
    const n = ucPend().length, qd = list.filter(x => pendUp(x) && x.upQd).length;
    if (GURL && !gs) return { k: 'link', n, t: 'هذا الجهاز غير مربوط بالإقرار', why: 'لا تصل الفواتير المعتمدة إلى الإقرار قبل ربطه.', act: '🔗 ربط بالإقرار' };
    if (n && srvOld()) return { k: 'ver', n, t: 'توقف الرفع: كود الإقرار قديم', why: 'الصق Code.gs الجديد في Apps Script، ثم Deploy ← Manage deployments ← Edit ← Version: New version ← Deploy، ثم اضغط «تحقق الآن».', act: 'تحقق الآن' };
    if (uc.halt && (n || qd && uc.halt.tz)) return { k: 'halt', n: n + (uc.halt.tz ? qd : 0), t: 'توقف الرفع إلى الإقرار', why: uc.halt.m, act: n ? 'إعادة المحاولة' : '' };
    return null;
  }
  async function ucVer() { if (uc.wait) return; uc.wait = true; ucDraw(); // نسخة الكود المنشورة الآن
    try { const j = await gsPost({ action: 'zonesGet' }, { ms: 30000, noRetry: true }); if (!j || !j.ok) throw new Error((j && j.error) || 'تعذّر الاتصال بالإقرار'); srvVer(j.ver); if (srvOld()) toast('⚠ ما زال كود الإقرار المنشور قديمًا'); else { toast('✓ كود الإقرار محدّث، يبدأ الرفع الآن'); upSoon(300); } }
    catch (e) { toast('⚠ ' + ((e && e.message) || 'تعذّر الاتصال بالإقرار')); } finally { uc.wait = false; draw(); ucDraw(); } }
  // خطوة القراءة الحالية: تجهيز القارئ (أول مرة: تنزيله) أو خطوة الملف
  function ucStep() { const m = rdNow.m.replace(/^فاتورة \d+ من \d+: /, '').replace(/…$/, ''), L = window.PPOcr && PPOcr.prep && PPOcr.prep(), reading = /^جارٍ قراءة (نص الفاتورة|الصفحة)/.test(m);
    if (L && reading) return { p: rdNow.p, h: L.pc < 100 ? `تجهيز القارئ: ${L.pc}%${L.first ? ' (تنزيل نحو 26 ميجابايت، أول مرة فقط على هذا الجهاز)' : ''}` : 'تجهيز القارئ: اكتمل تنزيله، ويبدأ الآن' };
    return { p: rdNow.p, h: m ? m + (rdNow.p > .02 ? ` · ${Math.round(rdNow.p * 100)}% من هذا الملف` : '') : '' }; }
  // ما يحتاج إجراءً: سطر واحد لكل فاتورة بأول سبب ينطبق عليها
  function ucNeed() {
    const out = [], tw = new Set(); // المكررتان داخل الجهاز سطر واحد
    list.forEach(x => { const add = (k, act, why, warn) => out.push({ id: x.id, k, act, why, warn, n: ucName(x) }); if (upl(x) || x.upQd) return;
      if (isDupX(x)) { const own = x.verified || dupLive(x); if (!own) { if (tw.has(x)) return; twinsOf(x).forEach(y => tw.add(y)); } add('dup', 'قارن بينهما', own ? 'لم تُرفع: مكررة لفاتورة موجودة في الإقرار' : 'مكررة: نفس المورد ونفس رقم الفاتورة مرتين في هذا الجهاز'); }
      else if (x.verified && x.lateAsk && !x.lateQ) add('late', 'اختر الربع', 'تنتظر اختيارك: تاريخها في ربع رُحِّل من قبل', true);
      else if (x.verified && must(x).length) add('open', 'راجعها', 'لم تُرفع: ' + mustMsg(must(x)).replace(/^⛔\s*/, ''));
      else if (x.verified && x.upErr && x.upHalt && uc.halt) return; // سببها في التنبيه أعلى المركز
      else if (x.verified && x.upErr) add('retry', 'إعادة المحاولة', 'تعذّر الرفع: ' + x.upErr);
      else if (ucNoData(x)) { add('man', 'إدخال يدوي', (x.rdTry ? 'أُعيدت قراءته ولم يُقرأ: ' : 'لم يُقرأ: ') + (x.rdErr || NODATA)); out[out.length - 1].rr = live[x.id] ? 'wait' : /كلمة مرور/.test(x.rdErr || '') ? '' : 'go'; } });
    spWait.forEach(j => out.push({ id: j.id, k: 'split', act: 'اختر التقسيم', warn: true, n: jName(j) + (j.pages > 1 ? ` (${j.pages} صفحات)` : ''), why: 'ينتظر أن تختار: فاتورة واحدة أم عدة فواتير' }));
    return out;
  }
  function ucLane(t, num, pct, txt, more) { return `<div class="ucl"><div class="uclh"><h3>${t}</h3><b>${num}</b></div>${pct == null ? '' : `<div class="ucbar" role="progressbar" aria-label="${t}" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${pct}"><i style="width:${pct}%"></i></div>`}<p>${txt}</p>${more || ''}</div>`; }
  function ucDraw() {
    if (uc.down) return; // إصبع المستخدم على زر: لا يُستبدل قبل أن تكتمل الضغطة
    const H = ucHalt(), S = ucStep(), N = ucNeed(), fails = N.filter(r => r.k === 'retry'), D = udAll(), pc = (a, b) => b ? Math.round(100 * Math.min(1, a / b)) : 0; let rl, ul;
    if (gb.prep) rl = ucLane('قراءة الملفات', '', null, `جارٍ تجهيز ${gb.prep} ملف للقراءة…`);
    else if (busy && rd.n) rl = ucLane('قراءة الملفات', `${rd.done} من ${rd.n}`, pc(rd.done + (rd.wake ? 0 : Math.min(.95, S.p || 0)), rd.n), (rd.pause ? 'القراءة متوقفة مؤقتًا' + (rd.wake ? '' : ' بعد الملف الحالي') : 'يقرأ الآن: ' + esc(curJob ? jName(curJob).split('/').pop() : '')) + (S.h && !rd.wake ? `<br><small>${esc(S.h)}</small>` : ''), `<button type="button" id="rdTog" data-uck="rd">${rd.pause ? 'متابعة القراءة' : 'إيقاف مؤقت'}</button>`);
    else { const R = upSum && sumRes(upSum); rl = ucLane('قراءة الملفات', '', null, R ? `انتهت آخر دفعة: قُرئ ${R.ok} من ${upSum.total}${R.rej ? `، و${R.rej} لم تُضف أو لم تُقرأ` : ''}` : 'لا ملفات قيد القراءة الآن'); }
    const qd = list.filter(x => pendUp(x) && x.upQd).length, bad = new Set(N.map(r => r.id)), w = list.filter(x => pendUp(x) && !x.upQd && !bad.has(x.id)).length, qOld = list.some(x => pendUp(x) && x.upQd && Date.now() - Date.parse(x.upQd.at) > 36e5), q = qd ? `<p>${qd} في طابور الخادم${H && H.k === 'halt' && uc.halt.tz ? ': متوقفة حتى يُصحَّح التوقيت.' : qOld ? ' منذ أكثر من ساعة ولم تُرفع بعد. لمعرفة السبب اسحب إحداها من الطابور (من بطاقتها) ثم ارفعها من جديد.' : ': تُرفع حتى لو أغلقت التطبيق.'}</p>` : '', rule = '<p>لا يصل إلى الإقرار إلا ما اعتمدته.</p>';
    if (up.busy && up.cnt) { const c = up.cnt, n = c.ok.length + c.dups.length + c.bad.length + c.skip.length + (c.bg || 0); ul = ucLane('الرفع إلى الإقرار', `${n} من ${c.N}`, pc(n, c.N), esc(String(up.prog || 'جارٍ الرفع…').replace(/^⏳\s*/, '')), q + rule); }
    else ul = ucLane('الرفع إلى الإقرار', '', null, uc.wait ? 'جارٍ الاتصال بالإقرار…' : w ? `${w} معتمدة تنتظر الرفع${H ? ': السبب في أعلى المركز' : !navigator.onLine ? ': لا اتصال، ويبدأ الرفع عند عودته' : ''}` : fails.length ? `${fails.length} تعذّر رفعها` : 'لا شيء قيد الرفع الآن', q + rule);
    const h = `${H ? `<div class="uchalt"><div><b>⛔ ${esc(H.t)}</b><p>${esc(H.why)}</p>${H.n ? `<p>${H.n} معتمدة تنتظر، وهي محفوظة على هذا الجهاز.</p>` : ''}</div>${H.act ? `<button type="button" class="vgo" data-uc="${H.k}" data-uck="halt"${up.busy || uc.wait ? ' disabled' : ''}>${H.act}</button>` : ''}</div>` : ''}<div class="ucls">${rl}${ul}</div>
      <section><div class="uch"><h3>تحتاج إجراءً منك (${N.length})</h3>${fails.length > 1 ? `<button type="button" class="vgo" data-uc="all" data-uck="all"${up.busy || uc.wait ? ' disabled' : ''}>إعادة محاولة ما تعذّر رفعه (${fails.length})</button>` : ''}</div>
      ${N.length ? N.map(r => `<div class="ucr"><div><b>${esc(r.n)}</b><span class="${r.warn ? 'w' : ''}">${esc(r.why)}</span></div>${r.rr ? `<button type="button" class="vgo" data-uc="rr" data-id="${esc(r.id)}" data-uck="${esc('rr' + r.id)}"${r.rr === 'wait' ? ' disabled' : ''}>${r.rr === 'wait' ? 'جارٍ إعادة القراءة…' : 'أعد القراءة'}</button>` : ''}<button type="button" data-uc="${r.k}" data-id="${esc(r.id)}" data-uck="${esc(r.k + r.id)}"${r.k === 'retry' && (up.busy || uc.wait) ? ' disabled' : ''}>${r.act}</button></div>`).join('') : `<p class="ucok">✓ لا شيء${H && H.n ? ' آخر' : ''} ينتظرك</p>`}</section>
      <section><h3>وصلت إلى الإقرار اليوم من هذا الجهاز (${D.length})</h3>${D.map(r => `<div class="ucd"><span>${esc(r.n)}</span><b>برقم <bdi dir="ltr">${esc(idT(r.inv))}</bdi></b></div>`).join('') || '<p>لم تصل فواتير بعد اليوم.</p>'}</section>`;
    if (h === uc.html) return; const el = $('ucNow'), f = document.activeElement, k = f && el.contains(f) && f.dataset.uck; uc.html = h; el.innerHTML = h;
    if (k) { const b = [...el.querySelectorAll('[data-uck]')].find(b => b.dataset.uck === k); if (b) b.focus({ preventScroll: true }); }
  }
  function ucTab(t) { uc.tab = t; $('ucNow').hidden = t !== 'now'; $('ucOld').hidden = t !== 'old'; $('devDlg').querySelectorAll('[data-uct]').forEach(b => b.setAttribute('aria-pressed', String(b.dataset.uct === t))); if (t === 'now') ucDraw(); else { dvDraw(); devLoad(); } }
  setInterval(() => { try { if ($('devDlg').open && uc.tab === 'now') ucDraw(); } catch (e) { console.warn(e); } }, 1000);
  $('ucNow').addEventListener('pointerdown', () => { uc.down = true; }); ['pointerup', 'pointercancel'].forEach(t => document.addEventListener(t, () => { if (uc.down) setTimeout(() => { uc.down = false; }, 60); }));
  function ucRetry(ids) { if (up.busy || uc.wait) { toast('الرفع جارٍ الآن. أعد المحاولة بعد انتهائه'); return; } if (!gs) { $('devDlg').close(); fiNeed(); return; } if (!navigator.onLine) { toast('⚠ لا يوجد اتصال بالإنترنت'); return; }
    up.sel.clear(); ids.forEach(id => up.sel.add(id)); uc.wait = true; upRun().catch(e => { console.warn(e); toast('⚠ ' + ((e && e.message) || 'تعذّر الرفع')); }).finally(() => { uc.wait = false; if ($('devDlg').open) ucDraw(); }); setTimeout(ucDraw, 0); }
  $('ucNow').addEventListener('click', e => { uc.down = false; const b = e.target.closest('[data-uc]'); if (!b) return; const k = b.dataset.uc, id = b.dataset.id, d = $('devDlg');
    if (k === 'all') { ucRetry(ucNeed().filter(r => r.k === 'retry').map(r => r.id)); return; }
    if (k === 'retry') { ucRetry([id]); return; }
    if (k === 'halt') { ucRetry(ucPend().map(x => x.id)); return; }
    if (k === 'ver') { ucVer(); return; }
    if (k === 'rr') { b.disabled = true; reread(id).catch(er => { console.warn(er); toast('⚠ تعذّرت إعادة القراءة'); }).finally(ucDraw); return; }
    if (k === 'link') { d.close(); lnkOpen(); return; }
    d.close(); if (k === 'split') { spwGo(); return; }
    const x = list.find(y => y.id === id); if (!x) return;
    if (k === 'late') lqAsk(x);
    else if (k === 'dup') { if (ipd.open) ipdClose(); if (curTab !== 'i' && curTab !== 'v') nvGo('rev'); draw(); dgDraw(); setTimeout(() => { const c = $('dupCmp'), g = [...c.querySelectorAll('[data-dged]')].find(z => z.dataset.dged === id), t = g ? g.closest('.dg') : c; if (!c.hidden) t.scrollIntoView({ block: 'start', behavior: RM ? 'auto' : 'smooth' }); }, 40); }
    else { revGo(id); if (ipd.open && k === 'man') setTimeout(() => mfOpen(id), 300); } });
  // ---------- 📱 ما أضفته من هذا الجهاز: دفعات الإضافة وحالة كل ملف (من الجهاز نفسه، ومن «سجل الملفات» لما حُفظ في الإقرار وللأجهزة الأخرى) ----------
  const dv = { dev: '', f: '', open: new Set() };
  const DVST = { read: ['⏳ قيد القراءة', 'dv-read'], review: ['📝 تحت المراجعة', 'dv-rev'], approved: ['✓ معتمدة، بانتظار الحفظ', 'dv-ok'], dup: ['♻ مكررة', 'dv-del'], saved: ['☁ في الإقرار', 'dv-up'], moved: ['🚚 مُرحَّلة', 'dv-up'], deleted: ['🗑 محذوفة', 'dv-del'], bad: ['⚠ فشلت القراءة', 'dv-bad'] };
  const DVF = [['', 'الكل'], ['read', 'قيد القراءة'], ['review', 'تحت المراجعة'], ['approved', 'معتمدة'], ['saved', 'في الإقرار'], ['deleted', 'محذوفة'], ['bad', 'فشلت القراءة']];
  const dvKey = st => st === 'moved' ? 'saved' : st === 'dup' ? 'deleted' : st;
  function dvRows() {
    const me = (flDev() || {}).id || '', mine = !dv.dev || dv.dev === me, out = [];
    if (mine) {
      Object.entries(live).forEach(([id, v]) => out.push({ id, f: v.file || 'ملف', src: '', at: flAt({ id }), vn: '', amt: '', st: 'read' }));
      flLocal().forEach(r => { const x = list.find(y => y.id === r.id); out.push(Object.assign({}, r, { st: x && !x.verified && /تعذّرت قراءة الملف/.test(x.note || '') && blank(x.total) && blank(x.invoice_number) ? 'bad' : r.st, mine: true })); });
      const have = new Set(out.map(r => r.id));
      (fl.rows || []).filter(r => r.DeviceID === me && !have.has(r.FileLogID) && (r.Status === 'saved' || r.Status === 'moved')).forEach(r => out.push(dvSrv(r)));
    } else (fl.rows || []).filter(r => r.DeviceID === dv.dev).forEach(r => out.push(dvSrv(r)));
    return out.sort((a, b) => String(b.at).localeCompare(String(a.at)));
  }
  const dvSrv = r => ({ id: r.FileLogID, f: r.FileName || 'ملف', src: r.Source || '', at: r.AddedAt || '', vn: r.VendorName || '', amt: r.Amount ?? '', st: r.Status, inv: r.InvID || '', url: r.FileUrl || '', note: r.StatusNote || '' });
  function dvDraw() {
    const me = (flDev() || {}).id || '', devs = [[me, ((flDev() || {}).name || 'هذا الجهاز') + ' (هذا الجهاز)']].concat((fl.devs || []).filter(d => d.id && d.id !== me).map(d => [d.id, d.name || 'جهاز']));
    { const s = $('devSel'), h = devs.map(([id, n]) => `<option value="${esc(id)}"${id === (dv.dev || me) ? ' selected' : ''}>${esc(n)}</option>`).join(''); if (s.dataset.h !== h) { s.innerHTML = h; s.dataset.h = h; } }
    const R = dvRows(), cnt = k => k ? R.filter(r => dvKey(r.st) === k).length : R.length, L = R.filter(r => !dv.f || dvKey(r.st) === dv.f);
    const B = []; L.forEach(r => { const t = Date.parse(r.at) || 0, b = B[B.length - 1]; if (b && b.src === r.src && Math.abs(b.t0 - t) < 20 * 6e4) { b.rows.push(r); b.t0 = t; } else B.push({ src: r.src, t: t, t0: t, rows: [r] }); });
    const when = t => { if (!t) return ''; const d = new Date(t), td = new Date(), y = new Date(Date.now() - 864e5), hm = flPad(d.getHours()) + ':' + flPad(d.getMinutes());
      return d.toDateString() === td.toDateString() ? 'اليوم ' + hm : d.toDateString() === y.toDateString() ? 'أمس ' + hm : flT(t); };
    const act = r => r.st === 'read' ? '' : r.mine && list.some(y => y.id === r.id) ? `<button type="button" data-dev="open" data-id="${esc(r.id)}">${r.st === 'bad' ? '✍️ إدخال يدوي' : 'راجعها'}</button>`
      : r.mine && r.st === 'deleted' && trash.some(y => y.id === r.id) ? `<button type="button" data-trback="${esc(r.id)}" data-dev="back">↩ استرجاع</button>` : r.url ? `<a href="${esc(r.url)}" target="_blank" rel="noopener">📄 فتح</a>` : '<span></span>';
    $('devB').innerHTML = `<div class="devc" role="group" aria-label="الحالة">${DVF.map(([k, t]) => `<button type="button" data-devf="${k}" aria-pressed="${dv.f === k}">${esc(t)} · ${cnt(k)}</button>`).join('')}</div>`
      + (dv.err ? `<p class="refwarn">⚠ ${esc(dv.err)}</p>` : '') + (dv.loading ? '<p class="note">⏳ أقرأ من «سجل الملفات» ما حُفظ في الإقرار… (قراءة فقط)</p>' : '')
      + (B.length ? B.map(b => `<details class="devb" data-dvk="${esc(b.src + b.t)}"${dv.open.has(b.src + b.t) ? ' open' : ''}><summary><b>${esc(when(b.t))}${b.src ? ' · ' + esc(b.src) : ''}</b><span>${b.rows.length === 1 ? 'ملف واحد' : b.rows.length === 2 ? 'ملفان' : b.rows.length + (b.rows.length <= 10 ? ' ملفات' : ' ملفًا')}: ${Object.keys(DVST).map(k => [k, b.rows.filter(r => r.st === k).length]).filter(z => z[1]).map(([k, n]) => n + ' ' + DVST[k][0].replace(/^\S+\s/, '')).join('، ')}</span></summary>${b.rows.map(r => { const S = DVST[r.st] || [r.st, ''];
          return `<div class="devr"><span class="f" title="${esc(r.f)}">${esc(r.f)}</span><span class="v">${esc(r.vn) || '—'}</span><span class="a num">${flMoney(r.amt) || '—'}</span><span class="st ${S[1]}">${esc(S[0])}${r.inv ? ' <bdi dir="ltr">' + esc(idT(r.inv)) + '</bdi>' : ''}${r.note && (r.st === 'deleted' || r.st === 'dup') ? `<small>${esc(r.note)}</small>` : ''}</span>${act(r)}</div>`; }).join('')}</details>`).join('')
        : `<p class="note">${R.length ? 'لا ملفات بهذه الحالة.' : 'لا توجد ملفات مضافة من هذا الجهاز الآن.'}</p>`)
      + `<p class="tnote">الملفات التي حُفظت في الإقرار تُمسح من الجهاز وتظهر هنا من «🗂 سجل الملفات» حين يتوفر الاتصال. <button type="button" class="linkb" data-dev="mem">🔎 تحقق من الإقرار ونظّف الجهاز</button> <button type="button" class="linkb" data-dev="re">↻ تحديث</button></p>`;
  }
  function devOpen(t) { const d = $('devDlg'); dv.f = ''; dv.dev = ''; dv.err = ''; if (!d.open) d.showModal(); uc.html = ''; ucTab(t === 'old' ? 'old' : 'now'); try { gbDraw(); } catch (e) { } }
  $('ucBtn').onclick = () => devOpen();
  $('devB').addEventListener('toggle', e => { const k = e.target.dataset && e.target.dataset.dvk; if (k) { if (e.target.open) dv.open.add(k); else dv.open.delete(k); } }, true);
  async function devLoad() { if (!GURL || !gs || !navigator.onLine) { dv.err = GURL && gs ? 'دون اتصال: تظهر ملفات هذا الجهاز فقط' : ''; dvDraw(); return; }
    dv.loading = true; dvDraw(); try { await flLoad(); } catch { } dv.loading = false; dv.err = fl.err && !fl.rows ? fl.err : ''; if ($('devDlg').open) dvDraw(); }
  $('devSel').addEventListener('change', e => { dv.dev = e.target.value; dv.f = ''; dvDraw(); });
  $('devDlg').addEventListener('click', e => { const b = e.target.closest('button'); if (!b) return;
    if (b.dataset.uct) { ucTab(b.dataset.uct); return; }
    if (b.dataset.devf != null) { dv.f = b.dataset.devf; dvDraw(); return; }
    const a = b.dataset.dev; if (!a) return;
    if (a === 'x') $('devDlg').close();
    else if (a === 're') devLoad();
    else if (a === 'mem') { $('devDlg').close(); memGo(); }
    else if (a === 'back') setTimeout(dvDraw, 0);
    else if (a === 'open') { const id = b.dataset.id, x = list.find(y => y.id === id); $('devDlg').close(); if (!x) return; revGo(id); if (ipd.open && x.note && /تعذّرت قراءة الملف/.test(x.note) && !x.verified) setTimeout(() => mfOpen(id), 300); } });
  window.addEventListener('beforeunload', e => { if (ipd.pend.size || up.busy) { e.preventDefault(); e.returnValue = ''; } }); // فواتير قيد الحفظ في الإقرار
  // وضع تصحيح المكان: الأماكن المعروفة لكل الخانات تظهر على الصورة بإطارات منقطة عليها اسم الخانة
  // إطارات أماكن الخانات: كلها في «تحديث القراءة»، وكلها في «التدقيق» حين لا تُختار خانة، ولا شيء في «تصفح»
  function ipdMarks() { if (!ipd.v || !ipd.v.marks) return; const x = ipd.cur && list.find(y => y.id === ipd.cur);
    ipd.v.marks(x && (ipd.mode === 'fix' || (ipd.mode === 'chk' && !ipd.k)) ? F.map(([k]) => k) : null); }
  function ipdPane(p) { if (p) ipd.pane = p; $('ipd').querySelectorAll('[data-ippane]').forEach(d => { d.hidden = d.dataset.ippane === 't' && ipd.mode !== 'fix'; }); }
  // الأوضاع الثلاثة أعلى الصفحة: brw تصفح (الصفحة كاملة بلا تظليل) / chk تدقيق وإدخال يدوي / fix تحديث القراءة يدوي (تحديد مكان الخانة)
  function ipdMode(m, first) {
    if (one()) { // شاشة واحدة على الآيباد والكمبيوتر (1 يناير 2027): لا أوضاع. طلب أي وضع = الصفحة كاملة والخانات بجانبها
      ipd.mode = 'chk'; ipd.pick = false; const e1 = $('ipd'); e1.classList.add('one', 'm-chk'); e1.classList.remove('m-brw', 'm-fix', 'pick', 'typing'); $('ipm-chk').checked = true; $('ipdAll').hidden = true; ipdPane();
      p1End(); ipd.k = ''; if (ipd.cur) delete rv.cur[ipd.cur]; ipdK1(); if (ipd.v) ipd.v.reset(F.map(([k]) => k), first, 'p'); return; }
    ipd.mode = m; const r = $('ipm-' + m); if (r) r.checked = true; const el = $('ipd');
    ['brw', 'chk', 'fix'].forEach(z => el.classList.toggle('m-' + z, z === m)); el.classList.remove('typing');
    if (m !== 'chk' || first) { ipd.k = ''; if (ipd.cur) delete rv.cur[ipd.cur]; }
    $('ipdAll').hidden = m !== 'chk' || !ipd.k; ipd.pick = m === 'fix'; $('ipd').classList.toggle('pick', ipd.pick); ipdPane();
    if (!ipd.v) return;
    if (m === 'brw') ipd.v.reset(null, first, 'p');
    else if (m === 'chk' && ipd.k) { ipd.v.fitOv = null; ipd.v.marks(null); ipd.v.focus(ipd.k, true); }
    else ipd.v.reset(F.map(([k]) => k), m === 'chk' || first);
  }
  function ipdShowAll() { ipd.k = ''; if (ipd.cur) delete rv.cur[ipd.cur]; $('ipd').classList.remove('typing'); $('ipdAll').hidden = true; if (one()) { ipdK1(); if (ipd.v) ipd.v.reset(F.map(([k]) => k), false, 'p'); return; } if (ipd.mode === 'chk' && ipd.v) ipd.v.reset(F.map(([k]) => k), true); }
  // الضغط على مكان خانة في الصورة: في التدقيق ينتقل التركيز إلى خانتها، وفي تحديث القراءة يفتح تحديد مكانها
  function ipdTapK(k) { if (one()) { const x = list.find(y => y.id === ipd.cur), el = $('ipf-' + k); if (x && !x.verified && el && el.tagName === 'INPUT') el.focus(); else ipdSee(k); return; } if (ipd.mode === 'chk') { const el = $('ipf-' + k); if (el) el.focus(); } else if (ipd.mode === 'fix') { const b = $('ipdF').querySelector(`[data-pick][data-pk="${k}"]`); if (b) b.click(); } }
  // ---------- شاشة واحدة على الآيباد والكمبيوتر (نموذج وافق عليه المستخدم 1 يناير 2027) ----------
  // الضغط على خانة يكبّر مكانها وتكتب مباشرة، وزر التحديد بجانبها يقرأ قيمتها من الصورة. لا رسم على الصورة قبل زر التحديد. الجوال لا يتغير
  const one = () => !isPhone() && !!window.CaptureReview;
  const P1_ICON = '<svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><circle cx="12" cy="12" r="6.5"/><path d="M12 1v6M12 17v6M1 12h6M17 12h6"/></svg>';
  const ipdK1 = () => { $('ipd').querySelectorAll('.ipf .f,#ipdBrw [data-see]').forEach(f => f.classList.toggle('on1', !!ipd.k && (f.dataset.see === ipd.k || !!f.querySelector('#ipf-' + ipd.k)))); $('ipd').querySelectorAll('.pk1').forEach(b => b.setAttribute('aria-pressed', b.dataset.pk1 === ipd.p1)); };
  function ipdSee(k) { ipd.k = k; rv.cur[ipd.cur] = k; ipdK1(); if (!ipd.v) return; if (!F.some(f => f[0] === k)) { ipd.v.reset(F.map(([z]) => z), false, 'p'); return; } const x = list.find(y => y.id === ipd.cur); ipd.v.marks(null);
    if (x && !boxFor(x, k, 99)) ipd.v.reset(null, false, 'p'); ipd.v.fitOv = 'p'; ipd.v.focus(k, true); }
  // القيمة قبل التعديل في هذه الجلسة: تظهر تحت الخانة مع «أرجعها» (بديل الحماية التي كان يعطيها «تصفح»)
  const was = {};
  function wasKeep(x, k) { const w = was[x.id] = was[x.id] || {}; if (k in w) return; w[k] = { v: x[k], e: !!(x.edited && x.edited[k]), z: x.zsrc && x.zsrc[k], m: x.mis && x.mis[k], r: x.zrect && x.zrect[k], c: x.capPos && x.capPos[k] }; }
  const wasShow = (k, v) => k === 'total' || k === 'tax_amount' ? money(v) : k === 'invoice_date' ? String(v).replace(/^(\d{4})-(\d{2})-(\d{2})$/, '$3/$2/$1') : String(v);
  function wasHtml(x, k) { const w = !x.verified && was[x.id] && was[x.id][k]; if (!w || blank(w.v) || String(w.v) === String(x[k] ?? '') || locked(x, k)) return ''; return `<div class="was1"><span>كانت: <bdi>${esc(wasShow(k, w.v))}</bdi></span><button type="button" data-was="${k}" aria-label="أرجع ${esc(label(k))} كما كانت">↩ أرجعها</button></div>`; }
  function wasBack(x, k) { const w = was[x.id] && was[x.id][k]; if (!w || locked(x, k)) return; x[k] = w.v; const put = (o, v) => { if (v != null) (x[o] = x[o] || {})[k] = v; else if (x[o]) { delete x[o][k]; if (!Object.keys(x[o]).length) delete x[o]; } };
    put('edited', w.e ? 1 : null); put('zsrc', w.z); put('mis', w.m); put('zrect', w.r); put('capPos', w.c); delete was[x.id][k]; save(); ipdDraw(); ipdSee(k); }
  // تحديد مكان الخانة على الصورة
  function p1End() { if (ipd.v) { ipd.v.draw = null; ipd.v.frame(null); } ipd.p1 = ''; ipd.p1t = (ipd.p1t || 0) + 1; ipd.p1g = null; $('ipd').classList.remove('p1on'); $('p1B').hidden = $('p1R').hidden = true; ipdK1(); }
  function p1Stop() { const k = ipd.p1; p1End(); if (k) ipdSee(k); }
  function p1Start(k) { const x = list.find(y => y.id === ipd.cur); if (!x || x.verified || !ipd.v) return; if (locked(x, k)) { toast(lockMsg(x)); return; } const a = document.activeElement; if (a && a !== document.body && $('ipdF').contains(a) && !a.matches('button')) a.blur(); p1End();
    ipd.p1 = k; $('ipd').classList.add('p1on'); $('p1T').textContent = `ارسم حول «${label(k)}» على الصورة، أو اضغط عليها`; $('p1B').hidden = false; ipdSee(k); ipd.v.draw = (r, tap, pg) => p1Read(x, k, r, tap, pg); }
  async function p1Read(x, k, r, tap, pg) {
    const t = ipd.p1t = (ipd.p1t || 0) + 1, v = ipd.v, R = $('p1R'), live1 = () => t === ipd.p1t && ipd.p1 === k && ipd.cur === x.id && ipd.v === v; ipd.p1g = null;
    v.frame(tap ? { x: r.x - .01, y: r.y - .006, w: .02, h: .012 } : r); R.hidden = false; R.className = 'p1r'; R.innerHTML = '<p>⏳ جارٍ القراءة…</p>';
    let f = null, s = null, n = 0; try { const rec = await getRec(x.id, x), pages = (rec && rec.pages) || []; n = pages.length; if (!ipd.p1s || ipd.p1s.id !== x.id) ipd.p1s = { id: x.id, rec, pages, src: [], pdf: null }; s = await loadSrc(ipd.p1s, pg); if (live1()) f = await CaptureReview.readAt(k, s, r, tap); } catch (e) { console.warn(e); }
    if (!live1()) return;
    if (!f || k === 'payment_method' && !PAYS.includes(f.v)) { R.className = 'p1r diff'; R.innerHTML = `<p><em>لم تُقرأ «${esc(label(k))}» هنا</em>حدّد القيمة وحدها مرة أخرى</p>`; return; }
    const pos = { pg, r: f.r }, eq = !blank(x[k]) && CaptureReview.same(k, f.v, x[k]), val = CaptureReview.disp(k, f.v); v.frame(CaptureReview.grow(f.r));
    if (eq) { ipd.anch = CaptureReview.placeOn(x, k, pos, s, n); CaptureReview.took(k, x); ipdDraw(); }
    ipd.p1g = { k, v: f.v, pos, s, n, eq }; R.className = 'p1r ' + (eq ? 'same' : 'diff');
    R.innerHTML = `<p>${esc(label(k))}<strong dir="${/vendor_name|payment/.test(k) ? 'auto' : 'ltr'}">${esc(val)}</strong><em>${eq ? '✓ مطابق' : blank(x[k]) ? 'الخانة فارغة الآن' : 'يوجد اختلاف'}</em></p><div>${eq ? '<button type="button" class="ok1" data-p1="x">تم</button>' : '<button type="button" class="ok1" data-p1="y">طبّق القراءة المحدثة</button><button type="button" data-p1="x">تجاهل</button>'}</div>`;
  }
  function p1Apply() { const g = ipd.p1g, x = list.find(y => y.id === ipd.cur); if (!g || !x) return; setFld(x, g.k, String(g.v)); if (!CaptureReview.same(g.k, x[g.k], g.v)) return; (x.zsrc = x.zsrc || {})[g.k] = 'pick'; ipd.anch = CaptureReview.placeOn(x, g.k, g.pos, g.s, g.n); save(); ipdDraw(); p1Stop(); }
  $('ipd').addEventListener('click', e => { const q = s => e.target.closest(s); if (!one()) return; const x = list.find(y => y.id === ipd.cur); if (!x) return; let b;
    if ((b = q('[data-pk1]'))) { ipd.p1 === b.dataset.pk1 ? p1Stop() : p1Start(b.dataset.pk1); } else if ((b = q('[data-p1]'))) { b.dataset.p1 === 'y' ? p1Apply() : p1Stop(); }
    else if ((b = q('#ipdF [data-acy]'))) { CaptureReview.agree(b.dataset.acy, x); ipdDraw(); } else if ((b = q('[data-was]'))) wasBack(x, b.dataset.was); else if ((b = q('[data-see]'))) ipdSee(b.dataset.see);
    else if (q('[data-aitpl]')) { $('ipdMore').open = false; $('ipdAiTpl').click(); } });
  $('ipdBrw').addEventListener('keydown', e => { const b = e.target.closest('[data-see]'); if (b && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); ipdSee(b.dataset.see); } });
  // «مراجعة» على الجوال تفتح شاشة البيانات/الصورة (طلب المستخدم 1 يناير 2027). الآيباد والكمبيوتر والمعتمدة وما سبق رفعه: صفحة المراجعة كما هي
  const isPhone = () => Math.min(screen.width, screen.height) <= 500, revList = () => list.filter(y => !y.verified && !upl(y));
  // لا اعتماد من أي مكان قبل قبول القراءات غير المحققة وتصحيح الضريبة (قاعدة المستخدم 1 يناير 2027). القواعد في capture-review.js.
  // الجوال: تُفتح شاشة البيانات/الصورة. الآيباد والكمبيوتر: قائمة «تحتاج تأكيدك» في صفحة المراجعة. المرفوعة سابقًا: تُفحص ضريبتها فقط
  const accNeed = x => !x || x.verified || !window.CaptureReview ? [] : CaptureReview.doubts(x).filter(d => !upl(x) || d.k === 'tax_amount');
  function accDraw(x) {
    const d = accNeed(x), e = $('ipdAcc'); if (one()) { e.hidden = true; d.forEach(o => { const i = $('ipf-' + o.k), f = i && i.closest('.f'); if (!f) return; f.classList.add('q1'); f.insertAdjacentHTML('beforeend', `<div class="acn"><span>${esc(o.t)}</span><button type="button" data-acy="${o.k}" aria-label="${esc(o.n)}: صحيح">صحيح</button></div>`); }); return; }
    e.hidden = !d.length; if (!d.length) { e.innerHTML = ''; return; }
    e.innerHTML = `<b>تحتاج تأكيدك (${d.length})</b>` + d.map(o => `<div><button type="button" class="ackv" data-ack="${o.k}" title="عرض مكانها في الصورة"><small>${esc(o.n)}</small><bdi>${esc(o.v)}</bdi><span>${esc(o.t)}</span></button><button type="button" data-acy="${o.k}" aria-label="${esc(o.n)}: صحيح">صحيح</button></div>`).join('');
  }
  function accFlash() { if (one()) { const x = list.find(y => y.id === ipd.cur), d = accNeed(x)[0], i = d && $('ipf-' + d.k); if (i) { ipdSee(d.k); const f = i.closest('.f'); f.scrollIntoView({ block: 'center' }); f.classList.add('fl1'); setTimeout(() => f.classList.remove('fl1'), 1200); } return; } const e = $('ipdAcc'); e.scrollIntoView({ block: 'center' }); e.classList.remove('fl'); void e.offsetWidth; e.classList.add('fl'); }
  function capGate(x) {
    if (!window.CaptureReview || x.verified) return false;
    if (isPhone() && !upl(x)) { if (!CaptureReview.left(x).length) return false; if (ipd.open) ipdClose(); CaptureReview.browse(x); toast('راجع الخانات المعلّمة قبل الاعتماد'); return true; }
    if (must(x).length || !accNeed(x).length) return false; // النواقص لها رسالتها
    if (!ipd.open || ipd.cur !== x.id) { ipdOpen(); ipdSel(x.id); }
    accFlash(); toast('أكّد الخانات المعلّمة أو صحّحها قبل الاعتماد'); return true;
  }
  function revGo(id) {
    if (isPhone() && window.CaptureReview && !ipd.open) { const o = revList(), y = id ? o.find(z => z.id === id) : isVerTab() ? null : o[0]; if (y) { if (location.hash === '#review') history.replaceState(null, '', location.pathname + location.search); CaptureReview.browse(y); return; } }
    ipdOpen(); if (id) ipdSel(id);
  }
  function ipdOpen() { if (!ipd.open) { ipd.seen = new Set(list.map(y => y.id)); ipd.tab = isVerTab() ? 'ver' : 'rev'; ipd.filt = ''; ipd.pane = 'd'; } ipd.open = true; ipdMode('brw', true); $('ipd').hidden = false; document.body.style.overflow = 'hidden'; if (location.hash !== '#review') history.replaceState(null, '', '#review'); ipdDraw(); }
  function ipdClose() { ipd.open = false; $('ipd').hidden = true; if (spWait.length) setTimeout(() => spwGo(true), 300); // بعد إغلاق المراجعة: يُسأل عن الملفات المؤجلة if (undoBar.s) { undoBar.s = false; undoBar.t = setTimeout(() => { $('undo').hidden = true; if (undoBar.c) { undoBar.c(); undoBar.c = null; } }, 10000); } /* إشعار الاعتماد الثابت: بعد إغلاق صفحة المراجعة يختفي بعد 7 ثوانٍ */ document.body.style.overflow = ''; if (ipd.v) { ipd.v.ro.disconnect(); ipd.v = null; } ipd.vid = null;
    if (location.hash === '#review') history.replaceState(null, '', location.pathname + location.search); const id = ipd.cur; draw();
    return id; }
  function ipdSel(id) { const x = list.find(y => y.id === id); if (x && !ipdShown(x)) { if (!ipdTab(x)) ipd.tab = x.verified ? 'ver' : 'rev'; ipd.filt = ''; } ipd.cur = id; ipd.k = ''; ipdDraw(); ipdMode('brw', true); $('ipdBody').scrollTop = 0; } // الانتقال إلى فاتورة أخرى يعيد وضع «تصفح» والصفحة كاملة
  function ipdGo(d) { const o = ipdOrder(), i = o.findIndex(x => x.id === ipd.cur); const n = o[i + d]; if (n) ipdSel(n.id); }
  function ipdNext(x) { const o = ipdOrder(), i = o.indexOf(x); const todo = y => !y.verified && !ipd.pend.has(y.id); const n = o.slice(i + 1).find(todo) || o.find(y => todo(y) && y !== x); if (n) ipdSel(n.id); else if (ipd.pend.size) ipdDraw(); else if (!ipdMaybeDone()) { ipdDraw(); toast(ipdReading() ? 'بقية الملفات قيد القراءة، ستظهر هنا عند جاهزيتها' : 'تم اعتماد كل الفواتير المعروضة ✓'); } }
  // هل بقي شيء للمراجعة؟ (فاتورة غير مدققة، أو ملفات قيد القراءة)
  const ipdReading = () => !!(queue.length || busy);
  const ipdLeft = x => list.some(y => y !== x && !y.verified && !ipd.pend.has(y.id)) || ipdReading();
  // بعد معالجة كل الفواتير: تُغلق لوحة المراجعة ويعود المستخدم للواجهة الرئيسية
  function ipdMaybeDone() {
    if (!ipd.open || list.some(y => !y.verified) || ipdReading()) return false;
    ipdClose(); window.scrollTo({ top: 0, behavior: RM ? 'auto' : 'smooth' });
    toast('تمت معالجة كل الفواتير ✓'); return true;
  }
  // أماكن حُدّدت في شاشة المراجعة بعد التصوير: تُحفظ في قالب المورد عند اعتماد الفاتورة فقط
  function capPosSave(x) {
    const ps = x && x.capPos; if (!ps) return; delete x.capPos; const oldKey = zoneFor(x), key = vendorKey(x) || oldKey; if (!key) return;
    if (oldKey && oldKey !== key && zones[oldKey]) { zones[key] = { ...zones[oldKey], fields: { ...zones[oldKey].fields, ...((zones[key] || {}).fields || {}) } }; delete zones[oldKey]; zMark(oldKey); }
    const t = zones[key] = zones[key] || { fields: {} }; t.fields = t.fields || {};
    Object.assign(t, { name: x.vendor_name || t.name || '', vat: vatOf(x) || t.vat || '', nameKey: nameKey(x.vendor_name) || t.nameKey || '', at: new Date().toISOString() });
    Object.keys(ps).forEach(k => { const r = ps[k], f = t.fields[k] = { pg: r.pg, x: +r.x.toFixed(4), y: +r.y.toFixed(4), w: +r.w.toFixed(4), h: +r.h.toFixed(4) }; if (r.a) f.a = r.a; if (t.meta && t.meta.acc && t.meta.acc[k]) delete t.meta.acc[k]; });
    saveZones(); zMark(key);
    if (one() && list.some(y => y !== x && zoneFor(y) === key)) rrS[x.id] = { state: 'offer', key, ks: Object.keys(ps) }; // عرض إعادة قراءة بقية فواتير المورد، في بطاقة الفاتورة كما كان
  }
  function ipdVerify(xs, msg, fresh) {
    xs.forEach(x => { try { accRec(x); } catch (e) { } try { capPosSave(x); } catch (e) { console.warn(e); } x.verified = true; x.vNote = ''; drvSent(x); }); save();
    toast(msg); // قرار المستخدم 18 ديسمبر: لا زر «تراجع» بعد الاعتماد. التراجع بعد الرفع من «📊 الإقرار» ← «↩ التراجع عن الرفع»
  }
  $('ipdOpen').onclick = () => revGo();
  $('ipdX').onclick = ipdClose;
  $('ipdDec').onclick = () => { ipdClose(); nvGo('dec'); }; // الفواتير المرفوعة تُعرض من الإقرار (لا تبقى على الجهاز)
  $('ipdDel').addEventListener('click', e => { if (e.target.id === 'ipdDel') { ipd.rej = null; ipdDraw(); } }); // الضغط خارج نافذة الحذف يغلقها
  $('ipdMoreP').addEventListener('click', e => { if (e.target.closest('button')) $('ipdMore').open = false; });
  $('ipd').addEventListener('click', async e => {
    const b = e.target.closest('button'); if (!b || b.closest('.rvtb')) return;
    if (b.dataset.ipt) { ipdSetTab(b.dataset.ipt); return; }
    if (b.dataset.ipedit) { // تعديل فاتورة معتمدة يكون في بطاقتها (حفظ التعديل / تجاهل / حذف)
      const id = b.dataset.ipedit; if (qdBlock(list.find(y => y.id === id))) return; ipdClose(); showTab('v'); vw.show = ''; saveVw(); edA[id] = {}; draw();
      const c = $('c-' + id); if (c) { c.scrollIntoView({ block: 'start', behavior: RM ? 'auto' : 'smooth' }); const f = c.querySelector('[data-ed]'); if (f) setTimeout(() => f.focus({ preventScroll: true }), 300); } return; }
    if (b.dataset.ivi) { ipdSel(b.dataset.ivi); return; }
    if (b.dataset.ipcpall) { // نسخ واحد للحقول المشتركة إلى فواتير المورد غير المعتمدة فقط (المعتمدة للقراءة فقط)
      const x = list.find(y => y.id === ipd.cur); if (!x) return; const g = ipdGroups().find(z => z.k === (vKey(x) || '?'));
      const ys = g.xs.filter(y => y !== x && !y.verified && SHARED.some(k => !locked(y, k) && String(y[k] ?? '') !== String(x[k] ?? '')));
      if (!ys.length) { toast(g.xs.some(y => y !== x && !y.verified) ? 'كل فواتير المورد تحت المراجعة فيها القيم نفسها' : 'لا توجد فواتير أخرى للمورد تحت المراجعة'); return; }
      const old = ys.map(y => [y, SHARED.map(k => [k, y[k], !!(y.edited && y.edited[k])])]);
      ys.forEach(y => SHARED.forEach(k => { if (locked(y, k) || String(y[k] ?? '') === String(x[k] ?? '')) return; y[k] = x[k]; if (k !== 'project') { (y.edited = y.edited || {})[k] = 1; if (y.zsrc) delete y.zsrc[k]; } }));
      save(); ipdDraw();
      undoBar(`نُسخت بيانات المورد والدفع والمشروع إلى ${ys.length} فاتورة أخرى تحت المراجعة`, () => { old.forEach(([y, ks]) => ks.forEach(([k, v, ed]) => { y[k] = v; if (!ed && y.edited) delete y.edited[k]; })); save(); draw(); if (ipd.open) ipdDraw(); });
      return;
    }
    if (b.dataset.ipcp) {
      const x = list.find(y => y.id === ipd.cur); if (!x) return; const k = b.dataset.ipcp, g = ipdGroups().find(z => z.k === (vKey(x) || '?'));
      const ys = g.xs.filter(y => y !== x && !locked(y, k) && String(y[k] ?? '') !== String(x[k] ?? '')); if (!ys.length) { toast('كل فواتير المورد فيها القيمة نفسها (أو مرفوعة في الإقرار)'); return; }
      const old = ys.map(y => [y, y[k], !!(y.edited && y.edited[k]), !!y.verified, y.vNote || '']);
      ys.forEach(y => { y[k] = x[k]; if (k !== 'project') { (y.edited = y.edited || {})[k] = 1; if (y.zsrc) delete y.zsrc[k]; } if (y.verified && k !== 'project') { y.verified = false; y.vNote = 'عُدّلت بعد الاعتماد، فرجعت «غير معتمدة». اعتمدها من جديد.'; } });
      save(); ipdDraw();
      undoBar(`نُسخ «${k === 'project' ? 'المشروع' : label(k)}» إلى ${ys.length} فاتورة أخرى للمورد`, () => { old.forEach(([y, v, ed, ve, vn]) => { y[k] = v; if (!ed && y.edited) delete y.edited[k]; y.verified = ve; y.vNote = vn; }); save(); draw(); });
      return;
    }
    if (b.id === 'ipdPrev') return ipdGo(-1);
    if (b.dataset.ipgo) return ipdGo(+b.dataset.ipgo);
    if (b.id === 'ipdQb') { const w = $('ipdQw'), on = !w.classList.contains('on') || !!$('ipdQ').value; w.classList.toggle('on', on); b.setAttribute('aria-expanded', on); if (on) $('ipdQ').focus(); return; }
    if (b.id === 'ipdNx') return ipdGo(1);
    if (b.id === 'ipdUnv') { // إلغاء التدقيق
      const x = ipd.cur && list.find(y => y.id === ipd.cur); if (!x || !x.verified || qdBlock(x)) return;
      const pv = x.vNote || ''; x.verified = false; x.vNote = ''; save(); draw(); ipdDraw();
      undoBar('أُلغي اعتماد الفاتورة' + (x.drvCopy ? '. نسختها في مجلد الوجهة باقية، وتُحدَّث عند اعتمادها من جديد' : ''), () => { x.verified = true; x.vNote = pv; save(); draw(); if (ipd.open) ipdDraw(); });
      return;
    }
    if (b.dataset.ipp) { ipdPane(b.dataset.ipp); $('ipdBody').scrollTop = 0; return; }
    if (b.id === 'ipdTpl') { ipdMode('fix'); const f = $('ipdF').querySelector('.pkw'); if (f) f.focus({ preventScroll: true }); return; }
    if (b.id === 'ipdPickEnd' || b.id === 'ipdPickDone') { ipdMode('chk'); return; }
    if (b.id === 'ipdTplFull') { if (ipd.cur) openReview(ipd.cur, 'inv'); return; }
    if (b.id === 'ipdAiTpl') { if (ipd.cur && !b.dataset.busy) { b.dataset.busy = 1; Promise.resolve(aiTplUpdate(ipd.cur, b.querySelector('b'))).finally(() => { delete b.dataset.busy; }); } return; }
    if (b.id === 'ipdOk') {
      const x = list.find(y => y.id === ipd.cur); if (!x || ipd.busy) return;
      if (one()) { p1End(); if (ipd.anch && !x.verified) { const a = ipd.anch; b.disabled = true; Promise.race([a, new Promise(r => setTimeout(r, 4000))]).then(() => { if (ipd.anch === a) ipd.anch = null; b.disabled = false; if (ipd.open && ipd.cur === x.id) b.click(); }); return; } } // ننتظر حفظ المكان الجديد كاملًا قبل الاعتماد
      if (!x.verified) {
        if (capGate(x)) return;
        const w = issues(x), mm = must(x);
        if (mm.length) { toast(mustMsg(mm)); const k = { [DUP_M]: 'invoice_number', 'رقم الفاتورة': 'invoice_number', 'تاريخ الفاتورة': 'invoice_date', 'مبلغ الفاتورة': 'total', 'اسم المورد': 'vendor_name' }[mm[0]] || (/الضريبة/.test(mm[0]) ? 'tax_amount' : 'vendor_tax_number'); const f = $('ipf-' + k); if (f) f.focus(); return; }
        if (w.length && !ipd.armed && !(window.CaptureReview && !accNeed(x).length && w.length === 1 && vatOff(x.total, x.tax_amount))) { // ضغط «صحيح» على الضريبة يكفي
          ipd.armed = true; b.classList.add('arm'); b.textContent = '⚠ اضغط مرة أخرى لاعتمادها رغم الملاحظات'; return; }
        let msg = w.length ? '⚠ اعتُمدت وفيها ملاحظات: ' + w[0] : `اعتُمدت فاتورة ${x.invoice_number || ''}`, fresh = [];
        if (upl(x)) { if (!srvOn()) { fiNeed(); return; } // مرفوعة سابقًا: يُحدَّث صفها في الإقرار وملفها في الخلفية ونعرض الفاتورة التالية فورًا
          if (ipd.pend.has(x.id)) return; if (ipd.pend.size >= 20) { toast('⏳ انتظر قليلًا: 20 فاتورة قيد الحفظ في الإقرار'); return; }
          ipd.pend.add(x.id); const no = x.invoice_number || x.file || ''; // طابور في الخلفية: تُحفظ بالترتيب وتنتقل أنت فورًا للتالية
          ipd.chain = ipd.chain.then(async () => {
            let r; try { r = await drvApproveAll([x]); } catch (e) { r = { ok: [], err: (e && e.message) || 'تعذّر الاتصال' }; }
            ipd.pend.delete(x.id);
            if (!r.ok.length) { if (!r.dup) { x.vNote = '⚠ لم تُعتمد: ' + (r.err || 'تعذّر الاتصال') + '. صحّح ما يلزم واضغط «اعتمد البيانات؟» من جديد'; save(); toast(`⚠ لم تُعتمد الفاتورة ${no}: ${r.err}`); } }
            else { ipdVerify([x], msg + r.msg, r.fresh); if (r0dup(x)) toast(`⚠ الفاتورة ${no} مشابهة للفاتورة رقم ${x.drvCopy.dupOf.join('، ')}: اعتُمدت ونُسخت مع ملاحظة`); }
            draw(); if (ipd.open) { ipdDraw(); if (!ipd.pend.size) ipdMaybeDone(); }
          }).catch(e => { console.error(e); ipd.pend.delete(x.id); if (ipd.open) ipdDraw(); });
          ipdNext(x); return;
        }
        if (!w.length) msg += ' · بانتظار الرفع إلى الإقرار';
        x.verAt = new Date().toISOString(); upKeep(); ipdVerify([x], msg, fresh); upWarnCheck([x]);
        if (ipd.cur !== x.id) { ipdDraw(); return; }
        if (r0dup(x)) { ipdDraw(); toast('⚠ فاتورة مشابهة: اعتُمدت ونُسخت مع ملاحظة. اضغط «التالية» للمتابعة'); return; } // نبقى عليها حتى يُقرأ التحذير
      }
      ipdNext(x); return;
    }
    if (b.id === 'ipdRej') { const x = ipd.cur && list.find(y => y.id === ipd.cur); if (!x || x.verified) return; $('ipdMore').open = false; ipd.rej = x.id; ipdDraw(); if (ipd.rej) { const t = rsnFirst('ipdRejW'); if (t) t.focus(); } return; }
    if (b.id === 'ipdRejNo') { ipd.rej = null; ipdDraw(); return; }
    if (b.id === 'ipdRejOk') {
      const x = ipd.cur && list.find(y => y.id === ipd.cur); if (!x) return; const w = ($('ipdRejW') || {}).value || '';
      if (!w.trim()) { const t = rsnFirst('ipdRejW'); if (t) t.focus(); return; }
      srcOptVal(x); const o = ipdOrder(), i = o.indexOf(x), n = o.slice(i + 1).find(y => !y.verified && !ipd.pend.has(y.id)) || o[i + 1] || o[i - 1]; ipd.rej = null;
      ipd.cur = n && n !== x ? n.id : null; ipd.k = ''; trashInv(x, (x.drv ? 'مرفوضة: ' : '') + w.trim()); ipdMaybeDone(); return;
    }
  });
  $('ipdAcc').addEventListener('click', e => { const b = e.target.closest('button'), x = b && list.find(y => y.id === ipd.cur); if (!x) return;
    if (b.dataset.acy) { CaptureReview.agree(b.dataset.acy, x); ipdDraw(); return; }
    if (b.dataset.ack && ipd.v) { ipd.k = b.dataset.ack; rv.cur[x.id] = ipd.k; ipd.v.marks(null); ipd.v.focus(ipd.k, true); } });
  $('ipd').addEventListener('change', e => {
    const el = e.target;
    if (el.name === 'ipm') { ipdMode(el.value); return; }
    if (el.dataset.dp) { const m = el.value.match(/^(\d{4})-(\d{2})-(\d{2})$/), t = $('ipf-invoice_date'); if (m && t) { t.value = `${m[3]}/${m[2]}/${m[1]}`; t.dispatchEvent(new Event('change', { bubbles: true })); } return; }
    if (el.dataset.proj) { setTimeout(ipdDraw, 0); return; } // يحفظه معالج المشروع العام
    const id = el.dataset.iid, k = el.dataset.ik; if (!id || !k) return;
    const x = list.find(y => y.id === id); if (!x) return;
    if (locked(x, k)) { el.value = x[k] ?? ''; toast(lockMsg(x)); return; }
    const k0 = dupKey(x);
    let v = el.value.trim();
    if (k === 'total' || k === 'tax_amount') v = n2(v);
    if (k === 'vendor_tax_number') v = P.normDigits(v).replace(/\s/g, '');
    if (k === 'invoice_date') { const d = P.normDigits(v).replace(/\s/g, ''); let m;
      if ((m = d.match(/^(\d{1,2})[\/.\-](\d{1,2})[\/.\-](\d{4})$/))) v = `${m[3]}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}`;
      else if ((m = d.match(/^(\d{4})[\/.\-](\d{1,2})[\/.\-](\d{1,2})$/))) v = `${m[1]}-${m[2].padStart(2, '0')}-${m[3].padStart(2, '0')}`; }
    if (String(x[k] ?? '') === String(v ?? '')) return;
    const old = x[k], oe = !!(x.edited && x.edited[k]), ov = !!x.verified, on = x.vNote || '', oz = x.zsrc && x.zsrc[k]; if (one() && !ov) wasKeep(x, k);
    x[k] = v; (x.edited = x.edited || {})[k] = 1; if (x.zsrc) delete x.zsrc[k]; if (x.mis && x.mis[k]) { delete x.mis[k]; if (!Object.keys(x.mis).length) delete x.mis; }
    if (ov) { x.verified = false; x.vNote = 'عُدّلت بعد الاعتماد، فرجعت «غير معتمدة». اعتمدها من جديد.'; }
    save();
    if (ov) undoBar('عدّلت فاتورة معتمدة فرجعت غير معتمدة', () => { x[k] = old; if (!oe && x.edited) delete x.edited[k]; if (oz) (x.zsrc = x.zsrc || {})[k] = oz; x.verified = ov; x.vNote = on; save(); draw(); });
    ipdDraw();
  });
  $('ipd').addEventListener('input', e => { if (e.target.id === 'ipdRejW') { const k = $('ipdRejOk'); if (k) k.disabled = !e.target.value.trim(); } });
  $('ipd').addEventListener('change', e => { if (e.target.id === 'ipdIs') { ipdSel(e.target.value); return; } if (e.target.id !== 'ipdVs') return; const g = ipdGroups().find(z => z.k === e.target.value); if (!g) return; const a = g.shown.length ? g.shown : g.xs; ipdSel((a.find(y => !y.verified) || a[0]).id); });
  $('ipd').addEventListener('focusin', e => { const el = e.target; if (!el.closest('#ipdF')) return; if (ipd.mode === 'chk' && el.matches('input[data-ik]')) $('ipd').classList.add('typing'); if (ipd.refocus) return; const k = el.dataset.ik || (el.dataset.proj ? 'project' : ''); if (!k || !ipd.v || ipd.mode === 'brw') return;
    if (one()) { if (ipd.p1 && ipd.p1 !== k) p1End(); ipdSee(k); return; }
    ipd.k = k; rv.cur[ipd.cur] = k; $('ipdAll').hidden = ipd.mode !== 'chk'; ipd.v.marks(null); ipd.v.focus(k, ipd.mode === 'chk'); if (ipd.mode === 'fix') ipdMarks(); });
  $('ipd').addEventListener('focusout', () => setTimeout(() => { const a = document.activeElement; if (!a || !a.closest || !a.closest('#ipdF')) $('ipd').classList.remove('typing'); }, 150));
  // Enter ينقل إلى الخانة التالية (ومعها تظليل مكانها)، و Esc يعرض كل الخانات
  $('ipd').addEventListener('focusout', () => { if (!ipd.stale) return; setTimeout(() => { const a = document.activeElement; if (!ipd.stale || !ipd.open || (a && a !== document.body && $('ipd').contains(a) && a.matches('input,select,textarea'))) return; ipdDraw(); }, 60); }); // تحديثات أُجّلت أثناء الكتابة
  $('ipdF').addEventListener('keydown', e => { const el = e.target; if (!el.matches('input[data-ik],select[data-ik],select[data-proj]')) return;
    if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); el.blur(); ipdShowAll(); return; }
    if (e.key !== 'Enter' || el.tagName !== 'INPUT') return; e.preventDefault();
    const a = [...$('ipdF').querySelectorAll('input[data-ik]:not([readonly]),select[data-ik],select[data-proj]')].filter(z => z.offsetParent && !z.disabled), n = a[a.indexOf(el) + 1];
    if (n) { const nid = n.id; n.focus(); if (n.select) n.select(); if (one() && !n.isConnected && $(nid)) { $(nid).focus(); if ($(nid).select) $(nid).select(); } } else { el.blur(); ipdShowAll(); } }); // حفظ الخانة يعيد رسم الخانات، فننتقل إلى الخانة التالية الجديدة
  $('ipdAll').onclick = () => { if (document.activeElement) document.activeElement.blur(); ipdShowAll(); };
  // شريط فوق لوحة المفاتيح في الجوال: السابقة / التالية / تم (لا يأخذ التركيز من الخانة)
  $('ipdKb').addEventListener('pointerdown', e => { if (e.target.closest('[data-kb]') && e.target.closest('[data-kb]').dataset.kb !== '0') e.preventDefault(); });
  $('ipdKb').addEventListener('click', e => { const b = e.target.closest('[data-kb]'); if (!b) return; const d = +b.dataset.kb, el = document.activeElement;
    if (!d) { if (el) el.blur(); ipdShowAll(); return; }
    const a = [...$('ipdF').querySelectorAll('input[data-ik]:not([readonly]),select[data-ik],select[data-proj]')].filter(z => z.offsetParent && !z.disabled), i = a.indexOf(el), n = a[i < 0 ? 0 : i + d];
    if (n) { n.focus(); if (n.select) n.select(); } });
  $('ipdSub').addEventListener('change', e => { ipd.filt = e.target.value; const x = list.find(y => y.id === ipd.cur); if (x && !ipdShown(x)) ipd.cur = null; ipdDraw(); });
  $('ipdQ').addEventListener('input', e => { ipd.q = e.target.value.trim(); const x = list.find(y => y.id === ipd.cur); if (x && !ipdShown(x)) ipd.cur = null; ipdDraw(); });
  document.addEventListener('keydown', e => { if (ipd.open && ipd.p1 && !ipd.rej && e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); p1Stop(); return; } if (ipd.open && ipd.rej) { if (e.key === 'Escape') { e.preventDefault(); ipd.rej = null; ipdDraw(); } return; } if (ipd.open && e.key === 'Escape' && $('ipdMore').open) { $('ipdMore').open = false; return; } if (!ipd.open || e.target.closest('input,select,textarea') || !$('pj').hidden) return; if (e.key === 'Escape') ipdClose(); else if (e.key === 'ArrowDown') { e.preventDefault(); ipdGo(1); } else if (e.key === 'ArrowUp') { e.preventDefault(); ipdGo(-1); } });
  if (location.hash === '#review') setTimeout(() => revGo(), 0);

  // ---------- «رفع جديد»: فواتير من مجلد في Google Drive (عن طريق سكربت الإقرار) ----------
  // x.drv = {src: معرّف الملف المصدر, name, part, parts}. عند التدقيق: رقم تسلسلي + نسخة في مجلد الوجهة (x.drvCopy).
  // المرفوضة (المحذوفة مع السبب) تُنقل إلى «مرفوضة» (x.drvRej). الملف المصدر يُنقل لسلة Drive بعد انتهاء كل فواتيره.
  const fi = { st: null, busy: false, after: false, pend: {} };
  // المجلدات المحلية (Chrome و Edge على الكمبيوتر فقط): يُحفظ «مقبض» المجلد في المتصفح، والتطبيق يقرأ ويكتب ويحذف بنفسه
  const FH = DB('invoice-simple-folders', 'h'), FMK = 'invoice-simple-fi-mode-v1', canLocal = typeof window.showDirectoryPicker === 'function';
  let fiMode = canLocal && localStorage.getItem(FMK) === 'local' ? 'local' : 'drive';
  const FI_EXT = /\.(pdf|jpe?g|png|webp|gif|bmp|heic|heif)$/i, LNAME = { src: 'مجلد الفواتير الجديدة', dst: 'مجلد الفواتير المقروءة' };
  async function locDir(k, ask = true) {
    const h = await FH.get(k); if (!h) throw new Error('لم يُحدد ' + LNAME[k] + ' على هذا الكمبيوتر');
    const o = { mode: 'readwrite' };
    if (await h.queryPermission(o) !== 'granted' && (!ask || await h.requestPermission(o) !== 'granted')) throw new Error('لم يُسمح للتطبيق بالوصول إلى المجلد «' + h.name + '»');
    return h;
  }
  async function locAlive(h) { try { for await (const _ of h.keys()) break; return true; } catch (e) { return false; } }
  async function locWrite(dir, name, blob) { const fh = await dir.getFileHandle(name, { create: true }); const w = await fh.createWritable(); await w.write(blob); await w.close(); }
  async function locBlob(x) { // ملف الفاتورة: الجزء المقسوم من المتصفح، والملف الكامل من مجلد المصدر
    const d = x.drv;
    if (d.parts <= 1) { try { const src = await locDir('src'); return await (await src.getFileHandle(d.name)).getFile(); } catch (e) { console.warn(e); } }
    const r = await IMG.get(x.id); if (r && r.blob) return r.blob;
    throw new Error('ملف الفاتورة «' + d.name + '» لم يعد في مجلد المصدر');
  }
  const extOf = n => { const m = String(n || '').match(/\.([a-z0-9]{2,5})$/i); return m ? '.' + m[1].toLowerCase() : ''; };
  const r0dup = x => !!(x.drvCopy && x.drvCopy.dupOf && x.drvCopy.dupOf.length && x.drvCopy.fresh);
  function drvTag(x, job) { if (job.drv) { x.drv = { src: job.drv.src, name: job.drv.name, part: job.drv.part || 1, parts: job.drv.parts || 1 }; if (job.drv.local) x.drv.local = true; } }
  const drvAll = () => list.concat(trash);
  const srvOn = () => !!(gs && GURL);
  // نسخة Code.gs المنشورة: إن كانت أقدم مما يحتاجه التطبيق يتوقف الرفع والدمج (حتى لا تُرقَّم الفواتير بالطريقة القديمة)
  const SRV_REQ = 20261231, SRV_BG = 20261211, srv = { ver: null };
  const SRV_MSG = '⛔ كود الإقرار (Code.gs) أقدم من هذه النسخة من التطبيق، فأوقفت الرفع والدمج حتى لا تُرقَّم الفواتير بالطريقة القديمة. الصق Code.gs الجديد في Apps Script، ثم Deploy ← Manage deployments ← Edit ← Version: New version ← Deploy، ثم حدّث هذه الصفحة.';
  function srvVer(v) { srv.ver = Number(v) || 0; try { localStorage.setItem('invoice-simple-srvver', String(srv.ver)); } catch { } }
  const srvOld = () => srv.ver != null && srv.ver < SRV_REQ;
  async function srvVerOk() {
    if (!srvOn()) return true;
    if (srv.ver == null) { try { const j = await gsPost({ action: 'zonesGet' }, { ms: 30000, noRetry: true }); if (j && j.ok) srvVer(j.ver); } catch (e) { console.warn(e); } }
    if (srvOld()) { toast('⛔ كود الإقرار قديم: الصق Code.gs الجديد وانشر New version'); if (curTab !== 'h') alertBox(SRV_MSG); return false; }
    return true;
  }
  function alertBox(m) { const d = $('srvDlg'); if (!d) return; $('srvMsg').textContent = m; if (!d.open) d.showModal(); } // مربوط بالإقرار: الاعتماد يمر عبره (رقم + ملف + سجل)
  const blob64 = b => new Promise((ok, no) => { const r = new FileReader(); r.onload = () => ok(String(r.result).split(',')[1] || ''); r.onerror = () => no(new Error('تعذّرت قراءة الملف')); r.readAsDataURL(b); });
  function fiNeed() {
    if (!GURL) { toast('رابط الإقرار غير مضبوط في التطبيق'); return false; }
    if (!gs) { lnkOpen(); return false; }
    return true;
  }
  async function fiCall(body, ms) {
    const j = await gsPost(body, { ms: ms || 180000 });
    if (j && j.code === 'pw') pwExpired();
    if (!j.fi) throw new Error(j.ok === false && j.error ? j.error : 'الإقرار لا يدعم «رفع جديد» بعد: حدّث كود Apps Script وانشر نسخة جديدة (New version)');
    if (j.state) { fi.st = j.state.lite ? null : j.state; const t = j.state.tgt; if (t && !j.state.lite) { tgtInfo = { ok: t.ok, name: t.name, url: '', error: t.set ? '' : 'لم يُحدد' }; try { nvSync(); } catch { } } }
    return j;
  }
  // مصدر بيانات الفاتورة يُرسل مع الرفع ويُحفظ في «تفاصيل الفواتير» (طلب المستخدم 18 ديسمبر): «1» ثم حرف لكل خانة
  // (المورد، رقم الفاتورة، التاريخ، المبلغ، الضريبة): q باركود · t قالب المورد · a قراءة تلقائية · m يدوي · - فارغة
  const SRC_F = [['vendor_tax_number', 'vendor_name'], ['invoice_number'], ['invoice_date'], ['total'], ['tax_amount']];
  const srcCode = x => { try { const ed = x.edited || {}, z = x.zsrc || {};
    return '1' + SRC_F.map(ks => { const k = ks[0]; if (blank(x[k])) return '-'; if (ks.some(q => ed[q])) return 'm'; if (x.qr_raw && k !== 'invoice_number') return 'q'; if (z[k]) return 't'; return 'a'; }).join(''); } catch (e) { return ''; } };
  const invOf = x => { const n2s = v => { const t = n2(v); return typeof t === 'number' ? t : (t || ''); };
    return { InvoiceNo: String(x.invoice_number || ''), Date: x.invoice_date || '', Total: n2s(x.total), Vat: n2s(x.tax_amount), Vendor: x.vendor_name || '',
      VATID: x.vendor_tax_number || '', Payment: x.payment_method || '', Project: x.project || '', Product: x.productId ?? '', Note: noteOf(x), File: x.file || '', Src: srcCode(x), InvName: (() => { try { return invNameDiff(x) || (nameDiff(x) ? String(x.vendor_name) : ''); } catch (e) { return ''; } })() }; };
  // آخر قيم نُقلت للإقرار في الحقول التي يمكن تعديلها هناك أيضًا: ما لم يتغير منها هنا لا يستبدل تعديل الإقرار
  const sentValsOf = x => { const o = invOf(x); return { Payment: o.Payment, Project: o.Project, Product: o.Product, Note: o.Note }; };
  // الاعتماد الموحّد لكل الفواتير (ملفات، كاميرا، لصق، مجلد Drive، مجلد الكمبيوتر): الإقرار يعطي الرقم، ويحفظ الملف في مجلد الوجهة في Drive
  // باسم «الرقم الضريبي-InvID»، ويكتب السجل، في خطوة واحدة. إن فشل أي جزء لا يُعتمد شيء
  const mimeExt = m => /png/.test(m) ? '.png' : /jpe?g/.test(m) ? '.jpg' : /webp/.test(m) ? '.webp' : /gif/.test(m) ? '.gif' : /bmp/.test(m) ? '.bmp' : /hei[cf]/.test(m) ? '.heic' : '.pdf';
  // الصور تُحفظ في الإقرار كما هي. تُصغَّر فقط إن زادت عن 3.5 ميجابايت (أطول ضلع 3500 بكسل، جودة 0.92)، وصور HEIC تُحوّل إلى JPEG لأن أغلب الأجهزة لا تعرضها. ملفات PDF تُرسل كما هي
  async function shrinkImg(blob) {
    if (!blob || !/^image\/(jpe?g|png|webp|heic|heif)/i.test(blob.type || '') || blob.size < (/hei[cf]/i.test(blob.type) ? 1200000 : 3500000)) return blob;
    try {
      const bm = await createImageBitmap(blob), M = 3500, r = Math.min(1, M / Math.max(bm.width, bm.height));
      const c = document.createElement('canvas'); c.width = Math.round(bm.width * r); c.height = Math.round(bm.height * r);
      c.getContext('2d').drawImage(bm, 0, 0, c.width, c.height); if (bm.close) bm.close();
      const out = await new Promise(ok => c.toBlob(ok, 'image/jpeg', 0.92));
      if (!out || out.size >= blob.size) return blob;
      try { return new File([out], String(blob.name || 'invoice').replace(/\.[a-z0-9]+$/i, '') + '.jpg', { type: 'image/jpeg' }); } catch { return out; }
    } catch (e) { console.warn(e); return blob; }
  }
  // رقم الفاتورة والرقم الضريبي كما نُقلا آخر مرة (من بصمة آخر نقل، للفواتير المعتمدة قبل حفظ srvKey)
  const lastSent = x => { try { const a = JSON.parse(String(x.sentSig || '').replace(/\|v$/, '')); return Array.isArray(a) ? { no: String(a[0] ?? ''), vat: String(a[5] ?? '') } : null; } catch { return null; } };
  async function drvApprove(x, edit, press) { const P0 = await drvPrep(x, edit, press); return drvFin(x, await fiCall(P0.body), P0.had); }
  // يُجهَّز طلب الرفع (الملف + البيانات) منفصلًا عن إرساله، حتى تُرسل عدة فواتير في طلب واحد
  async function drvPrep(x, edit, press) { // press: المستخدم ضغط زر الاعتماد أو حفظ التعديل الآن. الإقرار يرفض أي فاتورة بلا علامة «معتمدة»
    if (undoQ().some(u => u.id === x.id)) { await undoQRun(); if (undoQ().some(u => u.id === x.id)) throw new Error('التراجع السابق عن اعتماد هذه الفاتورة لم يصل إلى الإقرار بعد. تحقق من الاتصال ثم أعد المحاولة'); }
    const d = x.drv, had = !!x.drvCopy;
    let b64 = '', ext = '', mime = '', nofile = false;
    if (d && !d.local && (d.parts || 1) <= 1) ext = extOf(d.name) || '.pdf'; // مجلد Drive: الإقرار ينسخ الملف من المصدر مباشرة
    else {
      let blob = null;
      if (d && d.local) blob = await locBlob(x); // مجلد الكمبيوتر: مصدر فقط، والنسخة تُحفظ في Drive
      else { const r = await IMG.get(x.id); blob = (r && r.blob) || null; }
      if (blob) { const b0 = blob; blob = await shrinkImg(blob); b64 = await blob64(blob); mime = blob.type || 'application/pdf'; ext = blob !== b0 ? '.jpg' : d && d.parts > 1 ? '.pdf' : extOf(blob.name || (d && d.name) || x.file_name || x.file) || mimeExt(mime); }
      else if (d && !had) throw new Error('ملف هذه الفاتورة غير محفوظ في المتصفح');
      else if (!had || x.drvCopy.nofile) nofile = true; // بلا ملف: يُسمح فقط بتعديل سجل موجود في الإقرار (أدناه)
    }
    const prev = had ? x.drvCopy.serial || x.serial || '' : x.sentInvId || '';
    // سبق نقلها إلى الإقرار: يُحدَّث صفها نفسه (InvID ثابت، ولا سجل جديد أبدًا)، والإقرار يتحقق منه بقيمها كما أُرسلت آخر مرة
    if (!edit && !x.srvGone && !x.drvCopyDel) { const k = x.srvKey, id0 = (k && k.inv) || x._drvInv || prev;
      if (id0) { const o = k || lastSent(x); edit = { invId: id0, no: o ? o.no : String(x.invoice_number || ''), vat: o ? o.vat : String(x.vendor_tax_number || '') }; } }
    if (nofile && !edit) throw new Error('لا يوجد ملف لهذه الفاتورة، والفاتورة لا تُعتمد بلا ملف. أعد رفع ملفها ثم اعتمدها'); // لا اعتماد بلا ملف
    return { had, body: { action: 'fiApprove', id: x.id, fname: String(x.file_name || x.file || '').split('/').pop(), fsrc: flSrc(x), fdev: flDev(), srcId: d && !d.local ? d.src : '', part: d ? d.part : 1, parts: d ? d.parts : 1, ext, b64, mime, nofile, inv: invOf(x), sent: x.sentVals || null, serial: prev, url: had ? x.drvCopy.url || '' : '', edit: edit || null, approved: !!(press || x.verified), lateQ: x.lateQ || '' } };
  }
  // فاتورة تاريخها في ربع رُحِّل إلى سجل المصاريف (قرار المستخدم 18 ديسمبر): خياران، والتاريخ لا يتغير
  const lqQ = []; let lqOn = false;
  function lqAsk(x) { if (x && !lqQ.includes(x)) lqQ.push(x); lqNext(); }
  function lqNext() {
    if (lqOn) return; const x = lqQ.shift(); if (!x) return; if (!list.includes(x) || !x.lateAsk || x.lateQ) { lqNext(); return; }
    let d = $('lqDlg'); if (!d) { d = document.createElement('dialog'); d.id = 'lqDlg'; d.className = 'vdlg'; d.setAttribute('aria-labelledby', 'lqT'); document.body.appendChild(d); }
    const a = x.lateAsk; lqOn = true;
    d.innerHTML = `<h2 id="lqT">📅 فاتورة من ربع رُحِّل</h2><p><b>${esc(vLabel(x))}</b> · رقم <bdi>${esc(x.invoice_number || '')}</bdi> · <bdi dir="ltr">${esc(x.invoice_date || '')}</bdi></p>
      <p>تاريخ هذه الفاتورة في <b dir="ltr">${esc(a.q)}</b>، وهذا الربع رُحِّل إلى سجل المصاريف. أين تُحسب؟ (تاريخ الفاتورة لا يتغير)</p>
      <div class="vdb lqb"><button type="button" data-lq="own">تبقى مع ربعها <bdi dir="ltr">${esc(a.q)}</bdi> (ترحيل تكميلي)</button><button type="button" data-lq="next">تُنقل إلى الربع القادم <bdi dir="ltr">${esc(a.next)}</bdi></button><button type="button" data-lq="">لاحقًا</button></div>`;
    const done = v => { lqOn = false; if (d.open) d.close(); if (v) { x.lateQ = v; delete x.upErr; delete x.upTry; save(); draw(); toast(v === 'next' ? '✓ تُحفظ في الإقرار وتُرحَّل مع ' + a.next : '✓ تُحفظ في الإقرار وتُرحَّل مع ' + a.q + ' في ترحيل تكميلي'); upSoon(500); } setTimeout(lqNext, 0); };
    d.onclick = e => { const b = e.target.closest('[data-lq]'); if (b) done(b.dataset.lq); };
    d.oncancel = e => { e.preventDefault(); done(''); };
    d.showModal(); setTimeout(() => { const b = d.querySelector('[data-lq=""]'); if (b) b.focus(); }, 30);
  }
  setTimeout(() => list.filter(x => pendUp(x) && x.lateAsk && !x.lateQ).forEach(lqAsk), 7000); // بعد فتح الصفحة: الفواتير التي أُجّل اختيار ربعها
  function drvFin(x, j, had) {
    if (j && j.state) fi.st = j.state.lite ? null : j.state;
    if (!j || !j.ok) { j = j || {};
      if (j.code === 'folders') fiOnce('⚠ ' + (j.error || 'حدّد مجلد الوجهة'));
      if (j.code === 'lateq') { x.lateAsk = { q: j.q || '', next: j.next || '' }; delete x.lateQ; save(); setTimeout(() => lqAsk(x), 0); }
      if (j.code === 'dup') { x.dupOrig = { k: dupSig(x), orig: j.orig || [], ids: j.dupOf || [], xs: !!j.dupX }; save(); throw Object.assign(new Error(j.error || 'مكررة'), { dup: true }); }
      throw Object.assign(new Error(j.error || 'تعذّر الاعتماد في الإقرار'), { code: j.code || '' }); }
    delete x.dupOrig;
    return drvDone(x, j, had, j.url || '');
  }
  // التحقق من الإقرار: نرسل رقم InvID الذي يحفظه الجهاز أيضًا، فيُعرف إن كان رقمها هناك مختلفًا، أو دُمجت في ExpensesT وحُذفت مع «بدء دورة جديدة»
  const chkItems = xs => xs.map(x => ({ id: x.id, no: String(x.invoice_number || ''), vat: String(x.vendor_tax_number || ''), inv: String(upId(x) || '') }));
  function setInvId(x, n) { n = String(n); // InvID نص (صيغة AppSheet مثل 3095-A7C2) if (x.srvKey) x.srvKey.inv = n; else x.srvKey = { inv: n, no: String(x.invoice_number || ''), vat: String(x.vendor_tax_number || '') };
    if (x.sentInvId) x.sentInvId = n; if (x._drvInv) x._drvInv = n; if (x.serial) x.serial = n; if (x.drvCopy && x.drvCopy.serial) x.drvCopy.serial = n; }
  // نتيجة التحقق لكل فاتورة: موجودة (ونصحّح رقمها إن اختلف)، أو مدموجة في ExpensesT، أو ليست في الإقرار
  function chkApply(xs, j) {
    const mg = {}; let fixed = 0; // لا «مدموجة في ExpensesT» بعد الآن
    xs.forEach(x => { const h = (j.found && j.found[x.id] || []).map(String);
      if (h.length) { delete x.srvMiss; delete x.srvMerged; const mine = String(upId(x) || '');
        if (h.length === 1 && mine && h[0] !== mine) { x.vNote = `صُحّح رقم InvID من ${idT(mine)} إلى ${idT(h[0])} حسب الإقرار (الرقم القديم كان محفوظًا في هذا الجهاز فقط).`; setInvId(x, h[0]); fixed++; }
        return; }
      if (mg[x.id]) { x.srvMerged = String(mg[x.id]); delete x.srvMiss; return; }
      x.srvMiss = true; delete x.srvMerged; });
    return fixed;
  }
  // التحقق من وجود المعتمدة في الإقرار (InvoiceT) بالرقم الضريبي ورقم الفاتورة معًا
  async function invCheck(btn) {
    const xs = list.filter(x => x.verified && upl(x)), st = $('invChkS'); if (!fiNeed()) return; if (!xs.length) { st.textContent = 'لا توجد فواتير مرفوعة في الإقرار بعد'; return; }
    btn.disabled = true; st.textContent = `⏳ جارٍ التحقق من ${xs.length} فاتورة…`;
    try {
      const j = await gsPost({ action: 'invCheck', items: chkItems(xs) }, { ms: 120000 });
      if (!j || !j.ok || !Array.isArray(j.missing)) throw new Error(j && j.error ? j.error : 'الإقرار لا يدعم هذا التحقق بعد: حدّث كود Apps Script وانشر نسخة جديدة (New version)');
      const fixed = chkApply(xs, j), miss = new Set(xs.filter(x => x.srvMiss).map(x => x.id)), mg = xs.filter(x => x.srvMerged).length; save();
      const t = new Date().toLocaleTimeString('ar-SA-u-nu-latn', { hour: '2-digit', minute: '2-digit' });
      st.innerHTML = (miss.size ? `<b class="bad">⛔ ${miss.size} من ${xs.length} فاتورة معتمدة غير موجودة في الإقرار</b> <button type="button" class="lnkb" id="invChkShow">عرضها</button>` : `✓ كل الفواتير المعتمدة (${xs.length - mg}) موجودة في الإقرار`)
        + (mg ? ` · 🏁 ${mg} مدموجة في ExpensesT` : '') + (fixed ? ` · صُحّح رقم InvID لـ ${fixed}` : '') + ` <small>(${esc(t)})</small>`;
      if (miss.size) { vw.show = 'srvmiss'; saveVw(); }
      draw(); toast(miss.size ? `⛔ ${miss.size} فاتورة معتمدة غير موجودة في الإقرار` : '✓ كل الفواتير المعتمدة موجودة في الإقرار');
    } catch (e) { st.textContent = '⚠ تعذّر التحقق: ' + ((e && e.message) || 'تعذّر الاتصال'); }
    btn.disabled = false;
  }
  document.addEventListener('click', e => { const b = e.target.closest('#invChk,#invChkShow'); if (!b) return;
    if (b.id === 'invChk') invCheck(b); else { vw.show = 'srvmiss'; saveVw(); draw(); } });
  // إزالة الفواتير المعتمدة من التطبيق بعد التأكد أنها في الإقرار (InvoiceT) ولها ملف في مجلد الوجهة. تُقرأ بعدها من الإقرار عبر رابط ملفها
  const CLR_HASH = '85490c885a87f35fc0359f3a529acfb40c74a9013888915f5444acbbf3c211b6'; // الرمز لا يُحفظ نصًا: بصمته فقط
  async function clrCodeOk(v) { const t = P.normDigits(String(v || '')).replace(/\s/g, ''); if (!t) return false;
    try { const d = await crypto.subtle.digest('SHA-256', new TextEncoder().encode('invoice-clear:' + t)); return [...new Uint8Array(d)].map(b => b.toString(16).padStart(2, '0')).join('') === CLR_HASH; } catch { return false; } }
  let clr = null; // { ids: فواتير يمكن إزالتها, why: أسباب إبقاء الباقي }
  function clrDraw() {
    const el = $('clrBox'); if (!el) return; el.hidden = !clr; if (!clr) return;
    if (clr.busy) { el.innerHTML = '<b>⏳ جارٍ التحقق من الإقرار مباشرة…</b>'; return; }
    const w = Object.entries(clr.why).filter(([, n]) => n).map(([t, n]) => `<li>${n} ${esc(t)}</li>`).join('');
    const mi = (clr.miss || []).length, mx = mi ? `<p class="dupn"><label><input type="checkbox" id="clrMiss"${clr.withMiss ? ' checked' : ''}> أزل أيضًا ${mi} فاتورة <b>ليست في الإقرار</b> (حُذف سجلها من InvoiceT). اخترها فقط إن كانت بيانات تجريبية أو لا تريد رفعها مرة أخرى. لا يُمس الإقرار ولا ملفات Drive.</label></p>` : '';
    const n = clr.ids.length + (clr.withMiss ? mi : 0);
    el.innerHTML = n || mi ? `<b>${n ? `إزالة ${n} فاتورة معتمدة من التطبيق؟` : `${mi} فاتورة مرفوعة لم تعد في الإقرار`}</b>
      ${clr.ids.length ? '<p>تحققت من الإقرار الآن: ' + clr.ids.length + ' فاتورة موجودة في InvoiceT ولها ملف في مجلد الوجهة. تُزال من التطبيق وصورها من هذا المتصفح، وتبقى في الإقرار، وتُفتح بعدها من رابط ملفها في الإقرار.</p>' : ''}
      ${mx}${w ? `<p class="dupn">تبقى في التطبيق:</p><ul class="warn">${w}</ul>` : ''}
      <label for="clrCode">اكتب رمز التأكيد</label><input id="clrCode" inputmode="numeric" autocomplete="off" placeholder="الرمز" value="${esc(clr.code || '')}">
      <div class="zbtns"><button type="button" class="del" id="clrGo" ${clr.codeOk && n ? '' : 'disabled'}>أزل ${n} فاتورة</button><button type="button" id="clrNo">تراجع</button></div>`
      : `<b>لا توجد فواتير يمكن إزالتها الآن.</b>${w ? `<ul class="warn">${w}</ul>` : ''}<div class="zbtns"><button type="button" id="clrNo">إغلاق</button></div>`;
  }
  async function clrStart() {
    if (!fiNeed()) return; const xs = list.filter(x => x.verified && upl(x)); if (!xs.length) { toast('لا توجد فواتير مرفوعة في الإقرار'); return; }
    clr = { busy: true, ids: [], why: {} }; clrDraw();
    try {
      const j = await gsPost({ action: 'invCheck', items: chkItems(xs) }, { ms: 120000 });
      if (!j || !j.ok || !j.found) throw new Error(j && j.error ? j.error : 'الإقرار لا يدعم هذا بعد: حدّث كود Apps Script وانشر نسخة جديدة (New version)');
      const miss = [], why = { 'غير موجودة في الإقرار': 0, 'بلا ملف في مجلد الوجهة': 0, 'لم يكتمل نقلها أو تحديثها في الإقرار': 0, 'قيد التعديل': 0 }, ids = [], files = j.files || {};
      chkApply(xs, j);
      xs.forEach(x => { if (x.srvMerged) { if (edA[x.id] || syncPending(x)) why['قيد التعديل']++; else ids.push(x.id); return; } // مدموجة في ExpensesT: تُزال مع المعتمدة
        if (x.srvMiss) { if (edA[x.id] || syncPending(x)) why['غير موجودة في الإقرار']++; else miss.push(x.id); return; }
        if (edA[x.id]) { why['قيد التعديل']++; return; }
        if (syncPending(x)) { why['لم يكتمل نقلها أو تحديثها في الإقرار']++; return; }
        if (!files[x.id]) { why['بلا ملف في مجلد الوجهة']++; return; }
        ids.push(x.id); });
      save(); clr = { ids, why, miss, withMiss: false }; draw(); clrDraw(); const c = $('clrCode'); if (c) c.focus();
    } catch (e) { clr = null; clrDraw(); toast('⚠ لم يُزل شيء: تعذّر التحقق من الإقرار (' + ((e && e.message) || 'تعذّر الاتصال') + ')'); }
  }
  document.addEventListener('input', async e => { if (e.target.id !== 'clrCode') return; const v = e.target.value, ok = await clrCodeOk(v); if (!clr || $('clrCode') !== e.target) return; clr.code = v; clr.codeOk = ok; const g = $('clrGo'); if (g) g.disabled = !ok || !(clr.ids.length + (clr.withMiss ? clr.miss.length : 0)); });
  document.addEventListener('change', e => { if (e.target.id !== 'clrMiss' || !clr) return; clr.withMiss = e.target.checked; clrDraw(); });
  document.addEventListener('click', async e => {
    const b = e.target.closest('#clrBtn,#clrNo,#clrGo'); if (!b) return;
    if (b.id === 'clrBtn') { if (!clr) clrStart(); return; }
    if (b.id === 'clrNo') { clr = null; clrDraw(); return; }
    if (!clr || !(await clrCodeOk(($('clrCode') || {}).value))) { toast('الرمز غير صحيح'); return; }
    const set = new Set(clr.withMiss ? clr.ids.concat(clr.miss || []) : clr.ids), old = list.slice(), gone = list.filter(x => set.has(x.id) && x.verified && !edA[x.id] && !syncPending(x));
    clr = null; clrDraw(); if (!gone.length) return;
    for (let i = list.length - 1; i >= 0; i--) if (gone.includes(list[i])) list.splice(i, 1);
    save(); draw();
    undoBar(`أُزيلت ${gone.length} فاتورة معتمدة من التطبيق (الإقرار وملفات Drive لم تُمس)`, () => { list.length = 0; list.push(...old); save(); draw(); },
      () => { gone.forEach(x => { delete rvPages[x.id]; delete rrS[x.id]; IMG.del(x.id); }); });
  });
  // حذف جماعي لما لم يُرفع إلى الإقرار (تحت المراجعة و/أو معتمدة بانتظار الرفع) مع ملفاتها. لا يمس الإقرار ولا القوالب ولا المشاريع ولا المرفوعة
  const BD_HASH = 'c2e2e1777e050bd8f677922d6c438e59b0db3963c7502c36eb395485b842714c'; // بصمة الرمز فقط
  async function bdCodeOk(v) { const t = P.normDigits(String(v || '')).replace(/\s/g, ''); if (!t) return false;
    try { const d = await crypto.subtle.digest('SHA-256', new TextEncoder().encode('invoice-bulkdel:' + t)); return [...new Uint8Array(d)].map(b => b.toString(16).padStart(2, '0')).join('') === BD_HASH; } catch { return false; } }
  let bd = null; // { rev: bool, pend: bool }
  const bdBusy = x => !!(edA[x.id] || ipd.pend.has(x.id) || syncPending(x) || x.upQd); // في طابور الرفع على الخادم: لا تُحذف
  const bdOk = x => !upl(x) && !x.drvCopy && !x.sentInvId && !bdBusy(x);
  function bdSets() {
    const all = list.filter(x => !upl(x) && !x.drvCopy && !x.sentInvId), rev = all.filter(x => !x.verified && !bdBusy(x)), pend = all.filter(x => x.verified && !bdBusy(x));
    return { rev, pend, busy: all.filter(bdBusy).length, pick: (bd.rev ? rev : []).concat(bd.pend ? pend : []) };
  }
  function bdDraw() {
    const el = $('bdBox'); if (!el) return; el.hidden = !bd; if (!bd) return;
    const S = bdSets(), n = S.pick.length, src = S.pick.filter(x => x.drv).length;
    el.innerHTML = `<b>حذف الفواتير التي لم تُرفع إلى الإقرار</b>
      <label class="bdopt"><input type="checkbox" id="bdRev"${bd.rev ? ' checked' : ''}> 📝 تحت المراجعة (${S.rev.length})</label>
      <label class="bdopt"><input type="checkbox" id="bdPend"${bd.pend ? ' checked' : ''}> ✓ معتمدة بانتظار الرفع (${S.pend.length})</label>
      <small>تُحذف سجلاتها من التطبيق وصورها وملفاتها المحفوظة في هذا المتصفح.${src ? ` ملفات «رفع جديد» (${src}) تُنقل إلى مجلد «مرفوضة» داخل مجلد المصدر، وتبقى في «الفواتير المحذوفة» حتى تحذفها منها.` : ''} لا يتأثر الإقرار ولا الفواتير المرفوعة ولا قوالب الموردين ولا المشاريع.${S.busy ? ` تُستثنى ${S.busy} فاتورة قيد الحفظ أو التعديل.` : ''}</small>
      ${n ? `<label for="bdCode">اكتب رمز التأكيد</label><input id="bdCode" inputmode="numeric" autocomplete="off" placeholder="الرمز">` : ''}
      <div class="zbtns">${n ? `<button type="button" class="del" id="bdGo" disabled>احذف ${n} فاتورة</button>` : '<small>اختر نوعًا فيه فواتير.</small>'}<button type="button" id="bdNo">إلغاء</button></div>`;
  }
  document.addEventListener('input', async e => { if (e.target.id !== 'bdCode') return; const ok = await bdCodeOk(e.target.value); const g = $('bdGo'); if (g && $('bdCode') === e.target) g.disabled = !ok; });
  document.addEventListener('change', e => { if (!bd || (e.target.id !== 'bdRev' && e.target.id !== 'bdPend')) return; bd[e.target.id === 'bdRev' ? 'rev' : 'pend'] = e.target.checked; const c = ($('bdCode') || {}).value || ''; bdDraw(); const i = $('bdCode'); if (i) { i.value = c; i.dispatchEvent(new Event('input', { bubbles: true })); } });
  document.addEventListener('click', async e => {
    const b = e.target.closest('#bdBtn,#bdNo,#bdGo'); if (!b) return;
    if (b.id === 'bdBtn') { bd = bd ? null : { rev: true, pend: false }; bdDraw(); if (bd) $('bdBox').scrollIntoView({ block: 'nearest', behavior: RM ? 'auto' : 'smooth' }); return; }
    if (b.id === 'bdNo') { bd = null; bdDraw(); return; }
    if (!bd || !(await bdCodeOk(($('bdCode') || {}).value))) { toast('الرمز غير صحيح'); return; }
    const gone = bdSets().pick.filter(bdOk); bd = null; bdDraw(); if (!gone.length) return;
    const old = list.slice(), oldT = trash.slice(), why = 'حذف جماعي: لم تُرفع إلى الإقرار', at = new Date().toISOString(), drv = gone.filter(x => x.drv);
    for (let i = list.length - 1; i >= 0; i--) if (gone.includes(list[i])) list.splice(i, 1);
    drv.forEach(x => { x.delReason = why; x.deletedAt = at; trash.unshift(x); }); // «رفع جديد»: تُتابَع ملفاتها حتى تُنقل إلى «مرفوضة»
    save(); saveTrash(); draw(); if (ipd.open) ipdDraw();
    undoBar(`حُذفت ${gone.length} فاتورة لم تُرفع إلى الإقرار`, () => { drv.forEach(x => { delete x.delReason; delete x.deletedAt; }); list.length = 0; list.push(...old); trash.length = 0; trash.push(...oldT); save(); saveTrash(); draw(); if (ipd.open) ipdDraw(); },
      async () => { gone.filter(x => !x.drv).forEach(x => { delete rvPages[x.id]; delete rrS[x.id]; IMG.del(x.id); });
        for (const x of drv) await drvReject(x); });
  });
  function drvDone(x, j, had, url) {
    if (!had) { x.orig_file = x.file; x.orig_file_name = x.file_name; }
    delete x.srvMiss; delete x.srvMerged; delete x.srvGone; x.srvKey = { inv: j.invId || j.serial, no: String(x.invoice_number || ''), vat: String(x.vendor_tax_number || '') }; // صفها في الإقرار وقيمها كما أُرسلت
    x.drvCopy = { serial: j.serial, name: j.name || '', url, dupOf: j.dupOf || [], fresh: true }; if (!j.name) x.drvCopy.nofile = true;
    if (j.name) x.file = x.file_name = j.name; x.serial = j.serial; x._drvSent = j.row || 1; if (j.invId) x._drvInv = j.invId;
    if (j.note && !String(x.note || '').includes(j.note)) x.note = [x.note, j.note].filter(Boolean).join(' | ');
    if (j.supImp) toast(`ℹ المورد «${j.supImp.name}» موجود في سجلات المشاريع (ExpensesT)، فاستُورد إلى الإقرار بنفس رقمه SupID ${j.supImp.id} بدل رقم جديد`); // قرار المستخدم 11 ديسمبر
    save(); return !had;
  }
  // يعتمد الفواتير واحدة واحدة عبر الإقرار (بدون ربط بالإقرار: تُعتمد في التطبيق فقط)
  async function drvApproveAll(xs) {
    const ok = [], fresh = [], dups = []; let err = '', dupX = null;
    drvAll().forEach(y => { if (y.drvCopy) y.drvCopy.fresh = false; });
    for (const x of xs) {
      if (!srvOn()) { err = err || 'اربط التطبيق بالإقرار أولًا: الاعتماد يكتب الفاتورة في الإقرار ويحفظ ملفها في مجلد الوجهة'; continue; }
      try { if (await drvApprove(x, null, true)) fresh.push(x); ok.push(x); if (x.drvCopy.dupOf.length) dups.push(x); }
      catch (e) { console.warn(e); err = err || ((e && e.message) || 'تعذّر الاتصال بالإقرار'); if (e && e.dup && !dupX) dupX = x; }
    }
    if (dupX) dupShow(dupX);
    const srcs = [...new Set(ok.filter(x => x.drv).map(x => x.drv.src))];
    let msg = '';
    if (ok.length === 1 && ok[0].drvCopy) msg = ' · اسم الملف الآن \u2066' + ok[0].drvCopy.name + '\u2069'; else if (fresh.length) msg = ` · نُسخت ${fresh.length} فاتورة إلى مجلد الوجهة`;
    if (dups.length) msg += ` · ⚠ ${dups.length === 1 ? 'مشابهة للفاتورة رقم ' + dups[0].drvCopy.dupOf.join('، ') : dups.length + ' فواتير مشابهة لفواتير سابقة'}`;
    setTimeout(() => srcs.forEach(drvSettle), 7500); // بعد مهلة التراجع
    return { ok, fresh, err, msg, dup: !!dupX };
  }
  // ---------- الفاتورة المكررة: لا تُعتمد في كل الأحوال. نعرض الأصلية وملفها، ونتيح تعديل الجديدة أو حذفها ----------
  const dupSig = x => vatShort(x.vendor_tax_number) + '|' + String(x.invoice_number || '').trim().toLowerCase();
  // ---------- اشتباه تكرار (تنبيه فقط، لا يمنع الاعتماد ولا الرفع): نفس المورد ونفس التاريخ ونفس الإجمالي، ورقم الفاتورة مختلف ----------
  const sdCents = v => { const t = n2(v); return typeof t === 'number' && isFinite(t) ? Math.round(t * 100) : null; };
  const softSig = x => vatShort(x.vendor_tax_number) + '|' + dOf(x) + '|' + sdCents(x.total) + '|' + invKey(x.invoice_number);
  function softLocal(x) { const v = vatShort(x.vendor_tax_number), d = dOf(x), c = sdCents(x.total), k = invKey(x.invoice_number); if (!v || !d || c == null) return [];
    return list.filter(y => y !== x && vatShort(y.vendor_tax_number) === v && dOf(y) === d && sdCents(y.total) === c && invKey(y.invoice_number) !== k); }
  function softOf(x) { if (x.softOk && x.softOk === softSig(x)) return null; // المستخدم أكّد أنها ليست مكررة
    const loc = softLocal(x), w = x.softW && x.softW.k === softSig(x) ? x.softW : null; return loc.length || (w && w.ids.length) ? { loc, srv: w ? w.ids : [], orig: w ? w.orig || [] : [] } : null; }
  const softHtml = x => { const o = softOf(x); if (!o) return '';
    const a = o.srv.map(n => `في الإقرار ${idT(n)}`).concat(o.loc.map(y => `في التطبيق رقم ${y.invoice_number || '—'}`));
    return `<p class="nmdiff sdline" role="note">⚠ اشتباه تكرار: نفس المورد والتاريخ والمبلغ برقم فاتورة مختلف (${esc(a.join('، '))}). <button type="button" class="lnkb" data-softcmp="${esc(x.id)}">👁 قارن</button></p>`; };
  async function sdFile(box, get) { // يعرض ملف الفاتورة (PDF أو صورة) داخل صندوق المقارنة
    box.innerHTML = '<p class="dfmsg">⏳ جارٍ جلب الملف…</p>';
    try { const f = await get(); if (!f || !f.bytes) throw new Error(f && f.err || 'الملف غير متوفر');
      const wrap = document.createElement('div'); wrap.className = 'dfpages';
      if (/pdf/i.test(f.mime || '') || /\.pdf$/i.test(f.name || '')) { if (!window.pdfjsLib) throw new Error('قارئ PDF غير محمّل');
        const doc = await pdfjsLib.getDocument({ data: f.bytes.slice() }).promise, n = Math.min(doc.numPages, 3), W = Math.max(box.clientWidth - 10, 260), dpr = Math.min(window.devicePixelRatio || 1, 2);
        for (let i = 1; i <= n; i++) { const pg = await doc.getPage(i), v0 = pg.getViewport({ scale: 1 }), vp = pg.getViewport({ scale: W / v0.width * dpr }), cv = document.createElement('canvas'); cv.width = vp.width; cv.height = vp.height; cv.style.width = '100%'; await pg.render({ canvasContext: cv.getContext('2d'), viewport: vp }).promise; wrap.appendChild(cv); }
        doc.destroy(); }
      else { const im = document.createElement('img'); im.alt = 'ملف الفاتورة'; im.style.maxWidth = '100%'; im.src = URL.createObjectURL(new Blob([f.bytes], { type: f.mime || 'image/jpeg' })); wrap.appendChild(im); }
      box.replaceChildren(wrap); }
    catch (e) { box.innerHTML = `<p class="dfmsg">⚠ ${esc(e && e.message || e)}</p>`; } }
  const sdLocalFile = async id => { const r = await IMG.get(id), b = r && r.blob; if (!b) return { err: 'ملفها غير محفوظ في هذا المتصفح' }; return { name: b.name || '', mime: b.type || '', bytes: new Uint8Array(await b.arrayBuffer()) }; };
  const sdSrvFile = async n => { const j = await gsPost({ action: 'declFile', id: n }, { ms: 120000, noRetry: true }); if (!j || !j.ok || !j.b64) return { err: j && j.error || 'تعذّر جلب الملف' }; const bin = atob(j.b64), u = new Uint8Array(bin.length); for (let i = 0; i < bin.length; i++) u[i] = bin.charCodeAt(i); return { name: j.name, mime: j.mime || '', bytes: u }; };
  function sdOpen(id) {
    const x = list.find(y => y.id === id), o = x && softOf(x); if (!o) { toast('لا يوجد اشتباه تكرار لهذه الفاتورة الآن'); return; }
    const cols = [{ t: 'هذه الفاتورة', v: vLabel(x), vat: vatShort(x.vendor_tax_number), no: x.invoice_number, d: dOf(x), tot: x.total, tax: x.tax_amount, file: () => sdLocalFile(x.id) }]
      .concat(o.srv.map(n => { const g = (o.orig || []).find(z => String(z.invId) === String(n)) || {}; return { t: 'في الإقرار ' + idT(n), v: g.vendor || '', vat: g.vatNo || '', no: g.no || '', d: g.date || '', tot: g.total, tax: g.vat, file: () => sdSrvFile(n) }; }))
      .concat(o.loc.map(y => ({ t: 'في التطبيق' + (y.verified ? ' (معتمدة)' : ''), v: vLabel(y), vat: vatShort(y.vendor_tax_number), no: y.invoice_number, d: dOf(y), tot: y.total, tax: y.tax_amount, file: () => sdLocalFile(y.id) })));
    const R = [['المورد', 'v'], ['الرقم الضريبي', 'vat'], ['رقم الفاتورة', 'no'], ['التاريخ', 'd'], ['الإجمالي', 'tot'], ['الضريبة', 'tax']];
    const cell = (c, k) => (k === 'tot' || k === 'tax') ? (blank(c[k]) ? '—' : money(c[k])) : esc(c[k] || '—');
    $('sdB').innerHTML = `<p class="note">نفس المورد ونفس التاريخ ونفس الإجمالي، لكن رقم الفاتورة مختلف. قد تكون نفس الفاتورة قُرئ رقمها خطأ، أو فاتورتين حقيقيتين. هذا تنبيه فقط ولا يمنع الرفع.</p>
      <div style="overflow-x:auto"><table class="spdt"><thead><tr><th></th>${cols.map(c => `<th>${esc(c.t)}</th>`).join('')}</tr></thead><tbody>${R.map(([l, k]) => `<tr><th>${l}</th>${cols.map(c => `<td${k === 'no' ? ' style="background:#fff3c4"' : ''}><bdi>${cell(c, k)}</bdi></td>`).join('')}</tr>`).join('')}</tbody></table></div>
      <div class="sdfiles" style="display:grid;grid-template-columns:repeat(${Math.min(cols.length, 3)},minmax(0,1fr));gap:8px;margin-top:10px">${cols.map((c, i) => `<div><b>${esc(c.t)}</b><div class="sdf" data-sdf="${i}" style="border:1px solid #c9cdd6;border-radius:8px;min-height:120px;overflow:auto;max-height:60vh"></div></div>`).join('')}</div>
      <div class="vdb"><button type="button" id="sdOk">✓ ليست مكررة (إخفاء التنبيه)</button><button type="button" id="sdDel">🗑 حذف هذه الفاتورة</button><form method="dialog"><button>إغلاق</button></form></div>`;
    const d = $('sdDlg'); if (!d.open) d.showModal();
    cols.forEach((c, i) => { const b = $('sdB').querySelector(`[data-sdf="${i}"]`); if (b) sdFile(b, c.file); });
    $('sdOk').onclick = () => { x.softOk = softSig(x); save(); d.close(); draw(); toast('أُخفي تنبيه اشتباه التكرار لهذه الفاتورة'); };
    $('sdDel').onclick = () => { if (x.verified && upl(x)) { toast('الفاتورة مرفوعة في الإقرار: احذفها من تبويب الإقرار'); return; } d.close(); trashInv(x, 'مكررة (اشتباه: نفس المورد والتاريخ والمبلغ)'); };
  }
  document.addEventListener('click', e => { const b = e.target.closest && e.target.closest('[data-softcmp]'); if (!b) return; e.preventDefault(); sdOpen(b.dataset.softcmp); });
  const dupLive = x => !x.verified && x.dupOrig && x.dupOrig.k === dupSig(x) ? x.dupOrig : null; // تُنسى بعد تعديل المورد أو رقم الفاتورة
  function dupShow(x) {
    const o = dupLive(x); if (!o) return; const d = $('dupDlg'); if (!d) return;
    const row = (k, v) => v === '' || v == null ? '' : `<tr><th>${esc(k)}</th><td>${esc(v)}</td></tr>`;
    $('dupDlgB').innerHTML = `<p class="vdv">الفاتورة الجديدة: <b>${esc(x.vendor_name || 'مورد غير معروف')}</b> · فاتورة ${esc(x.invoice_number || '')} · ${esc(money(x.total))}${x.invoice_date ? ' · ' + esc(x.invoice_date) : ''}</p>
      <p class="vdw">⛔ لا يمكن اعتمادها: نفس المورد ونفس رقم الفاتورة موجودة في الإقرار. عدّل بياناتها إن كانت قُرئت خطأً، أو احذفها إن كانت مكررة فعلًا.</p>
      ${(o.orig.length ? o.orig : o.ids.map(n => ({ invId: n }))).map(r => `<div class="dupo"><h3>الفاتورة الأصلية${o.xs ? ' في سجلات المشاريع (ExpensesT)' : ''} · رقم ${esc(idT(r.invId))}</h3>
        <table>${row('رقم الفاتورة', r.no)}${row('المورد', r.vendor)}${row('التاريخ', r.date)}${row('المبلغ', r.total === '' || r.total == null ? '' : money(r.total))}${row('الضريبة', r.vat === '' || r.vat == null ? '' : money(r.vat))}${row('المشروع', r.project ? projLabel(r.project) : '')}${row('طريقة الدفع', r.pay)}${row('الحالة', r.status)}${row('أُدخلت', r.by)}${row('ملاحظات', r.note)}</table>
        ${r.url ? `<a class="dupf" href="${esc(r.url)}" target="_blank" rel="noopener">📄 عرض ملف الأصلية${r.file ? ' (<bdi dir="ltr">' + esc(r.file) + '</bdi>)' : ''}</a>` : '<p class="muted">لا يوجد ملف محفوظ لها في مجلد الوجهة.</p>'}</div>`).join('')}`;
    d.dataset.id = x.id; if (!d.open) d.showModal(); $('dupDlgEdit').focus();
  }
  function dupEdit(x) {
    if (ipd.open) { ipdSel(x.id); return; }
    if (vw.mode !== 'cards') { ipdOpen(); ipdSel(x.id); return; }
    if (curTab !== 'i') showTab('i'); vw.show = ''; saveVw(); draw(); const c = $('c-' + x.id); if (!c) return;
    c.scrollIntoView({ block: 'start', behavior: RM ? 'auto' : 'smooth' }); const f = c.querySelector('input,select,textarea'); if (f) setTimeout(() => f.focus({ preventScroll: true }), 300);
  }
  document.addEventListener('click', e => {
    const b = e.target.closest('#dupDlgEdit,#dupDlgDel,#dupDlgNo,[data-dupshow]'); if (!b) return;
    if (b.dataset.dupshow) { const x = list.find(y => y.id === b.dataset.dupshow); if (x) dupShow(x); return; }
    const d = $('dupDlg'), x = list.find(y => y.id === d.dataset.id); d.close(); if (!x || b.id === 'dupDlgNo') return;
    if (b.id === 'dupDlgEdit') { dupEdit(x); return; }
    const o = dupLive(x), n = o ? o.ids.join('، ') : '';
    if (ipd.open && ipd.cur === x.id) { const or = ipdOrder(), i = or.indexOf(x), nx = or.slice(i + 1).find(y => !y.verified) || or.find(y => !y.verified && y !== x); ipd.cur = nx ? nx.id : null; ipd.k = ''; }
    trashInv(x, (x.drv ? 'مرفوضة: ' : '') + 'مكررة للفاتورة رقم ' + n + ' في الإقرار'); if (ipd.open) ipdMaybeDone();
  });
  // ---------- الرفع إلى الإقرار: خطوة مستقلة بعد الاعتماد ----------
  // الاعتماد محلي وفوري. الرفع: تحدد فواتير معتمدة وتضغط «⬆ رفع إلى الإقرار»، فتُرفع بترتيب تاريخ الفاتورة (الأقدم أولًا)،
  // كل واحدة برقم مؤقت (م-N) ورقم InvID النهائي عند الدمج، ويُحفظ ملفها في مجلد الربع، وتُرفض المكررة برسالة.
  var up = { open: false, sel: new Set(), busy: false, prog: '', rep: '', ask: false };
  function upWarnLive(x) { return x.upWarn && !x.upWarn.merged && x.upWarn.k === dupSig(x) ? x.upWarn : null; } // تنبيه «مدموجة سابقًا» القديم (من ExpensesT) يُتجاهل
  const upDays = x => (Date.now() - (Date.parse(x.verAt || x.at || '') || Date.now())) / 864e5;
  const upOrder = (a, b) => cmpAr(dOf(a) || '9999', dOf(b) || '9999') || cmpAr(invKey(a.invoice_number), invKey(b.invoice_number)) || cmpAr(String(a.at || ''), String(b.at || ''));
  // طلب تخزين دائم من المتصفح مرة واحدة: حتى لا تُمسح ملفات الفواتير المعتمدة قبل رفعها (مهم في الآيباد)
  function upKeep() { try { if (navigator.storage && navigator.storage.persist && !upKeep.done) { upKeep.done = 1; navigator.storage.persisted().then(p => p || navigator.storage.persist()).catch(() => { }); } } catch { } }
  // تحذير مبكر (لا يمنع الاعتماد): هل في الإقرار فاتورة بنفس المورد ونفس الرقم؟ الرفض الفعلي يكون عند الرفع
  async function upWarnCheck(xs, quiet) {
    xs = xs.filter(x => pendUp(x) && x.vendor_tax_number && x.invoice_number); if (!xs.length || !srvOn()) return;
    let j; try { j = await gsPost({ action: 'invCheck', orig: 1, items: xs.map(x => ({ id: x.id, no: String(x.invoice_number || ''), vat: String(x.vendor_tax_number || ''), d: dOf(x), t: n2(x.total) })) }, { ms: 60000, noRetry: true }); } catch (e) { console.warn(e); return; }
    if (!j || !j.ok || !j.found) return; let hit = 0;
    if (j.soft) xs.forEach(x => { const f = j.soft[x.id]; if (f && f.length) x.softW = { k: softSig(x), ids: f.map(String), orig: j.origs ? f.map(n => j.origs[n]).filter(Boolean) : [] }; else delete x.softW; });
    const mk = {}; // قرار المستخدم 10 ديسمبر: لا مقارنة مع ExpensesT ولا مع سجل الدمج القديم؛ التكرار من InvoiceT في «نموذج الفواتير» فقط
    xs.forEach(x => { const f = j.found[x.id]; if (f && f.length) { x.upWarn = { k: dupSig(x), ids: f.map(String), file: (j.files && j.files[x.id]) || '', orig: j.origs ? f.map(n => j.origs[n]).filter(Boolean) : null, at: Date.now() }; hit++; if (!quiet) toast(`⚠ الفاتورة ${x.invoice_number} تبدو مكررة لفاتورة في الإقرار (رقم ${f.map(idT).join('، ')}): ستُرفض عند الرفع. راجعها`); }
      else if (mk[x.id]) { x.upWarn = { k: dupSig(x), ids: [String(mk[x.id])], merged: true }; hit++; toast(`⚠ الفاتورة ${x.invoice_number}: نفس المورد ونفس الرقم دُمجت سابقًا في ExpensesT (InvID ${mk[x.id]}). تأكد أنها ليست مكررة قبل رفعها`); }
      else delete x.upWarn; });
    save(); if (hit || quiet) draw();
  }
  // عدّاد الرفع حسب الحالة (طلب المستخدم 10 ديسمبر): رُفعت / مكررة رُفضت / تعذّرت / في طابور الخادم / متبقية
  function upCntHtml(c, fin) { if (!c) return ''; const r = c.N - c.ok.length - c.dups.length - c.bad.length - c.skip.length - (c.bg || 0);
    const chip = (n, t, k) => `<span class="ucc ${k}${n ? '' : ' z'}"><b>${n}</b> ${t}</span>`;
    return `<div class="ucnt" role="status" aria-live="polite">${chip(c.N, 'محددة', 'n')}${chip(c.ok.length, '☁ رُفعت', 'ok')}${chip(c.dups.length, '⛔ مكررة رُفضت', 'bad')}${chip(c.bad.length + c.skip.length, '⚠ لم تُرفع', 'w')}${c.bg ? chip(c.bg, '⏱ في طابور الخادم', 'n') : ''}${fin ? '' : chip(Math.max(0, r), '⏳ متبقية', 'n')}</div>`; }
  function upDraw() {
    try { nvSync(); } catch { }
    const el = $('upBox'); if (!el || !up) return;
    dgDraw();
    const P0 = list.filter(x => pendUp(x) && !x.upQd && !upWarnLive(x)).sort(upOrder), QD = list.filter(x => pendUp(x) && x.upQd).length;
    el.hidden = !isVerTab() || (!P0.length && !QD && !up.rep && !up.busy && !list.some(x => pendUp(x) && upWarnLive(x))); if (el.hidden) return;
    up.sel.forEach(id => { if (!P0.some(x => x.id === id)) up.sel.delete(id); });
    const old = P0.filter(x => upDays(x) > 2).length, n = up.sel.size;
    const item = x => { const w = upWarnLive(x), m = must(x);
      return `<label class="upi"><input type="checkbox" data-upsel="${esc(x.id)}"${up.sel.has(x.id) ? ' checked' : ''}${up.busy ? ' disabled' : ''}><span><b>${esc(vLabel(x))}</b> · رقم <bdi>${esc(x.invoice_number || '—')}</bdi> · ${esc(dOf(x) || 'بلا تاريخ')} · ${esc(money(x.total))}${w ? ` <em class="bad">⚠ ${w.merged ? 'دُمجت فاتورة بنفس المورد والرقم في ExpensesT' : 'تبدو مكررة لـ'} InvID ${esc(w.ids.join('، '))}</em>` : ''}${softOf(x) ? ` <button type="button" class="lnkb" data-softcmp="${esc(x.id)}">⚠ اشتباه تكرار: قارن</button>` : ''}${x.upErr ? ` <em class="bad">⚠ ${esc(x.upErr)}</em>` : ''}${m.length ? ` <em class="bad">${esc(mustMsg(m))}</em>` : ''}</span></label>`; };
    const DN = list.filter(x => pendUp(x) && !x.upQd && upWarnLive(x)).length;
    el.innerHTML = `<div class="uph"><b>${P0.length ? `⬆ بانتظار الرفع إلى الإقرار: ${P0.length} فاتورة` : DN ? '✓ لا توجد فواتير جاهزة للرفع' : '✓ لا توجد فواتير معتمدة بانتظار الرفع'}${DN ? ` <span class="bad">(و${DN} مكررة: في قسم «🔁 الفواتير المكررة» أعلاه)</span>` : ''}</b>${P0.length && !up.busy ? `<button type="button" id="upTog">${up.open ? '▴ إخفاء القائمة' : '☑ اختيار ورفع…'}</button>` : ''}</div>
      ${QD ? `<p class="upprog">⏱ ${QD} فاتورة من مجلد Drive في طابور الرفع على الخادم: تُرفع حتى لو أغلقت الآيباد، وتظهر نتيجتها هنا عند الرجوع. <button type="button" class="lnkb" id="upQChk">تحديث الآن</button></p>` : ''}
      ${old ? `<p class="dupn">⚠ ${old} فاتورة معتمدة منذ أكثر من يومين ولم تُرفع بعد. ملفاتها محفوظة في هذا المتصفح فقط حتى ترفعها.</p>` : ''}
      ${up.busy ? `${upCntHtml(up.cnt)}<p class="upprog" role="status">${esc(up.prog)}</p>` : ''}
      ${up.open && P0.length && !up.busy ? `<div class="upl">${P0.map(item).join('')}</div>
        <div class="zbtns"><button type="button" id="upAll">تحديد الكل</button><button type="button" id="upNone">إلغاء التحديد</button>
        <button type="button" class="vgo${up.ask ? ' arm' : ''}" id="upGo"${n ? '' : ' disabled'}>${up.ask ? `⚠ اضغط مرة أخرى للتأكيد: رفع ${n} فاتورة` : `⬆ رفع ${n || ''} ${n === 1 ? 'فاتورة' : 'فواتير'} إلى الإقرار`}</button></div>
        <small>تُرفع بترتيب تاريخ الفاتورة (الأقدم أولًا). كل فاتورة تأخذ رقم InvID التالي في الإقرار، ويُحفظ ملفها في مجلد الربع في مجلد الوجهة، وتُكتب في InvoiceT ورابط ملفها في InvFileDoc. الفواتير التي تبدو مكررة (نفس الرقم الضريبي ونفس رقم الفاتورة في الإقرار) لا تظهر هنا: تجدها في قسم «🔁 الفواتير المكررة» أعلاه مع الأصلية لتعدّلها أو تحذفها.</small>` : ''}
      ${up.rep ? `<div class="uprep" role="status">${up.rep}<button type="button" class="lnkb" id="upRepX">إغلاق</button></div>` : ''}`;
  }
  // ---------- المكررة المحتملة: كل فاتورة جديدة بجانب الأصلية في الإقرار (طلب المستخدم 10 ديسمبر) ----------
  // تُجمع حسب الأصلية (InvID)، وتُقارن خاناتها، ويُعرض الملفان جنبًا إلى جنب. المكررة لا تُرفع أبدًا: المتاح تعديل الجديدة أو حذفها فقط
  const dg = { open: new Set(), last: '', urls: {}, fetched: false, sel: new Set(), ask: false };
  const dgDrv = u => { const m = String(u || '').match(/\/d\/([\w-]{20,})/) || String(u || '').match(/[?&]id=([\w-]{20,})/); return m ? m[1] : ''; };
  const dgNum = v => blank(v) || !isFinite(+v) ? null : Math.round(+v * 100);
  const dgDay = v => { const m = String(v || '').match(/^(\d{4})-(\d{2})-(\d{2})/); return m ? m[1] + '-' + m[2] + '-' + m[3] : String(v || '').trim(); };
  const dgShowD = v => { const m = String(v || '').match(/^(\d{4})-(\d{2})-(\d{2})/); return m ? m[3] + '-' + m[2] + '-' + m[1] : String(v || ''); };
  function dgDraw() {
    const el = $('dupCmp'); if (!el) return;
    const on = curTab === 'i' || curTab === 'v';
    // (1) مكررة لفاتورة في الإقرار: معتمدة تنتظر الرفع وظهر تنبيه، أو رفضها الإقرار عند الرفع فرجعت تحت المراجعة
    const S = on ? list.filter(x => (pendUp(x) && !x.upQd && upWarnLive(x)) || (!x.verified && dupLive(x))).sort(upOrder) : [];
    if (S.length && !dg.fetched && srvOn()) { const need = S.filter(x => pendUp(x) && !x.upWarn.orig); if (need.length) { dg.fetched = true; upWarnCheck(need, true); } }
    // (2) مكررة داخل التطبيق: فاتورتان أو أكثر في هذا الجهاز بنفس المورد ونفس رقم الفاتورة
    const inS = new Set(S), A = on ? dupGroups().map(g => g.filter(x => !inS.has(x))).filter(g => g.length > 1) : [];
    const N = S.length + A.reduce((n, g) => n + g.length, 0);
    if (!N) { el.hidden = true; if (dg.last) { el.innerHTML = ''; dg.last = ''; } return; }
    const G = new Map(); S.forEach(x => { const w = upWarnLive(x) || dupLive(x), k = 's|' + w.ids.join('،'); if (!G.has(k)) G.set(k, { k, w, xs: [] }); G.get(k).xs.push(x); });
    const st = x => x.verified ? 'معتمدة · لم تُرفع' : dupLive(x) ? 'رفضها الإقرار عند الرفع' : 'تحت المراجعة';
    const F = [['المورد', r => r.vendor, x => vLabel(x)], ['الرقم الضريبي', r => r.vatNo, x => vatShort(x.vendor_tax_number)], ['رقم الفاتورة', r => r.no, x => x.invoice_number],
      ['التاريخ', r => dgShowD(r.date), x => dgShowD(x.invoice_date), (a, x) => dgDay(a.date) === dgDay(x.invoice_date)],
      ['الإجمالي', r => money(r.total), x => money(x.total), (a, x) => dgNum(a.total) === dgNum(x.total)],
      ['الضريبة', r => money(r.vat), x => money(x.tax_amount), (a, x) => dgNum(a.vat) === dgNum(x.tax_amount)],
      ['الحالة', r => 'في الإقرار' + (r.by ? ' (أُدخلت ' + (r.by === 'التطبيق' ? 'من التطبيق' : r.by) + ')' : ''), x => st(x)]];
    const asO = x => ({ vendor: vLabel(x), vatNo: vatShort(x.vendor_tax_number), no: x.invoice_number, date: x.invoice_date, total: x.total, vat: x.tax_amount });
    const btns = (xs, lb) => xs.map((x, i) => { const s = xs.length > 1 ? ' ' + (i + 1) : ''; return `<label class="dgck"><input type="checkbox" data-dgsel="${esc(x.id)}"${dg.sel.has(x.id) ? ' checked' : ''}> حدد ${lb}${s}</label><button type="button" data-dged="${esc(x.id)}">✏️ تعديل ${lb}${s}</button><button type="button" class="del" data-dgdel="${esc(x.id)}">🗑 حذف ${lb}${s}</button>`; }).join('');
    const newPane = (x, t) => `<div class="dgp"><b><span>📄 ${t} · رقم <bdi>${esc(x.invoice_number || '')}</bdi></span><button type="button" class="lnkb" data-dgview="${esc(x.id)}">⛶ تكبير</button></b><div class="dgi" data-dgimg="${esc(x.id)}"><p class="dgn">⏳ تحميل الملف…</p></div></div>`;
    const tog = k => { const op = dg.open.has(k); return `<button type="button" data-dgf="${esc(k)}" aria-expanded="${op}">${op ? '▴ إخفاء الملفات' : '👁 عرض الملفات جنبًا إلى جنب'}</button>`; };
    const srvGrp = g => {
      const os = g.w.orig && g.w.orig.length ? g.w.orig : g.w.ids.map(n => ({ invId: n, url: g.w.file || '' })), o = os[0], has = !!(g.w.orig && g.w.orig.length);
      const same = has && g.xs.every(x => dgDay(o.date) === dgDay(x.invoice_date) && dgNum(o.total) === dgNum(x.total));
      const verdict = !has ? '' : same ? `<span class="dgv same">⛔ نفس المورد والرقم والتاريخ والمبلغ: على الأغلب مكررة فعلًا. تأكد من الملفين ثم احذف الجديدة.</span>`
        : `<span class="dgv diff">⚠ يختلف التاريخ أو المبلغ: ربما قُرئ رقم الفاتورة أو الرقم الضريبي خطأً. افتح الملفين، وإن كانت فاتورة أخرى فعدّل رقمها.</span>`;
      const lb = g.xs.length > 1 ? i => 'الجديدة ' + (i + 1) : () => 'الجديدة';
      const body = has ? `<div class="dgw"><table class="dgt"><thead><tr><th></th>${os.map(r => `<th>الأصلية في الإقرار<br>InvID <bdi>${esc(idT(r.invId))}</bdi></th>`).join('')}${g.xs.map((x, i) => `<th>${lb(i)} (في التطبيق)</th>`).join('')}</tr></thead>
          <tbody>${F.map(([t, fo, fx, eq]) => `<tr><th>${t}</th>${os.map(r => `<td><bdi>${esc(fo(r) || '—')}</bdi></td>`).join('')}${g.xs.map(x => `<td${eq && !eq(o, x) ? ' class="ne" title="يختلف عن الأصلية"' : ''}><bdi>${esc(fx(x) || '—')}</bdi></td>`).join('')}</tr>`).join('')}</tbody></table></div>`
        : `<p class="dgn">${g.xs.map(x => `<b>${esc(vLabel(x))}</b> · رقم <bdi>${esc(x.invoice_number || '—')}</bdi> · ${esc(dgShowD(x.invoice_date) || 'بلا تاريخ')} · ${esc(money(x.total))} · ${esc(st(x))}`).join('<br>')}<br><small>تفاصيل الأصلية تظهر هنا بعد تحديث كود الخادم (لصق Code.gs ثم نسخة جديدة).</small></p>`;
      const files = !dg.open.has(g.k) ? '' : `<div class="dgf">${os.map(r => { const fid = dgDrv(r.url); return `<div class="dgp"><b><span>📄 الأصلية · InvID <bdi>${esc(idT(r.invId))}</bdi></span>${r.url ? `<a href="${esc(r.url)}" target="_blank" rel="noopener">↗ فتح في Drive</a>` : ''}</b>${fid ? `<iframe src="https://drive.google.com/file/d/${esc(fid)}/preview" title="ملف الأصلية ${esc(idT(r.invId))}" loading="lazy"></iframe>` : `<p class="dgn">⚠ لا يوجد ملف مرتبط بالأصلية في الإقرار (InvFileDoc فارغ).</p>`}</div>`; }).join('')}
          ${g.xs.map((x, i) => newPane(x, lb(i))).join('')}</div><small>معاينة ملف الأصلية تحتاج أن تكون مسجّلًا في Google على هذا المتصفح.</small>`;
      return `<div class="dg"><h4>☁ مكررة لفاتورة في الإقرار · InvID <bdi>${esc(g.w.ids.map(idT).join('، '))}</bdi></h4>${verdict}${body}<div class="zbtns">${tog(g.k)}${btns(g.xs, 'الجديدة')}</div>${files}</div>`;
    };
    const appGrp = xs => {
      const k = 'a|' + dupKey(xs[0]), o = asO(xs[0]), same = xs.every(x => dgDay(o.date) === dgDay(x.invoice_date) && dgNum(o.total) === dgNum(x.total));
      const verdict = same ? `<span class="dgv same">⛔ نفس البيانات: نسخ من نفس الفاتورة. أبقِ واحدة واحذف الباقي.</span>` : `<span class="dgv diff">⚠ يختلف التاريخ أو المبلغ: ربما قُرئ رقم إحداها خطأً. افتح الملفات وعدّل الرقم الخطأ.</span>`;
      const body = `<div class="dgw"><table class="dgt"><thead><tr><th></th>${xs.map((x, i) => `<th>النسخة ${i + 1}</th>`).join('')}</tr></thead>
        <tbody>${F.map(([t, , fx, eq]) => `<tr><th>${t}</th>${xs.map((x, i) => `<td${i && eq && !eq(o, x) ? ' class="ne" title="يختلف عن النسخة 1"' : ''}><bdi>${esc(fx(x) || '—')}</bdi></td>`).join('')}</tr>`).join('')}</tbody></table></div>`;
      const files = !dg.open.has(k) ? '' : `<div class="dgf">${xs.map((x, i) => newPane(x, 'النسخة ' + (i + 1))).join('')}</div>`;
      return `<div class="dg"><h4>📱 مكررة داخل التطبيق · ${esc(vLabel(xs[0]))} · رقم <bdi>${esc(xs[0].invoice_number || '')}</bdi> · ${xs.length} نسخ</h4>${verdict}${body}<div class="zbtns">${tog(k)}${btns(xs, 'النسخة')}</div>${files}</div>`;
    };
    const nc = exactCopies().length;
    // تحديد جماعي: «المطابقة تمامًا» = الجديدة التي يطابق تاريخها ومبلغها الأصلية، أو النسخ الزائدة (غير الأولى) داخل التطبيق
    const all = S.concat(...A), sure = []; G.forEach(g => { const o = g.w.orig && g.w.orig[0]; if (o) g.xs.forEach(x => { if (dgDay(o.date) === dgDay(x.invoice_date) && dgNum(o.total) === dgNum(x.total)) sure.push(x); }); });
    A.forEach(xs => xs.slice(1).forEach(x => { if (dgDay(xs[0].invoice_date) === dgDay(x.invoice_date) && dgNum(xs[0].total) === dgNum(x.total)) sure.push(x); }));
    dg.sel.forEach(id => { if (!all.some(x => x.id === id)) dg.sel.delete(id); }); dg.sure = sure.map(x => x.id); const ns = dg.sel.size;
    const bulk = `<div class="dgbulk"><label><input type="checkbox" id="dgAll"${ns && ns === all.length ? ' checked' : ''}> تحديد الكل (${all.length})</label>${sure.length ? `<button type="button" id="dgSure">☑ تحديد المطابقة تمامًا (${sure.length})</button>` : ''}
      <button type="button" class="del" id="dgBulk"${ns ? '' : ' disabled'}>🗑 حذف المحددة${ns ? ' (' + ns + ')' : ''}</button>
      ${dg.ask && ns ? `<div class="trask" role="alert"><b>نقل ${ns} فاتورة مكررة إلى «🗑 الفواتير المحذوفة»؟</b>سبب الحذف: مكررة. يمكنك التراجع، أو استرجاعها لاحقًا من الفواتير المحذوفة.<div class="zbtns"><button type="button" class="del" id="dgBulkOk">نعم، احذف ${ns}</button><button type="button" id="dgBulkNo">تراجع</button></div></div>` : ''}</div>`;
    const html = `<h3>🔁 الفواتير المكررة (${N})</h3>
      <p>هنا فقط تجد كل فاتورة مكررة، بجانب أصلها: <b>☁ مكررة لفاتورة في الإقرار</b> (نفس الرقم الضريبي ونفس رقم الفاتورة موجودة في الإقرار) أو <b>📱 مكررة داخل التطبيق</b> (نسختان في هذا الجهاز). الخانات المظللة بالأصفر مختلفة. المكررة لا تُعتمد ولا تُرفع: إن كانت مكررة فعلًا احذفها (تذهب إلى «🗑 الفواتير المحذوفة» ويمكن استرجاعها)، وإن قُرئ رقمها خطأً فعدّله.${S.length ? ' <button type="button" class="lnkb" id="dgRe">🔄 إعادة التحقق مع الإقرار</button>' : ''}</p>
      ${N > 1 ? bulk : ''}${[...G.values()].map(srvGrp).join('')}${A.map(appGrp).join('')}
      ${nc ? (copyAsk ? `<div class="cpask" role="alert"><b>نقل ${nc} نسخة مطابقة تمامًا إلى «الفواتير المحذوفة»؟</b> تبقى نسخة واحدة من كل فاتورة، ويمكن استرجاع المحذوف.<div class="zbtns"><button type="button" class="del" id="cpOk">نعم، انقلها</button><button type="button" id="cpNo">تراجع</button></div></div>`
        : `<div class="zbtns"><button type="button" class="del" id="cpDel">🗑 حذف النسخ المطابقة تمامًا (${nc})</button><small>نفس الملف ونفس البيانات، أُضيف أكثر من مرة.</small></div>`) : ''}`;
    el.hidden = false; if (html === dg.last) return; // لا نعيد رسم المعاينات (Drive) بلا تغيير
    dg.last = html; el.innerHTML = html;
    el.querySelectorAll('[data-dgimg]').forEach(dgFill);
  }
  async function dgFill(box) {
    const id = box.dataset.dgimg; let rec = null; try { rec = await IMG.get(id); } catch { }
    const x = list.find(y => y.id === id);
    if (!rec && x && x.old) { try { const u = await OLD.get(id); if (u && u.length) rec = { pages: u.map(v => typeof v === 'string' ? v : URL.createObjectURL(v)) }; } catch { } }
    if (!box.isConnected) return;
    const pg = (rec && rec.pages) || [];
    if (pg.length) { box.innerHTML = pg.map((u, i) => `<img alt="صفحة ${i + 1}" src="${esc(u)}">`).join(''); return; }
    if (rec && rec.blob) { if (!dg.urls[id]) dg.urls[id] = URL.createObjectURL(rec.blob); const pdf = /pdf/i.test(rec.blob.type || '');
      box.innerHTML = pdf ? `<iframe src="${esc(dg.urls[id])}" title="ملف الفاتورة الجديدة"></iframe>` : `<img alt="ملف الفاتورة الجديدة" src="${esc(dg.urls[id])}">`; return; }
    box.innerHTML = '<p class="dgn">⚠ لا يوجد ملف محفوظ لهذه الفاتورة على هذا الجهاز.</p>';
  }
  document.addEventListener('change', e => { const t = e.target; if (!t || !t.matches) return;
    if (t.matches('[data-dgsel]')) { if (t.checked) dg.sel.add(t.dataset.dgsel); else dg.sel.delete(t.dataset.dgsel); dg.ask = false; dgDraw(); return; }
    if (t.id === 'dgAll') { dg.sel.clear(); if (t.checked) list.filter(isDupX).forEach(x => dg.sel.add(x.id)); dg.ask = false; dgDraw(); } });
  document.addEventListener('click', e => {
    const c = e.target.closest && e.target.closest('#dgSure,#dgBulk,#dgBulkOk,#dgBulkNo');
    if (c) { if (c.id === 'dgSure') { dg.sel = new Set(dg.sure || []); dg.ask = false; } else if (c.id === 'dgBulk') dg.ask = true; else if (c.id === 'dgBulkNo') dg.ask = false;
      else { const xs = list.filter(x => dg.sel.has(x.id)); dg.ask = false; dg.sel.clear(); if (xs.length) {
        const pos = xs.map(x => [x, list.indexOf(x)]), now = new Date().toISOString();
        xs.forEach(x => { const w = upWarnLive(x) || dupLive(x); list.splice(list.indexOf(x), 1); x.deletedAt = now; x.delReason = (x.drv ? 'مرفوضة: ' : '') + (w ? 'مكررة للفاتورة رقم ' + w.ids.map(idT).join('، ') + ' في الإقرار' : 'مكررة داخل التطبيق (نفس المورد ونفس رقم الفاتورة)'); trash.unshift(x); delete rrS[x.id]; });
        save(); saveTrash(); draw(); if (ipd.open) ipdDraw();
        undoBar(`نُقلت ${xs.length} فاتورة مكررة إلى «🗑 الفواتير المحذوفة»`, () => { pos.sort((a, q) => a[1] - q[1]).forEach(([x, i]) => { trash.splice(trash.indexOf(x), 1); delete x.deletedAt; delete x.delReason; list.splice(Math.min(i, list.length), 0, x); }); save(); saveTrash(); draw(); if (ipd.open) ipdDraw(); },
          () => xs.forEach(x => { if (!x.deletedAt) return; if (x.drvCopy || delPending(x)) drvDropCopy(x); else if (x.drv) drvReject(x); })); } }
      dgDraw(); return; }
    const b = e.target.closest('[data-dgf],[data-dged],[data-dgdel],[data-dgview],#dgRe'); if (!b) return;
    if (b.id === 'dgRe') { const xs = list.filter(x => pendUp(x) && upWarnLive(x)); if (!xs.length) { toast('المكررة التي رفضها الإقرار: عدّل رقمها أو احذفها'); return; } if (!srvOn()) { toast('⚠ لا اتصال بالإقرار'); return; } b.disabled = true; b.textContent = '⏳ جارٍ التحقق…'; upWarnCheck(xs, true).then(() => { const n = xs.filter(x => upWarnLive(x)).length; toast(n < xs.length ? `✓ ${xs.length - n} لم تعد مكررة وصارت جاهزة للرفع` : 'لا تغيير: ما زالت مكررة'); dg.last = ''; dgDraw(); }); return; }
    if (b.dataset.dgf) { const k = b.dataset.dgf; if (dg.open.has(k)) dg.open.delete(k); else dg.open.add(k); dgDraw(); return; }
    if (b.dataset.dgview) { view(b.dataset.dgview); return; }
    const x = list.find(y => y.id === (b.dataset.dged || b.dataset.dgdel)); if (!x) return; const w = upWarnLive(x) || dupLive(x), ids = w ? w.ids.map(idT).join('، ') : '';
    if (b.dataset.dged) { if (x.verified) setVerified(x, false); x.vNote = w ? `⚠ مكررة للفاتورة ${ids} في الإقرار: إن قُرئ رقم الفاتورة أو الرقم الضريبي خطأً فصحّحه ثم اعتمدها من جديد.` : '⚠ مكررة داخل التطبيق: صحّح رقم الفاتورة إن قُرئ خطأً، أو احذف هذه النسخة.'; save(); ipdOpen(); ipdSel(x.id); return; }
    if (b.dataset.dgdel) trashInv(x, (x.drv ? 'مرفوضة: ' : '') + (w ? 'مكررة للفاتورة رقم ' + ids + ' في الإقرار' : 'مكررة داخل التطبيق (نفس المورد ونفس رقم الفاتورة)'));
  });
  // استمرار الرفع على الآيباد (قرار المستخدم 9 ديسمبر): Safari يوقف الصفحة عند قفل الشاشة أو مغادرتها، فـ
  // (1) الشاشة تبقى مضاءة أثناء الرفع (Wake Lock)، (2) قائمة الدفعة تُحفظ ويُستأنف الرفع تلقائيًا عند الرجوع أو إعادة فتح الصفحة.
  // إعادة إرسال فاتورة انقطع طلبها آمنة: الإقرار يعرفها بمعرّفها فتأخذ رقمها وملفها نفسيهما
  const UPQ = 'invoice-simple-upq-v1'; let upWL = null, upHid = false;
  async function upWake(on) { try { if (on && 'wakeLock' in navigator && !document.hidden && !upWL) { upWL = await navigator.wakeLock.request('screen'); upWL.addEventListener('release', () => { upWL = null; }); } else if (!on && upWL) { const w = upWL; upWL = null; await w.release(); } } catch (e) { console.warn(e); } }
  const upQ = () => { try { return JSON.parse(localStorage.getItem(UPQ) || 'null'); } catch { return null; } };
  const upQSet = q => { try { if (q && q.ids && q.ids.length) localStorage.setItem(UPQ, JSON.stringify(q)); else localStorage.removeItem(UPQ); } catch { } };
  const upQDone = x => { const q = upQ(); if (q) upQSet(Object.assign(q, { ids: q.ids.filter(i => i !== x.id) })); };
  const upVisible = () => document.hidden ? new Promise(ok => { const f = () => { if (!document.hidden) { document.removeEventListener('visibilitychange', f); ok(); } }; document.addEventListener('visibilitychange', f); }) : Promise.resolve();
  function upResume() { const q = upQ(); if (!q || up.busy || !gs || document.hidden) return; if ((q.n || 0) >= 3) { upQSet(null); return; }
    const ids = q.ids.filter(id => list.some(x => x.id === id && pendUp(x))); if (!ids.length) { upQSet(null); return; }
    upQSet({ ids, n: (q.n || 0) + 1 }); ids.forEach(id => up.sel.add(id)); toast(`⏳ استئناف رفع ${ids.length} فاتورة إلى الإقرار من حيث توقف…`); fiAuto = true; upRun(true).finally(() => { fiAuto = false; }); }
  document.addEventListener('visibilitychange', () => { if (document.hidden) { if (up.busy) upHid = true; return; } if (up.busy) upWake(true); else setTimeout(upResume, 1500); });
  addEventListener('online', () => setTimeout(upResume, 1500)); setTimeout(upResume, 5000); // بعد إعادة فتح الصفحة
  // نتائج طابور الرفع على الخادم: تُطبَّق على الفواتير كما لو رُفعت من هنا (رقمها، ملفها، أو رفضها لأنها مكررة)
  // «⏱ اسحبها من الطابور»: يحذف طلبها من طابور الخادم إن لم يبدأ رفعها، فتصبح قابلة للتعديل أو الحذف
  document.addEventListener('click', async e => { const b = e.target.closest && e.target.closest('[data-qdpull]'); if (!b) return; const x = list.find(y => y.id === b.dataset.qdpull); if (!x || !x.upQd) return;
    if (!fiNeed()) return; b.disabled = true;
    try { const j = await fiCall({ action: 'fiQueueCancel', ids: [x.id] }, 60000); if (!j.ok) throw new Error(j.error || 'تعذّر سحبها من الطابور');
      if ((j.cancelled || []).map(String).includes(String(x.id))) { delete x.upQd; up.sel.delete(x.id); save(); draw(); if (ipd.open) ipdDraw(); toast('✓ سُحبت من الطابور: عدّلها أو احذفها الآن، ثم ارفعها من جديد'); }
      else { toast('الخادم بدأ رفعها أو انتهى منه فلم تُسحب. أعرض النتيجة الآن'); upQPoll(true); }
    } catch (er) { toast('⚠ ' + ((er && er.message) || 'تعذّر الاتصال بالإقرار')); } finally { b.disabled = false; } });
  let upQT = null, upQBusy = false;
  function upQTick() { clearTimeout(upQT); if (list.concat(trash).some(x => x.upQd)) upQT = setTimeout(() => upQPoll(), 20000); }
  async function upQPoll(loud) {
    const xs = list.concat(trash).filter(x => x.upQd); if (!xs.length || upQBusy || !gs || document.hidden) return; upQBusy = true;
    try { const j = await fiCall({ action: 'fiQueueGet', ids: xs.map(x => x.id) }, 60000); if (!j.ok) throw new Error(j.error || 'تعذّر');
      let n = 0, d = 0, b = 0; const srcs = new Set(), okX = [], ghost = [];
      xs.forEach(x => { const q = j.res && j.res[x.id];
        if (!q) { if (Date.now() - Date.parse(x.upQd.at) > 864e5) { delete x.upQd; x.upErr = 'لم أجدها في طابور الرفع على الخادم: ارفعها من جديد'; b++; } return; } // ضاعت من الطابور: تعود بانتظار الرفع
        if (q.st === 'بانتظار' || !q.res) return; delete x.upQd;
        try { drvFin(x, q.res, false); drvSent(x); udAdd(x); delete x.upErr; delete x.upWarn; if (!x.deletedAt) delete x.vNote; n++; okX.push(x); if (x.drv && x.drv.src) srcs.add(x.drv.src); if (trash.includes(x)) ghost.push(x); }
        catch (e) { if (e && e.dup) { const o = dupLive(Object.assign({}, x, { verified: false })); x.verified = false; delete x.upWarn; x.vNote = `⛔ لم تُرفع: مكررة للفاتورة رقم ${o ? o.ids.map(idT).join('، ') : ''} ${o && o.xs ? 'في سجلات المشاريع (ExpensesT)' : 'في الإقرار'}. عدّل رقمها أو احذفها`; d++; }
          else { x.upErr = (e && e.message) || 'تعذّر الرفع على الخادم'; b++; } } });
      if (n) dNeed();
      if (n || d || b) { save(); saveTrash(); draw(); if (ipd.open) ipdDraw();
        toast([n ? `☁ رُفعت ${n} فاتورة على الخادم` : '', d ? `⛔ ${d} مكررة عادت للمراجعة` : '', b ? `⚠ تعذّر رفع ${b}` : ''].filter(Boolean).join(' · '));
        try { await Promise.all([...srcs].map(s => drvSettle(s))); } catch (e) { console.warn(e); } upPurge(okX);
        if (ghost.length) alertBox(`⚠ ${ghost.length} فاتورة كانت في «الفواتير المحذوفة» لكن الخادم رفعها إلى الإقرار قبل حذفها: ${ghost.map(x => (x.invoice_number || '') + (upId(x) ? ' (رقم ' + idT(upId(x)) + ')' : '')).join('، ')}. إن كنت لا تريدها احذفها من «📊 الإقرار».`); }
      else if (loud) toast(`⏱ ما زالت ${xs.length} فاتورة في طابور الخادم${j.wait ? ` (${j.wait} بانتظار الرفع هناك)` : ''}`);
    } catch (e) { console.warn(e); if (loud) toast('⚠ ' + ((e && e.message) || 'تعذّر الاتصال بالإقرار')); }
    finally { upQBusy = false; upQTick(); }
  }
  document.addEventListener('visibilitychange', () => { if (!document.hidden) setTimeout(() => upQPoll(), 1200); }); setTimeout(() => upQPoll(), 6000);
  // الاعتماد يرفع الفاتورة إلى الإقرار مباشرة في الخلفية (قرار المستخدم 9 ديسمبر): لا مرحلة «جاهزة للرفع»
  let upSoonT = 0;
  function upSoon(ms) { clearTimeout(upSoonT); upSoonT = setTimeout(() => {
    if (up.busy) { upSoon(4000); return; } if (!GURL || !gs || !navigator.onLine || document.hidden) return; if (srv.ver == null) { gsPost({ action: 'zonesGet' }, { ms: 30000, noRetry: true }).then(j => { if (j && j.ok) { srvVer(j.ver); upSoon(500); } }).catch(e => console.warn(e)); return; } if (srvOld()) return; // بلا نوافذ تنبيه في الرفع التلقائي
    const xs = list.filter(x => pendUp(x) && !x.upQd && !(x.lateAsk && !x.lateQ) && (!x.upErr || Date.now() - (x.upTry || 0) > 6e5) && !upWarnLive(x) && !must(x).length && !edA[x.id]); if (!xs.length) return; // التي تعذّر رفعها: محاولة تلقائية كل 10 دقائق
    xs.forEach(x => up.sel.add(x.id)); fiAuto = true; upRun().catch(e => console.warn(e)).finally(() => { fiAuto = false; }); }, ms || 2500); }
  document.addEventListener('visibilitychange', () => { if (!document.hidden) upSoon(3000); }); addEventListener('online', () => upSoon(3000)); setTimeout(() => upSoon(8000), 0);
  async function upRun(auto) {
    if (up.busy || !fiNeed()) return; if (!(await srvVerOk())) return;
    const xs = list.filter(x => up.sel.has(x.id) && pendUp(x) && !x.upQd).sort(upOrder); if (!xs.length) { upQSet(null); return; }
    up.busy = true; up.ask = false; up.rep = ''; const ok = [], dups = [], bad = [], skip = [], retry = []; let stop = '', stopTgt = false;
    up.cnt = { N: xs.length, ok, dups, bad, skip, bg: 0 };
    upQSet({ ids: xs.map(x => x.id), n: auto ? ((upQ() || {}).n || 1) : 0 }); upHid = false; upWake(true);
    drvAll().forEach(y => { if (y.drvCopy) y.drvCopy.fresh = false; });
    const many = srv.ver >= 20261209, N = xs.length; let done = 0;
    const fail = (x, e) => { console.warn(e);
      if (!(e && (e.dup || e.code)) && (upHid || document.hidden || !navigator.onLine) && (x._rt || 0) < 2) { x._rt = (x._rt || 0) + 1; retry.push(x); return; } // انقطع بسبب القفل أو الخلفية: يُعاد إرساله عند الرجوع
      upQDone(x);
      if (e && e.dup) { const o = dupLive(Object.assign({}, x, { verified: false })); x.verified = false; delete x.upWarn; x.vNote = `⛔ لم تُرفع: مكررة للفاتورة رقم ${o ? o.ids.join('، ') : ''} في الإقرار. عدّل رقمها أو احذفها`; dups.push(x); up.sel.delete(x.id); }
      else { x.upErr = (e && e.message) || 'تعذّر الاتصال بالإقرار'; x.upTry = Date.now(); bad.push(x); ucStop(x, e); if (e && (e.code === 'folders' || e.code === 'exp' || e.code === 'tgt' || e.code === 'pw') || !navigator.onLine) stop = x.upErr; if (e && e.code === 'tgt') stopTgt = true; } upDraw(); };
    const win = x => { upQDone(x); drvSent(x); udAdd(x); delete x.upErr; delete x.upWarn; delete x.vNote; ok.push(x); up.sel.delete(x.id); upDraw(); dNeed(); };
    const todo = xs.slice(); let bgN = 0, bgErr = '';
    // تجهيز ملفات الفواتير التالية (تصغير الصورة وتحويلها) أثناء رفع الدفعة الحالية، بدل انتظار الرفع ثم التجهيز
    const preP = new Map(), prep = x => { if (!preP.has(x)) { const p = drvPrep(x); p.catch(() => { }); preP.set(x, p); } return preP.get(x); };
    const sig0 = new Map(xs.map(x => [x, JSON.stringify(invOf(x))])); // تغيّرت الفاتورة بعد تجهيزها (نادر): تُجهَّز من جديد
    // فواتير مجلد Drive الجديدة: تُوضع في طابور الرفع على الخادم (يرفعها المؤقت حتى لو أُغلق الآيباد)
    const bg = srv.ver >= SRV_BG ? todo.filter(x => x.drv && !x.drv.local && x.drv.src && (x.drv.parts || 1) <= 1 && !x.drvCopy && !x.srvKey && !x.sentInvId && !must(x).length) : [];
    if (bg.length) { up.prog = `⏳ جارٍ وضع ${bg.length} فاتورة من مجلد Drive في طابور الرفع على الخادم…`; upDraw();
      try { const its = []; for (const x of bg) its.push((await drvPrep(x)).body);
        const j = await fiCall({ action: 'fiQueue', items: its }, 120000); if (!j.ok) throw Object.assign(new Error(j.error || 'تعذّر'), { code: j.code });
        const at = new Date().toISOString(); bg.forEach(x => { x.upQd = { at }; delete x.upErr; upQDone(x); up.sel.delete(x.id); todo.splice(todo.indexOf(x), 1); }); bgN = bg.length; up.cnt.bg = bgN; save(); upQTick(); }
      catch (e) { console.warn(e); bgErr = (e && e.message) || ''; } } // تعذّر الطابور: تُرفع من هنا كالمعتاد
    for (;;) {
    while (todo.length) {
      // حتى 3 فواتير في طلب واحد (أسرع: اتصال وقفل واحد بدل ثلاثة). الإقرار يطبّق القواعد نفسها على كل فاتورة وبالترتيب نفسه
      const grp = []; let size = 0;
      while (todo.length && grp.length < (many ? (srv.ver >= 20261237 ? 5 : 3) : 1)) { const x = todo[0];
        if (!list.includes(x) || !pendUp(x)) { todo.shift(); done++; continue; }
        if (stop) { skip.push(x); todo.shift(); done++; continue; }
        const mm = must(x); if (mm.length) { x.upErr = mustMsg(mm).replace(/^⛔\s*/, ''); bad.push(x); todo.shift(); done++; continue; }
        if (preP.has(x) && sig0.get(x) !== JSON.stringify(invOf(x))) preP.delete(x);
        let P0; try { P0 = await prep(x); } catch (e) { preP.delete(x); fail(x, e); todo.shift(); done++; continue; }
        const sz = (P0.body.b64 || '').length; if (grp.length && size + sz > 6e6) break;
        grp.push({ x, P0 }); size += sz; todo.shift(); }
      if (!grp.length) continue;
      up.prog = `⏳ جارٍ رفع ${done + 1}${grp.length > 1 ? '–' + (done + grp.length) : ''} من ${N}: ${grp.map(g => vLabel(g.x)).join('، ')}`; upDraw();
      grp.forEach(g => preP.delete(g.x)); if (!stop) todo.slice(0, 5).forEach(y => { if (list.includes(y) && pendUp(y)) prep(y); }); // الدفعة التالية تُجهَّز الآن
      if (grp.length === 1) { const { x, P0 } = grp[0]; try { await drvFin(x, await fiCall(P0.body), P0.had); win(x); } catch (e) { fail(x, e); } save(); done++; continue; }
      let J = null, err = null; try { J = await fiCall({ action: 'fiApproveMany', items: grp.map(g => g.P0.body) }, 330000); if (!J.many || !Array.isArray(J.results)) throw new Error(J.error || 'تعذّر الرفع'); } catch (e) { err = e; }
      grp.forEach((g, i) => { const r = J && J.results[i];
        if (!r) { if (err) fail(g.x, err); else todo.unshift(g.x); return; } // لم يصلها الدور قبل حد الوقت: تُرسل في الطلب التالي
        try { drvFin(g.x, r, g.P0.had); win(g.x); } catch (e) { fail(g.x, e); } });
      done += J ? J.results.length : grp.length; save();
    }
    if (!retry.length) break;
    // الشاشة قُفلت أو الصفحة في الخلفية: ننتظر الرجوع (والاتصال) ثم نكمل الباقي
    up.prog = `⏸ توقف الرفع مؤقتًا (الشاشة مقفلة أو الصفحة في الخلفية). سيُستأنف تلقائيًا: بقي ${retry.length + todo.length}`; upDraw();
    await upVisible(); if (!navigator.onLine) await new Promise(ok => addEventListener('online', ok, { once: true }));
    upHid = false; upWake(true); done -= retry.length; todo.unshift(...retry.splice(0));
    }
    xs.forEach(x => { delete x._rt; }); upQSet(null); upWake(false);
    const srcs = [...new Set(ok.filter(x => x.drv).map(x => x.drv.src))]; try { await Promise.all(srcs.map(s => drvSettle(s))); } catch (e) { console.warn(e); } // يُحذف ملف المصدر بعد رفع كل فواتيره
    const ids = ok.map(upId).filter(Boolean).map(String).sort((a, b) => idNum(a) - idNum(b) || (a > b ? 1 : a < b ? -1 : 0));
    up.busy = false; up.prog = ''; const C = up.cnt; up.cnt = null;
    up.rep = [upCntHtml(C, true), bgN ? `<p>⏱ وُضعت ${bgN} فاتورة من مجلد Drive في طابور الرفع على الخادم: تُرفع حتى لو أغلقت الآيباد أو غادرت الصفحة، وتظهر نتيجتها هنا عند رجوعك.</p>` : '', bgErr ? `<p class="bad">⚠ لم يعمل الرفع في الخلفية فرُفعت من هنا: ${esc(bgErr)}</p>` : '', ok.length ? `<p>☁ رُفعت ${ok.length} فاتورة إلى الإقرار${ids.length ? ` (الأرقام <bdi>${idT(ids[0])}${ids.length > 1 ? ' إلى ' + idT(ids[ids.length - 1]) : ''}</bdi>)` : ''}، وحُفظت ملفاتها في مجلدات الربع.</p>` : '',
      dups.length ? `<p class="bad">⛔ رُفضت ${dups.length} مكررة وعادت «تحت المراجعة»: ${dups.map(x => esc(x.invoice_number || '')).join('، ')}</p>` : '',
      bad.length ? `<p class="bad">⚠ تعذّر رفع ${bad.length} وبقيت بانتظار الرفع: ${esc(bad[0].upErr || '')}</p>` : '',
      skip.length ? `<p class="bad">توقف الرفع، وبقيت ${skip.length} فاتورة بانتظار الرفع: ${esc(stop)}</p>` : ''].join('') || '<p>لم يُرفع شيء.</p>';
    save(); draw(); if (ipd.open) ipdDraw();
    if (bgN && !ok.length) toast(`⏱ وُضعت ${bgN} فاتورة في طابور الرفع على الخادم`); else toast(ok.length ? `☁ رُفعت ${ok.length} فاتورة إلى الإقرار${dups.length + bad.length + skip.length ? ` · لم تُرفع ${dups.length + bad.length + skip.length}` : ''}` : '⚠ لم تُرفع أي فاتورة');
    if (dups.length === 1 && !ok.length) dupShow(dups[0]);
    if (stop && !(uc.halt && $('devDlg').open)) toast('⛔ توقف الرفع: ' + stop.replace(/^⛔\s*(توقف (الحفظ|الرفع): )?/, '')); // والمركز مفتوح: السبب ظاهر فيه
    if (stopTgt && !fiAuto) setTimeout(() => setGate(() => fiOpen('⚠ ' + stop, false)), 400);
    upPurge(ok);
  }
  // بعد الحفظ في الإقرار تُحذف الفاتورة من التطبيق فورًا مع صورتها وملفها ومسودتها ونتائج قراءتها (قرار المستخدم 10 ديسمبر: تنظيف الواجهة وذاكرة المتصفح، بلا تراجع).
  // لا تُحذف إلا بعد أن يؤكد الإقرار حفظ السطر والملف. التصحيح بعد ذلك من «📊 الإقرار» ← تعديل (نفس InvID ونفس السطر)
  const purgeOk = x => list.includes(x) && x.verified && upl(x) && !edA[x.id] && !syncPending(x) && (!x.drv || x.drvGone) && !(ipd.pend && ipd.pend.has(x.id));
  function purgeOne(x) { upfAdd(x); const i = list.indexOf(x); if (i >= 0) list.splice(i, 1);
    [edA, edBusy, edErr, edGone, edWipeAsk, rvPages, rrS].forEach(o => { try { delete o[x.id]; } catch (e) { } }); IMG.del(x.id); if (ipd.cur === x.id) ipd.cur = null; }
  function upPurge(xs, quiet) {
    const gone = (xs || []).filter(purgeOk); if (!gone.length) { memDraw(); return; }
    const ids = gone.map(upId).filter(Boolean).map(String).sort((a, b) => idNum(a) - idNum(b) || (a > b ? 1 : a < b ? -1 : 0));
    gone.forEach(purgeOne); save(); draw(); if (ipd.open) ipdDraw(); memDraw();
    if (!quiet) toast(`✓ حُفظت ${gone.length > 1 ? gone.length + ' فواتير' : 'الفاتورة'} في الإقرار${ids.length ? ` برقم ${idT(ids[0])}${ids.length > 1 ? ' إلى ' + idT(ids[ids.length - 1]) : ''}` : ''} · نُظِّف الجهاز من ${gone.length > 1 ? 'صورها ومسوداتها' : 'صورتها ومسودتها'}`);
  }
  // مؤشر «ذاكرة الجهاز» في الشريط العلوي: عدد الفواتير الباقية على هذا الجهاز (والمساحة التي يشغلها التطبيق)
  let memUse = null;
  function memDraw() { const el = $('nvMem'); if (!el) return; const n = list.length;
    el.className = 'nvmem' + (n ? '' : ' ok'); el.textContent = n ? `📱 على هذا الجهاز: ${n} ${n === 1 ? 'فاتورة' : n === 2 ? 'فاتورتان' : n <= 10 ? 'فواتير' : 'فاتورة'}` : '';
    el.title = 'ما يحفظه التطبيق على هذا الجهاز' + (memUse != null ? ` · المساحة المستعملة الآن ${(memUse / 1048576).toFixed(1)} م.ب` : ''); }
  // الضغط على «على الجهاز: N»: يفتح 🧾 الفواتير عند مكان هذه الفواتير (تحت المراجعة، أو المعتمدة التي لم تُحفظ بعد في الإقرار، أو المرفوضة والمحذوفة)
  // الضغط على «على الجهاز: N» (طلب المستخدم 12 ديسمبر): نافذة تبيّن كل فاتورة باقية ولماذا، وتتحقق من الإقرار مباشرة:
  // المعتمدة الموجودة في الإقرار (نفس المورد والرقم والتاريخ والإجمالي، ولها ملف) تُنظَّف تلقائيًا، والتي تحت المراجعة ووُجدت في الإقرار يُعرض حذفها من الجهاز
  const memNav = () => { const nr = list.filter(x => !x.verified).length, nv = list.length - nr;
    if (nr) { nvGo('rev'); setTimeout(() => { const l = $('list'); if (l) l.scrollIntoView({ block: 'start', behavior: 'smooth' }); }, 40); }
    else if (nv) nvGo('up');
    else { nvGo('rev'); trShow = true; draw(); setTimeout(() => { const t = $('trSec'); if (t && !t.hidden) t.scrollIntoView({ block: 'start', behavior: 'smooth' }); }, 40); } };
  function memWhy(x) {
    if (x.memIn) return `موجودة في الإقرار برقم ${idT(x.memIn)}${x.verified ? '' : ' (نسخة تحت المراجعة على الجهاز)'}`;
    if (!x.verified) return dupLive(x) ? 'تحت المراجعة: مكررة لفاتورة في الإقرار' : must(x).length ? 'تحت المراجعة: ناقصة' : 'تحت المراجعة: لم تُعتمد بعد';
    if (!upl(x)) return x.upQd ? 'في طابور الرفع على الخادم' : x.upErr ? 'لم تُرفع: ' + x.upErr : 'معتمدة تنتظر الحفظ في الإقرار';
    if (edA[x.id]) return 'قيد التعديل'; if (syncPending(x)) return 'تغيير لم يصل إلى الإقرار بعد';
    if (x.drv && !x.drvGone) return 'محفوظة في الإقرار، وملفها المصدر في مجلد «رفع جديد» لم يُنقل بعد'; if (ipd.pend && ipd.pend.has(x.id)) return 'قيد الحفظ الآن';
    return 'محفوظة في الإقرار'; }
  const memName = x => `${esc(x.invoice_number || 'بلا رقم')} · ${esc(x.vendor_name || '')}${x.total !== '' && x.total != null ? ' · ' + esc(x.total) : ''}`;
  let memBusy = false;
  function memDlgDraw(st) { const B = $('memB'); if (!B) return; const ins = list.filter(x => x.memIn && !x.verified);
    B.innerHTML = (st ? `<p class="prmsg ${st[1]}">${esc(st[0])}</p>` : '') + (list.length ? `<ul class="memul">${list.map(x => `<li><b>${memName(x)}</b><span>${esc(memWhy(x))}</span></li>`).join('')}</ul>` : '<p class="prmsg ok">✓ الجهاز نظيف: لا فواتير باقية</p>');
    const f = $('memDel'); f.hidden = !ins.length; f.textContent = `🗑 احذف${ins.length > 1 ? ' ' + ins.length : ''} من الجهاز`; $('memShow').hidden = !list.length; }
  // التحقق من الإقرار: يرجع عدد ما نُظِّف
  async function memChk(quiet) {
    if (memBusy || !gs || !GURL || !navigator.onLine) return -1; const xs = list.filter(x => x.vendor_tax_number && x.invoice_number && !edA[x.id] && !x.upQd && !(ipd.pend && ipd.pend.has(x.id)) && !syncPending(x)); if (!xs.length) return 0; memBusy = true;
    try {
      const srcs = new Set(xs.filter(x => x.verified && upl(x) && x.drv && !x.drvGone && x.drv.src).map(x => x.drv.src)); // ملف المصدر لم يُنقل: محاولة أخرى
      try { await Promise.all([...srcs].map(s0 => drvSettle(s0))); } catch (e) { console.warn(e); }
      const ys = xs.filter(x => list.includes(x) && !purgeOk(x)); let n = 0; if (xs.some(x => list.includes(x) && purgeOk(x))) { const g = xs.filter(x => list.includes(x) && purgeOk(x)); n += g.length; upPurge(g, true); }
      if (!ys.length) return n;
      const j = await gsPost({ action: 'invCheck', orig: 1, items: ys.map(x => ({ id: x.id, no: String(x.invoice_number || ''), vat: String(x.vendor_tax_number || ''), inv: String(upId(x) || ''), d: dOf(x), t: n2(x.total) })) }, { ms: 60000, noRetry: true });
      if (!j || !j.ok || !j.found) throw new Error(j && j.error || 'تعذّر التحقق من الإقرار');
      const ok = [];
      ys.forEach(x => { delete x.memIn; const f = j.found[x.id]; if (!f || !f.length || !(j.files && j.files[x.id])) return;
        const o = (j.origs ? f.map(k => j.origs[k]) : []).find(o => o && (!o.date || !dOf(x) || o.date === dOf(x)) && (o.total === '' || x.total === '' || x.total == null || Math.abs(Number(o.total) - Number(n2(x.total))) < 0.01));
        if (!o) return; x.memIn = String(o.invId);
        if (!x.verified) return; // تحت المراجعة: يُعرض حذفها، لا يُحذف شيء تلقائيًا
        if (!upl(x)) setInvId(x, o.invId); delete x.upErr; delete x.srvMiss; if (x.drv && !x.drvGone) x.drvGone = true; // الفاتورة وملفها في الإقرار: لا تبقى على الجهاز بسبب ملف المصدر
        ok.push(x); });
      save(); if (ok.length) { n += ok.length; upPurge(ok, quiet); }
      return n;
    } finally { memBusy = false; memDraw(); }
  }
  async function memGo() {
    const d = $('memDlg'); if (!d) { memNav(); return; }
    if (!list.length && !trash.length) { toast('✓ لا توجد فواتير على هذا الجهاز'); return; }
    if (!list.length) { memNav(); return; }
    memDlgDraw(gs ? ['⏳ جاري التحقق من الإقرار…', 'inf'] : null); if (!d.open) d.showModal(); if (!gs) return;
    try { const n = await memChk(true); memDlgDraw(n > 0 ? [`✓ نُظِّف الجهاز من ${n} فاتورة محفوظة في الإقرار`, 'ok'] : n < 0 ? null : list.length ? ['تحققت من الإقرار: هذه الفواتير ما زالت على الجهاز للأسباب المكتوبة', 'inf'] : null); }
    catch (e) { memDlgDraw(['⚠ تعذّر التحقق من الإقرار: ' + ((e && e.message) || 'تعذّر الاتصال'), 'bad']); }
  }
  document.addEventListener('click', e => { const b = e.target.closest('#memDel,#memShow'); if (!b) return; const d = $('memDlg');
    if (b.id === 'memShow') { d.close(); memNav(); return; }
    const xs = list.filter(x => x.memIn && !x.verified); if (!xs.length) return;
    if (b.dataset.arm !== '1') { b.dataset.arm = '1'; b.textContent = `⚠ اضغط مرة أخرى للتأكيد: حذف ${xs.length} من الجهاز`; setTimeout(() => { if (b.isConnected) { b.dataset.arm = ''; memDlgDraw(); } }, 6000); return; }
    b.dataset.arm = ''; xs.forEach(x => trashInv(x, `موجودة في الإقرار برقم ${x.memIn}`)); memDraw(); d.close(); }); // تُغلق النافذة ليظهر شريط «تراجع»
  setTimeout(() => { if (list.some(x => x.verified)) memChk(false).catch(e => console.warn(e)); }, 9000);
  $('nvMem').addEventListener('click', () => devOpen('old')); $('nvMem').addEventListener('keydown', e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); devOpen('old'); } }); // «السابق» في مركز الرفع (فيه زر فحص الإقرار وتنظيف الجهاز)
  function memEst() { try { if (navigator.storage && navigator.storage.estimate) navigator.storage.estimate().then(e => { memUse = e && e.usage; memDraw(); }).catch(() => { }); } catch (e) { } memDraw(); }
  // تنظيف عند فتح التطبيق: الفواتير المحفوظة في الإقرار الباقية على الجهاز، وملفات IndexedDB التي لا تتبع أي فاتورة (بقايا قديمة)
  const TR_DAYS = 30;
  async function memSweep(report) { let n = 0, f = 0;
    try { if (list.concat(trash).some(x => x && x._raw !== undefined)) { list.concat(trash).forEach(x => { if (x) delete x._raw; }); save(); saveTrash(); } } catch (e) { console.warn(e); } // النص الخام القديم يُزال من ذاكرة المتصفح
    try { const xs = list.filter(purgeOk); if (xs.length) { n = xs.length; xs.forEach(purgeOne); save(); draw(); if (ipd.open) ipdDraw(); } } catch (e) { console.warn(e); }
    // «الفواتير المحذوفة» أقدم من 30 يومًا تُحذف نهائيًا مع ملفاتها (كانت تبقى للأبد وتملأ ذاكرة المتصفح)، ما عدا ما عليه عمل لم ينتهِ
    try { const lim = Date.now() - TR_DAYS * 864e5, old = trash.filter(x => x.deletedAt && Date.parse(x.deletedAt) < lim && !x.upQd && !delPending(x) && !syncPending(x));
      if (old.length) { old.forEach(x => { trash.splice(trash.indexOf(x), 1); IMG.del(x.id); }); saveTrash(); draw(); } } catch (e) { console.warn(e); }
    // ملفات بلا فاتورة: لا يُحذف شيء إن فشل الحفظ في هذه الجلسة، ولا ملف عمره أقل من 14 يومًا (قد تكون فاتورته لم تُحفظ لامتلاء الذاكرة)
    try { if (!busy && !queue.length && IMG.keys && !saveBad) { const keep = new Set(list.map(x => x.id).concat(trash.map(x => x.id), Object.keys(live)));
      const ks = await IMG.keys(); for (const k of ks || []) { const s0 = String(k); if (!keep.has(s0) && !s0.startsWith('ex-')) {
        let r = null; try { r = await IMG0.get(k); } catch (e) { } if (r && r.at && Date.now() - r.at < 14 * 864e5) continue;
        await IMG0.del(k); f++; } } } } catch (e) { console.warn(e); }
    memEst(); if (report) toast(n || f ? `🧽 نُظّف الجهاز: ${n ? n + ' فاتورة محفوظة في الإقرار' : ''}${n && f ? ' و' : ''}${f ? f + ' ملف قديم بلا فاتورة' : ''}` : '✓ الجهاز نظيف: لا بقايا');
    return n + f; }
  memEst(); setTimeout(() => memSweep(false), 6000);
  document.addEventListener('click', e => {
    const b = e.target.closest('#upTog,#upAll,#upNone,#upGo,#upRepX,#upQChk'); if (!b || up.busy) return;
    if (b.id === 'upQChk') { upQPoll(true); return; }
    if (b.id === 'upTog') { up.open = !up.open; up.ask = false; if (up.open && !up.sel.size) list.filter(pendUp).forEach(x => { if (!x.upErr && !upWarnLive(x) && !must(x).length) up.sel.add(x.id); }); upDraw(); return; }
    if (b.id === 'upAll') { list.filter(x => pendUp(x) && !x.upQd && !upWarnLive(x)).forEach(x => up.sel.add(x.id)); up.ask = false; upDraw(); return; }
    if (b.id === 'upNone') { up.sel.clear(); up.ask = false; upDraw(); return; }
    if (b.id === 'upRepX') { up.rep = ''; upDraw(); return; }
    if (!up.ask) { up.ask = true; upDraw(); setTimeout(() => { if (up.ask && !up.busy) { up.ask = false; upDraw(); } }, 6000); return; }
    upRun();
  });
  document.addEventListener('change', e => { const c = e.target.closest && e.target.closest('[data-upsel]'); if (!c) return; if (c.checked) up.sel.add(c.dataset.upsel); else up.sel.delete(c.dataset.upsel); up.ask = false; upDraw(); });
  // «🏁 إغلاق الدورة» (الدمج في ExpensesT) حُذف بقرار المستخدم 10 ديسمبر: كل البيانات في «نموذج الفواتير». الكود القديم في الفرع backup-before-contradictions
  let pwExpired = () => { };
  const cyQ = d => /^(\d{4})-(\d{2})-\d{2}$/.test(d || '') ? 'Q' + Math.ceil(+d.slice(5, 7) / 3) + '-' + d.slice(0, 4) : ''; // ربع السنة من التاريخ (للعدادات)
  const cy = { other: null, step: '' };
  function drvSent(x) { if (!x._drvSent) return; x.sentAt = new Date().toISOString(); x.sentRow = x._drvSent; if (x._drvInv) x.sentInvId = x._drvInv; delete x._drvSent; delete x._drvInv; delete x.sendErr; delete x.heldSent; x.sentSig = sentSig(x); x.sentVals = sentValsOf(x); }
  // حذف فاتورة نُسخت سابقًا (بعد إلغاء «مدققة»): تُحذف نسختها من مجلد الوجهة، ويبقى رقمها محجوزًا، وصفها في الإقرار «محذوفة»
  async function drvDropCopy(x) {
    const c = x.drvCopy || (delPending(x) ? { serial: x.sentInvId, url: '', name: 'InvID ' + x.sentInvId } : null); if (!c) return;
    try {
      const j = await fiCall({ action: 'fiUndo', keep: true, id: x.id, why: x.delReason || '', inv: invOf(x), serial: c.serial || x.serial || '', url: c.url || '' }); if (!j.ok) throw new Error(j.error || 'تعذّر الحذف');
      if (j.kept && j.note) { x.delNote = j.note; showRep(j.note, true); }
      x.drvCopyDel = c.name || ('InvID ' + c.serial); delete x.srvKey; delete x.drvCopy; delete x.drvErr; saveTrash(); draw();
    } catch (e) { x.drvErr = (e && e.message) || 'تعذّر الاتصال'; saveTrash(); draw(); toast('⚠ لم تُحذف نسخة الفاتورة من مجلد الوجهة: ' + x.drvErr); }
  }
  // سحب فاتورة مرفوعة من الإقرار لإعادة رفعها: يُحذف سجلها من InvoiceT ونسختها من مجلد الوجهة (رقمها يبقى محجوزًا)، ويعود ملفها المصدر، وترجع «تحت المراجعة» بلا قفل
  const wdBtn = x => x.srvMiss ? reupBtn(x) : `<button type="button" class="del${ipd.wd === x.id ? ' arm' : ''}" data-ipwd="${esc(x.id)}">${ipd.wd === x.id ? '⚠ اضغط مرة أخرى للتأكيد: تُحذف من الإقرار ومن مجلد الوجهة' : '⤺ سحبها من الإقرار لتصحيحها وإعادة رفعها'}</button>`;
  // فاتورة يظن التطبيق أنها مرفوعة لكن التحقق لم يجدها في الإقرار (srvMiss): لا تُسحب (رقمها هناك قد يكون لفاتورة أخرى)، بل تُعاد محليًا لتُرفع برقم جديد
  const reupBtn = x => `<button type="button" class="primary" data-reup="${esc(x.id)}">↺ أعدها للرفع برقم جديد</button>`;
  const missNote = x => `<p class="dupn">⛔ التطبيق يسجّلها مرفوعة${upId(x) ? ' برقم ' + esc(idT(upId(x))) : ''}، لكن آخر تحقق لم يجدها في الإقرار (InvoiceT) بالرقم الضريبي ورقم الفاتورة${upId(x) ? '، والرقم ' + esc(idT(upId(x))) + ' هناك محذوف أو لفاتورة أخرى' : ''}. الصحيح أنها ليست في الإقرار. ${reupBtn(x)}</p>`;
  document.addEventListener('click', e => {
    const b = e.target.closest('[data-reup]'); if (!b) return; const x = list.find(y => y.id === b.dataset.reup); if (!x) return;
    const old = JSON.parse(JSON.stringify(x)), n = upId(x);
    if (x.orig_file != null) { x.file = x.orig_file; x.file_name = x.orig_file_name; }
    ['drvCopy', 'serial', 'orig_file', 'orig_file_name', 'srvKey', '_drvInv', '_drvSent', 'drvCopyDel', 'srvMiss', 'upErr', 'upWarn'].forEach(k => delete x[k]);
    ['sentAt', 'sentSig', 'sentInvId', 'sentRow', 'sentVals', 'heldSent', 'sendErr', 'errSig'].forEach(k => delete x[k]);
    x.srvGone = true; x.vNote = 'لم تكن في الإقرار' + (n ? ' (رقمها السابق ' + n + ' محذوف أو لفاتورة أخرى)' : '') + '. أُعيدت لتُرفع برقم جديد' + (x.verified ? ' من تبويب «المعتمدة».' : ' بعد اعتمادها.');
    if (x.drv) drvAll().forEach(y => { if (y.drv && y.drv.src === x.drv.src) delete y.drvGone; });
    save(); draw(); if (ipd.open) ipdDraw();
    undoBar('أُعيدت الفاتورة للرفع برقم جديد' + (x.verified ? ' (بانتظار الرفع)' : ''), () => { Object.keys(x).forEach(k => delete x[k]); Object.assign(x, old); save(); draw(); if (ipd.open) ipdDraw(); });
  });
  async function wdRun(x) {
    const c = x.drvCopy || { serial: x.sentInvId || upId(x) || '', url: '', name: '' }, d = x.drv;
    const j = await fiCall({ action: 'fiUndo', keep: true, restore: true, id: x.id, srcId: d && !d.local ? d.src : '', why: 'سُحبت من الإقرار لإعادة رفعها', inv: invOf(x), serial: c.serial || x.serial || '', url: c.url || '' });
    if (!j || !j.ok) throw new Error((j && j.error) || 'تعذّر الحذف من الإقرار');
    if (x.orig_file != null) { x.file = x.orig_file; x.file_name = x.orig_file_name; }
    ['drvCopy', 'serial', 'orig_file', 'orig_file_name', 'srvKey', '_drvInv', '_drvSent', 'drvCopyDel', 'srvMiss', 'upErr', 'upWarn', 'verAt'].forEach(k => delete x[k]);
    ['sentAt', 'sentSig', 'sentInvId', 'sentRow', 'sentVals', 'heldSent', 'sendErr', 'errSig'].forEach(k => delete x[k]);
    x.srvGone = true; x.verified = false; x.vNote = 'سُحبت من الإقرار' + (c.serial ? ' (كان رقمها ' + idT(c.serial) + ')' : '') + '. صحّح ما يلزم ثم اعتمدها وارفعها من جديد برقم جديد.';
    if (d) drvAll().forEach(y => { if (y.drv && y.drv.src === d.src) delete y.drvGone; });
    save(); return j;
  }
  document.addEventListener('click', async e => {
    const b = e.target.closest('[data-ipwd]'); if (!b) return;
    const x = list.find(y => y.id === b.dataset.ipwd); if (!x || !upl(x)) return;
    if (!fiNeed()) return;
    if (ipd.wd !== x.id) { ipd.wd = x.id; if (ipd.open) ipdDraw(); setTimeout(() => { if (ipd.wd === x.id) { ipd.wd = null; if (ipd.open) ipdDraw(); } }, 6000); return; }
    ipd.wd = null; b.disabled = true; b.textContent = '⏳ جارٍ السحب من الإقرار…';
    try { const j = await wdRun(x); toast('✓ سُحبت الفاتورة من الإقرار. عدّلها ثم اعتمدها وارفعها من جديد'); if (j.note) showRep(j.note, true); }
    catch (er) { toast('⚠ لم تُسحب: ' + ((er && er.message) || 'تعذّر الاتصال')); }
    draw(); if (ipd.open) ipdDraw();
  });
  async function drvReject(x) {
    const d = x.drv; if (!d || x.drvRej || x.drvCopy) return;
    try {
      if (x.drvDelSrc) { // اختار المستخدم حذف ملف المصدر بدل نقله إلى «مرفوضة»؛ الملف متعدد الفواتير يُحذف بعد انتهاء كل فواتيره (drvSettle)
        if ((d.parts || 1) <= 1) {
          if (d.local) { const src = await locDir('src'); await src.removeEntry(d.name).catch(er => { if (er.name !== 'NotFoundError') throw er; }); }
          else { const j = await fiCall({ action: 'fiDone', srcId: d.src }); if (!j.ok) throw new Error(j.error || 'تعذّر حذف الملف'); }
        }
        x.drvRej = true; delete x.drvErr; saveTrash(); await drvSettle(d.src); return;
      }
      if (d.local) {
        const src = await locDir('src'), rf = await src.getDirectoryHandle('مرفوضة', { create: true }), blob = await locBlob(x);
        if (d.parts > 1) await locWrite(rf, d.name.replace(/\.[a-z0-9]{2,5}$/i, '') + ' - فاتورة ' + d.part + ' من ' + d.parts + '.pdf', blob);
        else { await locWrite(rf, d.name, blob); await src.removeEntry(d.name).catch(() => { }); }
        x.drvRej = true; delete x.drvErr; saveTrash(); await drvSettle(d.src); return;
      }
      let b64 = '';
      if (d.parts > 1) { const r = await IMG.get(x.id); if (!r || !r.blob) throw new Error('ملف الفاتورة غير محفوظ في المتصفح'); b64 = await blob64(r.blob); }
      const j = await fiCall({ action: 'fiReject', srcId: d.src, part: d.part, parts: d.parts, name: d.name, b64 });
      if (!j.ok) throw new Error(j.error || 'تعذّر النقل');
      x.drvRej = true; delete x.drvErr; saveTrash(); await drvSettle(d.src);
    } catch (e) { x.drvErr = (e && e.message) || 'تعذّر الاتصال'; saveTrash(); toast('⚠ لم يُنقل ملف الفاتورة المرفوضة إلى «مرفوضة»: ' + x.drvErr + '. سأحاول مرة أخرى عند «رفع جديد»'); }
  }
  // ---------- أجزاء ملف PDF واحد قُسّم إلى عدة فواتير: التنقل بينها وضمّ جزء إلى الذي قبله ----------
  // الأجزاء معرّفاتها «أصل-1»، «أصل-2»… ولها نفس بصمة الملف الأصلي (sig)
  const sibNo = x => { const m = /^(.*)-(\d+)$/.exec(x.id || ''); return m ? { base: m[1], n: +m[2] } : null; };
  const sibsOf = x => { const a = sibNo(x); if (!a || !x.sig) return []; return list.filter(y => { const b = sibNo(y); return b && b.base === a.base && y.sig === x.sig; }).sort((p, q) => sibNo(p).n - sibNo(q).n); };
  const sibFree = y => !y.verified && !upl(y) && !y.drvCopy && !live[y.id] && !(ipd.pend && ipd.pend.has(y.id)) && !edA[y.id];
  const pgsOf = x => { const m = /ص([\d,\-–]+)(?:\.pdf)?$/i.exec(x.file || ''); return m ? m[1] : ''; };
  let sibArm = '';
  function sibHtml(x) {
    const ss = sibsOf(x); if (ss.length < 2) return '';
    const i = ss.indexOf(x), nx = ss[i + 1], pv = ss[i - 1], lbl = y => `الفاتورة ${ss.indexOf(y) + 1}${pgsOf(y) ? ` (ص${esc(pgsOf(y))})` : ''}`;
    const can = nx && sibFree(x) && sibFree(nx);
    return `<span>📑 هذا الملف قُسّم إلى ${ss.length} فواتير، وهذه ${lbl(x)}. إن كانت الفاتورة ممتدة على أكثر من صفحة فضُمّ الجزء التالي إليها لتتنقّل بين صفحاتها.</span>
      <span class="sibb">${pv ? `<button type="button" data-sibgo="${esc(pv.id)}">→ ${lbl(pv)}</button>` : ''}${nx ? `<button type="button" data-sibgo="${esc(nx.id)}">${lbl(nx)} ←</button>` : ''}${can ? `<button type="button" class="${sibArm === x.id ? 'arm' : 'sibm'}" data-sibm="${esc(x.id)}">${sibArm === x.id ? `اضغط مرة ثانية للتأكيد: ضمّ ${lbl(nx)} إلى هذه` : `⊕ ضمّ ${lbl(nx)} إلى هذه الفاتورة`}</button>` : nx ? '<small>لا يمكن الضمّ لأن إحداهما معتمدة أو مرفوعة أو قيد المعالجة.</small>' : ''}</span>`;
  }
  const pdfLib = () => window.PDFLib ? Promise.resolve(window.PDFLib) : new Promise((ok, no) => { const sc = document.createElement('script'); sc.src = abs('vendor/pdf-lib.min.js'); sc.onload = () => window.PDFLib ? ok(window.PDFLib) : no(new Error('pdf-lib')); sc.onerror = () => no(new Error('تعذّر تحميل مكتبة PDF')); document.head.appendChild(sc); });
  async function sibMerge(id) {
    const x = list.find(y => y.id === id); if (!x) return; const ss = sibsOf(x), y = ss[ss.indexOf(x) + 1];
    if (!y || !sibFree(x) || !sibFree(y)) { toast('لا يمكن الضمّ الآن'); return; }
    try {
      const [ra, rb] = await Promise.all([IMG.get(x.id), IMG.get(y.id)]);
      const pa = (ra && ra.pages) || [], pb = (rb && rb.pages) || [];
      let blob = null;
      if (ra && ra.blob && rb && rb.blob) {
        const L = await pdfLib(), out = await L.PDFDocument.create();
        for (const b of [ra.blob, rb.blob]) { const d = await L.PDFDocument.load(await b.arrayBuffer(), { ignoreEncryption: true }); (await out.copyPages(d, d.getPageIndices())).forEach(pg => out.addPage(pg)); }
        const ga = pgsOf(x), gb = pgsOf(y), rg = ga && gb ? (ga.split(/[-–,]/)[0] + '-' + gb.split(/[-–,]/).pop()) : '';
        const nm = rg ? String(x.file || '').replace(/ص[\d,\-–]+(\.pdf)?$/i, 'ص' + rg + '.pdf') : (x.file || 'فاتورة.pdf');
        blob = new File([await out.save()], nm, { type: 'application/pdf' }); x.file = nm;
      } else if ((ra && ra.blob) || (rb && rb.blob)) { toast('⚠ لم يُضمّ: ملف أحد الجزأين غير محفوظ في المتصفح'); return; }
      // الخانات الفارغة في هذه الفاتورة تُكمَّل من الجزء التالي، وأماكنها تنتقل إلى صفحاته الجديدة
      const KS = ['invoice_number', 'invoice_date', 'total', 'tax_amount', 'vendor_name', 'vendor_tax_number', 'payment_method'];
      const sh = r => r ? Object.assign({}, r, { pg: r.pg === 'last' ? 'last' : (+r.pg || 0) + pa.length }) : r;
      KS.forEach(k => { if (blank(x[k]) && !blank(y[k])) { x[k] = y[k]; if (y.loc && y.loc[k]) { x.loc = x.loc || {}; x.loc[k] = sh(y.loc[k]); } } });
      if (x.drv && y.drv) x.drv.also = (x.drv.also || []).concat([y.drv.part || 1], y.drv.also || []);
      x.merged = (x.merged || 0) + 1;
      if (!await IMG.put(x.id, { pages: pa.concat(pb), blob })) { toast('⚠ تعذّر حفظ الملف المضموم'); return; }
      delete rvPages[x.id]; delete rvPages[y.id]; if (rv.st[x.id]) rv.st[x.id].pg = 0;
      const k = list.indexOf(y); if (k >= 0) list.splice(k, 1); IMG.del(y.id).catch(() => { });
      sibArm = ''; save(); ipd.vid = null; if (ipd.cur === y.id) ipd.cur = x.id; draw(); if ($('ipd') && !$('ipd').hidden) ipdDraw();
      toast(`✓ ضُمّت الصفحات: الفاتورة الآن ${pa.length + pb.length} صفحات. تنقّل بينها من أسفل الصورة. إن نقصت بيانات فاضغط «🔄 إعادة القراءة من الملف»`);
    } catch (e) { console.error(e); toast('⚠ تعذّر الضمّ: ' + ((e && e.message) || e)); }
  }
  document.addEventListener('click', e => {
    const b = e.target.closest('[data-sibgo],[data-sibm]'); if (!b) return;
    if (b.dataset.sibgo) { sibArm = ''; ipdSel(b.dataset.sibgo); return; }
    const id = b.dataset.sibm; if (sibArm !== id) { sibArm = id; ipdDraw(); setTimeout(() => { if (sibArm === id) { sibArm = ''; if (!$('ipd').hidden) ipdDraw(); } }, 6000); return; }
    sibMerge(id);
  });
  // الملف المصدر يُنقل لسلة Drive بعد اعتماد أو رفض كل فواتيره
  async function drvSettle(src) {
    const xs = drvAll().filter(y => y.drv && y.drv.src === src); if (!xs.length || xs.every(y => y.drvGone)) return;
    const parts = xs[0].drv.parts || 1, ap = xs.filter(y => y.drvCopy && !y.deletedAt && y.verified), rj = xs.filter(y => y.drvRej);
    const done = new Set(ap.concat(rj).flatMap(y => [y.drv.part || 1].concat(y.drv.also || []))); if (done.size < parts) return;
    if (parts === 1 && !ap.length) { xs.forEach(y => { y.drvGone = true; }); save(); saveTrash(); return; } // نُقل كما هو إلى «مرفوضة»
    if (xs[0].drv.local) { try { const h = await locDir('src', false); await h.removeEntry(xs[0].drv.name).catch(e => { if (e.name !== 'NotFoundError') throw e; }); xs.forEach(y => { y.drvGone = true; }); save(); saveTrash(); } catch (e) { console.warn(e); } return; }
    try { const j = await fiCall({ action: 'fiDone', srcId: src }); if (j.ok) { xs.forEach(y => { y.drvGone = true; }); save(); saveTrash(); } } catch (e) { console.warn(e); }
  }
  // فاتورة لم يصل تغييرها إلى الإقرار بعد (اعتماد أو حذف أو إلغاء اعتماد، أو ملف «رفع جديد» لم يُنقل/يُحذف بعد)
  function syncPending(x) {
    if (delPending(x)) return true;
    if (x.deletedAt && x.drvCopy) return true; // نسختها وسجلها لم يُحذفا بعد
    if (x.drv && x.deletedAt) return !x.drvCopyDel && !x.drvRej;
    return false;
  }
  // التراجع عن اعتماد فاتورة «رفع جديد» يُحفظ هنا حتى يصل إلى الإقرار (يُعاد تلقائيًا إن انقطع الاتصال)
  const UQK = 'invoice-simple-undo-v1';
  const undoQ = () => { try { return JSON.parse(localStorage.getItem(UQK) || '[]'); } catch { return []; } };
  const undoQSave = a => { try { localStorage.setItem(UQK, JSON.stringify(a)); } catch { } };
  async function undoQRun() {
    for (const u of undoQ()) {
      try { const j = await fiCall({ action: 'fiUndo', id: u.id, srcId: u.srcId || '' }); if (j && j.ok) undoQSave(undoQ().filter(v => v.id !== u.id)); }
      catch (e) { console.warn(e); return; }
    }
  }
  async function drvPending() {
    await undoQRun();
    for (const x of trash.filter(y => y.drv && !y.drvRej && !y.drvCopy && !y.drvCopyDel)) await drvReject(x);
    for (const x of trash.filter(y => y.drvCopy || delPending(y))) await drvDropCopy(x);
    for (const s of [...new Set(drvAll().filter(y => y.drv && !y.drvGone).map(y => y.drv.src))]) await drvSettle(s);
  }
  function delHtml(x) { // حذف الفاتورة من لوحة المراجعة: السبب إلزامي
    if (ipd.rej !== x.id) return '';
    return `<div class="iprej"><h3 id="ipdDelH">🗑 حذف الفاتورة${x.invoice_number ? ' رقم ' + esc(x.invoice_number) : ''}؟</h3><small>${x.drv ? 'يُنقل ملفها إلى مجلد «مرفوضة» داخل مجلد المصدر' + (x.drvCopy ? '، وتُحذف نسختها من مجلد الوجهة' : '') : 'تنتقل إلى «الفواتير المحذوفة» مع السبب، ويمكن استرجاعها'}${x.sentInvId ? ` · وتُحذف من الإقرار (InvoiceT، رقم ${esc(x.sentInvId)})` : ''}</small><b>سبب الحذف (إلزامي)</b>${rsnHtml('ipdRejW')}<input id="ipdRejW" autocomplete="off" placeholder="اكتب السبب" aria-label="السبب" hidden>${srcOptHtml(x)}<div class="delbb"><button type="button" class="keep" id="ipdRejNo">إلغاء، لا تحذف</button><button type="button" class="del" id="ipdRejOk" disabled>احذف الفاتورة</button></div></div>`;
  }
  function drvHtml(x) {
    if (!x.drv) return ''; const c = x.drvCopy;
    return (c ? `<p class="okline">📁 نُسخت إلى مجلد الوجهة${x.drv.local ? ' على الكمبيوتر' : ''} باسم <bdi dir="ltr">${esc(c.name)}</bdi>${c.url ? ` · <a href="${esc(c.url)}" target="_blank" rel="noopener">فتح النسخة</a>` : ''}</p>` : '')
      + (c && c.dupOf.length ? `<p class="drvdup" role="alert">⚠ مكررة: مشابهة للفاتورة ${esc(c.dupOf.join('، '))}</p>` : '')
      ;
  }
  // نافذة المجلدات
  const FIK = [['src', 'fiSrc'], ['dst', 'fiDst'], ['tgt', 'fiTgt']]; // fiTgt: الإقرار الذي يكتب فيه التطبيق
  function fiWarn(st) {
    if (!st || !(st.src.set || st.dst.set)) return '';
    const w = [];
    if (!st.src.ok && st.src.set) w.push(`لم أجد مجلد الفواتير الجديدة${st.src.name ? ' «' + st.src.name + '»' : ''}`);
    if (!st.dst.ok) w.push(st.dst.set ? `لم أجد مجلد الفواتير المقروءة${st.dst.name ? ' «' + st.dst.name + '»' : ''}` : 'لم يُحدد مجلد الفواتير المقروءة');
    if (st.tgt && st.tgt.set && !st.tgt.ok) w.push(`لم أستطع فتح الإقرار${st.tgt.name ? ' «' + st.tgt.name + '»' : ''}`);
    
    if (st.same) w.push('مجلد المصدر والوجهة نفس المجلد');
    return w.length ? '⚠ ' + w.join('، ') + '. حدّث بيانات المجلدات ثم احفظ.' : '';
  }
  // نافذة «مجلدات الفواتير» لا تُفتح تلقائيًا إلا مرة واحدة في كل فتح للتطبيق، ولا أثناء الرفع التلقائي في الخلفية (كانت تتكرر على جهاز جديد)؛ السبب يظهر على الفاتورة نفسها
  let fiAuto = false, fiShown = false;
  function fiOnce(w) { if (fiAuto || fiShown) return; fiShown = true; fiOpen(w); }
  async function fiOpen(warn, after) {
    if (!fiNeed()) return;
    fi.after = !!after; $('fi').hidden = false; document.body.style.overflow = 'hidden';
    if (!fi.st) { $('fiWarn').hidden = true; FIK.forEach(([, id]) => { $(id + 'S').textContent = 'جارٍ التحميل…'; }); try { await fiCall({ action: 'fiState' }); } catch (e) { $('fiWarn').hidden = false; $('fiWarn').textContent = e.message; } }
    fi.pend = {}; $('fiMode').hidden = !canLocal; fiShowMode(); await fiLocNames();
    const st = fi.st, w = warn != null ? warn : fiMode === 'local' ? '' : fiWarn(st);
    $('fiWarn').hidden = !w; $('fiWarn').textContent = w || '';
    FIK.forEach(([k, id]) => { const o = st && st[k] || { set: false }, el = $(id), sm = $(id + 'S');
      el.classList.remove('bad'); el.value = o && o.ok && k !== 'tgt' && !/docs\.google\.com\/spreadsheets/i.test(o.url || '') ? o.url : ''; // لا روابط لملف الإقرار في التطبيق (قرار المستخدم 10 ديسمبر)
      sm.className = o && o.set && !o.ok ? 'bad' : ''; sm.textContent = !o || !o.set ? 'لم يُحدد بعد' : o.ok ? '✓ الحالي: ' + o.name : '✗ «' + (o.name || 'المحدد سابقًا') + '» غير موجود أو لا يمكن الوصول إليه'; });
    setTimeout(() => { const e = FIK.map(([, id]) => $(id)).find(el => !el.value) || $('fiSrc'); e.focus(); }, 50);
  }
  function fiShowMode() {
    $('fiMode').querySelectorAll('[data-fim]').forEach(b => b.setAttribute('aria-pressed', b.dataset.fim === fiMode));
    $('fiLoc').hidden = fiMode !== 'local'; $('fiDrv').hidden = fiMode === 'local';
  }
  async function fiLocNames() {
    if (!canLocal) return;
    for (const k of ['src']) {
      const el = $('fiLsrcS'), h = fi.pend[k] || await FH.get(k);
      el.className = h ? 'ok' : ''; el.textContent = h ? '✓ ' + (fi.pend[k] ? 'المختار: ' : 'الحالي: ') + h.name : 'لم يُحدد بعد';
    }
  }
  $('fiMode').addEventListener('click', e => { const b = e.target.closest('[data-fim]'); if (!b) return; fiMode = b.dataset.fim; fiShowMode(); $('fiWarn').hidden = true; });
  ['src'].forEach(k => { $('fiLsrc').onclick = async () => {
    try { fi.pend[k] = await window.showDirectoryPicker({ id: 'fi-' + k, mode: 'readwrite' }); } catch (e) { if (e.name !== 'AbortError') toast('تعذّر اختيار المجلد: ' + e.message); return; }
    fiLocNames();
  }; });
  function fiClose() { $('fi').hidden = true; document.body.style.overflow = ipd.open ? 'hidden' : ''; }
  $('fiClose').onclick = fiClose;
  $('fi').addEventListener('keydown', e => { if (e.key === 'Escape') fiClose(); });
  $('fiForm').addEventListener('submit', async e => {
    e.preventDefault(); const b = $('fiSave'); if (b.disabled) return;
    b.disabled = true; b.textContent = 'جارٍ التحقق من المجلدات…';
    try {
      if (fiMode === 'local') {
        const src = fi.pend.src || await FH.get('src');
        if (!src) { $('fiWarn').hidden = false; $('fiWarn').textContent = '⚠ اختر مجلد الفواتير الجديدة'; return; }
        const j = await fiCall({ action: 'fiSet', local: true, dst: $('fiDst').value.trim(), tgt: $('fiTgt').value.trim() });
        if (!j.ok) { $('fiWarn').hidden = false; $('fiWarn').textContent = '⚠ ' + (j.error || 'تعذّر الحفظ'); FIK.forEach(([k, id]) => { if (k === 'src') return; const m = j.err && j.err[k]; $(id).classList.toggle('bad', !!m); if (m) { $(id + 'S').className = 'bad'; $(id + 'S').textContent = '✗ ' + m; } }); return; }
        if (!(await FH.put2('src', src))) throw new Error('تعذّر حفظ المجلد في المتصفح');
        if (await src.queryPermission({ mode: 'readwrite' }) !== 'granted') await src.requestPermission({ mode: 'readwrite' });
        try { localStorage.setItem(FMK, 'local'); } catch { }
        fiClose(); toast('حُفظ مجلد هذا الكمبيوتر ومجلد الوجهة ✓'); if (fi.after) fiRun(); return;
      }
      const j = await fiCall({ action: 'fiSet', src: $('fiSrc').value.trim(), dst: $('fiDst').value.trim(), tgt: $('fiTgt').value.trim() });
      if (!j.ok) {
        $('fiWarn').hidden = false; $('fiWarn').textContent = '⚠ ' + (j.error || 'تعذّر الحفظ');
        FIK.forEach(([k, id]) => { const m = j.err && j.err[k]; $(id).classList.toggle('bad', !!m); if (m) { $(id + 'S').className = 'bad'; $(id + 'S').textContent = '✗ ' + m; } });
        return;
      }
      try { localStorage.setItem(FMK, 'drive'); } catch { }
      fiClose(); toast('حُفظت بيانات المجلدات في الإقرار ✓');
      if (fi.after) fiRun();
    } catch (er) { $('fiWarn').hidden = false; $('fiWarn').textContent = '⚠ ' + er.message; }
    finally { b.disabled = false; b.textContent = 'حفظ'; }
  });
  function fiBtn() { const b = $('fiBtn'); b.disabled = fi.busy; b.textContent = fi.busy ? '☁️ جارٍ الجلب…' : fiMode === 'local' ? '💻 من مجلد الكمبيوتر' : '☁️ من مجلد Drive'; }
  async function fiRun() {
    if (fi.busy || !fiNeed()) return;
    fi.busy = true; fiBtn();
    if (fiMode === 'local') { try { await fiRunLocal(); } catch (e) { console.warn(e); progress(null); status('⚠ ' + ((e && e.message) || 'تعذّر قراءة المجلد'), true); } finally { fi.busy = false; fiBtn(); } return; }
    try {
      status('جارٍ فحص مجلدات «رفع جديد»…');
      const j = await fiCall({ action: 'fiList' });
      if (!j.ok) throw new Error(j.error || 'تعذّر قراءة المجلد');
      if (!j.files) { fiNoSrc(); return; }
      await drvPending();
      const known = new Set(drvAll().map(y => y.drv && y.drv.src)
      .concat(        queue.map(q => q.drv && q.drv.src), curJob && curJob.drv ? [curJob.drv.src] : []).filter(Boolean));
      const nw = j.files.filter(f => !known.has(f.id)), src = j.state.src.name;
      if (!nw.length) { status(''); toast(j.files.length ? `كل ملفات «${src}» موجودة في التطبيق. أكمل مراجعتها` : `لا توجد فواتير جديدة في «${src}»`); if (j.files.length) ipdOpen(); return; }
      const files = [], bad = [];
      for (let i = 0; i < nw.length; i++) {
        const m = nw[i]; status(`جارٍ جلب الملف ${i + 1} من ${nw.length} من «${src}»…`); progress((i + 0.5) / nw.length);
        try {
          const r = await fiCall({ action: 'fiFile', id: m.id }); if (!r.ok) throw new Error(r.error || 'تعذّر الجلب');
          const bin = atob(r.b64), u8 = new Uint8Array(bin.length); for (let k = 0; k < bin.length; k++) u8[k] = bin.charCodeAt(k);
          let f; try { f = new File([u8], r.name || m.name, { type: r.mime || m.mime }); } catch { f = new Blob([u8], { type: r.mime || m.mime }); f.name = r.name || m.name; }
          f.drv = { src: m.id, name: r.name || m.name, part: 1, parts: 1 }; files.push(f);
        } catch (e) { bad.push(m.name + ': ' + e.message); }
      }
      progress(null); status('');
      if (files.length) fvAsk(files, 'drive', () => { ipdOpen(); toast(`أُضيف ${files.length} ملف من «${src}» للقراءة`); });
      if (bad.length) toast(`⚠ تعذّر جلب ${bad.length}: ${bad[0]}`);
    } catch (e) { console.warn(e); progress(null); status('⚠ ' + ((e && e.message) || 'تعذّر الاتصال بالإقرار'), true); }
    finally { fi.busy = false; fiBtn(); }
  }
  const drvKnown = () => new Set(drvAll().map(y => y.drv && y.drv.src)
      .concat(    queue.map(q => q.drv && q.drv.src), curJob && curJob.drv ? [curJob.drv.src] : []).filter(Boolean));
  async function fiRunLocal() {
    const H = {}, bad = [];
    for (const k of ['src']) { try { H[k] = await locDir(k); if (!(await locAlive(H[k]))) bad.push(`لم أجد ${LNAME[k]} «${H[k].name}» (ربما نُقل أو حُذف)`); } catch (e) { bad.push(e.message); } }
    if (!bad.length) { const j = await fiCall({ action: 'fiState' }); if (!j.state || !j.state.ready) bad.push('لم يُحدد مجلد الوجهة في Drive'); } // الفواتير المعتمدة تُحفظ دائمًا في مجلد الوجهة في Drive
    if (bad.length) { fiNoSrc(bad.join('، ')); return; }
    status('جارٍ قراءة مجلد «' + H.src.name + '»…');
    await drvPending();
    const known = drvKnown(), files = [];
    for await (const [name, h] of H.src.entries()) {
      if (h.kind !== 'file' || /^\./.test(name) || !FI_EXT.test(name)) continue;
      const f = await h.getFile(), key = 'L:' + name + '|' + f.size + '|' + f.lastModified;
      if (known.has(key)) continue;
      f.drv = { src: key, name, part: 1, parts: 1, local: true }; files.push(f);
    }
    status('');
    if (!files.length) { const any = drvAll().some(y => y.drv && y.drv.local && !y.drvGone); toast(`لا توجد فواتير جديدة في «${H.src.name}»`); if (any) ipdOpen(); return; }
    files.sort((a, b) => a.lastModified - b.lastModified);
    fvAsk(files, 'drive', () => { ipdOpen(); toast(`أُضيف ${files.length} ملف من «${H.src.name}» للقراءة`); });
  }
  // مجلد Drive يُحدَّد ويُغيَّر من الإعدادات فقط (طلب المستخدم 9 ديسمبر)
  function fiNoSrc(why) { status('⚠ ' + (why ? why + '. ' : 'لم يُحدد مجلد Drive للفواتير الجديدة. ') + 'حدّده من ⚙️ الإعدادات ← «📁 المجلدات والإقرار».', true); toast('حدّد مجلد Drive من ⚙️ الإعدادات'); }
  $('fiBtn').onclick = fiRun; fiBtn();
  $('fiCfg').onclick = () => fiOpen(null, false);

  // ---------- التبويبات: الفواتير / لم تُنقل / الإقرار / الموردون / قوالب الموردين ----------
  const TABS = { h: ['tabH', ''], i: ['tabInv', '#list'], v: ['tabVer', '#approved'], u: ['tabU', '#unsent'], d: ['tabD', '#decl'], s: ['tabS', '#suppliers'], z: ['tabZ', '#templates'] };
  function showTab(t, force) {
    if (t === 'h') t = 'i'; // صفحة الخطوات أُلغيت: الأزرار العلوية بدلها (قرار المستخدم 9 ديسمبر)
    if (t === 'u') { vw.show = ''; saveVw(); t = 'v'; } // تبويب «لم تُنقل» صار فلترًا في «المعتمدة»
    if ((t === 's' || t === 'z') && !tplOpen()) { tplUnlock().then(o => { if (o) showTab(t, force); else if (curTab === 's' || /^#(suppliers|templates)$/.test(location.hash)) showTab('i', true); }); return; }
    if (t === 'z') { showTab('s', force); setTimeout(() => { const z = $('zSec'); if (z) z.scrollIntoView({ block: 'start' }); }, 50); return; } // القوالب في تبويب «الموردون والقوالب»
    if (!force && curTab === 'd' && t !== 'd' && deUnsaved()) { deLeave(() => { showTab(t, true); window.scrollTo(0, 0); }); return; }
    const hmPrev = curTab; curTab = t; if (t === 's' && hmPrev !== 's') zxIn(hmPrev);
    if (t === 'd' && hmPrev !== 'd') try { dRep = 't'; } catch (e) { } // عند الدخول إلى الإقرار يكون العرض الافتراضي «الفواتير» (طلب المستخدم 18 ديسمبر)
    if (t !== 'h') { const us = $('upSec'), ls = $('lT') && $('lT').closest('section'); if (us && ls && us.parentNode !== ls.parentNode) ls.parentNode.insertBefore(us, ls); }
    Object.keys(TABS).forEach(k => { if (k !== 'i') document.body.classList.toggle('tab-' + k, t === k); $(TABS[k][0]).setAttribute('aria-selected', t === k); });
    const hs = TABS[t][1]; if (location.hash !== hs) { const u = hs || location.pathname + location.search; if (!popNav && t === 's' && hmPrev !== 's') history.pushState({ zx: 1 }, '', u); else if (hmPrev === 'h' && t !== 'h' && !popNav) history.pushState(null, '', u); else history.replaceState(null, '', u); } // من الخطوات إلى غيرها: زر الرجوع في المتصفح يعيد إلى الخطوات
    if (t === 'i' || t === 'v' || t === 'h') draw(); if (t === 'u') drawU(); if (t === 'd') { if (!tabD.data) loadTab('d'); else if (hmPrev !== 'd') dEnter(); } if (t === 's' && !tabS.data) loadTab('s');
    nvFromTab(t); zxDraw();
  }
  // الخروج من تبويب «الموردون والقوالب» (طلب المستخدم 27 ديسمبر): شريط ثابت يعيد إلى التبويب السابق، ويتراجع عن إعداد الذكاء الاصطناعي إن تغيّر في هذه الزيارة
  const zx = { from: 'i', ai: '' };
  const ZX_T = { i: '🧾 الفواتير', v: '🧾 الفواتير', d: '📊 الإقرار' };
  function zxIn(prev) { zx.from = ZX_T[prev] ? prev : 'i'; zx.ai = ai.mode; }
  function zxDraw() {
    const b = $('nvX'); if (!b) return; const on = curTab === 's'; b.hidden = !on; if (!on) return;
    const ch = ai.mode !== zx.ai;
    b.innerHTML = `<b>🏢 الموردون والقوالب</b>${ch ? `<span>غيّرت إعداد الذكاء الاصطناعي إلى «${esc(AI_MN[ai.mode])}»</span>` : ''}<span class="nvxb">${ch ? '<button type="button" data-zx="keep">✓ إبقاء التغيير والخروج</button>' : ''}<button type="button" class="nvxq" data-zx="undo">✕ خروج بلا تغيير</button></span>`;
    document.documentElement.style.setProperty('--navh', $('topNav').offsetHeight + 12 + 'px');
  }
  function zxOut(keep) {
    if (!keep && ai.mode !== zx.ai) { ai.mode = zx.ai; try { localStorage.setItem(AIM, ai.mode); } catch { } drawSync(); toast('أُعيد إعداد الذكاء الاصطناعي إلى «' + AI_MN[ai.mode] + '»'); }
    if (history.state && history.state.zx) { history.back(); return; } // نفس زر الرجوع في المتصفح
    showTab(zx.from, true); window.scrollTo(0, 0);
  }
  $('nvX').addEventListener('click', e => { const b = e.target.closest('[data-zx]'); if (b) zxOut(b.dataset.zx === 'keep'); });
  // ---------- الأزرار العلوية: إضافة / المراجعة والاعتماد / الرفع / الإقرار / الإعدادات ----------
  let nvCur = '';
  const NV_TAB = { add: 'i', rev: 'i', up: 'v', fin: 'd', upd: 'd', dec: 'd' }; // التبسيط (10 ديسمبر): ثلاثة أقسام فقط: rev = «🧾 الفواتير» (الإضافة والمراجعة معًا)، dec = «📊 الإقرار» (البحث والتقارير والتعديل)، والإعدادات. add/fin/upd أسماء قديمة تُحوَّل إليهما // upd = «② تحديث الإقرار»، fin = «🔎 البحث والتقارير» (للعرض فقط)
  function nvSet(k) { nvCur = k; Object.keys(NV_TAB).forEach(n => document.body.classList.toggle('nv-' + n, n === k)); nvSync(); }
  function nvFromTab(t) { const k = t === 'i' ? 'rev' : t === 'v' ? 'up' : t === 'd' ? 'dec' : ''; nvSet(k); }
  function nvGo(k) {
    if (k === 'set') { setGate(setHub); return; }
    if (k === 'add') k = 'rev'; if (k === 'fin' || k === 'upd') k = 'dec';
    const t = NV_TAB[k]; if (!t) return;
    if ((curTab === 'd' && t !== 'd' || nvCur === 'upd' && k === 'fin') && deUnsaved()) { deLeave(() => nvGo(k)); return; }
    nvCur = k; showTab(t, true); nvSet(k); if (t === 'd') dEnter(); window.scrollTo(0, 0);
    if (k === 'add') setTimeout(() => { const u = $('upSec'); if (u) u.scrollIntoView({ block: 'start', behavior: 'auto' }); }, 30);
  }
  function nvSync() {
    try { const top = nvCur === 'up' || nvCur === 'add' ? 'rev' : nvCur === 'upd' || nvCur === 'fin' ? 'dec' : nvCur; document.querySelectorAll('#topNav [data-nv]').forEach(b => { if (b.dataset.nv === top) b.setAttribute('aria-current', 'page'); else b.removeAttribute('aria-current'); });
      if (curTab === 's') $('nvMoreB').setAttribute('aria-current', 'page'); else $('nvMoreB').removeAttribute('aria-current');
      document.querySelectorAll('#rvSt [data-rvs]').forEach(b => b.setAttribute('aria-pressed', String(b.dataset.rvs === (nvCur === 'upd' ? 'upd' : 'rev'))));
      const nr = list.filter(x => !x.verified).length, nu = list.filter(x => pendUp(x) && !x.upQd).length;
      $('nvRev').textContent = nr || ''; { const b = $('nvIpd'); if (b) b.textContent = nr || ''; } { const u = $('nvUc'), h = ucHalt(), k = ucNeed().length + (h && h.n ? 1 : 0); u.textContent = k || ''; $('nvMc').textContent = k || ''; $('nvMoreB').title = k ? `مركز الرفع: ${k} تحتاج إجراءً منك` : ''; } $('rvN1').textContent = nr || ''; { let n3 = trash.length; try { n3 += list.filter(isDupX).length; } catch (e) { } $('rvN3').textContent = n3 || ''; }
      { // حالة الرفع في الخلفية بعد الاعتماد
        const el = $('rvBg'), qd = list.filter(x => pendUp(x) && x.upQd).length, stuck = list.filter(x => pendUp(x) && !x.upQd && (x.upErr || upWarnLive(x) || must(x).length)).length, wait = nu - stuck;
        const parts = [up.busy ? esc(up.prog || '⏳ تُرفع الفواتير المعتمدة إلى الإقرار في الخلفية…') : wait ? `⏳ ${wait} معتمدة تنتظر الرفع إلى الإقرار` : '', qd ? `⏱ ${qd} في طابور الرفع على الخادم` : '', stuck ? `<b>⚠ ${stuck} معتمدة لم تُرفع وتحتاج تدخلك</b>` : ''].filter(Boolean);
        el.hidden = !parts.length && nvCur !== 'up'; el.className = 'rvbg' + (stuck ? ' bad' : '');
        el.innerHTML = parts.join(' · ') + (nvCur === 'up' ? ' <button type="button" class="lnkb" data-rvs="rev">← رجوع إلى تحت المراجعة</button>' : nu ? ' <button type="button" class="lnkb" data-rvs="up">عرض المعتمدة التي لم تُرفع</button>' : ''); }
      const f = $('nvFile'), t = tgtInfo; if (f && t) { f.className = 'nvf' + (t.ok ? '' : ' bad'); f.innerHTML = t.ok ? `الإقرار: ${esc(t.name)}` : '⚠ الإقرار غير محدد أو لا يُفتح: افتح ⚙️ الإعدادات'; } } catch (e) { }
  }
  $('topNav').addEventListener('click', e => { const b = e.target.closest('[data-nv]'); if (b) nvGo(b.dataset.nv); });
  document.addEventListener('click', e => { const b = e.target.closest && e.target.closest('[data-rvs]'); if (b) nvGo(b.dataset.rvs); });
  // «📄 رفع ملفات»: قائمة مصادر (الصور، الملفات، مجلد Drive، مجلد كامل)
  $('filesBtn').onclick = () => { const m = $('filesMenu'), on = m.hidden; m.hidden = !on; $('filesBtn').setAttribute('aria-expanded', String(on)); };
  $('pickImg').addEventListener('change', e => { addFiles(e.target.files, false, 'files'); e.target.value = ''; $('filesMenu').hidden = true; $('filesBtn').setAttribute('aria-expanded', 'false'); });
  $('pick').addEventListener('change', () => { $('filesMenu').hidden = true; $('filesBtn').setAttribute('aria-expanded', 'false'); });
  Object.keys(TABS).forEach(k => { $(TABS[k][0]).onclick = () => { showTab(k); window.scrollTo(0, 0); }; });
  let popNav = false;
  addEventListener('popstate', () => { if (location.hash === '#review') return; const k = Object.keys(TABS).find(t => TABS[t][1] && TABS[t][1] === location.hash) || 'h'; if (k !== curTab) { popNav = true; try { showTab(k); } finally { popNav = false; } window.scrollTo(0, 0); } });
  const tq = v => String(v == null ? '' : v).toLowerCase();
  const numCell = v => typeof v === 'number' || /^-?[\d.,]+$/.test(String(v || '').trim());
  // تبويب «لم تُنقل للإقرار»: من القائمة المحلية
  function drawU() {
    const xs = list.filter(x => sendState(x) !== 'ok'); $('uCount').textContent = xs.length ? `(${xs.length})` : ''; if (curTab !== 'u') return;
    const q = tq($('uQ').value).trim(), ys = q ? xs.filter(x => [x.file, x.vendor_name, x.vendor_tax_number, x.invoice_number, x.total, x.invoice_date].some(v => tq(v).includes(q))) : xs;
    $('uN').textContent = `(${xs.length})`; $('uRev').hidden = !xs.length;
    const st = x => { const s0 = sendState(x); return s0 === 'err' ? ['لم تُنقل: ' + x.sendErr, 'bad'] : s0 === 'dirty' ? (x.verified ? ['عُدّلت: بانتظار النقل', 'bad'] : ['عُدّلت بعد النقل: اعتمدها لتحديث الإقرار', 'bad']) : x.verified ? ['✓ معتمدة: بانتظار النقل', 'ok'] : ['غير معتمدة: تُنقل عند اعتمادها', '']; };
    $('uT').innerHTML = `<table class="tt"><thead><tr><th>الحالة</th><th>المورد</th><th>الرقم الضريبي</th><th>رقم الفاتورة</th><th>التاريخ</th><th>الإجمالي</th><th>الضريبة</th><th>الملف</th></tr></thead><tbody>${ys.map(x => { const [t, c] = st(x), ns = noSup(x) && !P.blockedVat(x.vendor_tax_number);
      return `<tr data-uid="${esc(x.id)}"><td class="${c}">${t}</td><td${ns ? ' class="bad"' : ''}>${esc(x.vendor_name || '')}${ns ? ' ⚠' : ''}</td><td class="n${ns ? ' bad' : ''}">${esc(x.vendor_tax_number || '')}</td><td>${esc(x.invoice_number || '')}</td><td class="n">${esc(x.invoice_date || '')}</td><td class="n">${esc(blank(x.total) ? '' : money(x.total))}</td><td class="n">${esc(blank(x.tax_amount) ? '' : money(x.tax_amount))}</td><td>${esc(x.file || '')}</td></tr>`; }).join('') || `<tr><td class="tempty" colspan="8">${xs.length ? 'لا نتائج لهذا البحث' : 'كل الفواتير المقروءة نُقلت إلى الإقرار ✓'}</td></tr>`}</tbody></table>`
      + (ys.some(x => noSup(x) && !P.blockedVat(x.vendor_tax_number)) ? '' : '');
  }
  $('uQ').addEventListener('input', drawU);
  $('uT').addEventListener('click', e => { const r = e.target.closest('tr[data-uid]'); if (!r) return; showTab('i'); revGo(r.dataset.uid); });
  $('uRev').onclick = () => { showTab('i'); revGo(); };
  // تبويبا «الإقرار» و«الموردون»: من الإقرار مباشرة (قراءة فقط)
  const tabD = { kind: 'decl', T: 'dT', N: 'dN', Q: 'dQ', note: 'dNote' }, tabS = { kind: 'sup', T: 'sT', N: 'sN', Q: 'sQ', note: 'sNote' };
  // الإقرار: تُحمَّل كل الفواتير دائمًا، ولا يوجد خيار «تحميل الفواتير الأقدم» (طلب المستخدم 17 ديسمبر، يلغي قرار 9 ديسمبر)
  tabD.all = true;
  const dSince = () => { const d = new Date(); d.setMonth(d.getMonth() - 6); return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0'); };
  function dLoadAll() { if (tabD.all) return; const go = () => { tabD.all = true; loadTab('d'); }; if (deIn.size) { toast('⏳ انتظر انتهاء الحفظ في الخلفية'); return; } deUnsaved() ? deLeave(go) : go(); }
  // نسخة محلية من جدول الإقرار والموردين على الجهاز (IndexedDB): تُعرض فورًا، ثم يُسأل الخادم هل تغيّر الملف (يرد «لم يتغير» بلا بيانات)
  const TC = { db: null, open() { return this.db || (this.db = new Promise(ok => { try { const r = indexedDB.open('invoice-simple-cache', 1); r.onupgradeneeded = () => r.result.createObjectStore('kv'); r.onsuccess = () => ok(r.result); r.onerror = () => ok(null); } catch { ok(null); } })); },
    async get(k) { const d = await this.open(); if (!d) return null; return new Promise(ok => { try { const q = d.transaction('kv').objectStore('kv').get(k); q.onsuccess = () => ok(q.result || null); q.onerror = () => ok(null); } catch { ok(null); } }); },
    async put(k, v) { const d = await this.open(); if (!d) return; try { d.transaction('kv', 'readwrite').objectStore('kv').put(v, k); } catch (e) { console.warn(e); } } };
  const tcKey = t => (t === 'd' ? 'decl' : 'sup') + '|' + (t === 'd' ? (tabD.all ? 'all' : dSince()) : '');
  async function loadTab(t, force) {
    const o = t === 'd' ? tabD : tabS;
    if (!GURL || !gs) { $(o.note).innerHTML = 'اربط التطبيق بالإقرار أولًا (البريد والرمز) لعرض هذا التبويب. <button type="button" class="primary" data-lnk="1">🔗 ربط بالإقرار</button>'; $(o.note).className = 'tnote bad'; return; }
    if (t === 'd') tabD.ld = (tabD.ld || 0) + 1;
    let stamp = '', chk = null;
    if (!o.data && !force) { const c = await TC.get(tcKey(t)); // أول فتح: النسخة المحلية فورًا
      if (c && c.j && c.j.ok) { o.data = c.j; stamp = c.stamp || ''; if (t === 'd' && c.j.lists) { if (c.j.lists.pays) setPays(c.j.lists.pays); setDeclProjects(c.j.lists.projects); } drawTab(t); } }
    if (!stamp) { $(o.note).className = 'tnote'; $(o.note).textContent = o.data ? 'جارٍ التحميل من الإقرار…' : ''; if (!o.data) $(o.T).innerHTML = `<div class="tload" role="status"><i aria-hidden="true"></i><b>جارٍ التحميل من الإقرار…</b><small>أول فتح على هذا الجهاز قد يأخذ وقتًا أطول</small></div>`; }
    else { const n = $(o.note); n.className = 'tnote'; chk = document.createElement('span'); chk.textContent = '⚡ من النسخة المحلية، وجارٍ التحقق من التحديثات… '; n.prepend(chk); }
    try {
      const k0 = tcKey(t), t0 = Date.now();
      let j = await gsPost(Object.assign({ action: 'tabData', kind: o.kind }, t === 'd' && !tabD.all ? { since: dSince() } : {}, stamp ? { stamp } : {}), { noRetry: false });
      if (j && j.same && o.data) { if (chk) chk.remove(); return; } // لم يتغير شيء: تبقى النسخة المحلية
      if (j && j.ok && j.tab && j.stamp && !j.old) TC.put(k0, { j, stamp: j.stamp, at: Date.now() });
      if (!j || !j.tab) { // كود الإقرار القديم: نقرأ الجداول المرجعية بالطريقة السابقة
        const r = await fetch(GURL + (GURL.includes('?') ? '&' : '?') + 'email=' + encodeURIComponent(gs.email) + '&token=' + encodeURIComponent(gs.token), { redirect: 'follow' });
        const k = await r.json(); if (!k.ok) throw new Error(k.error || 'تعذّر القراءة');
        const sh = (k.sheets || {})[t === 'd' ? 'InvoiceT' : 'SuppliersT'] || [];
        j = { ok: true, head: (sh[0] || []).map(String), rows: sh.slice(1).reverse(), old: true }; j.total = j.rows.length;
      }
      if (!j.ok) throw new Error(j.error || 'تعذّر القراءة');
      if (t === 'd') vqFix(j, t0); o.data = j; if (t === 'd' && j.lists) { if (j.lists.pays) setPays(j.lists.pays); setDeclProjects(j.lists.projects); } drawTab(t);
    } catch (e) { if (!o.data) $(o.T).innerHTML = ''; $(o.note).className = 'tnote bad'; $(o.note).textContent = '⚠ ' + ((e && e.message) || 'تعذّر الاتصال بالإقرار'); }
    finally { if (t === 'd') { tabD.ld--; tabD.chkAt = Date.now(); } }
  }
  // ---------- فلاتر الإقرار: الفترة (ربع سنة أو بين تاريخين) والبحث المتقدم (قرار المستخدم 9 ديسمبر) ----------
  const DFK = 'invoice-simple-dflt-v1', DF_IDS = ['dfQ', 'dfD1', 'dfD2', 'dfS', 'dfNo', 'dfId', 'dfA1', 'dfA2', 'dfP', 'dfPr', 'dfPm', 'dfSrc', 'dfMiss'];
  let dfMode = ''; try { const o = JSON.parse(localStorage.getItem(DFK) || 'null'); dfMode = o && o.v === 2 ? o.m || '' : 'q'; if (o) setTimeout(() => { DF_IDS.forEach(id => { if (id !== 'dfQ' && o[id] != null && $(id)) $(id).dataset.want = o[id]; }); }, 0); } catch { dfMode = 'q'; } // الربع لا يُحفظ: يبدأ بأحدث ربع عند كل فتح (دمج الإقرار والمراجعة، 31 ديسمبر)
  const dfV = id => { const e = $(id); return e ? String(e.value || e.dataset.want || '').trim() : ''; };
  const dfSave = () => { const o = { m: dfMode, v: 2 }; DF_IDS.forEach(id => { o[id] = dfV(id); }); try { localStorage.setItem(DFK, JSON.stringify(o)); } catch { } };
  const dfQOf = d => /^\d{4}-\d{2}/.test(d) ? 'Q' + Math.ceil(+d.slice(5, 7) / 3) + '-' + d.slice(0, 4) : '';
  const dfNum = v => { const t = typeof v === 'number' ? v : +String(v ?? '').replace(/,/g, ''); return isFinite(t) ? t : NaN; };
  function dfFill(j, E) { // قوائم الفلاتر من بيانات الإقرار نفسها
    const sel = (id, opts, first) => { const e = $(id), cur = e.value || e.dataset.want || ''; e.innerHTML = `<option value="">${first}</option>` + opts.map(([v, t]) => `<option value="${esc(v)}"${String(v) === cur ? ' selected' : ''}>${esc(t)}</option>`).join(''); if (cur && opts.some(([v]) => String(v) === cur)) e.value = cur; delete e.dataset.want; };
    const qs = [...new Set(j.rows.map(r => dfQOf(String(r[E.dt] || ''))).filter(Boolean))].sort((a, b) => (b.slice(3) + b[1]).localeCompare(a.slice(3) + a[1]));
    { const e = $('dfQ'), cur = e.value || e.dataset.want || qs[0] || ''; e.innerHTML = qs.map(q => `<option${q === cur ? ' selected' : ''}>${q}</option>`).join('') ; delete e.dataset.want;
      if (j.older && cur && qs.indexOf(cur) < 0 && dfMode === 'q') { e.dataset.want = cur; setTimeout(dLoadAll, 0); } }
    ['dfD1', 'dfD2', 'dfNo', 'dfId', 'dfA1', 'dfA2'].forEach(id => { const e = $(id); if (e.dataset.want != null) { e.value = e.dataset.want; delete e.dataset.want; } });
    { // الربع والمورد في الشريط: الموردون الذين لهم فواتير في الفترة المختارة فقط، مع عدد فواتير كل منهم
      const f = { dfQ: dfV('dfQ'), dfD1: dfV('dfD1'), dfD2: dfV('dfD2') }, S = new Map(), e = $('dfS'), cur = e.value || e.dataset.want || ''; let n = 0; delete e.dataset.want;
      if (E.sup >= 0) j.rows.forEach(r => { if (!dfInP(f, String(r[E.dt] || '').slice(0, 10))) return; n++; const k = String(r[E.sup] ?? ''), g = S.get(k); if (g) g.n++; else S.set(k, { n: 1, nm: String(E.nm >= 0 && r[E.nm] || k || 'بلا مورد') }); });
      const L = [...S].filter(([k]) => k).sort((a, b) => a[1].nm.localeCompare(b[1].nm, 'ar')), v = S.has(cur) ? cur : '';
      vrSet(e, `<option value="">كل الموردين (${vrSupN(L.length)}، ${vrCnt(n)})</option>` + L.map(([k, g]) => `<option value="${esc(k)}">${esc(g.nm)} (${vrCnt(g.n)})</option>`).join('')); if (e.value !== v) e.value = v;
      const ix = e.selectedIndex; $('dFlt').querySelector('[data-dsm="-1"]').disabled = ix < 1; $('dFlt').querySelector('[data-dsm="1"]').disabled = ix >= e.options.length - 1;
      const on = q => dfMode === 'q' && q === f.dfQ;
      vrSet($('dQs'), qs.length <= 3 ? `<div class="vrq" role="group" aria-label="ربع السنة">${qs.map(q => `<button type="button" data-dqq="${q}" aria-pressed="${on(q)}">${vrQN(q)}<small>${q.slice(3)}</small></button>`).join('')}<button type="button" data-dqq="" aria-pressed="${!dfMode}">كل الفترات</button></div>`
        : `<select id="dqS" aria-label="ربع السنة">${dfMode === 'r' ? '<option value="r" selected>بين تاريخين</option>' : ''}${qs.map(q => `<option value="${q}"${on(q) ? ' selected' : ''}>${vrQN(q)} · ${q.slice(3)}</option>`).join('')}<option value=""${dfMode ? '' : ' selected'}>كل الفترات</option></select>`); }
    sel('dfP', (j.lists.projects || []).slice().sort((a, b) => a.id - b.id).map(p => [p.id, p.name]), 'كل المشاريع');
    sel('dfPr', (j.lists.products || []).slice().sort((a, b) => a.name.localeCompare(b.name, 'ar')).map(p => [p.id, p.name]), 'كل المنتجات');
    sel('dfPm', [...new Set(j.rows.map(r => String(E.pm >= 0 ? r[E.pm] ?? '' : '').trim()).filter(Boolean))].map(v => [v, v]), 'الكل');
    ['dfSrc', 'dfMiss'].forEach(id => { const e = $(id); if (e.dataset.want != null) { e.value = e.dataset.want; delete e.dataset.want; } });
    $('dfM').querySelectorAll('[data-dfm]').forEach(b => b.setAttribute('aria-pressed', b.dataset.dfm === dfMode)); document.querySelectorAll('.dfRW').forEach(x => { x.hidden = dfMode !== 'r'; });
  }
  const dfInP = (f, d) => !(dfMode === 'q' && f.dfQ && dfQOf(d) !== f.dfQ || dfMode === 'r' && (f.dfD1 && !(d >= f.dfD1) || f.dfD2 && !(d && d <= f.dfD2)));
  // صفوف الشاشة الواحدة: base بعد الربع والمورد والتصفية والبحث (منها الإجماليات والملخصات)، وrows بعد «لم تُراجع / ناقصة»
  function dView(j, E) {
    const q = tq($('dQ').value).trim(), k = vrKey(q), has = E.rv >= 0; if (!has && tabD.cf === 'n') tabD.cf = '';
    const base = dfRows(j, E, q ? j.rows.filter(r => r.some(v => tq(v).includes(q)) || k && vrHit(E, r, k)) : j.rows);
    const nr = has ? base.filter(r => blank(r[E.rv])) : [], mi = base.filter(r => ['pd', 'pj', 'pm'].some(c => E[c] >= 0 && blank(r[E[c]])));
    return { base, nr, mi, k, rows: tabD.cf === 'n' ? nr : tabD.cf === 'm' ? mi : base };
  }
  function dfRows(j, E, rows) {
    if (!E) return rows; const f = {}; DF_IDS.forEach(id => { f[id] = dfV(id); }); const ex = hI(j, 'InvExpID');
    return rows.filter(r => { const d = String(r[E.dt] || '').slice(0, 10);
      if (!dfInP(f, d)) return false;
      if (f.dfS && String(r[E.sup] ?? '') !== f.dfS) return false;
      if (f.dfNo && !tq(r[E.no]).replace(/\s/g, '').includes(tq(P.normDigits(f.dfNo)).replace(/\s/g, ''))) return false;
      if (f.dfId && String(r[E.id] ?? '') !== P.normDigits(f.dfId)) return false;
      const a = dfNum(r[E.am]); if (f.dfA1 && !(a >= dfNum(n2(f.dfA1)))) return false; if (f.dfA2 && !(a <= dfNum(n2(f.dfA2)))) return false;
      if (f.dfP && String(r[E.pj] ?? '') !== f.dfP) return false; if (f.dfPr && String(r[E.pd] ?? '') !== f.dfPr) return false;
      if (f.dfPm && String(E.pm >= 0 ? r[E.pm] ?? '' : '').trim() !== f.dfPm) return false;
      if (f.dfSrc && ex >= 0 && (f.dfSrc === 'as') !== !blank(r[ex])) return false;
      if (f.dfMiss === 'pj' && !blank(r[E.pj])) return false; if (f.dfMiss === 'pr' && !blank(r[E.pd])) return false; if (f.dfMiss === 'tre' && !(E.tn >= 0 && /^⛔/.test(String(r[E.tn] || '')))) return false;
      if (/^st-/.test(f.dfMiss || '') && dSt.st && dSt.st[String(r[E.id])] !== f.dfMiss.slice(3)) return false; // الحالة لم تُقرأ بعد (أو تعذّرت): لا نخفي الفواتير
      return true; });
  }
  function dfUi() {
    const ch = [], L = (id, t) => ch.push([id, t]), opt = id => { const e = $(id); return e && e.selectedOptions[0] ? e.selectedOptions[0].textContent : dfV(id); };
    if (dfMode === 'r' && (dfV('dfD1') || dfV('dfD2'))) L('m', `من ${dfV('dfD1') || 'البداية'} إلى ${dfV('dfD2') || 'اليوم'}`);
    if (dfV('dfNo')) L('dfNo', 'رقم الفاتورة: ' + dfV('dfNo')); if (dfV('dfId')) L('dfId', 'InvID: ' + dfV('dfId'));
    if (dfV('dfA1') || dfV('dfA2')) L('amt', `المبلغ ${dfV('dfA1') || 0} – ${dfV('dfA2') || '∞'}`); if (dfV('dfP')) L('dfP', 'المشروع: ' + opt('dfP')); if (dfV('dfPr')) L('dfPr', 'المنتج: ' + opt('dfPr'));
    if (dfV('dfPm')) L('dfPm', 'الدفع: ' + dfV('dfPm')); if (dfV('dfSrc')) L('dfSrc', dfV('dfSrc') === 'as' ? 'من AppSheet' : 'من التطبيق'); if (dfV('dfMiss')) L('dfMiss', dfV('dfMiss') === 'pj' ? 'بلا مشروع' : dfV('dfMiss') === 'tre' ? 'لم تُرحَّل بسبب خطأ' : /^st-/.test(dfV('dfMiss')) ? opt('dfMiss') : 'بلا منتج');
    if ($('dfTgN')) $('dfTgN').textContent = ch.length ? String(ch.length) : ''; $('dfCh').innerHTML = ch.map(([k, t]) => `<span class="dfch">${esc(t)}<button type="button" data-dfx="${k}" aria-label="إزالة الفلتر">✕</button></span>`).join('') + (ch.length > 1 ? '<button type="button" data-dfx="all">مسح كل الفلاتر</button>' : '');
  }
  $('dfM').addEventListener('click', e => { const b = e.target.closest('[data-dfm]'); if (!b) return; dfMode = dfMode === 'r' ? 'q' : 'r'; dfSave(); drawTab('d'); });
  // زر «🎚 تصفية» يفتح نافذة الفلاتر (الفترة، المورد، المنتج، البحث المتقدم) فوق الجدول — نموذج وافق عليه المستخدم 18 ديسمبر
  const dfOpen = on => { $('dFlt').classList.toggle('open', on); $('dfTg').setAttribute('aria-expanded', String(on)); if (on) { const f = $('dfPop').querySelector('button,select,input'); if (f) f.focus(); } };
  $('dfTg').onclick = () => dfOpen(!$('dFlt').classList.contains('open'));
  $('dfDone').onclick = () => { dfOpen(false); $('dfTg').focus(); };
  document.addEventListener('keydown', e => { if (e.key === 'Escape' && $('dFlt').classList.contains('open') && !document.querySelector('dialog[open]')) { dfOpen(false); $('dfTg').focus(); } });
  document.addEventListener('pointerdown', e => { if (!$('dFlt').classList.contains('open')) return; const t = e.target; if (t.closest('#dfPop,#dfTg,.ssp,dialog,[role=listbox]')) return; if (!t.isConnected) return; dfOpen(false); });
  $('dfAdvB').onclick = () => { const h = !$('dfAdv').hidden; $('dfAdv').hidden = h; $('dfAdvB').setAttribute('aria-expanded', String(!h)); };
  $('dFlt').addEventListener('input', e => { if (e.target.id === 'dqS') { const v = e.target.value; if (v !== 'r') dqGo(v); return; } if (e.target.id === 'dfQ' && e.target.value === '__old') { dLoadAll(); return; } if (e.target.closest('#dfAdv,.dfr,#dfS')) { dfSave(); drawTab('d'); } });
  const dqGo = q => { dfMode = q ? 'q' : ''; if (q) $('dfQ').value = q; dfSave(); drawTab('d'); };
  // الربع، والمورد السابق/التالي، وزر الانتقال إلى فاتورة خارج الاختيار الحالي
  $('dFlt').addEventListener('click', e => { let b;
    if (b = e.target.closest('[data-dqq]')) { const q = b.dataset.dqq; dqGo(q); const n = $('dQs').querySelector(`[data-dqq="${q}"]`); if (n) n.focus(); }
    else if (b = e.target.closest('[data-dsm]')) { const s = $('dfS'), o = s.options[s.selectedIndex + +b.dataset.dsm]; if (o) { s.value = o.value; dfSave(); drawTab('d'); } }
    else if (b = e.target.closest('[data-dfj]')) { const { E } = vrIn(), r = vrRow(b.dataset.dfj); if (!r) return; const q = vrQOf(E, r); DF_IDS.filter(id => id !== 'dfQ' && id !== 'dfS').forEach(id => { $(id).value = ''; }); if ($('dfS').value) { $('dfS').value = ''; $('dfS').dataset.want = String(r[E.sup] ?? ''); } tabD.cf = ''; dqGo(q); } });
  $('dFlt').addEventListener('click', e => { const b = e.target.closest('[data-dfx]'); if (!b) return; const k = b.dataset.dfx, clr = id => { $(id).value = ''; };
    if (k === 'all') { DF_IDS.filter(id => id !== 'dfQ' && id !== 'dfS').forEach(clr); if (dfMode === 'r') dfMode = 'q'; } else if (k === 'm') dfMode = 'q'; else if (k === 'amt') { clr('dfA1'); clr('dfA2'); } else clr(k);
    dfSave(); drawTab('d'); });
  document.addEventListener('click', e => { const b = e.target.closest && e.target.closest('[data-supw]'); if (b) toast('الاسم في الفاتورة: «' + b.dataset.supw + '» ويختلف عن الاسم المسجل'); });
  // حالة كل فاتورة في سجلات المشاريع (ExpensesT) لرمز InvID في تبويب الإقرار: تُقرأ في الخلفية (قراءة فقط) وتُحدَّث كل 10 دقائق أو بعد ترحيل/مسح
  const dSt = { at: 0, st: null, busy: false, err: '', errAt: 0 };
  // القراءات الخلفية (حالة الفواتير، سجل الملفات) تعيد رسم الجدول مرة واحدة معًا: ننتظر الأخرى حتى 15 ثانية (22 ديسمبر)
  let dBgT = 0;
  function dBgDraw() { const go = () => { clearTimeout(dBgT); dBgT = 0; if (curTab === 'd' && tabD.data) drawTab('d'); }; if (dSt.busy || fl.qb) { if (!dBgT) dBgT = setTimeout(go, 15000); } else go(); }
  // بعد فشل القراءة لا نعيدها إلا بعد دقيقتين (أو «↻ أعد المحاولة» أو عودة الإنترنت): كان الفشل يعيد الرسم والطلب بلا توقف فيتجمد التبويب (22 ديسمبر)
  const BG_WAIT = 120000;
  addEventListener('online', () => { dSt.errAt = 0; fl.qErrAt = 0; if (curTab === 'd' && tabD.data) { dStLoad(); flQuiet(); } });
  async function dStLoad(force) { if (dSt.busy || !GURL || !gs) return; if (!force && dSt.st && Date.now() - dSt.at < 600000) return; if (!force && dSt.errAt && Date.now() - dSt.errAt < BG_WAIT) return; dSt.busy = true; dSt.err = ''; const st0 = dSt.st;
    try { const j = await gsPost({ action: 'trSt' }, { ms: 180000, noRetry: true }); if (j && j.tr && j.ok && j.st) { dSt.st = j.st; dSt.at = Date.now(); } else dSt.err = (j && j.error) || 'رد غير متوقع'; } catch (e) { dSt.err = e.message || String(e); } finally { dSt.busy = false; dSt.errAt = dSt.err ? Date.now() : 0; const eq = st0 && !dSt.err && JSON.stringify(st0) === JSON.stringify(dSt.st); if (eq) dSt.st = st0; if (force || !eq) dBgDraw(); else if (dBgT) dBgDraw(); } }
  document.addEventListener('click', e => { if (e.target.closest('[data-dstre]')) { dStLoad(true); if (curTab === 'd' && tabD.data) setTimeout(() => drawTab('d'), 50); return; } const b = e.target.closest('[data-dstf]'); if (!b) return; const m = $('dfMiss'); if (!m) return; m.value = m.value === 'st-' + b.dataset.dstf ? '' : 'st-' + b.dataset.dstf; m.dispatchEvent(new Event('change', { bubbles: true })); m.dispatchEvent(new Event('input', { bubbles: true })); });
  // ---------- تبويب الإقرار: بلا إعادة رسم عند العودة إن لم يتغير شيء، وتحديث في الخلفية (وافق المستخدم 22 ديسمبر) ----------
  const D_STEP = 100, D_FRESH = 300000; // أول 100 صف ثم الباقي أثناء النزول؛ يُسأل الخادم كل 5 دقائق والتبويب مفتوح أو عند العودة إليه، وبعد كل رفع
  tabD.lim = D_STEP; tabD.cf = ''; tabD.chkAt = 0; tabD.need = false;
  const dSig = () => [tabD.data, dSt.st, dSt.err, fl.rows, dRep, tabD.cf, JSON.stringify(deP), [...deIn].join()];
  function dEnter() { if (curTab !== 'd' || !tabD.data) return; const a = tabD.sig, b = dSig();
    if (tabD.lim > D_STEP || !a || a.some((v, i) => v !== b[i])) { tabD.lim = D_STEP; drawTab('d'); } else { flQuiet(); dStLoad(); }
    dChk(); }
  // لا نبدّل بيانات الجدول أثناء تعديل أو حفظ أو نافذة مفتوحة: القيم المحمّلة هي التي تحمي تعديل جهاز آخر من الكتابة فوقه
  const dHold = () => deIn.size || vr.pend.size || vqN() || deUnsaved() || document.querySelector('dialog[open]') || $('dFlt').classList.contains('open');
  let dChkT = 0;
  function dNeed() { tabD.need = true; tabD.chkAt = 0; clearTimeout(dChkT); dChkT = setTimeout(dChk, 3000); } // بعد رفع فواتير إلى الإقرار
  async function dChk() {
    if (curTab !== 'd' || !tabD.data || tabD.ld || tabD.chk || document.hidden || !navigator.onLine || !GURL || !gs || dHold()) return;
    if (Date.now() - tabD.chkAt < (tabD.need ? 60000 : D_FRESH)) return;
    const d0 = tabD.data, need = tabD.need; if (!need && !d0.stamp) return;
    tabD.chk = true; const t0 = tabD.chkAt = Date.now(); tabD.need = false; let done = false;
    try { // بعد الرفع نطلب البيانات كاملة: وقت تعديل الملف في Drive قد يتأخر قليلًا
      const j = await gsPost(Object.assign({ action: 'tabData', kind: 'decl' }, need ? {} : { stamp: d0.stamp }), { noRetry: true });
      if (!j || !j.ok || !j.tab) return; if (j.same) { done = true; return; }
      if (tabD.data !== d0 || tabD.ld) { done = true; return; } if (dHold()) { tabD.need = true; done = true; return; }
      done = true; vqFix(j, t0); const c = o => JSON.stringify([o.head, o.rows, o.lists, o.badVat, o.total]); const eq = c(j) === c(d0);
      if (j.stamp) TC.put(tcKey('d'), { j, stamp: j.stamp, at: Date.now() });
      if (eq) { d0.stamp = j.stamp; return; }
      tabD.data = j; if (need) dSt.at = 0; if (j.lists) { if (j.lists.pays) setPays(j.lists.pays); setDeclProjects(j.lists.projects); } if (curTab === 'd') drawTab('d');
    } catch (e) { console.warn('decl bg', e); } finally { tabD.chk = false; if (!done && need) tabD.need = true; }
  }
  setInterval(dChk, 30000); document.addEventListener('visibilitychange', () => { if (!document.hidden) setTimeout(dChk, 800); }); addEventListener('online', () => { tabD.chkAt = 0; setTimeout(dChk, 1000); });
  // بقية الصفوف تُضاف عند الاقتراب من آخر الجدول (أو بزر «عرض المزيد»)
  let dMoreIO = null;
  function dMoreSet(add, n) {
    if (dMoreIO) { dMoreIO.disconnect(); dMoreIO = null; } const box = $('dT'), tr = box.querySelector('tr.dmore'); if (!tr) return;
    const b = tr.querySelector('button'), lab = () => { b.textContent = `عرض المزيد (بقي ${n - tabD.lim})`; }; lab();
    const more = () => { if (!tr.isConnected) { if (dMoreIO) dMoreIO.disconnect(); return; } const from = tabD.lim; tabD.lim = Math.min(n, from + D_STEP); tr.insertAdjacentHTML('beforebegin', add(from, tabD.lim));
      if (tabD.lim >= n) { if (dMoreIO) dMoreIO.disconnect(); tr.remove(); } else { lab(); if (dMoreIO) { dMoreIO.unobserve(tr); dMoreIO.observe(tr); } } };
    b.onclick = more; if (window.IntersectionObserver) { dMoreIO = new IntersectionObserver(es => { if (es.some(e => e.isIntersecting)) more(); }, { root: box, rootMargin: '600px 0px' }); dMoreIO.observe(tr); }
  }
  function drawTab(t) {
    if (t === 'd' && vq.size) vqLay();
    const o = t === 'd' ? tabD : tabS, j = o.data; if (!j) return;
    const q = tq($(o.Q).value).trim(); let V = null, rows = q ? j.rows.filter(r => r.some(v => tq(v).includes(q))) : j.rows;
    { const E0 = t === 'd' && j.lists ? deCols(j) : null; if (E0) { dfFill(j, E0); V = dView(j, E0); rows = V.rows; dfUi(); } }
    { const c = j.total != null ? j.total : j.rows.length; $(o.N).textContent = t === 'd' ? String(c) : `(${c})`; }
    $(o.note).className = 'tnote';
    const oldB = t === 'd' && j.older && !tabD.all; $(o.note).textContent = (oldB ? `تُعرض فواتير آخر 6 أشهر (منذ ${j.since})، و${j.older} فاتورة أقدم لم تُحمَّل. ` : '') + (j.old ? 'تعرض أعمدة مختصرة: لعرض كل الأعمدة الصق Code.gs الجديد في الإقرار وانشر نسخة جديدة (New version). ' : '') + (t === 'd' && j.total > j.rows.length + (j.older || 0) ? `يُعرض أحدث ${j.rows.length} من ${j.total} صف، والبحث فيها فقط. ` : '') + (q ? `نتائج البحث: ${rows.length}` : '');
    { const rx = j.refx || (j.lists && j.lists.refx); if (rx) { // القوائم من سجلات المشاريع (قرار المستخدم 11 ديسمبر)
        const n = $(o.note), sp = document.createElement('span'), ago = rx.at ? Math.max(0, Math.round((Date.now() - new Date(rx.at).getTime()) / 60000)) : null;
        sp.className = 'rxn' + (rx.stale || rx.none ? ' w' : '');
        sp.textContent = rx.none ? `⚠ تعذّر الوصول إلى سجلات المشاريع، والقوائم من أوراق الإقرار. ${rx.err || ''}` : rx.stale ? `⚠ تعذّر الوصول إلى سجلات المشاريع الآن: القوائم من نسخة محفوظة قبل ${ago} دقيقة. رفع فواتير الموردين المعروفين يعمل، وإضافة مورد أو منتج جديد متوقفة حتى يعود الاتصال.` : t === 's' ? `✅ القوائم من سجلات المشاريع — آخر قراءة قبل ${ago} دقيقة.` : '';
        if (sp.textContent) { n.appendChild(sp); const b = document.createElement('button'); b.type = 'button'; b.className = 'lnkb'; b.textContent = '🔄 قراءة الآن';
          b.onclick = async () => { b.disabled = true; b.textContent = '⏳ أقرأ سجلات المشاريع…'; try { const k = await gsPost({ action: 'refxNow' }, { ms: 120000 }); if (k && !k.ok) toast('⚠ ' + (k.error || 'تعذّر الوصول إلى سجلات المشاريع')); } catch (e) { toast('⚠ ' + e.message); } loadTab(t, true); };
          n.appendChild(b); } } }
    if (t === 'd') { flQuiet(); dStLoad(); if (dSt.st) { const c = { up: 0, dx: 0, no: 0 }, E1 = j.lists ? deCols(j) : null; if (E1) j.rows.forEach(r => { const k = dSt.st[String(r[E1.id])]; if (c[k] != null) c[k]++; }); $('dfSt').innerHTML = '';
        const sp = document.createElement('span'); sp.className = 'dstc'; sp.innerHTML = ['up', 'dx', 'no'].map(k => `<button type="button" class="lnkb" data-dstf="${k}">${stIc(k)} ${ST_IC[k][1].split(':')[0].replace(/ \(.*/, '')}: <b>${c[k]}</b></button>`).join(' '); $('dfSt').appendChild(sp); }
      else if (dSt.busy) { const sp = document.createElement('span'); sp.className = 'dstc'; sp.textContent = '⏳ أقرأ حالة الفواتير في سجلات المشاريع…'; $(o.note).appendChild(sp); }
      else if (dSt.err) { const sp = document.createElement('span'); sp.className = 'dstc'; sp.innerHTML = `⚠ تعذّرت قراءة حالة الفواتير (مرفوعة / مكررة) من سجلات المشاريع، فالعدّادات وفلتر الحالة لا يعملان الآن: ${esc(dSt.err)} <button type="button" class="lnkb" data-dstre="1">↻ أعد المحاولة</button>`; $(o.note).appendChild(sp); } }
    const E = t === 'd' && j.lists ? deCols(j) : null; // المشروع والمنتج قابلان للتعديل: يظهر الاسم ويُحفظ الرقم
    // ترتيب الأعمدة: الرقم، رقم الفاتورة، المورد (الاسم)، المشروع، المنتج، ثم الباقي — حتى تظهر على الجوال
    let cols = j.head.map((_, i) => i);
    // الأعمدة المطلوبة فقط وبهذا الترتيب: رقم، الفاتورة، التاريخ، مبلغ الفاتورة، الضريبة، المورد، المنتج، المشروع، ملاحظات
    const DL = { [E && E.id]: 'رقم', [E && E.no]: 'الفاتورة', [E && E.dt]: 'التاريخ', [E && E.am]: 'مبلغ الفاتورة', [E && E.vt]: 'الضريبة', [E && E.sup]: 'المورد', [E && E.pd]: 'المنتج', [E && E.pj]: 'المشروع', [E && E.pm]: 'طريقة الدفع', [E && E.rv]: 'المراجعة', [E && E.ff]: 'اسم الملف', [E && E.sf]: 'الملف المصدر', [E && E.up]: 'وقت الرفع', [E && E.nt]: 'ملاحظات' };
    if (E) { const nt = rows.some(r => E.nt >= 0 && !blank(r[E.nt])); cols = dOrd().filter(k => !['ff', 'sf', 'up'].includes(k) && (k !== 'nt' || nt)).map(k => E[k]).filter(i => i >= 0); if (E.rv >= 0) cols.push(E.rv); } // اسم الملف والملف المصدر ووقت الرفع في نافذة الفاتورة وExcel؛ والملاحظات عمود يظهر إن وُجدت
    const val = (r, i) => { if (E && i === E.sf) return srcName(r[E.id]); const p = E && deP[r[E.id]]; return p && i === E.pj && 'pj' in p ? p.pj : p && i === E.pd && 'pd' in p ? p.pd : p && i === E.pm && 'pm' in p ? p.pm : r[i]; };
    const CK = E ? { [E.id]: 'c-id', [E.no]: 'c-no', [E.dt]: 'c-dt', [E.am]: 'c-am', [E.vt]: 'c-vt', [E.sup]: 'c-sup', [E.pd]: 'c-pd', [E.pj]: 'c-pj', [E.pm]: 'c-pm', [E.ff]: 'c-ff', [E.sf]: 'c-ff', [E.up]: 'c-up', [E.nt]: 'c-nt', [E.rv]: 'c-rv' } : {};
    const cell = (r, i) => { const v = val(r, i);
      if (E && i === E.id && !blank(v)) return `<td class="c-id" data-l="رقم"><button type="button" class="idb" title="عرض ملف الفاتورة وبياناتها">${esc(idT(v))}</button></td>`;
      if (E && i === E.rv) return `<td class="c-rv" data-l="المراجعة">${blank(v) ? '<span class="rvi" role="img" aria-label="لم تُراجع" title="لم تُراجع"></span>' : '<span class="rvi y" role="img" aria-label="روجعت" title="روجعت">✓</span>'}</td>`;
      if (E && i === E.sup) { const n = E.nm >= 0 ? r[E.nm] || v : v, w = E.wn >= 0 && !blank(r[E.wn]) ? String(r[E.wn]) : ''; // الاسم في الفاتورة يختلف عن المسجل: أحمر، والاسم يظهر عند المرور أو اللمس
        const vt = E.vid >= 0 && !blank(r[E.vid]) ? `<small class="supvat" dir="ltr" title="الرقم الضريبي للمورد">${esc(String(r[E.vid]))}</small>` : '';
        if (w) return `<td class="sup c-sup" data-l="المورد"><button type="button" class="supw" data-supw="${esc(w)}" title="${esc(n)} · الاسم في الفاتورة: ${esc(w)}"><span class="supn">${esc(n)}</span><span class="supi" aria-hidden="true">⚠</span></button>${vt}</td>`;
        return `<td class="sup c-sup" data-l="المورد" title="${esc(n)} · SupID ${esc(v)}"><span>${esc(n)}</span>${vt}</td>`; }
      if (E && (i === E.am || i === E.vt)) { const bad = i === E.vt && vatBad(r[E.am], v); return `<td class="n ${CK[i]}${bad ? ' vbad' : ''}" data-l="${DL[i]}"${bad ? ` title="الضريبة لا تطابق المحسوبة ${money(r[E.am] * 15 / 115)}"` : ''}>${esc(blank(v) ? '' : money(v))}</td>`; }
      if (E && i === E.nt) return `<td class="nt c-nt" data-l="ملاحظات">${blank(v) ? '' : `<button type="button" class="ntb" data-nt title="${esc(v)}">${esc(v)}</button>`}</td>`;
      if (E && (i === E.pj || i === E.pd || i === E.pm)) { const k = i === E.pj ? 'pj' : i === E.pd ? 'pd' : 'pm', nm = k === 'pm' ? String(v) : deName(j, k === 'pj', v), ch = deP[r[E.id]] && k in deP[r[E.id]];
        const L = { pj: ['المشروع', '＋ مشروع'], pd: ['المنتج', '＋ منتج'], pm: ['طريقة الدفع', '＋ طريقة الدفع'] }[k];
        return `<td class="de ${CK[i]}" data-l="${L[0]}"><button type="button" class="deb${blank(v) ? ' empty' : ''}${ch ? ' chg' : ''}" data-de="${esc(r[E.id])}" data-dk="${k}" title="تعديل ${L[0]}">${blank(v) ? L[1] : esc(nm)} <span aria-hidden="true">✎</span></button></td>`; }
      const cl = E ? CK[i] || '' : numCell(v) ? 'n' : '';
      return `<td${cl ? ` class="${cl}"` : ''}${E ? ` data-l="${esc(DL[i] || j.head[i])}"` : ''}>${esc(v == null ? '' : v)}</td>`; };
    // رسالة الترحيل (TransferNote): «⛔» لم تُرحَّل بسبب خطأ والفاتورة غير معتمدة، «ℹ» تغيّر رقم المورد أو المنتج
    const trnRow = (r, n) => { const v = E.tn >= 0 ? String(r[E.tn] || '') : ''; if (!/^[⛔ℹ]/.test(v)) return ''; const er = /^⛔/.test(v);
      return `<tr class="trnr${er ? ' err' : ''}"><td colspan="${n}">${er ? '⛔ <b>غير معتمدة</b> — ' + esc(v.replace(/^⛔\s*/, '')) : esc(v)}</td></tr>`; };
    const hd = i => E && DL[i] ? DL[i] : j.head[i];
    const R = E ? dSortRows(j, E, rows) : rows; // الترتيب بالضغط على العنوان (لا يُغيّر شيئًا في الإقرار)
    if (E) dSelPrune(j, E);
    const ss = tabD.selSup, RS = E ? R : R.slice(0, 500), canSel = r => !deIn.has(String(r[E.id])) && (ss == null || String(r[E.sup]) === ss);
    const oneSup = E && E.sup >= 0 && RS.length && new Set(RS.map(r => String(r[E.sup]))).size === 1, elig = E ? RS.filter(canSel) : [], allOn = elig.length && elig.every(r => tabD.sel.has(String(r[E.id])));
    const ckTh = E ? `<th class="ck"><input type="checkbox" class="dck" id="dSelAll" aria-label="تحديد كل الفواتير الظاهرة لهذا المورد"${allOn ? ' checked' : ''}${ss == null && !oneSup ? ' disabled title="تحديد الكل متاح بعد تحديد فاتورة أو عند البحث عن مورد واحد"' : ''}></th>` : '';
    const thH = i => { const k = E && (i === E.rv ? 'rv' : Object.keys(DCOL).find(c => E[c] === i)); if (!k || !DSORT.has(k)) return `<th>${esc(hd(i))}</th>`; const on = tabD.sort.k === k;
      return `<th class="srt${on ? ' sorted' : ''}${k === 'rv' ? ' c-rv' : ''}" aria-sort="${on ? (tabD.sort.dir === 1 ? 'ascending' : 'descending') : 'none'}"><button type="button" class="hb" data-sk="${k}" title="ترتيب حسب ${esc(hd(i))}"${k === 'rv' ? ' aria-label="المراجعة"' : ''}>${k === 'rv' ? '✓' : esc(hd(i))} <span class="ar" aria-hidden="true">${on ? (tabD.sort.dir === 1 ? '▲' : '▼') : '⇅'}</span></button></th>`; };
    const ckTd = r => { const id = String(r[E.id]), on = tabD.sel.has(id), ok = canSel(r);
      return `<td class="ck"><input type="checkbox" class="dck" data-dsel="${esc(id)}" aria-label="تحديد الفاتورة ${esc(idT(r[E.id]))}"${on ? ' checked' : ''}${!ok && !on ? ` disabled title="${deIn.has(id) ? 'قيد الحفظ' : 'مورد مختلف: التعديل الجماعي لفواتير مورد واحد فقط'}"` : ''}></td>`; };
    const trC = r => { const id = String(r[E.id]), c = []; if (deP[r[E.id]]) c.push('chg'); if (tabD.sel.has(id)) c.push('dsel'); else if (ss != null && String(r[E.sup]) !== ss) c.push('doff'); if (E.tn >= 0 && /^⛔/.test(String(r[E.tn] || ''))) c.push('trerr'); if (['pd', 'pj', 'pm'].some(k => E[k] >= 0 && blank(val(r, E[k])))) c.push('dmiss'); /* منتج أو مشروع أو طريقة دفع غير محددة: أحمر فاتح (طلب المستخدم 12 ديسمبر) */ return c.length ? ` class="${c.join(' ')}"` : ''; };
    // تبويب الموردين: عمود «المنتجات» (المربوطة في SupplierProductT) وزر «ربط بمنتج» لكل مورد
    const si = t === 's' && j.lists ? hI(j, 'SupID') : -1;
    const spCell = r => { const sid = String(r[si] ?? ''), ps = (j.lists.sup[sid] || []).map(id => (j.lists.products.find(p => String(p.id) === String(id)) || {}).name || id);
      return `<td class="c-sp" data-l="المنتجات">${ps.map(n => `<span class="prchip">${esc(n)}</span>`).join('')}${sid ? `<button type="button" class="slk" data-sl="${esc(sid)}">🔗 ربط بمنتج</button>` : ''}</td>`; };
    const ncol = cols.length + (si >= 0 ? 1 : 0) + (E ? 1 : 0) || 1;
    if (E) { const sg = JSON.stringify([q, dfMode, DF_IDS.map(dfV), tabD.sort, tabD.cf]); if (tabD.lsg !== sg) { if (tabD.lsg != null) { tabD.lim = D_STEP; $(o.T).scrollTop = 0; } tabD.lsg = sg; } } // بحث أو فلتر أو ترتيب جديد: من أول الجدول
    const lim = E ? Math.min(tabD.lim, R.length) : 500;
    const trs = (a, b) => R.slice(a, b).map(r => `<tr${E ? trC(r) + ` data-vri="${esc(r[E.id])}"` : ''}>${E ? ckTd(r) : ''}${cols.map(i => cell(r, i)).join('')}${si >= 0 ? spCell(r) : ''}</tr>` + (E ? trnRow(r, cols.length + 1) : '')).join('');
    $(o.T).innerHTML = `<table class="tt${E ? ' dt' + (cols[0] === E.id ? ' idf' : '') : ''}"><thead><tr>${ckTh}${cols.map(i => E ? thH(i) : `<th>${esc(hd(i))}</th>`).join('')}${si >= 0 ? '<th>المنتجات</th>' : ''}</tr></thead><tbody>${trs(0, lim) || `<tr><td class="tempty" colspan="${ncol}">${q ? 'لا نتائج لهذا البحث' : 'لا توجد بيانات'}</td></tr>`}${E && lim < R.length ? `<tr class="dmore"><td colspan="${ncol}"><button type="button" class="lnkb"></button></td></tr>` : ''}</tbody></table>`;
    if (t === 'd') { dMoreSet(trs, R.length); tabD.sig = dSig(); }
    if (t === 'd') dTotals(j, E, V ? V.base : R, V); if (t === 'd' && E) dChips(j, E, V);
    if (t === 'd') { deBar(); dSortUi(E); dBulkBar(j, E, RS); tabD.rowsShown = E ? RS.map(r => String(r[E.id])) : []; }
    if (t === 'd') dRepUi();
    if (t === 'd' && E && (nvCur === 'fin' || nvCur === 'dec') && dRep !== 't') dRepDraw(j, E, V.base);
  }
  // 🔎 البحث والتقارير: ملخصات حسب المورد / ربع السنة والمشروع / المنتج (من الفواتير الظاهرة حسب الفلاتر)
  let dRep = 't';
  function dRepDraw(j, E, rows) {
    const nm = r => E.nm >= 0 ? r[E.nm] || r[E.sup] : r[E.sup], pjN = v => blank(v) ? 'بلا مشروع' : deName(j, true, v), prN = v => blank(v) ? 'بلا منتج' : deName(j, false, v);
    const key = dRep === 's' ? r => String(nm(r) || '—') : dRep === 'p' ? r => prN(r[E.pd]) : r => (dfQOf(String(r[E.dt] || '').slice(0, 10)) || 'بلا تاريخ') + ' · ' + pjN(r[E.pj]);
    const G = new Map(); rows.forEach(r => { const k = key(r), g = G.get(k) || { n: 0, a: 0, v: 0 }; g.n++; g.a += dfNum(r[E.am]) || 0; g.v += dfNum(r[E.vt]) || 0; G.set(k, g); });
    const L = [...G].sort(dRep === 'q' ? (a, b) => { const p = s => s.replace(/^Q(\d)-(\d{4}).*/, '$2$1'); return p(b[0]).localeCompare(p(a[0])) || a[0].localeCompare(b[0], 'ar'); } : (a, b) => b[1].a - a[1].a);
    const T = L.reduce((s, [, g]) => ({ n: s.n + g.n, a: s.a + g.a, v: s.v + g.v }), { n: 0, a: 0, v: 0 });
    const H = { s: 'المورد', q: 'ربع السنة · المشروع', p: 'المنتج' }[dRep];
    $('dT').innerHTML = `<table class="tt"><thead><tr><th>${H}</th><th>عدد الفواتير</th><th>مجموع المبالغ</th><th>مجموع الضريبة</th><th>قبل الضريبة</th></tr></thead><tbody>${L.map(([k, g]) => `<tr><td>${esc(k)}</td><td class="n">${g.n}</td><td class="n">${money(g.a)}</td><td class="n">${money(g.v)}</td><td class="n">${money(g.a - g.v)}</td></tr>`).join('') || '<tr><td class="tempty" colspan="5">لا فواتير بهذه الفلاتر</td></tr>'}</tbody>${L.length ? `<tfoot><tr><th>الإجمالي</th><th class="n">${T.n}</th><th class="n">${money(T.a)}</th><th class="n">${money(T.v)}</th><th class="n">${money(T.a - T.v)}</th></tr></tfoot>` : ''}</table>`;
    $('dSortW').innerHTML = ''; }
  // عرضان فقط: «الفواتير» و«الملخصات» (حسب المورد، أو الربع والمشروع، أو المنتج)
  let dRepS = 's';
  function dRepUi() { const sm = dRep !== 't'; $('dSec').classList.toggle('dsum', sm); $('dRep').querySelectorAll('[data-dvw]').forEach(x => x.setAttribute('aria-pressed', String((x.dataset.dvw === 's') === sm))); $('dRs').hidden = !sm; $('dRs').querySelectorAll('[data-drep]').forEach(x => x.setAttribute('aria-pressed', String(x.dataset.drep === dRep))); }
  $('dRep').addEventListener('click', e => { const b = e.target.closest('[data-dvw]'); if (!b) return; dRep = b.dataset.dvw === 't' ? 't' : dRepS; dRepUi(); drawTab('d'); });
  $('dRs').addEventListener('click', e => { const b = e.target.closest('[data-drep]'); if (!b) return; dRep = dRepS = b.dataset.drep; drawTab('d'); });
  // فلاتر المراجعة فوق القائمة، والتنبيهات، والفاتورة الموجودة خارج الاختيار الحالي
  function dChips(j, E, V) {
    const has = E.rv >= 0, lk = V.base.filter(r => vrLock(E, r)).length;
    $('dCf').innerHTML = [['', 'الكل', V.base.length], has && ['n', 'لم تُراجع', V.nr.length], ['m', 'ناقصة', V.mi.length]].filter(Boolean).map(([k, t, n]) => `<button type="button" data-dcf="${k}" aria-pressed="${tabD.cf === k}"${k === 'm' ? ' title="بلا منتج أو مشروع أو طريقة دفع"' : ''}>${t} ${n}</button>`).join('');
    $('dMs').innerHTML = (has ? '' : '<p class="vrm">علامة «✓ روجعت» تظهر بعد تحديث كود الإقرار. المراجعة والتعديل يعملان الآن.</p>') + (lk ? `<p class="vrm">🔒 المُرحَّل إلى سجل المصاريف: ${vrCnt(lk)}، للعرض فقط ولا يُعدَّل من التطبيق.</p>` : '');
    const q = V.k, inR = new Set(V.rows), O = q ? j.rows.filter(r => !inR.has(r) && (V.rows.length ? vrSame(E, r, q) : vrHit(E, r, q))) : [];
    vrSet($('dFo'), !O.length ? '' : `<div class="vrm"><b>${V.rows.length ? 'الرقم نفسه موجود أيضًا خارج هذه القائمة:' : 'غير موجودة في هذه القائمة، لكنها هنا:'}</b>${O.slice(0, 5).map(r => { const o = vrQOf(E, r); return `<button type="button" data-dfj="${esc(r[E.id])}"><bdi dir="ltr">${esc(idT(r[E.id]))}</bdi> · فاتورة <bdi dir="ltr">${esc(r[E.no] ?? '')}</bdi> · ${esc(E.nm >= 0 && r[E.nm] || r[E.sup] || 'بلا مورد')} · ${o ? `${vrQN(o)} ${o.slice(3)}` : 'بلا تاريخ'}</button>`; }).join('')}${O.length > 5 ? `<small>و${O.length - 5} غيرها. اكتب رقمًا أطول.</small>` : ''}</div>`);
  }
  $('dCf').addEventListener('click', e => { const b = e.target.closest('[data-dcf]'); if (!b) return; const k = tabD.cf = b.dataset.dcf; drawTab('d'); const n = $('dCf').querySelector(`[data-dcf="${k}"]`); if (n) n.focus(); });
  // ---------- 🔎 نافذة مراجعة الفاتورة: ملفها بجانب بياناتها، وتُفتح من أي سطر في قائمة الإقرار (دُمج التبويبان 31 ديسمبر) ----------
  // «✓ روجعت» تُحفظ في ورقة «مراجعة الفواتير» (invRev)، وتزول وحدها إن تغيّرت البيانات الأساسية بعدها. كود إقرار أقدم: كل شيء يعمل بلا العلامة
  const vr = { ids: [], cur: null, D: null, O: null, ask: null, err: '', pend: new Map(), t: 0, sending: false, z: 1, zn: 1, fk: null, mk: null, hd: null, raf: 0, hdT: 0 };
  const vrQN = q => `الربع ${q[1]}`, vrQOf = (E, r) => dfQOf(String(r[E.dt] || '').slice(0, 10));
  const vrIn = () => { const j = tabD.data, E = j && j.lists ? deCols(j) : null; return { j, E }; };
  const vrRow = id => { const { j, E } = vrIn(); return E ? j.rows.find(r => String(r[E.id]) === String(id)) : null; };
  const vrSupN = n => n === 1 ? 'مورد واحد' : n === 2 ? 'موردان' : n < 11 ? n + ' موردين' : n + ' موردًا';
  const vrLock = (E, r) => E.tr >= 0 && !blank(r[E.tr]);
  const vrCnt = n => n === 1 ? 'فاتورة واحدة' : n === 2 ? 'فاتورتان' : n < 11 ? n + ' فواتير' : n + ' فاتورة';
  const vrSeen = (E, r) => ({ no: String(r[E.no] ?? ''), sup: String(r[E.sup] ?? ''), dt: String(r[E.dt] ?? '').slice(0, 10), am: r[E.am], vt: r[E.vt] });
  const vrSet = (el, h) => { if (el._h !== h) { el._h = h; el.innerHTML = h; } }; // لا نعيد رسم القائمة وهي مفتوحة إن لم تتغير
  // بحث داخل القائمة برقم InvID أو رقم الفاتورة (طلب المستخدم 31 ديسمبر): يكفي جزء من الرقم، بلا فرق بين الأحرف الكبيرة والصغيرة ولا الشرطات والمسافات
  const vrKey = v => P.normDigits(String(v ?? '')).toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');
  const vrHit = (E, r, q) => [r[E.id], r[E.no]].some(v => vrKey(v).includes(q)), vrSame = (E, r, q) => [r[E.id], r[E.no]].some(v => vrKey(v) === q);
  // حفظ تعديلات نافذة المراجعة في الخلفية (طلب المستخدم 31 ديسمبر): invId → { D, ch, inv, seen, rev, st: 'wait' | 'run' | 'fail', … }
  // كل تعديل محفوظ أيضًا على الجهاز حتى يؤكد الإقرار حفظه، فلا يضيع إن أُغلقت الصفحة، والفاشل يبقى ظاهرًا حتى يُحفظ أو يُتجاهل
  const vq = new Map(), VQK = 'invoice-revq:', vqIn = id => { const o = vq.get(String(id)); return !!o && o.st !== 'fail'; }, vqN = st => [...vq.values()].filter(o => (o.st === 'fail') === (st === 'fail')).length;
  const vrRe = () => { if (tabD.data && curTab === 'd') drawTab('d'); };
  const vrList = id => { vr.ids = (tabD.rowsShown || []).slice(); vrOpen(id); };
  // نافذة المراجعة
  const VR_F = [['no', 'رقم الفاتورة'], ['dt', 'التاريخ'], ['am', 'مبلغ الفاتورة (شامل الضريبة)'], ['vt', 'الضريبة'], ['pd', 'المنتج'], ['pj', 'المشروع'], ['pm', 'طريقة الدفع'], ['nt', 'ملاحظات']];
  const vrNum = v => { const t = n2(v); return typeof t === 'number' ? t : NaN; };
  const vrCh = k => k === 'am' || k === 'vt' ? !(vrNum(vr.D[k]) === vrNum(vr.O[k]) || String(vr.D[k]) === String(vr.O[k])) : String(vr.D[k]).trim() !== String(vr.O[k]).trim();
  const VR_ZK = { no: 'invoice_number', dt: 'invoice_date', am: 'total', vt: 'tax_amount' }; // الخانات التي لها مكان على الفاتورة
  const vrRo = k => vr.lock || vr.as && (k === 'no' || k === 'dt');
  // التاريخ يُكتب يوم/شهر/سنة ويُحفظ yyyy-mm-dd، والتقويم يفتح من الأيقونة فقط (طلب المستخدم 31 ديسمبر)
  const vrYmd = (y, m, d) => { const t = new Date(Date.UTC(+y, m - 1, +d)); return +y > 1999 && +y < 2100 && t.getUTCDate() === +d && t.getUTCMonth() === m - 1 ? t.toISOString().slice(0, 10) : ''; };
  const vrIsD = v => { const m = String(v).match(/^(\d{4})-(\d{2})-(\d{2})$/); return !!(m && vrYmd(m[1], m[2], m[3])); };
  const vrDmy = v => vrIsD(v) ? v.split('-').reverse().join('/') : v;
  const vrIso = t => { const m = P.normDigits(t).trim().match(/^(\d{1,2})\D(\d{1,2})\D(\d{4})$/); return m ? vrYmd(m[3], m[2], m[1]) : ''; };
  const vrDSl = v => { let p = P.normDigits(v).replace(/\/+/g, '/'); if (!/^[\d/]*$/.test(p)) return v; if (/^\d{2}$|^\d{1,2}\/\d{2}$/.test(p)) p += '/'; else if (/^\d{3,8}$/.test(p)) p = p.slice(0, 2) + '/' + p.slice(2, 4) + (p.length > 4 ? '/' + p.slice(4) : ''); return p; };
  // قاعدة المستخدم 31 ديسمبر: لا تكتمل مراجعة فاتورة بلا منتج ومشروع وطريقة دفع (الحفظ والتنقل يبقيان متاحين، والمُرحَّلة للعرض فقط)
  const vrMiss = () => { const { E } = vrIn(); return vr.lock || !E ? [] : ['pd', 'pj', 'pm'].filter(k => E[k] >= 0 && blank(vr.D[k])); };
  const vrDirty = () => !!(vr.cur && $('vrDlg').open && VR_F.some(f => vrCh(f[0])));
  function vrOpen(id) {
    const { E } = vrIn(), r = vrRow(id); if (!r) { toast('حدّث صفحة الإقرار ثم أعد المحاولة'); return; }
    if (deP[r[E.id]] || deIn.has(String(r[E.id])) && !vqIn(id)) { toast('لهذه الفاتورة تعديلات لم تُحفظ بعد: احفظها أولًا'); return; }
    vr.cur = String(id); vr.need = false; vr.ask = null; const d = $('vrDlg'); if (!d.open) d.showModal();
    const url = E.fu >= 0 ? String(r[E.fu] || '') : '', V = $('vrV'); $('vrL').hidden = !driveIdOf(url); if (driveIdOf(url)) $('vrL').href = url;
    vrUnmark(); vr.fk = null; vrSetZ(vr.z); vrSay(''); V.scrollTop = V.scrollLeft = 0; delete V.dataset.done; delete V.dataset.dfload;
    if (driveIdOf(url)) { V.dataset.dfload = vr.cur; V.innerHTML = '<p class="dfmsg">⏳ جارٍ جلب ملف الفاتورة…</p>'; dfLoad(vr.cur); } else V.innerHTML = '<p class="dfmsg">⚠ لا يوجد ملف مرتبط بهذه الفاتورة في الإقرار</p>';
    vrLoad(); $('vrE').scrollTop = 0;
  }
  function vrLoad(keep) { // بيانات السطر إلى الخانات (الملف لا يُعاد تحميله)
    const { E } = vrIn(), r = vrRow(vr.cur); if (!r) return; vr.O = {}; VR_F.forEach(([k]) => { const v = E[k] >= 0 ? r[E[k]] ?? '' : ''; vr.O[k] = k === 'dt' ? String(v).slice(0, 10) : (k === 'am' || k === 'vt') && isFinite(dfNum(v)) && !blank(v) ? dfNum(v).toFixed(2) : String(v); });
    vr.D = Object.assign({}, vr.O); vr.seen = vrSeen(E, r); vr.lock = vrLock(E, r); vr.as = E.by >= 0 && !/^application/i.test(String(r[E.by] || '')); vr.ask = null; vr.err = ''; if (keep) return; // الخانات كما كتبها المستخدم
    const o = vq.get(vr.cur); if (o && o.st === 'fail') { o.ch.forEach(k => { if (!vrRo(k)) vr.D[k] = o.D[k]; }); if (VR_F.some(f => vrCh(f[0]))) vr.err = o.err; else vqDel(o); }
    vrForm(); vqDraw();
  }
  function vrForm() {
    const { j, E } = vrIn(), D = vr.D, L = j.lists, sid = vr.seen.sup, opt = (a, v, t) => `<option value="">بدون ${t}</option>` + a.map(([id, n]) => `<option value="${esc(id)}"${String(id) === String(v) ? ' selected' : ''}>${esc(n)}</option>`).join('');
    const pd = (L.sup[sid] || L.sup[sid.toLowerCase()] || []).map(String); if (D.pd && !pd.includes(D.pd)) pd.push(D.pd);
    const pj = (L.projects || []).filter(p => p.active && +p.id >= 0 && +p.id <= 99 || String(p.id) === D.pj).map(p => [p.id, p.name]), pm = PAYS.concat(D.pm && !PAYS.includes(D.pm) ? [D.pm] : []);
    $('vrE').innerHTML = '<div class="fw" id="vrA" aria-live="polite"></div>' + (E.ivt >= 0 ? `<div class="fw">${vatIdHtml(vrRow(vr.cur)[E.ivt], E.vid >= 0 ? vrRow(vr.cur)[E.vid] : '')}</div>` : '') + VR_F.filter(([k]) => E[k] >= 0).map(([k, t]) => { const ro = vrRo(k), dis = ro ? VR_ZK[k] ? ' readonly' : ' disabled' : '', /* خانات الزوم للقراءة فقط بدل التعطيل حتى يعمل الزوم عند الضغط عليها */ at = `id="vrF-${k}" data-vrx="${k}"${dis}`;
      const inp = k === 'dt' ? `<span class="vrdt"><input ${at} type="text" inputmode="numeric" dir="ltr" maxlength="10" autocomplete="off" placeholder="يوم/شهر/سنة" value="${esc(vrDmy(D.dt))}">${ro ? '' : `<span class="cal" title="اختر من التقويم"><svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true"><rect x="3" y="5" width="18" height="16" rx="2" fill="none" stroke="currentColor" stroke-width="2"/><path d="M3 10h18M8 3v4M16 3v4" stroke="currentColor" stroke-width="2"/><rect x="7" y="13" width="4" height="4" fill="currentColor"/></svg><input type="date" id="vrDp" aria-label="اختر التاريخ من التقويم" value="${esc(vrIsD(D.dt) ? D.dt : '')}"></span>`}</span>` : k === 'pd' ? `<select ${at}>${opt(pd.map(id => [id, deName(j, false, id)]).sort((a, b) => a[1].localeCompare(b[1], 'ar')), D.pd, 'منتج')}</select>` : k === 'pj' ? `<select ${at}>${opt(pj, D.pj, 'مشروع')}</select>` : k === 'pm' ? `<select ${at}>${opt(pm.map(v => [v, v]), D.pm, 'طريقة دفع')}</select>` : `<input ${at} type="text"${k === 'nt' ? ' maxlength="300"' : ' dir="ltr"'}${k === 'am' || k === 'vt' ? ' inputmode="decimal"' : ''} autocomplete="off" value="${esc(k === 'am' || k === 'vt' ? money(D[k]) : D[k])}">`;
      const h = `<label class="${k === 'nt' || k === 'pm' ? 'fw' : ''}"><span>${t}</span>${inp}<small class="was"></small></label>`;
      return k === 'pd' && !ro ? `<div>${h}<div class="vrpa" id="vrPa" hidden><button type="button" data-vra="padd">＋ منتج جديد</button><button type="button" data-vra="plink">🔗 ربط منتج موجود</button></div></div>` : h; }).join('') + vrInfo(vr.cur);
    vrUi();
  }
  function vrUi() { // الرسائل والأزرار و«كانت»
    const { j, E } = vrIn(), r = vrRow(vr.cur), D = vr.D; if (!r) return; const has = E.rv >= 0, rv = has && !blank(r[E.rv]), a = vrNum(D.am), t = vrNum(D.vt), i = vr.ids.indexOf(vr.cur), m = [], dirty = vrDirty(), ms = has ? vrMiss() : []; if (!ms.length) vr.need = false;
    if (vr.err) m.push(`<p class="vrm e" role="alert">⛔ لم يُحفظ: ${esc(vr.err)}</p>`);
    if (vr.need) m.push(`<p class="vrm e" role="alert">⛔ لا تكتمل المراجعة قبل تحديد ${ms.map(k => ({ pd: 'المنتج', pj: 'المشروع', pm: 'طريقة الدفع' })[k]).join(' و')}.</p>`);
    if (vr.ask) m.push('<p class="vrm">لديك تعديل لم يُحفظ. <button type="button" data-vra="save">حفظ</button><button type="button" data-vra="drop">تجاهل التعديل</button></p>');
    if (vr.lock) m.push('<p class="vrm">🔒 مُرحَّلة إلى سجل المصاريف: للعرض فقط.</p>'); else if (vr.as) m.push('<p class="vrm">أُدخلت من AppSheet: رقمها وتاريخها لا يُعدَّلان من التطبيق.</p>');
    if (E.tn >= 0 && /^⛔/.test(String(r[E.tn] || ''))) m.push(`<p class="vrm e">${esc(r[E.tn])}</p>`);
    const vb = vatBad(a, t); if (vb) m.push(`<p class="vrm e">⚠ الضريبة لا تطابق المحسوبة (15%): ${money(a * 15 / 115)}${vr.lock ? '' : ' <button type="button" data-vra="vat">استخدمها</button>'}</p>`);
    $('vrA').innerHTML = m.join('');
    VR_F.forEach(([k]) => { const f = $('vrF-' + k); if (!f) return; const c = vrCh(k), l = f.closest('label'), o = vr.O[k]; l.classList.toggle('ch', c); if (k === 'vt') { l.classList.toggle('vbad', vb); f.setAttribute('aria-invalid', vb); } l.querySelector('.was').textContent = c ? 'كانت: ' + (blank(o) ? 'فارغة' : k === 'pd' || k === 'pj' ? deName(j, k === 'pj', o) : k === 'am' || k === 'vt' ? money(o) : k === 'dt' ? vrDmy(o) : o) : ''; const rq = ms.includes(k); l.classList.toggle('req', rq); if (rq) l.querySelector('.was').textContent = (k === 'pd' && f.options.length < 2 ? 'لا منتجات مربوطة بهذا المورد' : 'مطلوب لإتمام المراجعة') + (c ? ' · كانت: ' + (k === 'pm' ? o : deName(j, k === 'pj', o)) : ''); if (k === 'dt') { const b = c && !vrIsD(D.dt), p = $('vrDp'); l.classList.toggle('bad', b); if (b) l.querySelector('.was').textContent = 'اكتبه يوم/شهر/سنة، مثل 14/10/2026'; } f.disabled = vrRo(k) && !VR_ZK[k]; });
    if ($('vrPa')) $('vrPa').hidden = !blank(D.pd) || !vr.seen.sup; // مورد بلا منتجات: يضيفها أو يربطها من هنا بنفس نوافذ «📦 منتج»
    $('vrT').textContent = String(E.nm >= 0 && r[E.nm] || r[E.sup] || ''); $('vrSup').hidden = !!(vr.lock || vr.as); $('vrSup').disabled = vqIn(vr.cur); $('vrS').textContent = `${idT(vr.cur)} · الفاتورة ${i + 1} من ${vr.ids.length}${rv ? ' · ✓ روجعت' : ''}`;
    $('vrP').disabled = i < 1; $('vrN').disabled = i >= vr.ids.length - 1;
    const s = $('vrSv'), g = $('vrG'); s.hidden = g.hidden = vr.lock; if (!has) g.hidden = true; s.classList.toggle('off', !dirty); g.classList.toggle('no', !!ms.length && (dirty || !rv));
    s.textContent = dirty ? '💾 حفظ التعديل' : vqIn(vr.cur) ? '⏳ جارٍ الحفظ' : vr.okId === vr.cur ? '✓ حُفظ التعديل' : '💾 حفظ التعديل'; g.textContent = dirty ? '✓ حفظ وتمت المراجعة' : rv ? '↩ إلغاء علامة «روجعت»' : '✓ تمت المراجعة، التالية';
  }
  function vrSave(mark) { // يتحقق فورًا، ثم يُرسل في الخلفية ولا يوقف الانتقال
    const D = vr.D, id = vr.cur, a = vrNum(D.am), t = vrNum(D.vt), no = P.normDigits(D.no).trim(), { E } = vrIn(), r = vrRow(id);
    const bad = !no ? ['no', 'اكتب رقم الفاتورة.'] : !vrIsD(D.dt) ? ['dt', 'اكتب التاريخ يوم/شهر/سنة، أو اختره من أيقونة التقويم.'] : !(a > 0) ? ['am', 'اكتب مبلغًا أكبر من صفر.'] : !(t > 0) ? ['vt', 'اكتب ضريبة أكبر من صفر.'] : t >= a ? ['vt', 'الضريبة أكبر من مبلغ الفاتورة أو تساويه.'] : null;
    if (bad || !r) { vr.err = bad ? bad[1] : 'حدّث صفحة الإقرار ثم أعد المحاولة'; vr.ask = null; vrUi(); $('vrE').scrollTop = 0; if (bad) $('vrF-' + bad[0]).focus(); return false; }
    const was = E.rv >= 0 && !blank(r[E.rv]), inv = { SupID: vr.seen.sup, InvoiceNo: no, Date: D.dt, Total: a, Vat: t, Product: D.pd, Project: D.pj };
    if (vrCh('pm')) inv.Payment = D.pm; if (vrCh('nt')) inv.Note = D.nt.trim();
    const p = { no, dt: D.dt, am: a, vt: t, pd: D.pd, pj: D.pj }; if ('Payment' in inv) p.pm = D.pm; if ('Note' in inv) p.nt = inv.Note;
    const o = { id, t: Date.now() + '-' + Math.random().toString(36).slice(2, 8), who: gs && gs.email || '', nm: String(E.nm >= 0 && r[E.nm] || ''), D: Object.assign({}, D), ch: VR_F.map(f => f[0]).filter(vrCh), inv, seen: vr.seen, p, rev: mark || was ? 1 : 0, miss: vrMiss().length ? 1 : 0, st: 'wait', n: 0 };
    const w = vr.pend.get(id); if (w && (w.on || ['no', 'dt', 'am', 'vt'].some(k => o.ch.includes(k)))) { vr.pend.delete(id); if (E.rv >= 0) o.rv0 = w.prev; } // العلامة تُرسل مع التعديل نفسه
    const e = vqIn(id) && vq.get(id); o.on = vrIn().j; o.old = {}; vqCells(o, r, E); vr.okId = null;
    if (e) { e.next = e.next ? vqJoin(e.next, o) : o; vqPut(e); } else { vq.set(id, o); vqPut(o); } deIn.add(id); vr.O = Object.assign({}, D); vr.seen = vrSeen(E, r); vr.err = ''; vr.ask = null; vr.need = false; vqDraw(); vqRun();
    const q = dfQOf(D.dt); if (dfMode === 'q' && q !== dfV('dfQ')) toast(`تنتقل الفاتورة ${idT(id)} إلى ${vrQN(q)} · ${q.slice(3)}`);
    return true;
  }
  const vqPut = o => { o.at = Date.now(); try { localStorage.setItem(VQK + o.id, JSON.stringify(o, (k, v) => k === 'on' || k === 'old' ? undefined : v)); o.kept = 1; } catch { o.kept = 0; } }; // kept = 0: ذاكرة المتصفح ممتلئة، فيبقى في هذه الصفحة فقط
  const vqJoin = (a, b) => Object.assign({}, b, { seen: a.seen, ch: [...new Set(a.ch.concat(b.ch))], p: Object.assign({}, a.p, b.p), inv: Object.assign({}, a.inv, b.inv), old: Object.assign({}, b.old, a.old) });
  function vqCells(o, r, E) { Object.keys(o.p).concat('rv').forEach(c => { if (E[c] < 0) return; o.old[c] = c === 'rv' && o.rv0 !== undefined ? o.rv0 : r[E[c]]; r[E[c]] = c === 'rv' ? (o.rev ? r[E.rv] || '1' : '') : o.p[c]; }); }
  const vqGet = id => { try { return JSON.parse(localStorage.getItem(VQK + id) || 'null'); } catch { return null; } };
  const vqDel = o => { if (vq.get(o.id) === o) vq.delete(o.id); const x = vqGet(o.id); if (!x || x.t === o.t) try { localStorage.removeItem(VQK + o.id); } catch { } };
  function vqLay() { // القيم الجديدة تظهر في الجدول فورًا، وتبقى القديمة لإعادتها إن فشل الحفظ
    const { j, E } = vrIn(); if (!E) return;
    vq.forEach(o => { if (o.st === 'fail' || o.on === j) return; const r = vrRow(o.id); if (!r) return; for (let x = o; x; x = x.next) { x.on = j; x.old = {}; vqCells(x, r, E); } });
  }
  // بيانات طُلبت قبل اكتمال حفظ ووصلت بعده تحمل القيم القديمة: نضع فوقها ما أكده الإقرار
  const vqOkd = new Map();
  function vqFix(j, t0) { const E = j && j.lists && deCols(j); if (!E) return; vqOkd.forEach((o, id) => { if (o.at < t0) return; const r = j.rows.find(x => String(x[E.id]) === id); if (r) Object.keys(o.p).forEach(c => { if (E[c] >= 0) r[E[c]] = o.p[c]; }); }); }
  const vqSame = (E, r, p) => Object.keys(p).every(k => { if (!(E[k] >= 0)) return true; const v = r[E[k]] ?? ''; return k === 'am' || k === 'vt' ? Math.abs(dfNum(v) - p[k]) < .005 : (k === 'dt' ? String(v).slice(0, 10) : String(v).trim()) === String(p[k]).trim(); });
  async function vqCheck(o) { // رفض «تغيّرت بعد التحميل»: قد يكون تعديلنا نفسه وصل وضاع رده. نقرأ السطر من الإقرار ونقارن
    const k = await gsPost({ action: 'tabData', kind: 'decl' }, { ms: 120000, noRetry: true }), F = k && k.ok && k.lists && deCols(k), n = F && k.rows.find(r => String(r[F.id]) === o.id); if (!n) return null;
    const { j } = vrIn(), r = vrRow(o.id); if (r && j.head.join('|') === k.head.join('|')) { r.splice(0, r.length, ...n); o.old = null; } else dNeed();
    return vqSame(F, n, o.p) ? { ok: true, rev: F.rv >= 0 ? n[F.rv] || '' : '' } : false;
  }
  // كود الإقرار 20261264 فأحدث: تُرسل الخانات المتغيرة فقط، فتُكتب وحدها. الكود الأقدم يحتاج الخانات كلها ولا يكتب إلا المختلف
  const VQ_N = { no: 'InvoiceNo', dt: 'Date', am: 'Total', vt: 'Vat', pd: 'Product', pj: 'Project', pm: 'Payment', nt: 'Note' }, vqPart = o => { const p = {}; o.ch.forEach(k => { p[VQ_N[k]] = o.inv[VQ_N[k]]; }); return p; };
  let vqBusy = false, vqT = 0, vqTo = 0, vqDone = 0; const vqKick = () => { if (!vqBusy && Date.now() >= vqTo) vqRun(); };
  async function vqRun() {
    if (vqBusy || !GURL || !gs) return; vqBusy = true; clearTimeout(vqT); let wait = 0;
    try { for (;;) {
      const o = [...vq.values()].find(x => x.st !== 'fail' && x.who === gs.email); if (!o) break;
      if (!navigator.onLine) break; // يُستأنف عند عودة الاتصال
      const x = vqGet(o.id); if (o.n && o.kept && (!x || x.t !== o.t)) { vqDel(o); if (o.next) vqNext(o); else deIn.delete(o.id); dNeed(); vqAfter(); continue; } // أكملته صفحة أخرى للتطبيق
      o.st = 'run'; o.n++; vqPut(o); vqDraw(); let k, net = '';
      try { k = await gsPost(Object.assign({ action: 'invEdit', invId: o.id, inv: o.inv, seen: o.seen, rev: o.rev }, srv.ver >= 20261264 ? { part: 1, inv: vqPart(o) } : {}), { ms: 120000, noRetry: true });
        if (!k || k.busy) net = k && k.error || 'الإقرار مشغول الآن'; else if (!('ok' in k) || (k.error && /غير معروف/.test(k.error))) k = { ok: false, error: PR_OLD };
        else if (k.code === 'conflict') { const c = await vqCheck(o); if (c) k = c; else if (c === null) net = k.error; } }
      catch (e) { net = e.message || 'تعذّر الاتصال بالإقرار'; }
      if (net) { if (!navigator.onLine) { o.st = 'wait'; o.n--; break; } if (o.n < 3) { o.st = 'wait'; wait = o.n * 5000; break; } }
      if (!net && k.ok) vqOk(o, k); else vqFail(o, net || k.error || 'تعذّر الحفظ', !!net, k && k.code);
    } } finally { vqBusy = false; }
    if (wait) { vqTo = Date.now() + wait; vqT = setTimeout(vqRun, wait); } else if (vqDone && !vqN()) { if (!vqN('fail') && !$('vrDlg').open) toast(vqDone === 1 ? '✓ حُفظ التعديل في الإقرار' : `✓ حُفظت تعديلات ${vrCnt(vqDone)} في الإقرار`); vqDone = 0; }
    vqDraw();
  }
  function vqNext(o) { const n = o.next; n.st = 'wait'; n.n = 0; vq.set(o.id, n); vqPut(n); if (!o.old) { n.on = null; vqLay(); } }
  function vqOk(o, k) {
    const { E } = vrIn(), r = vrRow(o.id), n = o.next, w = vr.pend.get(o.id), rv = k.rev || ''; vqDel(o); vqDone++; vqOkd.set(o.id, { at: Date.now(), p: Object.assign({}, (vqOkd.get(o.id) || {}).p, o.p, { rv }) });
    if (r && E.src >= 0 && k.src) r[E.src] = k.src;
    if (n) { if (n.old && E.rv >= 0) n.old.rv = rv; vqNext(o); vqAfter(); return; }
    deIn.delete(o.id); if (r && E.rv >= 0) { if (w) w.prev = rv; else { r[E.rv] = rv; if (o.rev && o.miss) vrMark(o.id, false); else if (o.rev && !rv) vrMark(o.id, true); } } // مُسح مشروعها أو منتجها أو طريقة دفعها: تعود «لم تُراجع»
    vr.okId = o.id; clearTimeout(vqOkT); vqOkT = setTimeout(() => { vr.okId = null; vqDraw(); }, 8000); dNeed(); vqAfter();
  }
  function vqFail(o, err, net, code) {
    if (o.next) { const m = Object.assign(vqJoin(o, o.next), { st: 'wait', n: 0, next: undefined }); if (!o.old) m.on = null; vq.set(o.id, m); vqPut(m); vqLay(); return; } // عُدّلت مرة أخرى أثناء الإرسال: يُرسل التعديلان معًا
    const { j, E } = vrIn(), r = vrRow(o.id); if (r && o.old && o.on === j) Object.keys(o.old).forEach(c => { r[E[c]] = o.old[c]; });
    vr.pend.delete(o.id); Object.assign(o, { st: 'fail', err, net, n: 0, on: null, old: null }); vqPut(o); deIn.delete(o.id); if (code === 'conflict') dNeed();
    if (vr.cur === o.id && $('vrDlg').open) { const D = vr.D; vrLoad(true); vr.D = D; vr.err = err; vrUi(); $('vrE').scrollTop = 0; } else toast(`⛔ لم يُحفظ تعديل الفاتورة ${idT(o.id)}: ${err}`); vqAfter();
  }
  let vqOkT = 0; const vqAfter = () => { vqDraw(); vrRe(); };
  function vqDraw() { // «يُحفظ في الخلفية» والتنبيه الدائم لما لم يُحفظ، في صفحة الإقرار وداخل النافذة
    const n = vqN(), F = [...vq.values()].filter(o => o.st === 'fail'), off = !navigator.onLine;
    const h = c => F.filter(o => o.id !== c).map(o => `<p class="vrm e" role="alert">⛔ لم يُحفظ تعديل ${esc(idT(o.id))}${o.nm ? ' · ' + esc(o.nm) : ''}: ${esc(o.err)} <button type="button" data-vqo="${esc(o.id)}">افتحها</button>${o.net ? `<button type="button" data-vqr="${esc(o.id)}">أعد المحاولة</button>` : ''}</p>`).join('');
    const t = n ? `⏳ ${off ? 'بانتظار الاتصال لحفظ' : 'يُحفظ في الخلفية:'} ${vrCnt(n)}` : vr.okId ? `✓ حُفظ تعديل ${idT(vr.okId)}` : '';
    vrSet($('vqBar'), h('') + (t ? `<p class="vqn${n ? '' : ' ok'}">${t}</p>` : '')); vrSet($('vrQf'), $('vrDlg').open ? h(vr.cur) : ''); $('vrQn').textContent = t; $('vrQn').classList.toggle('ok', !n); if ($('vrDlg').open && vr.cur) vrUi(); deBar();
  }
  const vqClick = e => { const b = e.target.closest('[data-vqo],[data-vqr]'); if (!b) return; const id = b.dataset.vqo || b.dataset.vqr, o = vq.get(id); if (!o) { vqDraw(); return; }
    if (b.dataset.vqr) { o.st = 'wait'; o.n = 0; o.t = Date.now() + '-r'; vqPut(o); deIn.add(id); vqLay(); vqDraw(); vrRe(); vqRun(); return; }
    const go = () => { if (!vr.ids.includes(id)) vr.ids = (tabD.rowsShown || []).includes(id) ? tabD.rowsShown.slice() : [id]; vrOpen(id); }; if ($('vrDlg').open) vrGo(go); else { vr.ids = (tabD.rowsShown || []).slice(); go(); } };
  $('vqBar').onclick = $('vrQf').onclick = vqClick;
  // ما بقي من جلسة سابقة: الفاشل يظهر فورًا، وغير المؤكد يُرسل بعد 3 دقائق من آخر محاولة (قد تكون صفحة أخرى للتطبيق ترسله الآن)، والإقرار يرفض الكتابة فوق أي تغيير أحدث
  function vqResume() {
    let next = 0; try { Object.keys(localStorage).filter(k => k.startsWith(VQK)).forEach(k => { const o = vqGet(k.slice(VQK.length)); if (!o || !o.id || vq.has(o.id) || !gs || o.who !== gs.email) return;
      const left = o.st === 'fail' ? 0 : o.at + 180000 - Date.now(); if (left > 0) { next = Math.max(next, left); return; } if (deP[o.id]) return; if (o.st !== 'fail') { o.st = 'wait'; o.n = 0; deIn.add(o.id); } vq.set(o.id, o); }); } catch (e) { console.warn(e); }
    if (vq.size) { vqLay(); vqDraw(); vrRe(); vqRun(); } if (next) setTimeout(vqResume, next + 1000);
  }
  setTimeout(vqResume, 1500); setInterval(() => { if (vqN()) vqKick(); }, 15000); document.addEventListener('visibilitychange', () => { if (!document.hidden && vqN()) vqKick(); }); // عودة الآيباد إلى الصفحة قد لا تطلق حدث الاتصال
  addEventListener('online', () => { vqDraw(); vqRun(); }); addEventListener('offline', vqDraw);
  addEventListener('storage', e => { if (!e.key || !e.key.startsWith(VQK) || e.newValue) return; const o = vq.get(e.key.slice(VQK.length)); if (o && o.st === 'fail') { vq.delete(o.id); vqDraw(); } });
  // العلامة وحدها تُحفظ في الخلفية دفعة واحدة، ولا توقف الانتقال إلى الفاتورة التالية
  function vrMark(id, on) { const { E } = vrIn(), r = vrRow(id); if (!r) return; const o = vr.pend.get(id); vr.pend.set(id, { on, seen: vrSeen(E, r), prev: o ? o.prev : r[E.rv] ?? '' }); r[E.rv] = on ? '1' : ''; clearTimeout(vr.t); vr.t = setTimeout(vrFlush, 1200); }
  async function vrFlush() {
    if (vr.sending || !vr.pend.size) return; vr.sending = true; const M = [...vr.pend].filter(x => !vqIn(x[0])).slice(0, 200); let err = '', res = {}; if (!M.length) { vr.sending = false; clearTimeout(vr.t); vr.t = setTimeout(vrFlush, 1500); return; }
    try { const k = await gsPost({ action: 'invRev', items: M.map(([invId, o]) => ({ invId, on: o.on, seen: o.seen })) }, { ms: 120000 }); if (!k || !k.ok || !k.results) throw new Error(k && k.error || 'رد غير متوقع من الإقرار'); k.results.forEach(x => { res[x.invId] = x; }); } catch (e) { err = e.message; }
    let bad = 0, msg = err; M.forEach(([id, o]) => { const x = res[id], good = !err && x && x.ok, nw = vr.pend.get(id), r = vrRow(id), { E } = vrIn();
      if (!good) { bad++; msg = msg || x && x.error || ''; if (x && x.code === 'conflict') dNeed(); }
      if (nw !== o) { if (good && nw) nw.prev = o.on ? '1' : ''; return; } // تغيّرت أثناء الإرسال: تُرسل من جديد
      vr.pend.delete(id); if (r && E.rv >= 0) r[E.rv] = good ? (o.on ? r[E.rv] || '1' : '') : o.prev; });
    vr.sending = false; if (bad) toast(`⚠ لم تُحفظ علامة «روجعت» لـ ${vrCnt(bad)}: ${msg}`);
    if (vr.pend.size) { clearTimeout(vr.t); vr.t = setTimeout(vrFlush, 300); } if (bad) { vrRe(); if ($('vrDlg').open) vrUi(); }
  }
  const vrClose = () => { vrUnmark(); vr.fk = null; vr.ask = null; vr.cur = null; $('vrDlg').close(); vrRe(); };
  const vrGo = f => { if (vrDirty()) { vr.ask = f; vrUi(); $('vrE').scrollTop = 0; } else f(); };
  const vrStep = n => () => { const id = vr.ids[vr.ids.indexOf(vr.cur) + n]; if (id != null) vrOpen(id); };
  $('vrX').onclick = () => vrGo(vrClose); $('vrDlg').addEventListener('cancel', e => { e.preventDefault(); vrGo(vrClose); });
  $('vrP').onclick = () => vrGo(vrStep(-1)); $('vrN').onclick = () => vrGo(vrStep(1));
  // ---------- الزوم على مكان الخانة: من نص ملف PDF أولًا، ثم من قالب المورد. لا يُقرأ الملف من جديد ولا يُرسل شيء ----------
  const VR_LB = { no: /فاتور|invoice|inv\b|رقم|bill|receipt|no\b|#/i, dt: /تاريخ|date/i, am: /[إا]جمالي|total|المستحق|المبلغ|الصافي|amount|due/i, vt: /ضريب|vat|tax/i }, VR_MO = 'janfebmaraprmayjunjulaugsepoctnovdec';
  const vrNo = t => P.normDigits(t).toUpperCase().replace(/[^\p{L}\p{N}]+/gu, '');
  // هل في النص s قيمة الخانة k؟ (val = null: أي تاريخ أو مبلغ، حين تختلف القيمة المسجلة عن المكتوب في الفاتورة)
  function vrHas(k, s, val) {
    s = P.normDigits(s); if (!/\d/.test(s)) return false;
    if (val === null) return k === 'dt' ? /(?:^|\D)(?:\d{4}[/.\-]\d{1,2}[/.\-]\d{1,2}|\d{1,2}[/.\-]\d{1,2}[/.\-]\d{2,4}|\d{1,2}[\s\-/.]*[a-z]{3,9}[\s\-/.,]*\d{2,4})(?!\d)/i.test(s) : k !== 'no' && /\d\.\d{2}(?!\d)/.test(s);
    if (k === 'no') { const v = vrNo(val); return !!v && (vrNo(s) === v || s.split(/[\s:#]+/).some(t => vrNo(t) === v)); }
    if (k === 'dt') { const y2 = y => y.length === 2 ? '20' + y : y;
      for (const m of s.matchAll(/(?:^|\D)(\d{4})\s?[/.\-]\s?(\d{1,2})\s?[/.\-]\s?(\d{1,2})(?!\d)/g)) if (vrYmd(m[1], m[2], m[3]) === val || vrYmd(m[1], m[3], m[2]) === val) return true;
      for (const m of s.matchAll(/(?:^|\D)(\d{1,2})\s?[/.\-]\s?(\d{1,2})\s?[/.\-]\s?(\d{4}|\d{2})(?!\d)/g)) { const y = y2(m[3]); if (vrYmd(y, m[2], m[1]) === val || vrYmd(y, m[1], m[2]) === val) return true; }
      for (const m of s.matchAll(/(\d{1,2})[\s\-/.]*([a-z]{3})[a-z]*[\s\-/.,]*(\d{4}|\d{2})(?!\d)|([a-z]{3})[a-z]*[\s.]*(\d{1,2})[\s,]+(\d{4})/gi)) { const i = VR_MO.indexOf((m[2] || m[4]).toLowerCase()); if (i >= 0 && i % 3 === 0 && vrYmd(y2(m[3] || m[6]), i / 3 + 1, m[1] || m[5]) === val) return true; }
      return false; }
    const v = vrNum(val); return v > 0 && (s.match(/\d[\d,]*(?:\.\d+)?/g) || []).some(t => Math.abs(+t.replace(/,/g, '') - v) < .005);
  }
  // مكان القيمة في نص الصفحات. near = مكان الخانة في القالب إن وُجد
  function vrFindTxt(S, k, val, near) {
    let best = null; const top = k === 'no' || k === 'dt', short = k === 'no' && vrNo(val).length < 4;
    S.forEach((g, pi) => { const ar = g.canvas.height / g.canvas.width, LN = wLines(g.items || []).map(l => l.sort((a, b) => a.x - b.x)), TX = LN.map(l => (l.map(w => w.s).join(' ') + '\n' + l.slice().reverse().map(w => w.s).join('')).normalize('NFKC')), /* بعض ملفات PDF تكتب العربية حرفًا حرفًا */ lb = i => i >= 0 && VR_LB[k].test(TX[i]) && !(k === 'vt' && /شامل|incl/i.test(TX[i]));
      LN.forEach((l, li) => { for (let i = 0; i < l.length; i++) for (let j = i, t = ''; j < Math.min(l.length, i + 24); j++) {
        const gap = j > i ? l[j].x - (l[j - 1].x + l[j - 1].w) : 0, hw = l[j].h * ar; if (j > i && gap > hw * 1.2) break; t += (gap > hw * .15 ? ' ' : '') + l[j].s;
        if (!vrHas(k, t, val)) continue;
        const L0 = lb(li), L1 = lb(li - 1); if (short && !L0 && !L1 || val === null && !L0) break; // رقم قصير بلا تسمية بجانبه قد يكون كمية أو سعرًا
        let a = i; while (a < j && vrHas(k, l.slice(a + 1, j + 1).map(w => w.s).join(''), val)) a++;
        const b = spanBox(l.slice(a, j + 1)); let sc = (L0 ? 2 : 0) + (L1 ? 1 : 0) + (top ? -b.y - pi * 2 : b.y + pi * .5) + (!top && /\.\d/.test(P.normDigits(t)) ? 1 : 0) - (b.w > .6 ? 1 : 0);
        if (near && near.i === pi) sc += 2.5 - 5 * Math.hypot(b.x + b.w / 2 - near.x - near.w / 2, b.y + b.h / 2 - near.y - near.h / 2);
        if (!best || sc > best.sc) best = { i: pi, x: b.x, y: b.y, w: b.w, h: b.h, sc }; break; } }); });
    return best;
  }
  function vrTpl(E, r, k) { // خانة القالب لمورد الفاتورة: بالرقم الضريبي (كاملًا أو مختصرًا) ثم بالاسم
    const vat = E.vid >= 0 ? String(r[E.vid] ?? '') : '', s = vatShort(vat), key = zoneFor({ vendor_tax_number: vat }) || s && Object.keys(zones).find(q => q.startsWith('vat:' + s)) || zoneFor({ vendor_name: E.nm >= 0 ? String(r[E.nm] ?? '') : '' });
    const z = key && zones[key].fields && zones[key].fields[VR_ZK[k]]; return z && z.w > 0 && z.h > 0 ? z : null;
  }
  async function vrPlace(k, N) { // يعيد {i, x, y, w, h, sure} (نسبة من الصفحة) أو null
    const { E } = vrIn(), r = vrRow(vr.cur); if (!r) return null;
    const S = N._src, z = vrTpl(E, r, k), zi = z ? pgIndex(z.pg, N._n) : -1; let near = zi >= 0 && N.children[zi] && N.children[zi].className === 'dfpg' ? { i: zi, x: z.x, y: z.y, w: z.w, h: z.h } : null;
    if (S) { const g = near && S[near.i];
      if (g && z.a && g.items.length) try { const a = await anchorRect(g, z); if (a) near = { i: near.i, x: a.r.x, y: a.r.y, w: a.r.w, h: a.r.h }; } catch (e) { console.warn(e); }
      for (const v of [vr.D[k], vr.O[k]]) if (!blank(v)) { const t = vrFindTxt(S, k, String(v), near); if (t) return Object.assign(t, { sure: 1 }); }
      if (!near) return vrFindTxt(S, k, null, null); }
    return near;
  }
  const vrNode = () => { const N = $('vrV').querySelector('.dfpages'); return N && N.firstChild && N.firstChild.clientHeight ? N : null; };
  const vrSetZ = z => { vr.zn = z; $('vrV').style.setProperty('--z', z); };
  const vrVis = () => { const V = $('vrV'), w = window.visualViewport, b = V.getBoundingClientRect(), h = w ? Math.min(b.bottom, w.offsetTop + w.height) - b.top : b.height; return Math.max(90, Math.min(V.clientHeight, h)); }; // الجزء الظاهر من الملف فوق لوحة المفاتيح
  function vrFly(el, to, top) { // تكبير متحرك ينتهي والعنصر في منتصف الجزء الظاهر
    cancelAnimationFrame(vr.raf); const V = $('vrV'), vis = vrVis(), pad = V.clientHeight - vis; V.style.paddingBottom = pad > 1 ? pad + 'px' : '';
    const at = () => { const a = el.getBoundingClientRect(), b = V.getBoundingClientRect(); return [a.left + a.width / 2 - b.left, (top ? a.top : a.top + a.height / 2) - b.top]; };
    const g = [V.clientWidth / 2, top ? 10 : vis / 2], p = at(), z0 = vr.zn, t0 = performance.now(), ms = matchMedia('(prefers-reduced-motion:reduce)').matches ? 0 : 320;
    const f = t => { const u = ms ? Math.min(1, Math.max(0, (t - t0) / ms)) : 1, e = 1 - (1 - u) ** 3; vrSetZ(z0 + (to - z0) * e); const q = at(); V.scrollLeft += q[0] - (p[0] + (g[0] - p[0]) * e); V.scrollTop += q[1] - (p[1] + (g[1] - p[1]) * e); if (u < 1) vr.raf = requestAnimationFrame(f); };
    if (ms) vr.raf = requestAnimationFrame(f); else f(0);
  }
  const vrSay = (t, w) => { const m = $('vrM'); m.textContent = t; m.className = 'vrmk' + (w ? ' w' : ''); };
  function vrUnmark() { cancelAnimationFrame(vr.raf); clearTimeout(vr.hdT); if (vr.mk) vr.mk.remove(); vr.mk = null; if (vr.hd) { vr.hd.width = vr.hd.height = 0; vr.hd.remove(); vr.hd = null; } $('vrE').querySelectorAll('.on').forEach(l => l.classList.remove('on')); $('vrV').style.paddingBottom = ''; }
  const vrFit = m => { const b = m.getBoundingClientRect(); return Math.max(1, Math.min(2.4, vr.zn * Math.min(.8 * $('vrV').clientWidth / b.width, .5 * vrVis() / b.height))); };
  async function vrZoom(k) {
    vr.fk = k; const N = vrNode(), id = vr.cur; if (!N) return; // الملف لم يصل بعد: يُطبَّق الزوم عند ظهوره
    const nm = VR_F.find(f => f[0] === k)[1].replace(/ \(.*/, ''), b = await vrPlace(k, N).catch(e => { console.warn(e); return null; });
    if (vr.cur !== id || vr.fk !== k || vrNode() !== N) return; vrUnmark(); const l = $('vrF-' + k); if (l) l.closest('label').classList.add('on');
    if (!b) { vrFly(N.firstChild, 1, 1); vrSay(`مكان «${nm}» غير معروف في هذه الفاتورة، ابحث عنه في الصفحة.`, 1); return; }
    const pg = N.children[b.i], m = vr.mk = document.createElement('div'), px = b.sure ? .012 : .02, py = px * pg.clientWidth / pg.clientHeight, x = Math.max(0, b.x - px), y = Math.max(0, b.y - py);
    m.className = 'dfmk' + (b.sure ? '' : ' q'); Object.assign(m.style, { left: x * 100 + '%', top: y * 100 + '%', width: (Math.min(1, b.x + b.w + px) - x) * 100 + '%', height: (Math.min(1, b.y + b.h + py) - y) * 100 + '%' }); pg.appendChild(m);
    vrFly(m, vrFit(m)); vrSay(b.sure ? `${nm}: هذا مكانه في الفاتورة.` : `${nm}: هذا مكانه المتوقع، قارنه بالقيمة المسجلة.`); vr.hdT = setTimeout(() => vrSharp(id, N, b.i), 450);
  }
  // بعد استقرار الزوم تُرسم صفحة PDF المكبَّرة وحدها بدقة أعلى فوق الأصل، وتُحذف عند الانتقال
  async function vrSharp(id, N, i) {
    const c = dfCache.get(id), pg = N.children[i], old = pg && pg.querySelector('canvas'), mk = vr.mk; if (!N._src || !old || !mk || !c || !c.bytes) return;
    const W = Math.min(2400, Math.round(pg.clientWidth * Math.min(window.devicePixelRatio || 1, 2))); if (W < old.width * 1.2) return; let doc, cv;
    try { doc = await pdfjsLib.getDocument({ data: c.bytes.slice() }).promise; const p = await doc.getPage(i + 1), vp = p.getViewport({ scale: W / p.getViewport({ scale: 1 }).width }); if (vr.mk === mk) { cv = document.createElement('canvas'); cv.className = 'dfhd'; cv.width = vp.width; cv.height = vp.height; await p.render({ canvasContext: cv.getContext('2d'), viewport: vp }).promise; }
      if (cv && vr.mk === mk && mk.parentNode === pg) { pg.insertBefore(cv, mk); vr.hd = cv; cv = null; } } catch (e) { console.warn(e); }
    if (cv) cv.width = cv.height = 0; if (doc) doc.destroy();
  }
  function vrShown(id) { // ظهر الملف (أو استُبدل)
    if (!$('vrDlg').open || vr.cur !== String(id) || !vrNode()) return; const k = vr.fk; vrUnmark(); vrSetZ(vr.z); $('vrV').scrollTop = $('vrV').scrollLeft = 0;
    vrSay('اختر رقم الفاتورة أو التاريخ أو المبلغ أو الضريبة ليظهر مكانها.'); if (k) vrZoom(k); }
  const vrZ = d => { const z = Math.min(3, Math.max(1, vr.zn + d)); if (vr.mk) return vrFly(vr.mk, z); cancelAnimationFrame(vr.raf); vr.z = z; vrSetZ(z); }; $('vrI').onclick = () => vrZ(.5); $('vrO').onclick = () => vrZ(-.5);
  $('vrA1').onclick = () => { const N = vrNode(); if (!N) return; const pg = vr.mk ? vr.mk.parentNode : N.firstChild; vrUnmark(); vr.fk = null; vr.z = 1; vrFly(pg, Math.min(1, ($('vrV').clientHeight - 20) * vr.zn / pg.clientHeight), 1); vrSay('الصفحة كاملة. اختر خانة ليظهر مكانها.'); };
  $('vrE').addEventListener('focusin', e => { const k = e.target.dataset && e.target.dataset.vrx; if (VR_ZK[k]) vrZoom(k); });
  $('vrE').addEventListener('click', e => { const k = e.target.dataset && e.target.dataset.vrx; if (VR_ZK[k] && vr.fk !== k) vrZoom(k); }); // الخانة نشطة أصلًا والضغط عليها ثانية بعد «الصفحة كاملة»
  { let t; const f = () => { clearTimeout(t); t = setTimeout(() => { if ($('vrDlg').open && vr.mk && vr.mk.isConnected) vrFly(vr.mk, vrFit(vr.mk)); }, 120); }; if (window.visualViewport) visualViewport.addEventListener('resize', f); addEventListener('resize', f); } // ظهور لوحة المفاتيح أو تدوير الجهاز
  $('vrSv').onclick = () => { if (!vrDirty()) toast(vqIn(vr.cur) ? '⏳ تعديل هذه الفاتورة يُحفظ الآن. يمكنك الانتقال إلى غيرها' : vr.okId === vr.cur ? '✓ تعديل هذه الفاتورة محفوظ' : 'لم يتغير شيء في هذه الفاتورة لحفظه'); else if (vrSave(false)) { vrUi(); vrRe(); } };
  $('vrG').onclick = () => { const { E } = vrIn(), r = vrRow(vr.cur), rv = r && !blank(r[E.rv]);
    if (vrMiss().length && (vrDirty() || !rv)) { vr.need = true; vr.err = ''; vr.ask = null; vrUi(); const l = $('vrF-' + vrMiss()[0]).closest('label'), b = l.querySelector('.ssb') || l.querySelector('select'); $('vrE').scrollTop = 0; b.focus(); return; }
    if (vrDirty()) { if (!vrSave(true)) return; } else { vrMark(vr.cur, !rv); if (rv) { vrUi(); vrRe(); return; } }
    const i = vr.ids.indexOf(vr.cur), n = vr.ids.slice(i + 1).concat(vr.ids.slice(0, i)).find(id => { const x = vrRow(id); return x && blank(x[E.rv]) && !vrLock(E, x); });
    vrRe(); if (n != null) vrOpen(n); else { vrClose(); toast('✓ انتهت مراجعة كل الفواتير في هذا الاختيار'); } };
  { const f = e => { const t = e.target; let k = t.dataset && t.dataset.vrx; 
    if (t.id === 'vrDp') { if (!t.value) { t.value = vrIsD(vr.D.dt) ? vr.D.dt : ''; return; } k = 'dt'; vr.D.dt = t.value; $('vrF-dt').value = vrDmy(t.value); }
    else if (!k || t.readOnly) return;
    else if (k === 'dt') { if (e.type === 'input' && !/^delete/.test(e.inputType || '') && t.selectionStart === t.value.length) t.value = vrDSl(t.value); vr.D.dt = vrIso(t.value) || t.value; const p = $('vrDp'); if (p && vrIsD(vr.D.dt)) p.value = vr.D.dt; }
    else vr.D[k] = t.value;
    vr.ask = null; vr.err = ''; vrUi(); }; $('vrE').addEventListener('input', f); $('vrE').addEventListener('change', f); }
  $('vrE').addEventListener('click', e => { const b = e.target.closest('[data-vra]'); if (!b) return; const a = b.dataset.vra, f = vr.ask;
    if (a === 'padd' || a === 'plink') { prOpen(a === 'padd' ? 'add' : 'link', { sup: String(vr.seen.sup), pid: null, inv: 1, vid: vr.cur }); return; }
    if (a === 'vat') { vr.D.vt = (Math.round(vrNum(vr.D.am) * 15 / 115 * 100) / 100).toFixed(2); $('vrF-vt').value = money(vr.D.vt); vrUi(); }
    else if (a === 'drop') { const o = vq.get(vr.cur); if (o && o.st === 'fail') vqDel(o); vr.D = Object.assign({}, vr.O); vr.ask = null; vr.err = ''; vqDraw(); f(); } else if (a === 'undo') { const id = vr.cur; vrGo(() => { vrClose(); unOpen(id); }); } else if (a === 'save') { if (vrSave(false)) { vrRe(); f(); } } });
  $('vrSup').onclick = () => { const id = vr.cur; vrGo(() => { vrClose(); ieOpen(id); }); };
  // ملف الفاتورة من مجلد الوجهة: نافذة تحت سطرها عند الضغط على رقمها (InvFileDoc، معاينة Drive)
  const driveIdOf = u => { const m = String(u || '').match(/\/d\/([\w-]{20,})/) || String(u || '').match(/[?&]id=([\w-]{20,})/); return m ? m[1] : ''; };
  // ملف الفاتورة يُجلب عبر كود الإقرار (declFile) ويُعرض محليًا: معاينة Drive داخل الصفحة تحتاج كوكيز Google التي يمنعها الآيباد
  const dfCache = new Map();
  // نسخة الملف على هذا الجهاز (IndexedDB) حسب رقم ملف Drive ووقت تعديله: تظهر فورًا، ثم يُتحقق في الخلفية أن الملف لم يُستبدل (وإلا تُحدَّث)
  const dfFid = id => { const j = tabD.data, E = j && deCols(j); if (!E || E.fu < 0) return ''; const r = j.rows.find(x => String(x[E.id]) === String(id)); return r ? driveIdOf(r[E.fu]) : ''; };
  const dfBytes = b64 => { const bin = atob(b64), u = new Uint8Array(bin.length); for (let i = 0; i < bin.length; i++) u[i] = bin.charCodeAt(i); return u; };
  async function dfGet(id) {
    let c = dfCache.get(id); if (c) return c.p ? c.p : c;
    const p = (async () => { let o; const fid = dfFid(id);
      const hit = fid ? await TC.get('df|' + fid) : null;
      if (hit && hit.bytes) { o = { name: hit.name, mime: hit.mime, bytes: hit.bytes, mt: hit.mt };
        setTimeout(() => dfCheck(id, fid, hit.mt), 300); }
      else {
        try { const j = await gsPost({ action: 'declFile', id }, { ms: 120000, noRetry: true });
          if (j && j.ok && j.b64) { o = { name: j.name, mime: j.mime || '', bytes: dfBytes(j.b64), mt: j.mt || '' }; if (fid && j.mt && (!j.fid || j.fid === fid)) dfPut(fid, o); }
          else o = { err: j && j.error ? j.error : 'كود الإقرار لا يدعم عرض الملفات بعد: الصق Code.gs الجديد وانشر New version' }; }
        catch (e) { o = { err: 'تعذّر جلب الملف: ' + (e && e.message || e), retry: 1 }; } }
      if (o.err && o.retry) dfCache.delete(id); else { dfCache.set(id, o); if (dfCache.size > 12) dfCache.delete(dfCache.keys().next().value); } return o; })();
    dfCache.set(id, { p }); return p;
  }
  const DFI = 'invoice-df-cache-v1'; // آخر 80 ملفًا فقط تُحفظ على الجهاز (الأقدم يُحذف)
  function dfPut(fid, o) { if (!fid || !o.mt) return; TC.put('df|' + fid, { name: o.name, mime: o.mime, bytes: o.bytes, mt: o.mt, at: Date.now() });
    try { let a = JSON.parse(localStorage.getItem(DFI) || '[]').filter(k => k !== fid); a.push(fid); while (a.length > 80) TC.put('df|' + a.shift(), null); localStorage.setItem(DFI, JSON.stringify(a)); } catch { } }
  async function dfCheck(id, fid, mt) { // هل تغيّر الملف في Drive منذ حُفظت نسخته هنا؟
    if (srv.ver != null && srv.ver < 20261237) return;
    let j; try { j = await gsPost({ action: 'declFile', id, have: mt }, { ms: 120000, noRetry: true }); } catch { return; }
    if (!j || !j.ok) { if (j && j.error) { TC.put('df|' + fid, null); } return; }
    if (j.same) return;
    if (!j.b64) return;
    const o = { name: j.name, mime: j.mime || '', bytes: dfBytes(j.b64), mt: j.mt || '' };
    if (j.mt) dfPut(j.fid || fid, o);
    dfCache.set(id, o); const box = dfBox(id); if (box) { delete box.dataset.done; dfLoad(id); }
  }
  const dfBox = id => document.querySelector(`#vrDlg[open] [data-dfload="${CSS.escape(id)}"]`);
  function dfNext(id) { const a = vr.ids, i = a.indexOf(String(id)); if (i >= 0 && a[i + 1] && !dfCache.has(a[i + 1])) setTimeout(() => dfGet(a[i + 1]).catch(() => { }), 1500); } // ملف الفاتورة التالية يُجهَّز مسبقًا
  // كلمات صفحة PDF وأماكنها (نسبة من الصفحة) من نصها الرقمي، لإظهار مكان الخانة
  async function dfItems(pg) { try { const v = pg.getViewport({ scale: 1 }), tc = await pg.getTextContent(); return tc.items.filter(i => i.str && i.str.trim()).map(i => { const [x, y] = v.convertToViewportPoint(i.transform[4], i.transform[5]), h = Math.hypot(i.transform[2], i.transform[3]); return { s: i.str, x: x / v.width, y: (y - h) / v.height, w: (i.width || 0) / v.width, h: h / v.height }; }); } catch (e) { return []; } }
  async function dfLoad(id) {
    if (!dfBox(id)) return;
    const c = await dfGet(id), box = dfBox(id); if (!box || box.dataset.done) return; box.dataset.done = 1; dfNext(id);
    if (c.node) { box.replaceChildren(c.node); vrShown(id); return; }
    if (c.busy) return; // العرض جارٍ: سيوضع في الصندوق الحالي عند انتهائه
    const msg = t => { box.innerHTML = `<p class="dfmsg">${t}</p>`; };
    if (c.err) { msg('⚠ ' + esc(c.err) + '<br><small>استخدم «فتح في Drive» أعلاه.</small>'); return; }
    const wrap = document.createElement('div'); wrap.className = 'dfpages'; c.busy = 1; const page = n => { const d = document.createElement('div'); d.className = 'dfpg'; d.appendChild(n); wrap.appendChild(d); };
    try {
      if (/pdf/i.test(c.mime) || /\.pdf$/i.test(c.name || '')) {
        if (!window.pdfjsLib) throw new Error('قارئ PDF غير محمّل');
        msg('⏳ جارٍ عرض الصفحات…');
        const doc = await pdfjsLib.getDocument({ data: c.bytes.slice() }).promise, n = Math.min(doc.numPages, 15), W = Math.max(box.clientWidth - 20, 300), dpr = Math.min(window.devicePixelRatio || 1, 2); wrap._src = []; wrap._n = doc.numPages;
        for (let i = 1; i <= n; i++) { const pg = await doc.getPage(i), v0 = pg.getViewport({ scale: 1 }), vp = pg.getViewport({ scale: W / v0.width * dpr }), cv = document.createElement('canvas');
          cv.width = vp.width; cv.height = vp.height; cv.setAttribute('aria-label', 'صفحة ' + i); await pg.render({ canvasContext: cv.getContext('2d'), viewport: vp }).promise; page(cv); wrap._src.push({ canvas: cv, items: await dfItems(pg) }); }
        if (doc.numPages > n) { const p = document.createElement('p'); p.className = 'dfmsg'; p.textContent = `تُعرض أول ${n} صفحة من ${doc.numPages}. افتح الملف في Drive لرؤية الباقي.`; wrap.appendChild(p); }
        doc.destroy();
      } else if (/^image\//i.test(c.mime)) { const im = document.createElement('img'); im.alt = 'ملف الفاتورة'; im.src = URL.createObjectURL(new Blob([c.bytes], { type: c.mime })); wrap._n = 1; im.onload = () => vrShown(id); page(im); }
      else throw new Error('نوع الملف (' + (c.mime || '?') + ') لا يُعرض هنا');
    } catch (e) { c.busy = 0; msg('⚠ ' + esc(e && e.message || e) + '<br><small>استخدم «فتح في Drive» أعلاه.</small>'); return; }
    c.busy = 0; c.node = wrap; const b2 = dfBox(id); if (b2) { b2.replaceChildren(wrap); vrShown(id); }
  }
  function vrInfo(id) { // «تفاصيل الملف والرفع» في نافذة الفاتورة
    const { E } = vrIn(), r = vrRow(id); if (!r) return ''; const g = i => i >= 0 && !blank(r[i]) ? r[i] : '';
    const kv = [['اسم الملف', blank(g(E.ff)) ? '' : String(g(E.ff)).split('/').pop()], ['الملف المصدر', srcName(g(E.id))], ['وقت الرفع', g(E.up)]].filter(([, v]) => v !== '').concat(E.src >= 0 && /^1[qtam\-?]{5}$/.test(String(g(E.src))) ? [['المورد', 0], ['رقم الفاتورة', 1], ['التاريخ', 2], ['الإجمالي', 3], ['الضريبة', 4]].filter(([, i]) => /[qtam]/.test(String(g(E.src))[i + 1])).map(([k, i]) => ['مصدر ' + k, '', i]) : []);
    // مصدر البيانات في لوحة الملف أيضًا: نفس سطر الملخص وشارات الخانات وألوان نافذة التعديل (طلب المستخدم 18 ديسمبر)
    const sc = E.src >= 0 && /^1[qtam\-?]{5}$/.test(String(g(E.src))) ? String(g(E.src)) : '', sk = i => sc ? sc[i + 1] : '?';
    const chip = i => { if (i == null) return ''; const k = sk(i), L = SRC_L[k] || SRC_L['?']; return L[0] && k !== '?' ? `<em class="srcx s-${k}">${L[0]} ${L[1]}</em>` : ''; };
    const ddc = i => { if (i == null) return ''; const k = sk(i); return k === 'm' ? ' class="srcm"' : 'qta'.includes(k) ? ' class="srcr"' : ''; };
    const SNM = ['المورد', 'رقم الفاتورة', 'التاريخ', 'المبلغ', 'الضريبة'], man = [0, 1, 2, 3, 4].filter(i => sk(i) === 'm'), cs = [0, 1, 2, 3, 4].map(sk);
    const kind = !sc || cs.every(k => k === '?' || k === '-') ? 'u' : man.length ? 'm' : cs.includes('q') ? 'q' : cs.includes('t') ? 't' : 'a';
    const smsg = { m: man.length === 5 ? 'إدخال يدوي' : 'معدّلة يدويًا: ' + man.map(i => SNM[i]).join('، '), q: 'من الباركود، ولم يُعدَّل شيء يدويًا', t: 'من قالب المورد، ولم يُعدَّل شيء يدويًا', a: 'قراءة تلقائية، ولم يُعدَّل شيء يدويًا', u: 'المصدر غير مسجّل' }[kind];
    const ssub = kind === 'u' ? 'رُفعت قبل تسجيل مصدر القراءة، أو أُدخلت من خارج التطبيق.' : kind === 'm' ? `${man.length} من 5 خانات كُتبت أو عُدّلت باليد.` : 'كل الخانات كما قرأها التطبيق.';
    const ssum = kind === 'u' ? '' : `<div class="srcsum dfsrc s-${kind}"><span class="ic">${{ m: '✍️', q: '🔳', t: '📐', a: '📄', u: '—' }[kind]}</span><span><b>${esc(smsg)}</b><small>${esc(ssub)}</small></span></div>`;
    return `<details class="fw vrinf"><summary>تفاصيل الملف والرفع</summary>${ssum}${kv.length ? `<dl class="dfkv">${kv.map(([k, v, i]) => `<dt>${k}</dt><dd${ddc(i)}>${v ? `<bdi>${esc(v)}</bdi>` : ''}${chip(i)}</dd>`).join('')}</dl>` : ''}${vr.lock || vr.as ? '' : '<button type="button" class="del dfun" data-vra="undo">↩ التراجع عن رفع هذه الفاتورة…</button>'}</details>`;
  }
  // ---------- تعديل مشروع/منتج فاتورة في الإقرار (يُحفظ الرقم في InvoiceT) ----------
  // ترتيب أعمدة تبويب «الإقرار» (والتصدير إلى Excel بنفس الترتيب)، محفوظ على هذا الجهاز
  // إجمالي الفواتير وإجمالي الاسترداد (الضريبة) للصفوف المعروضة حسب البحث والفلاتر (طلب المستخدم 17 ديسمبر)
  const BVK = 'invoice-decl-bvhide-v1';
  document.addEventListener('click', e => { const h = e.target.closest('[data-bvhide],[data-bvshow]'); if (!h) return; e.preventDefault(); e.stopPropagation();
    try { if (h.dataset.bvhide != null) localStorage.setItem(BVK, h.dataset.bvhide); else localStorage.removeItem(BVK); } catch { } drawTab('d');
    const f = document.querySelector(h.dataset.bvhide != null ? '[data-bvshow]' : '[data-bvhide]'); if (f) f.focus(); }, true);
  function dTotals(j, E, R, V) { const w = $('dTot'); if (!w) return; if (!E || E.am < 0) { w.innerHTML = ''; if ($('dBv')) $('dBv').innerHTML = ''; return; }
    let am = 0, vt = 0, n = 0; R.forEach(r => { const a = n2(r[E.am]), v = E.vt >= 0 ? n2(r[E.vt]) : null; if (typeof a === 'number') am += a; if (typeof v === 'number') vt += v; n++; });
    const ok = E.rv >= 0 && V ? n - V.nr.length : 0;
    w.innerHTML = `<div class="dtc nb"><span>عدد الفواتير</span><b>${n}</b></div><div class="dtc"><span>إجمالي الفواتير</span><b dir="ltr">${money(am)}</b></div>${E.vt >= 0 ? `<div class="dtc rv"><span>مبلغ الضريبة</span><b dir="ltr">${money(vt)}</b></div>` : ''}`
      + (E.rv >= 0 ? `<div class="dtc pg"><span>تمت مراجعة ${ok} من ${n}</span><div class="vrbar"><i style="width:${n ? ok / n * 100 : 0}%"></i></div></div>` : '')
      // قاعدة المستخدم 18 ديسمبر: تنبيه في الملخص عن كل مورد رقمه الضريبي مخالف للقواعد (يُفحص تكرارها بالرقم المسجّل، ولا تُرحَّل)
      // التنبيه يمكن إخفاؤه (طلب المستخدم 18 ديسمبر): يبقى زر «⚠ n» في الشريط يعيده، ويعود وحده إن ظهر مورد مخالف جديد
      ; const bvL = j.badVat || [], bvSig = bvL.map(o => String(o.id)).sort().join('|'); let bvHid = false; try { bvHid = !!bvSig && localStorage.getItem(BVK) === bvSig; } catch { }
      if (bvL.length && bvHid) w.insertAdjacentHTML('beforeend', `<button type="button" class="dbvp" data-bvshow title="إظهار تنبيه الموردين المخالفين">⚠ ${bvL.length}</button>`);
      const bv = $('dBv'); if (bv) bv.innerHTML = (bvL.length && !bvHid ? `<details class="dbv" role="alert"><summary>⚠ ${j.badVat.length} مورد رقمه الضريبي مخالف للقواعد: يُفحص تكرار فواتيره بالرقم المسجّل كما هو، لكنها لا تُرحَّل حتى يُصحَّح في سجلات المشاريع (AppSheet)<i class="dbvi">التفاصيل</i><button type="button" class="dbvh" data-bvhide="${esc(bvSig)}" aria-label="إخفاء التنبيه">إخفاء ✕</button></summary><ul>${j.badVat.map(o => `<li><b>${esc(o.name || '')}</b> (SupID ${esc(o.id)}): الرقم <span dir="ltr">${esc(o.vat || '—')}</span>، ${esc(o.why)}${o.n ? ` · ${o.n} فاتورة في الإقرار` : ''}</li>`).join('')}</ul></details>` : ''); }
  const DCOL = { id: ['رقم', 8], no: ['الفاتورة', 18], dt: ['التاريخ', 12], am: ['مبلغ الفاتورة', 14], vt: ['الضريبة', 12], sup: ['المورد', 32], pd: ['المنتج', 22], pj: ['المشروع', 18], pm: ['طريقة الدفع', 14], ff: ['اسم الملف', 26], sf: ['الملف المصدر', 30], up: ['وقت الرفع', 16], nt: ['ملاحظات', 40] };
  const DORD0 = Object.keys(DCOL), DOK = 'invoice-decl-cols-v1';
  function dOrd() { let a; try { a = JSON.parse(localStorage.getItem(DOK)); } catch { } if (!Array.isArray(a)) return DORD0.slice();
    a = a.filter(k => DCOL[k]); DORD0.forEach(k => { if (!a.includes(k)) a.push(k); }); return [...new Set(a)]; }
  let dOrdTmp = null;
  function dOrdDraw(focusK, dir) {
    const a = dOrdTmp, n = a.length;
    $('dOrdL').innerHTML = a.map((k, i) => `<li><b>${i + 1}. ${esc(DCOL[k][0])}</b><span><button type="button" data-ou="${k}"${i ? '' : ' disabled'} aria-label="تقديم ${esc(DCOL[k][0])}">▲</button><button type="button" data-od="${k}"${i < n - 1 ? '' : ' disabled'} aria-label="تأخير ${esc(DCOL[k][0])}">▼</button></span></li>`).join('');
    if (focusK) { const b = document.querySelector(`#dOrdL [data-o${dir}="${focusK}"]:not([disabled])`) || document.querySelector(`#dOrdL [data-o${dir === 'u' ? 'd' : 'u'}="${focusK}"]`); if (b) b.focus(); }
  }
  if ($('dOrdB')) $('dOrdB').onclick = () => { dOrdTmp = dOrd(); dOrdDraw(); $('dOrd').showModal(); };
  $('dOrdL').addEventListener('click', e => { const b = e.target.closest('button'); if (!b) return; const k = b.dataset.ou || b.dataset.od, a = dOrdTmp, i = a.indexOf(k), j = b.dataset.ou ? i - 1 : i + 1;
    if (j < 0 || j >= a.length) return; [a[i], a[j]] = [a[j], a[i]]; dOrdDraw(k, b.dataset.ou ? 'u' : 'd'); });
  $('dOrdReset').onclick = () => { dOrdTmp = DORD0.slice(); dOrdDraw(); };
  $('dOrdOk').onclick = () => { try { localStorage.setItem(DOK, JSON.stringify(dOrdTmp)); } catch { } $('dOrd').close(); drawTab('d'); toast('حُفظ ترتيب الأعمدة على هذا الجهاز'); };
  $('dOrdNo').onclick = () => $('dOrd').close();
  // ---------- الترتيب بالضغط على عنوان العمود (ضغطة: تصاعدي، ثانية: تنازلي، ثالثة: الافتراضي الأحدث أولًا) ----------
  const DSORT = new Set(['id', 'no', 'dt', 'am', 'vt', 'sup', 'pd', 'pj', 'pm', 'up', 'rv']), DNM = k => k === 'rv' ? 'المراجعة' : DCOL[k][0];
  tabD.sort = { k: '', dir: 1 }; tabD.sel = new Set(); tabD.selSup = null;
  function dSortRows(j, E, rows, srt = tabD.sort) {
    const k = srt.k; if (!k || !(E[k] >= 0)) return rows; const c = E[k], dir = srt.dir;
    const ev = r => { const p = deP[r[E.id]]; return p && ['pj', 'pd', 'pm'].includes(k) && k in p ? p[k] : r[c]; };
    const key = r => { const v = ev(r); if (k === 'rv') return blank(v) ? 0 : 1; if (blank(v)) return null;
      if (k === 'sup') return String(E.nm >= 0 ? r[E.nm] || v : v);
      if (k === 'pj' || k === 'pd') return deName(j, k === 'pj', v);
      if (k === 'id') return idNum(v) || String(v);
      if (k === 'am' || k === 'vt') { const n = typeof v === 'number' ? v : +String(v).replace(/,/g, ''); return isNaN(n) ? String(v) : n; }
      return String(v); };
    const ks = new Map(rows.map(r => [r, key(r)])), idn = r => idNum(r[E.id]);
    return rows.slice().sort((a, b) => { const x = ks.get(a), y = ks.get(b); if ((x == null) !== (y == null)) return x == null ? 1 : -1; // الفارغ دائمًا في الأسفل
      const d = x == null ? 0 : typeof x === 'number' && typeof y === 'number' ? x - y : String(x).localeCompare(String(y), 'ar', { numeric: true });
      return d * dir || idn(b) - idn(a); });
  }
  function dSetSort(k) { const s = tabD.sort; if (s.k === k) { if (s.dir === 1) s.dir = -1; else { s.k = ''; s.dir = 1; } } else { s.k = k; s.dir = 1; } drawTab('d'); }
  function dSortUi(E) {
    const w = $('dSortW'); if (!E) { w.innerHTML = ''; return; } const s = tabD.sort, lbl = s.k ? DNM(s.k) : '';
    const ks = [...DSORT].filter(k => E[k] >= 0);
    w.innerHTML = (s.k ? `<span class="sortchip">مرتب حسب: ${esc(lbl)} ${s.dir === 1 ? '▲ تصاعدي' : '▼ تنازلي'} <button type="button" id="dSortX" aria-label="إلغاء الترتيب">✕</button></span>` : '')
      + `<span class="dsortm"><label for="dSortM">ترتيب حسب:</label><select id="dSortM"><option value="">الأحدث أولًا (الافتراضي)</option>${ks.map(k => `<option value="${k}"${s.k === k ? ' selected' : ''}>${esc(DNM(k))}</option>`).join('')}</select><button type="button" id="dSortD" aria-label="عكس الاتجاه"${s.k ? '' : ' disabled'}>${s.dir === 1 ? '▲' : '▼'}</button></span>`;
  }
  $('dSortW').addEventListener('click', e => { if (e.target.closest('#dSortX')) { tabD.sort = { k: '', dir: 1 }; drawTab('d'); } else if (e.target.closest('#dSortD') && tabD.sort.k) { tabD.sort.dir *= -1; drawTab('d'); } });
  $('dSortW').addEventListener('change', e => { if (e.target.id === 'dSortM') { tabD.sort = { k: e.target.value, dir: 1 }; drawTab('d'); } });
  // ---------- تحديد عدة فواتير لمورد واحد وتعديل المنتج أو المشروع أو طريقة الدفع لها معًا ----------
  function dSelPrune(j, E) { // بعد التحديث من الإقرار: تُزال المحددة التي لم تعد موجودة
    const have = new Set(j.rows.map(r => String(r[E.id]))); [...tabD.sel].forEach(id => { if (!have.has(id)) tabD.sel.delete(id); });
    if (!tabD.sel.size) tabD.selSup = null; }
  // ارتفاع القائمة = ما تبقى من الشاشة تحت الجزء العلوي (طلب المستخدم 31 ديسمبر)
  const dFit = () => { const t = $('dT'); if (!t || !t.offsetParent) return; const v = Math.round(t.getBoundingClientRect().top + scrollY + (document.body.classList.contains('dbon') ? 78 : 10)) + 'px'; if (t.style.getPropertyValue('--dtop') !== v) t.style.setProperty('--dtop', v); };
  if (window.ResizeObserver) { const o = new ResizeObserver(dFit); [$('topNav'), $('offBar'), $('dFlt'), $('dTot').parentNode, $('dBv'), $('vqBar'), $('dMs'), $('deBar'), $('dSortW')].forEach(e => { if (e) o.observe(e); }); } addEventListener('resize', dFit);
  function dBulkBar(j, E, RS) { requestAnimationFrame(dFit);
    const b = $('dBulk'), n = E ? tabD.sel.size : 0; b.hidden = !n; document.body.classList.toggle('dbon', !!n); if (!n) return;
    const ss = tabD.selSup, r0 = j.rows.find(r => String(r[E.sup]) === ss), nm = r0 ? (E.nm >= 0 ? r0[E.nm] || ss : ss) : ss;
    $('dBulkN').textContent = '✓ ' + (n === 1 ? 'فاتورة واحدة محددة' : n === 2 ? 'فاتورتان محددتان' : n + ' فواتير محددة');
    $('dBulkW').textContent = nm; $('dBulkW').title = nm;
    const more = RS.filter(r => String(r[E.sup]) === ss && !deIn.has(String(r[E.id])) && !tabD.sel.has(String(r[E.id]))).length;
    const a = $('dBulkAll'); a.hidden = !more; a.textContent = `تحديد كل فواتير هذا المورد الظاهرة (+${more})`;
  }
  function dSelSet(ids, on) { const j = tabD.data, E = deCols(j); ids.forEach(id => { id = String(id); if (on) { if (deIn.has(id)) return; const r = j.rows.find(x => String(x[E.id]) === id); if (!r) return; const sp = String(r[E.sup]);
      if (tabD.selSup == null) tabD.selSup = sp; if (sp !== tabD.selSup) return; tabD.sel.add(id); } else tabD.sel.delete(id); });
    if (!tabD.sel.size) tabD.selSup = null; drawTab('d'); }
  $('dT').addEventListener('change', e => { const c = e.target; if (!tabD.data) return; const E = deCols(tabD.data);
    if (c.dataset && c.dataset.dsel) { dSelSet([c.dataset.dsel], c.checked); return; }
    if (c.id === 'dSelAll') { const L = (tabD.rowsShown || []).map(id => tabD.data.rows.find(r => String(r[E.id]) === id)).filter(Boolean);
      const sp = tabD.selSup != null ? tabD.selSup : L.length ? String(L[0][E.sup]) : null; const ids = L.filter(r => String(r[E.sup]) === sp).map(r => r[E.id]);
      dSelSet(ids, c.checked); } });
  $('dBulkAll').onclick = () => { const j = tabD.data, E = deCols(j); dSelSet((tabD.rowsShown || []).filter(id => { const r = j.rows.find(x => String(x[E.id]) === id); return r && String(r[E.sup]) === tabD.selSup; }), true); };
  $('dBulkClr').onclick = () => { tabD.sel.clear(); tabD.selSup = null; drawTab('d'); };
  $('dBulkEd').onclick = () => dbOpen();
  // نافذة واحدة للمنتج والمشروع وطريقة الدفع معًا (طلب المستخدم 12 ديسمبر)، يفتحها زر واحد «✏️ تعديل المحددة» (31 ديسمبر): كل خانة «بدون تغيير» افتراضيًا
  const DBK = [['pd', '📦 المنتج'], ['pj', '🏗 المشروع'], ['pm', '💳 طريقة الدفع']];
  function dbOpts(j, E, k, sid) { const L = j.lists;
    if (k === 'pd') { const mine = (L.sup[sid] || []).map(String); return L.products.filter(p => mine.includes(String(p.id))).map(p => [String(p.id), p.name]); }
    if (k === 'pj') return L.projects.filter(p => p.active && p.id >= 0 && p.id <= 99).sort((a, b) => a.id - b.id).map(p => [String(p.id), p.name]);
    return PAYS.map(x => [x, x]); }
  // تغييرات مختلفة لمجموعات من المحدد (طلب المستخدم 31 ديسمبر): علّم بعضها وطبّق، ثم يُعلَّم الباقي وحده. لا شيء يصل إلى deP قبل «تم»، والحفظ كما هو بـ«حفظ التعديلات»
  let dbR = [], dbG = 0; // [{id, r, t: معلَّمة, s: طُبّق عليها, g: رقم التغيير, ch: {pd, pj, pm}}]
  const dbCnt = n => n === 1 ? 'فاتورة واحدة' : n === 2 ? 'فاتورتين' : n < 11 ? n + ' فواتير' : n + ' فاتورة';
  function dbOpen() {
    const j = tabD.data, E = j && deCols(j); if (!E || !tabD.sel.size) return; const sid = tabD.selSup;
    const ids = [...tabD.sel].filter(id => !deIn.has(id)); if (!ids.length) { toast('⏳ الفواتير المحددة قيد الحفظ، انتظر حتى ينتهي'); return; }
    const by = new Map(j.rows.map(r => [String(r[E.id]), r])), pos = new Map((tabD.rowsShown || []).map((id, i) => [id, i]));
    dbR = ids.map(id => ({ id, r: by.get(id), t: true, s: false, g: 0, ch: {} })).filter(x => x.r).sort((a, b) => (pos.get(a.id) ?? 1e9) - (pos.get(b.id) ?? 1e9)); dbG = 0; if (!dbR.length) return;
    const r0 = dbR[0].r; $('dbT').textContent = '✏️ تعديل ' + dbCnt(dbR.length); $('dbW').textContent = String(E.nm >= 0 && r0[E.nm] || sid);
    dbFields(); dbPrev(); $('dbDlg').showModal(); $('dbP').scrollTop = 0; const f0 = $('dbB').querySelector('select:not([disabled])'); if (f0) f0.focus();
  }
  function dbFields() { const j = tabD.data, E = deCols(j);
    $('dbB').innerHTML = DBK.filter(([f]) => E[f] >= 0).map(([f, t]) => { const o = dbOpts(j, E, f, tabD.selSup);
      return `<label class="f"><span>${t}${f === 'pd' ? ' <small>(منتجات هذا المورد فقط)</small>' : ''}</span><select data-dbf="${f}"${o.length ? '' : ' disabled'}><option value="">— بدون تغيير —</option>${o.map(([v, x]) => `<option value="${esc(v)}">${esc(x)}</option>`).join('')}<option value="__clr">🧹 إفراغ الخانة</option></select>${f === 'pd' && !o.length ? '<small class="bad">لا توجد منتجات مربوطة بهذا المورد. اضغط أي فاتورة له، ثم «＋ منتج جديد» أو «🔗 ربط منتج موجود» تحت خانة المنتج.</small>' : ''}</label>`; }).join(''); }
  const dbVals = () => [...document.querySelectorAll('#dbB [data-dbf]')].filter(x => x.value).map(x => [x.dataset.dbf, x.value === '__clr' ? '' : x.value]);
  function dbCur(r, E, k) { const p = deP[r[E.id]], v = p && k in p ? p[k] : r[E[k]]; return blank(v) ? '' : String(v); }
  function dbNm(j, k, v) { return blank(v) ? '' : k === 'pm' ? String(v) : deName(j, k === 'pj', v); }
  function dbPrev() {
    const j = tabD.data, E = deCols(j), v = Object.fromEntries(dbVals()), nv = Object.keys(v).length, t = dbR.filter(x => x.t).length, rest = dbR.filter(x => !x.t && !x.s).length;
    const lab = { pd: 'المنتج', pj: 'المشروع', pm: 'الدفع' }, ks = DBK.map(([f]) => f).filter(f => E[f] >= 0), now = (x, k) => x.t && k in v ? v[k] : k in x.ch ? x.ch[k] : dbCur(x.r, E, k);
    let will = 0, rep = 0;
    $('dbP').innerHTML = dbR.map((x, i) => { const r = x.r; let c = 0;
      const L = ks.map(k => { const o = dbCur(r, E, k), n = now(x, k), on = dbNm(j, k, o); if (n === o) return `<span>${lab[k]}: ${o ? esc(on) : '<span class="em">فارغ</span>'}</span>`;
        c = 1; if (o) rep++; return `<span>${lab[k]}: ${o ? `<span class="old">${esc(on)}</span> ← ` : ''}<span class="nw">${esc(dbNm(j, k, n) || 'فارغ')}</span></span>`; }).join(''); will += c;
      return `<label class="dbr${x.t ? ' t' : ''}${x.g ? ' c' : ''}"><input type="checkbox" data-dbi="${i}"${x.t ? ' checked' : ''}><span class="n"><b>فاتورة <bdi dir="ltr">${esc(E.no >= 0 ? r[E.no] : '')}</bdi></b> <small><bdi dir="ltr">${esc(E.dt >= 0 ? String(r[E.dt] ?? '').slice(0, 10) : '')}</bdi>${E.am >= 0 && !blank(r[E.am]) ? ' · ' + esc(money(r[E.am])) : ''}</small></span><span class="rt">${x.g ? `<span class="tg">✓ التغيير ${x.g}</span><button type="button" data-dbu="${i}" aria-label="تراجع عن تغيير الفاتورة ${esc(E.no >= 0 ? r[E.no] : '')}">↩</button>` : ''}</span><span class="dbch">${L}</span></label>`; }).join('');
    $('dbH').textContent = t ? 'غيّر ' + dbCnt(t) : 'علّم الفواتير أولًا'; $('dbC').textContent = t ? '✓ المعلَّم: ' + vrCnt(t) : 'لم تُعلَّم أي فاتورة';
    $('dbNx').textContent = rest ? `طبّق، ثم الباقي (${rest}) ←` : 'طبّق على المعلَّم'; $('dbNx').disabled = !nv || !t;
    $('dbHn').textContent = rest ? 'بعد التطبيق تُعلَّم الفواتير الباقية وحدها لتعطيها تغييرًا آخر.' : 'لتغيير بعض الفواتير فقط: أزل علامة ما لا تريده من القائمة.';
    $('dbOk').disabled = !will; $('dbOk').textContent = will ? `تم (${will})` : 'تم';
    $('dbN').textContent = will ? `ستتغير ${vrCnt(will)}.${rep ? ` ⚠ قيم موجودة ستُستبدل: ${rep}.` : ''} لا يُحفظ شيء في الإقرار قبل «💾 حفظ التعديلات».` : 'اختر ما تريد تغييره؛ وما تتركه «بدون تغيير» يبقى كما هو.';
  }
  const dbKeep = f => { const y = $('dbP').scrollTop; f(); dbPrev(); $('dbP').scrollTop = y; };
  function dbApply() { const E = deCols(tabD.data), v = dbVals(), T = dbR.filter(x => x.t); if (!v.length || !T.length) return; dbG++;
    T.forEach(x => { v.forEach(([k, n]) => { if (n === dbCur(x.r, E, k)) delete x.ch[k]; else x.ch[k] = n; }); x.g = Object.keys(x.ch).length ? dbG : 0; x.s = true; x.t = false; }); }
  $('dbB').addEventListener('change', () => dbKeep(() => { }));
  $('dbP').addEventListener('change', e => { const i = e.target.dataset.dbi; if (i == null) return; dbKeep(() => { dbR[i].t = e.target.checked; }); $('dbP').querySelector(`[data-dbi="${i}"]`).focus({ preventScroll: true }); });
  $('dbP').addEventListener('click', e => { const b = e.target.closest('[data-dbu]'); if (!b) return; e.preventDefault(); dbKeep(() => Object.assign(dbR[b.dataset.dbu], { ch: {}, g: 0, s: false })); });
  [['dbAll', () => true], ['dbNone', () => false], ['dbRest', x => !x.s]].forEach(([id, f]) => { $(id).onclick = () => dbKeep(() => dbR.forEach(x => { x.t = f(x); })); });
  $('dbNx').onclick = () => { dbApply(); dbR.forEach(x => { x.t = !x.s; }); dbFields(); dbPrev(); const f = $('dbP').querySelector('.dbr.t'); $('dbP').scrollTop = f ? f.offsetTop - $('dbP').offsetTop : 0; };
  $('dbNo').onclick = $('dbX').onclick = () => $('dbDlg').close();
  $('dbDlg').addEventListener('cancel', e => { if (dbG) e.preventDefault(); }); // زر Esc لا يضيّع تغييرات طُبّقت في النافذة
  $('dbOk').onclick = () => {
    const j = tabD.data, E = deCols(j); dbApply(); let n = 0;
    dbR.forEach(x => { const ch = Object.entries(x.ch); if (!ch.length || deIn.has(x.id)) return; const r = j.rows.find(y => String(y[E.id]) === x.id); if (!r) return; const p = Object.assign({}, deP[r[E.id]]);
      ch.forEach(([k, nv]) => { if (nv === String(r[E[k]] ?? '')) delete p[k]; else p[k] = nv === '' ? '' : k === 'pm' || k === 'pd' ? nv : +nv; }); // نفس طريقة التعديل الفردي
      if (Object.keys(p).length) deP[r[E.id]] = p; else delete deP[r[E.id]]; n++; });
    $('dbDlg').close(); drawTab('d'); toast(`طُبّق على ${dbCnt(n)}. اضغط «💾 حفظ التعديلات» للحفظ في الإقرار`);
  };
  const hI = (j, n) => j.head.findIndex(h => String(h).toLowerCase() === n.toLowerCase());
  function deCols(j) { const id = hI(j, 'InvID'), pj = hI(j, 'ProjectID'); let pd = hI(j, 'Product'); if (pd < 0) pd = hI(j, 'ProductID'); const dt = hI(j, 'InvDate') >= 0 ? hI(j, 'InvDate') : hI(j, 'Date'); return id < 0 ? null : { id, pj, pd, dt, am: hI(j, 'Invamount'), vt: hI(j, 'invVat'), nt: hI(j, 'InvNote'), sup: hI(j, 'SupID'), no: hI(j, 'InvoiceNo'), nm: hI(j, 'اسم المورد'), wn: hI(j, 'الاسم في الفاتورة'), vid: hI(j, 'الرقم الضريبي للمورد') >= 0 ? hI(j, 'الرقم الضريبي للمورد') : hI(j, 'VATID'), ivt: hI(j, 'VATID'), pm: hI(j, 'Paymethod'), up: hI(j, 'InvEnteryDate') >= 0 ? hI(j, 'InvEnteryDate') : hI(j, 'UploadedAt') >= 0 ? hI(j, 'UploadedAt') : hI(j, 'RevDate'), fu: hI(j, 'InvFileDoc') >= 0 ? hI(j, 'InvFileDoc') : hI(j, 'InvFileUrl'), ff: hI(j, 'InvFile'), tn: hI(j, 'TransferNote'), src: hI(j, 'مصدر البيانات'), rv: hI(j, 'روجعت'), tr: hI(j, 'TransferredAt'), by: hI(j, 'EnteredBy'), sf: j.head.length }; } // sf = «الملف المصدر»: عمود افتراضي من سجل الملفات (FileName) بحسب InvID
  // اسم الملف المصدر الذي رُفع (من سجل الملفات): يُقرأ مرة واحدة في الخلفية (قراءة فقط) ثم يُعاد رسم الجدول
  function srcName(id) { if (!fl.rows || blank(id)) return ''; const k = String(id).toUpperCase(); let b = null; fl.rows.forEach(r => { if (String(r.InvID || '').toUpperCase() === k && r.FileName && (!b || String(r.AddedAt) > String(b.AddedAt))) b = r; }); return b ? String(b.FileName) : ''; }
  function flQuiet() { if (fl.rows || fl.qb || !GURL || !gs || fl.qErrAt && Date.now() - fl.qErrAt < BG_WAIT) return; fl.qb = 1; gsPost({ action: 'flogList' }, { ms: 90000, noRetry: true }).then(j => { if (j && j.flog && j.ok) { fl.rows = j.rows.map(r => Object.assign(r, { stuck: flStuck(r) })); fl.devs = j.devs || []; fl.at = Date.now(); fl.old = false; } fl.qb = 0; fl.qErrAt = fl.rows ? 0 : Date.now(); if (fl.rows || dBgT) dBgDraw(); }).catch(() => { fl.qb = 0; fl.qErrAt = Date.now(); if (dBgT) dBgDraw(); }); }
  function deName(j, isPj, v) { if (blank(v)) return ''; const a = isPj ? j.lists.projects : j.lists.products, x = a.find(p => String(p.id) === String(v)); return x ? x.name : String(v); }
  function deOpen(invId, k) {
    if (deIn.has(String(invId))) { toast('⏳ هذه الفاتورة قيد الحفظ في الإقرار، انتظر حتى ينتهي'); return; }
    const j = tabD.data, E = j && deCols(j); if (!E) return; const r = j.rows.find(x => String(x[E.id]) === String(invId)); if (!r) return;
    const L = j.lists, sid = E.sup >= 0 ? String(r[E.sup]) : '', mine = (L.sup[sid] || []).map(String);
    const pe = deP[invId] || {}, cm = E.pm >= 0 ? String(('pm' in pe ? pe.pm : r[E.pm]) ?? '') : '', cp = E.pj >= 0 ? String(('pj' in pe ? pe.pj : r[E.pj]) ?? '') : '', cd = E.pd >= 0 ? String(('pd' in pe ? pe.pd : r[E.pd]) ?? '') : '';
    const opt = (p, c) => `<option value="${esc(p.id)}"${String(p.id) === c ? ' selected' : ''}>${esc(p.name)}</option>`;
    const pjs = L.projects.filter(p => (p.active && p.id >= 0 && p.id <= 99) || String(p.id) === cp).sort((a, b) => a.id - b.id); // المشاريع الفعّالة (ProjectStatus = true) ورقمها من 0 إلى 99 فقط
    $('deT').textContent = 'تعديل بيانات الفاتورة';
    $('deB').innerHTML = `<p class="vdv"><b>${esc(E.nm >= 0 ? r[E.nm] || 'مورد' : 'مورد')}</b> · فاتورة ${esc(E.no >= 0 ? r[E.no] : '')} · رقم ${esc(idT(invId))}</p>
      ${E.pj >= 0 ? `<label class="f"><span>المشروع</span><select id="dePj"><option value="">بدون مشروع</option>${pjs.map(p => opt(p, cp)).join('')}</select></label>` : ''}
      ${E.pd >= 0 ? `<label class="f"><span>المنتج <small>(منتجات هذا المورد فقط)</small></span><select id="dePd"></select></label><p class="tnote bad" id="dePdN" hidden></p>
        <div class="prm"><button type="button" id="dePdM" aria-expanded="false" aria-controls="dePdMenu">📦 منتج ▾</button><div id="dePdMenu" class="prmenu" hidden>
        <button type="button" data-pm="add">＋ إضافة منتج جديد</button><button type="button" data-pm="edit">✏ تعديل المنتج المختار (الاسم، الحالة، الربط بمورد آخر)</button><button type="button" data-pm="link"${sid ? '' : ' disabled'}>🔗 ربط منتج موجود بهذا المورد</button></div></div>` : ''}
      ${E.pm >= 0 ? `<label class="f"><span>طريقة الدفع</span><select id="dePm"><option value="">بدون طريقة دفع</option>${(cm && !PAYS.includes(cm) ? [cm, ...PAYS] : PAYS).map(o => `<option value="${esc(o)}"${o === cm ? ' selected' : ''}>${esc(o)}</option>`).join('')}</select></label>` : ''}
      <p class="denote">لن يُحفظ في الإقرار الآن: أكمل تعديلاتك ثم اضغط «💾 حفظ التعديلات» أعلى الجدول. يُحفظ رقم المشروع ورقم المنتج وطريقة الدفع في InvoiceT (وفي VatReport إن وُجدت الفاتورة فيه).</p><p class="tnote bad" id="deErr" hidden></p>`;
    const d = $('deDlg'); d.dataset.id = invId; d.dataset.sup = sid; $('deOk').disabled = false; $('deOk').textContent = 'تم';
    if (E.pd >= 0) deFillPd(sid, cd);
    d.showModal();
    const f = $(k === 'pd' ? 'dePd' : k === 'pm' ? 'dePm' : 'dePj'); if (f) f.focus();
  }
  // قائمة المنتج في نافذة تعديل الفاتورة: منتجات المورد المفعّلة في SupplierProductT فقط (+ المنتج الحالي إن لم يكن منها)
  function deFillPd(sid, cd) {
    const el = $('dePd'); if (!el) return; const L = tabD.data.lists, mine = (L.sup[sid] || []).map(String), mineP = L.products.filter(p => mine.includes(String(p.id)));
    cd = cd == null ? '' : String(cd);
    el.innerHTML = `<option value="">بدون منتج</option>${mineP.map(p => `<option value="${esc(p.id)}"${String(p.id) === cd ? ' selected' : ''}>${esc(p.name)}</option>`).join('')}${cd && !mineP.some(p => String(p.id) === cd) ? `<option value="${esc(cd)}" selected>${esc(deName(tabD.data, false, cd))} (ليس من منتجات المورد)</option>` : ''}`;
    el.disabled = !mineP.length && !cd;
    const n = $('dePdN'); n.hidden = !!mineP.length; n.textContent = 'لا توجد منتجات مربوطة بهذا المورد. استخدم زر «📦 منتج» لإضافة منتج جديد أو ربط منتج موجود.';
  }
  function deMenu(show) { const m = $('dePdMenu'), b = $('dePdM'); if (!m) return; m.hidden = !show; b.setAttribute('aria-expanded', String(show));
    const e = m.querySelector('[data-pm="edit"]'); if (e) e.disabled = !$('dePd').value; }
  $('deB').addEventListener('click', e => {
    if (e.target.closest('#dePdM')) { deMenu($('dePdMenu').hidden); return; }
    const b = e.target.closest('[data-pm]'); if (!b) return; deMenu(false);
    const sid = $('deDlg').dataset.sup, sup = sid ? String(sid) : null, pd = $('dePd').value;
    prOpen(b.dataset.pm, { sup, pid: pd ? String(pd) : null, inv: 1 });
  });

  // ---------- المنتجات: إضافة منتج (ProductsT) وتعديله وربطه بمورد (SupplierProductT) ----------
  let PR = null, prCtx = {}; // PR = { products:[{id,name,active}], sups:[{id,name}], links:[{s,p,a}] }
  const prKey = s => String(s ?? '').replace(/[٠-٩]/g, d => d.charCodeAt(0) - 1632).toLowerCase().replace(/[ً-ْـ]/g, '').replace(/[أإآ]/g, 'ا').replace(/ة/g, 'ه').replace(/ى/g, 'ي').replace(/\s+/g, ' ').replace(/(^| )و /g, '$1و').trim();
  const prN = id => (PR.products.find(p => String(p.id) === String(id)) || {}).name || ('منتج ' + id);
  const prS = id => (PR.sups.find(x => String(x.id) === String(id)) || {}).name || ('SupID ' + id);
  const prDup = (v, except) => PR.products.find(p => p.id !== except && prKey(p.name) === prKey(v));
  const PR_OLD = 'كود الإقرار قديم: الصق Code.gs الجديد في الإقرار وانشر نسخة جديدة (New version)';
  function prApply(k) {
    PR = { products: k.products || [], sups: k.sups || [], links: k.links || [], lists: k.lists || (PR && PR.lists) || null }; if (k.lists && k.lists.pays) setPays(k.lists.pays);
    if (k.lists) { if (tabD.data) tabD.data.lists = k.lists; if (tabS.data) tabS.data.lists = k.lists; }
  }
  const PRK = 'invoice-simple-pr-v1';
  try { const c = JSON.parse(localStorage.getItem(PRK) || 'null'); if (c && c.sups) PR = c; } catch { }
  let prP = null;
  async function prLoad() { // القوائم تُحفظ على الجهاز فيفتح النموذج فورًا، وتُحدَّث من الإقرار في الخلفية
    if (prP) return prP; prP = prLoad0().finally(() => { prP = null; }); return prP;
  }
  async function prLoad0() {
    const k = await gsPost({ action: 'prodLists' }, { noRetry: true, ms: 30000 });
    if (!k || !k.prod) throw new Error(k && k.error && !/غير معروف/.test(k.error) ? k.error : PR_OLD);
    if (!k.ok) throw new Error(k.error || 'تعذّرت القراءة'); prApply(k); PR.at = Date.now();
    try { localStorage.setItem(PRK, JSON.stringify(PR)); } catch { }
  }
  async function prSend(body, btn) {
    const t = btn.textContent; btn.disabled = true; btn.textContent = '⏳ جارٍ الحفظ في الإقرار…';
    try {
      const k = await gsPost(Object.assign({ action: 'prod' }, body), { noRetry: true });
      if (!k || !k.prod) throw new Error(k && k.error && !/غير معروف/.test(k.error) ? k.error : PR_OLD);
      if (!k.ok) throw new Error(k.error || 'تعذّر الحفظ');
      prApply(k); prAfter(k); return k;
    } catch (e) { btn.disabled = false; btn.textContent = t; throw e; }
  }
  // بعد كل تغيير: تحديث قائمة المنتج في نافذة الفاتورة (إن كانت مفتوحة) وعمود المنتجات في تبويب الموردين
  function prAfter(k, pick, vid) {
    if ($('vrDlg').open && vr.cur && tabD.data) { if (pick != null && vid === vr.cur) vr.D.pd = String(pick); vrForm(); }
    if ($('deDlg').open && tabD.data) { const cur = pick != null ? pick : $('dePd') && $('dePd').value; deFillPd($('deDlg').dataset.sup, cur); }
    if (tabS.data) drawTab('s');
  }
  const prMsg = (t, cls) => `<p class="prmsg ${cls || 'ok'}">${esc(t)}</p>`;
  function prOpen(mode, o) {
    if (!GURL || !gs) { toast('اربط التطبيق بالإقرار أولًا (البريد والرمز)'); return; }
    prCtx = Object.assign({ mode }, o || {}); const d = $('prDlg');
    $('prT').textContent = o && o.edit ? '✏️ تعديل بيانات الفاتورة' : { add: '＋ منتج جديد', edit: '✏ تعديل منتج', link: '🔗 ربط منتج بمورد', sup: '＋ مورد جديد', inv: '＋ فاتورة يدوية' }[mode];
    if ((mode === 'inv' || mode === 'sup') && srv.ver && srvOld()) { $('prB').innerHTML = `<p class="tnote bad">⛔ كود الإقرار قديم (${esc(srv.ver)}): الإدخال اليدوي يحتاج Code.gs الجديد. الصقه في «نموذج الفواتير» وانشر نسخة جديدة (New version)، ثم حدّث هذه الصفحة.</p><div class="vdb"><button type="button" data-prx>إغلاق</button></div>`; d.showModal(); return; }
    if (PR && PR.sups && PR.sups.length) { d.showModal(); prForm(mode); if (!PR.at || Date.now() - PR.at > 120000) prLoad().catch(e => console.warn(e)); return; } // فتح فوري من النسخة المحفوظة
    const t0 = Date.now(), tk = setInterval(() => { const el = $('prWait'); if (el) el.textContent = Math.round((Date.now() - t0) / 1000) + ' ث'; else clearInterval(tk); }, 1000);
    $('prB').innerHTML = '<p class="tnote">جارٍ تحميل قوائم الموردين والمنتجات من الإقرار… <b id="prWait">0 ث</b><br><small>أول مرة فقط، ثم يفتح النموذج فورًا. الحد الأقصى 30 ثانية.</small></p><div class="vdb"><button type="button" data-prx>إغلاق</button></div>'; d.showModal();
    prLoad().then(() => { clearInterval(tk); if (d.open && prCtx.mode === mode) prForm(mode); }).catch(e => { clearInterval(tk); const m = (e && e.message) || 'تعذّر الاتصال بالإقرار';
      $('prB').innerHTML = `<p class="tnote bad">⚠ ${esc(m)}</p><p class="tnote">${/مهلة/.test(m) ? 'الإقرار لم يرد خلال 30 ثانية. ' : ''}تأكد أنك لصقت Code.gs الجديد في «نموذج الفواتير» ونشرت نسخة جديدة (New version)، وأن رابط الإقرار محدد في ⚙️ الإعدادات. ثم أعد المحاولة.</p><div class="vdb"><button type="button" class="vgo" id="prRetry">🔄 إعادة المحاولة</button><button type="button" data-prx>إغلاق</button></div>`;
      $('prRetry').onclick = () => prOpen(mode, o); });
  }
  function prForm(mode, note) {
    const o = prCtx, B = $('prB');
    if ((mode === 'sup' || mode === 'inv') && !o.edit) { B.dataset.man = mode; MAN_F[mode](B, o); manDrawQ(); return; }
    if (mode === 'inv') { delete B.dataset.man; manDrawQ(); manInv(B, o); return; }
    delete B.dataset.man; manDrawQ();
    if (mode === 'add') {
      B.innerHTML = `<label class="f"><span>اسم المنتج</span><input type="text" id="prName" autocomplete="off" maxlength="120" placeholder="مثال: لوحات توزيع"></label><div id="prM"></div>
        ${o.sup ? `<label class="prck"><input type="checkbox" id="prLk" checked> اربطه بالمورد «${esc(prS(o.sup))}»${o.inv ? ' واختره لهذه الفاتورة' : ''}</label>` : ''}
        <p class="tnote">رقم المنتج يُعطى تلقائيًا (8 خانات عشوائية بصيغة AppSheet، مثل 3fa9c07e)، وقيمة Active = FALSE.</p>
        <div class="vdb"><button type="button" class="vgo" id="prOk" disabled>إضافة المنتج</button><button type="button" data-prx>إلغاء</button></div>`;
      const inp = $('prName'), ok = $('prOk'), M = $('prM');
      const chk = () => { const v = inp.value.trim(); M.innerHTML = ''; ok.disabled = !v; if (!v) return null;
        const h = prDup(v);
        if (h) { ok.disabled = true; const linked = o.sup && PR.links.some(x => x.s === o.sup && x.p === h.id && x.a);
          M.innerHTML = `<p class="prmsg bad">الاسم مستخدم سابقًا: «${esc(h.name)}» (رقم ${h.id}).${o.sup ? (linked ? ' وهو مربوط بهذا المورد، اختره من القائمة.' : ` <button type="button" class="lnk" id="prUse">اربطه بهذا المورد بدلًا من ذلك</button>`) : ''}</p>`;
          const u = $('prUse'); if (u) u.onclick = async () => { try { const k = await prSend({ op: 'link', sup: o.sup, pid: h.id, active: true }, u); prAfter(k, o.inv ? h.id : null, o.vid); B.innerHTML = prMsg('✓ ' + k.msg + `: «${h.name}»`) + '<div class="vdb"><button type="button" data-prx>إغلاق</button></div>'; } catch (e) { M.innerHTML = prMsg('⚠ ' + e.message, 'bad'); } };
        } else { const q = prKey(v), near = q.length >= 3 ? PR.products.filter(p => { const k = prKey(p.name); return k.includes(q) || q.includes(k); }).slice(0, 3) : [];
          if (near.length) M.innerHTML = `<p class="prmsg inf">أسماء قريبة موجودة: ${near.map(p => '«' + esc(p.name) + '»').join('، ')}. تأكد أنه منتج مختلف.</p>`; }
        return h; };
      inp.oninput = chk; inp.onkeydown = e => { if (e.key === 'Enter' && !ok.disabled) ok.click(); }; inp.focus();
      ok.onclick = async () => { if (chk()) return; const lk = o.sup && $('prLk') && $('prLk').checked;
        try { const k = await prSend({ op: 'add', name: inp.value, linkSup: lk ? o.sup : '' }, ok); prAfter(k, lk && o.inv ? k.id : null, o.vid);
          B.innerHTML = prMsg('✓ ' + k.msg) + '<div class="vdb"><button type="button" data-prx>إغلاق</button></div>'; }
        catch (e) { M.innerHTML = prMsg('⚠ ' + e.message, 'bad'); } };
      return;
    }
    if (mode === 'edit') {
      const ps = PR.products.slice().sort((a, b) => a.name.localeCompare(b.name, 'ar')), id = o.pid;
      B.innerHTML = `${note ? prMsg('✓ ' + note) : ''}<label class="f"><span>المنتج</span><input type="search" id="prEQ" placeholder="ابحث في المنتجات…" autocomplete="off"><select id="prEP"><option value="">اختر المنتج</option>${ps.map(p => `<option value="${p.id}"${p.id === id ? ' selected' : ''}>${esc(p.name)} (${p.id})</option>`).join('')}</select></label><div id="prEB"></div>
        <div class="vdb"><button type="button" data-prx>إغلاق</button></div>`;
      const sel = $('prEP');
      $('prEQ').oninput = () => { const q = prKey($('prEQ').value), cur = sel.value; sel.innerHTML = '<option value="">اختر المنتج</option>' + ps.filter(p => !q || prKey(p.name).includes(q) || String(p.id) === q).map(p => `<option value="${p.id}"${String(p.id) === cur ? ' selected' : ''}>${esc(p.name)} (${p.id})</option>`).join(''); };
      sel.onchange = () => { prCtx.pid = sel.value ? String(sel.value) : null; prEdit(); }; prEdit();
      return;
    }
    // link
    B.innerHTML = `<label class="f"><span>المورد</span><select id="prLS"${o.sup ? ' disabled' : ''}><option value="">اختر المورد</option>${PR.sups.slice().sort((a, b) => a.name.localeCompare(b.name, 'ar')).map(x => `<option value="${x.id}"${x.id === o.sup ? ' selected' : ''}>${esc(x.name)}</option>`).join('')}</select></label>
      <label class="f"><span>المنتج</span><input type="search" id="prLQ" placeholder="ابحث في المنتجات…" autocomplete="off"><select id="prLP" size="7" class="prlist"></select></label><div id="prM"></div>
      <div class="vdb"><button type="button" class="vgo" id="prOk" disabled>ربط</button><button type="button" data-prx>إلغاء</button></div>`;
    const S = $('prLS'), Q = $('prLQ'), P = $('prLP'), ok = $('prOk'), M = $('prM');
    const fill = () => { const s = S.value, q = prKey(Q.value), cur = P.value;
      P.innerHTML = PR.products.slice().sort((a, b) => a.name.localeCompare(b.name, 'ar')).filter(p => !q || prKey(p.name).includes(q)).map(p => { const r = s && PR.links.find(x => x.s === s && x.p === p.id);
        return `<option value="${p.id}"${r && r.a ? ' disabled' : ''}${String(p.id) === cur ? ' selected' : ''}>${esc(p.name)}${r ? (r.a ? ' ✓ مربوط' : ' (ربط موقوف)') : ''}</option>`; }).join(''); upd(); };
    const upd = () => { const s = S.value, p = P.value; M.innerHTML = ''; ok.disabled = !(s && p); ok.textContent = 'ربط';
      if (s && p) { const r = PR.links.find(x => x.s === s && x.p === p);
        if (r && r.a) { ok.disabled = true; M.innerHTML = prMsg('هذا الربط موجود مسبقًا.', 'bad'); }
        else if (r) { ok.textContent = 'إعادة تفعيل الربط'; M.innerHTML = prMsg('يوجد ربط سابق موقوف (Active = FALSE). سيُحدَّث إلى TRUE بدل إضافة صف جديد.', 'inf'); } } };
    S.onchange = fill; Q.oninput = fill; P.onchange = upd; fill(); Q.focus();
    ok.onclick = async () => { const s = S.value, p = P.value;
      try { const k = await prSend({ op: 'link', sup: s, pid: p, active: true }, ok); prAfter(k, o.inv ? p : null, o.vid);
        $('prB').innerHTML = prMsg(`✓ ${k.msg}: «${prN(p)}» ← «${prS(s)}»`) + '<div class="vdb"><button type="button" data-prx>إغلاق</button></div>'; }
      catch (e) { M.innerHTML = prMsg('⚠ ' + e.message, 'bad'); } };
  }
  // ---------- الإدخال اليدوي (قرار المستخدم 9 ديسمبر): القوائم تعرض الأسماء وتُخزَّن الأرقام، وكل رقم جديد = أكبر رقم + 1 ----------
  // الحفظ في الخلفية: يُفرَّغ النموذج فورًا لسجل آخر، والسجلات تُحفظ واحدًا بعد واحد، والإقرار يعيد فحص التكرار عند الحفظ
  const MAN_OK = '✓ اعتماد وحفظ في الإقرار';
  const MAN_T = { inv: '＋ فاتورة يدوية', sup: '＋ مورد جديد', add: '＋ منتج جديد', link: '🔗 ربط منتج بمورد' };
  const manTabs = cur => `<div class="seg mant">${[['inv', '＋ فاتورة'], ['sup', '＋ مورد'], ['add', '＋ منتج'], ['link', '🔗 ربط']].map(([m, t]) => `<button type="button" data-man="${m}" aria-pressed="${m === cur}">${t}</button>`).join('')}</div>`;
  const manQ = []; let manBusy = false;
  const manWait = () => manQ.filter(q => q.st === 'wait');
  function manPush(o) { o.st = 'wait'; manQ.unshift(o); if (manQ.length > 40) manQ.length = 40; manDrawQ(); manRun();
    const b = $('prOk'); if (b && !b.dataset.t) { b.dataset.t = b.textContent; b.disabled = true; b.textContent = '⏳ جاري الحفظ…'; setTimeout(() => { if (b.isConnected) { b.textContent = b.dataset.t; b.disabled = false; } delete b.dataset.t; }, 1200); } }
  let manNoMany = false;
  async function manRun() {
    if (manBusy) return; const W = manWait(), o = W.pop(); if (!o) return; manBusy = true; manDrawQ();
    // فواتير يدوية متتالية في الطابور: تُرسل معًا في طلب واحد (أسرع بكثير من طلب لكل فاتورة)
    if (o.kind === 'inv' && !manNoMany && !(srv.ver && srv.ver < 20261213)) { const B = [o]; let sz = (o.body.b64 || '').length;
      while (W.length && B.length < 8 && W[W.length - 1].kind === 'inv' && sz + (W[W.length - 1].body.b64 || '').length < 6e6) { const n = W.pop(); B.push(n); sz += (n.body.b64 || '').length; }
      if (B.length > 1) {
        try { const k = await gsPost({ action: 'invAddMany', items: B.map(q => q.body) }, { ms: 240000, noRetry: true }); if (!k || !k.many || !Array.isArray(k.results)) { if (k && !k.many && (k.ok === false || k.ok === undefined) && !/مسموح|الرمز/.test(k.error || '')) { manNoMany = true; manBusy = false; manRun(); return; } throw new Error(k && k.error || PR_OLD); } // كود خادم قديم: يرجع للحفظ واحدة واحدة
          B.forEach((q, i) => { const r = k.results[i]; if (!r) { q.st = 'wait'; return; } if (r.ok) { q.st = 'ok'; udMan(q, r); q.res = 'InvID ' + idT(r.invId || r.serial) + (r.name ? ' · ' + r.name : ''); } else { q.st = 'bad'; q.res = (r.error || 'تعذّر الحفظ') + (r.code === 'tgt' ? ' (افتح ⚙️ الإعدادات)' : ''); } });
          if (tabD.data) loadTab('d'); }
        catch (e) { B.forEach(q => { q.st = 'bad'; q.res = (e && e.message) || 'تعذّر الحفظ'; }); }
        manBusy = false; manDrawQ(); const f = $('prB') && $('prB').dataset.man; if (f && $('prDlg').open) manLive(f); manRun(); return; } }
    try {
      const k = await gsPost(o.body, { ms: 180000, noRetry: true });
      if (o.kind === 'inv') { if (!k || !k.manual) throw new Error(k && k.error || PR_OLD); if (!k.ok) throw Object.assign(new Error(k.error || 'تعذّر الحفظ'), { code: k.code });
        udMan(o, k); o.res = 'InvID ' + idT(k.invId || k.serial) + (k.name ? ' · ' + k.name : ''); if (tabD.data) loadTab('d'); }
      else if (o.kind === 'sup') { if (!k || !k.ok) throw new Error(k && k.error || PR_OLD); o.res = 'SupID ' + k.supId; if (PR) PR.sups.push({ id: k.supId, name: k.name, vat: k.vat }); supSync(); if (tabS.data) loadTab('s'); }
      else { if (!k || !k.prod) throw new Error(k && k.error && !/غير معروف/.test(k.error) ? k.error : PR_OLD); if (!k.ok) throw new Error(k.error || 'تعذّر الحفظ'); prApply(k); prAfter(k); o.res = o.kind === 'add' ? 'ProductID ' + k.id : '✓'; }
      o.st = 'ok';
    } catch (e) { o.st = 'bad'; o.res = (e && e.message) || 'تعذّر الحفظ'; if (e && e.code === 'tgt') o.res += ' (افتح ⚙️ الإعدادات)'; }
    manBusy = false; manDrawQ(); const f = $('prB') && $('prB').dataset.man; if (f && $('prDlg').open) manLive(f); manRun();
  }
  function manDrawQ() {
    const w = manWait().length, el = $('manQ');
    if (el) el.innerHTML = !manQ.length || !$('prB').dataset.man ? '' : `<h3>الحفظ في الخلفية${w ? ` <small>(${w} قيد الحفظ)</small>` : ''}</h3><ul>${manQ.map(q => `<li class="${q.st}">${q.st === 'wait' ? '⏳' : q.st === 'ok' ? '✓' : '⛔'} ${esc(q.lbl)}<span>${q.st === 'wait' ? 'يُحفظ في الإقرار…' : esc(q.res || '')}</span></li>`).join('')}</ul>`;
    const st = $('manSt'); if (st) { st.className = 'manst ' + manStC(); st.innerHTML = manStH(); }
    const p = $('manPill'); if (p) { p.hidden = !w || $('prDlg').open; p.textContent = `⏳ يُحفظ في الخلفية: ${w}`; }
  }
  // رسالة واضحة بجانب زر الحفظ: «جاري الحفظ…» ثم «تم الحفظ» أو «لم يُحفظ» (طلب المستخدم 12 ديسمبر)
  const manStC = () => { const w = manWait().length, l = manQ[0]; return w ? 'wait' : l ? l.st : ''; };
  function manStH() {
    const W = manWait(), l = manQ[0]; if (!l) return '';
    if (W.length) return `<b class="spn" aria-hidden="true"></b> جاري الحفظ في الإقرار: ${esc(W[W.length - 1].lbl)}…${W.length > 1 ? ` <small>(${W.length} في الانتظار)</small>` : ''}<small class="manstn">يمكنك إدخال سجل آخر أثناء الحفظ.</small>`;
    return l.st === 'ok' ? `✓ تم الحفظ في الإقرار: ${esc(l.lbl)}${l.res ? ' · ' + esc(l.res) : ''}` : `⛔ لم يُحفظ: ${esc(l.lbl)} — ${esc(l.res || 'تعذّر الحفظ')}`;
  }
  const manBad = (ids, t) => { document.querySelectorAll('#prB .bad').forEach(x => x.classList.remove('bad')); ids.forEach(i => { const e = $(i); if (e) e.closest('label').classList.add('bad'); }); $('prM').innerHTML = t ? prMsg(t, 'bad') : ''; return !t; };
  const manQd = (kind, f) => manQ.find(q => q.kind === kind && q.st !== 'bad' && f(q));
  // فحص التكرار أثناء الكتابة (من القوائم المحمّلة ومن طابور الحفظ)
  function manLive(m) {
    if (!$('prM')) return true;
    if (m === 'sup') { const v = P.normDigits($('msV').value || '').replace(/\D/g, ''), k = v.slice(0, 10), n = prKey($('msN').value);
      const d = k.length === 10 && (PR.sups.find(s => String(s.vat || '') === k) || manQd('sup', q => q.vat === k));
      if (d) return manBad(['msV'], `⛔ يوجد مورد بنفس الرقم الضريبي: «${d.name}»${d.id ? ' (SupID ' + d.id + ')' : ' في طابور الحفظ'}`);
      const dn = n && (PR.sups.find(s => prKey(s.name) === n) || manQd('sup', q => prKey(q.name) === n)); return dn ? manBad(['msN'], `⛔ يوجد مورد بنفس الاسم${dn.id ? ': SupID ' + dn.id : ' في طابور الحفظ'}`) : manBad([], ''); }
    if (m === 'add') { const n = prKey($('mpN').value), d = n && (PR.products.find(p => prKey(p.name) === n) || manQd('add', q => prKey(q.name) === n));
      return d ? manBad(['mpN'], `⛔ يوجد منتج بنفس الاسم: «${d.name}»${d.id ? ' (ProductID ' + d.id + ')' : ' في طابور الحفظ'}`) : manBad([], ''); }
    if (m === 'link') { const s = $('mlS').value, p = $('mlP').value; if (!s || !p) return manBad([], '');
      const r = PR.links.find(x => x.s === s && x.p === p);
      if ((r && r.a) || manQd('link', q => q.s === s && q.p === p)) return manBad(['mlP'], `⛔ «${prN(p)}» مربوط بـ «${prS(s)}» من قبل`);
      $('prM').innerHTML = r ? prMsg('يوجد ربط سابق موقوف (Active = FALSE): سيُعاد تفعيله بدل إضافة صف جديد.', 'inf') : ''; document.querySelectorAll('#prB .bad').forEach(x => x.classList.remove('bad')); return true; }
    if (m === 'inv') { const s = $('miS').value, no = prKey(P.normDigits($('miNo').value || '')); if (!s || !no) return manBad([], '');
      const j = tabD.data, E = j && j.lists && deCols(j), r = E && j.rows.find(x => String(x[E.sup]) === s && prKey(P.normDigits(String(x[E.no] ?? ''))) === no);
      const q = manQd('inv', q => q.sup === s && q.no === no);
      return r || q ? manBad(['miNo'], `⛔ مكررة: لهذا المورد فاتورة بنفس الرقم ${r ? 'في الإقرار برقم InvID ' + idT(r[E.id]) : 'في طابور الحفظ'}`) : manBad([], ''); }
    return true;
  }
  const manFoot = (btn, note) => `<div id="prM"></div><p class="tnote">${note}</p><div id="manSt" class="manst ${manStC()}" role="status" aria-live="polite">${manStH()}</div><div class="vdb"><button type="button" class="vgo" id="prOk">${btn}</button><button type="button" data-prx>إغلاق</button></div>`;
  function manSup(B) {
    B.innerHTML = manTabs('sup') + `<label class="f"><span>اسم المورد *</span><input type="text" id="msN" maxlength="150" autocomplete="off"></label>
      <label class="f"><span>الرقم الضريبي (15 رقمًا) *</span><input type="text" id="msV" dir="ltr" inputmode="numeric" maxlength="20" autocomplete="off" placeholder="3xxxxxxxxxxxxx3"></label>`
      + manFoot('حفظ وإضافة غيره', 'يُخزَّن في SuppliersT: SupID = 8 خانات عشوائية بصيغة AppSheet (لا تتكرر مع ExpensesT)، و VATID = أول 10 أرقام، و Active = TRUE. يُرفض إن وُجد مورد بنفس الرقم الضريبي أو الاسم.');
    $('msN').oninput = $('msV').oninput = () => manLive('sup'); $('msN').focus();
    $('prOk').onclick = () => { const name = $('msN').value.trim(), vat = P.normDigits($('msV').value || '').replace(/\D/g, '');
      if (!name) return manBad(['msN'], '⚠ اكتب اسم المورد');
      if (!/^3\d{13}3$/.test(vat)) return manBad(['msV'], '⚠ الرقم الضريبي 15 رقمًا، يبدأ بـ 3 وينتهي بـ 3');
      if (P.blockedVat(vat)) return manBad(['msV'], '⚠ هذا الرقم الضريبي رقمنا كمشترٍ، ولا يُقبل لمورد');
      if (!manLive('sup')) return;
      manPush({ kind: 'sup', name, vat: vat.slice(0, 10), lbl: 'مورد: ' + name, body: { action: 'supAdd', name, vat } });
      $('msN').value = $('msV').value = ''; $('prM').innerHTML = ''; $('msN').focus(); };
  }
  function manProd(B) {
    B.innerHTML = manTabs('add') + `<label class="f"><span>اسم المنتج *</span><input type="text" id="mpN" maxlength="120" autocomplete="off" placeholder="مثال: لوحات توزيع"></label>`
      + manFoot('حفظ وإضافة غيره', 'ProductID = 8 خانات عشوائية بصيغة AppSheet (لا تتكرر مع ExpensesT)، و Active = FALSE. يُرفض إن وُجد منتج بنفس الاسم (مع تجاهل المسافات والهمزات والتاء المربوطة).');
    $('mpN').oninput = () => manLive('add'); $('mpN').onkeydown = e => { if (e.key === 'Enter') $('prOk').click(); }; $('mpN').focus();
    $('prOk').onclick = () => { const name = $('mpN').value.trim().replace(/\s+/g, ' '); if (!name) return manBad(['mpN'], '⚠ اكتب اسم المنتج'); if (!manLive('add')) return;
      manPush({ kind: 'add', name, lbl: 'منتج: ' + name, body: { action: 'prod', op: 'add', name, linkSup: '' } }); $('mpN').value = ''; $('prM').innerHTML = ''; $('mpN').focus(); };
  }
  function manLink(B, o) {
    const ss = PR.sups.slice().sort((a, b) => a.name.localeCompare(b.name, 'ar')), ps = PR.products.slice().sort((a, b) => a.name.localeCompare(b.name, 'ar'));
    B.innerHTML = manTabs('link') + `<label class="f"><span>المورد *</span><select id="mlS"><option value="">اختر المورد</option>${ss.map(x => `<option value="${x.id}"${x.id === o.sup ? ' selected' : ''}>${esc(x.name)}</option>`).join('')}</select></label>
      <label class="f"><span>المنتج *</span><input type="search" id="mlQ" placeholder="ابحث في المنتجات…" autocomplete="off"><select id="mlP"><option value="">اختر المنتج</option></select></label>`
      + manFoot('ربط وإضافة غيره', 'يُرفض إن كان المنتج نفسه مربوطًا بالمورد نفسه. رقم الربط = أكبر رقم + 1.');
    const fill = () => { const q = prKey($('mlQ').value), cur = $('mlP').value; $('mlP').innerHTML = '<option value="">اختر المنتج</option>' + ps.filter(p => !q || prKey(p.name).includes(q)).map(p => `<option value="${p.id}"${String(p.id) === cur ? ' selected' : ''}>${esc(p.name)}</option>`).join(''); manLive('link'); };
    $('mlQ').oninput = fill; $('mlS').onchange = $('mlP').onchange = () => manLive('link'); fill();
    $('prOk').onclick = () => { const s = $('mlS').value, p = $('mlP').value; if (!s || !p) return manBad([!s && 'mlS', !p && 'mlP'].filter(Boolean), '⚠ اختر المورد والمنتج'); if (!manLive('link')) return;
      manPush({ kind: 'link', s, p, lbl: `ربط: ${prN(p)} ← ${prS(s)}`, body: { action: 'prod', op: 'link', sup: s, pid: p, active: true } }); $('mlP').value = ''; $('mlQ').value = ''; fill(); };
  }
  // قائمة موردين قابلة للبحث: خانة واحدة تكتب فيها جزءًا من الاسم أو الرقم الضريبي، وتظهر تحتها النتائج (يُخزَّن SupID)
  function supCombo(box, sups, cur, onPick) {
    box.innerHTML = `<input type="search" id="miQ" placeholder="اكتب اسم المورد أو رقمه الضريبي…" autocomplete="off" role="combobox" aria-expanded="false" aria-controls="miL"><input type="hidden" id="miS"><div class="scl" id="miL" role="listbox" hidden></div>`;
    const Q = $('miQ'), S = $('miS'), Lb = $('miL'); let hi = 0, shown = [];
    const set = (s, quiet) => { S.value = s ? String(s.id) : ''; Q.value = s ? s.name : ''; Q.classList.toggle('picked', !!s); Lb.hidden = true; Q.setAttribute('aria-expanded', 'false'); if (!quiet) onPick(s); };
    const draw = () => { const q = prKey(Q.value); shown = sups.filter(x => !q || prKey(x.name).includes(q) || String(x.vat || '').includes(q.replace(/\D/g, '') || '§')).slice(0, 60); hi = Math.min(hi, Math.max(0, shown.length - 1));
      Lb.innerHTML = shown.length ? shown.map((x, i) => `<button type="button" role="option" data-sc="${x.id}"${i === hi ? ' class="on" aria-selected="true"' : ''}>${esc(x.name)}<small>${esc(x.vat || '')}</small></button>`).join('') : '<p>لا يوجد مورد بهذا الاسم. أضفه من «＋ مورد».</p>';
      Lb.hidden = false; Q.setAttribute('aria-expanded', 'true'); };
    Q.oninput = () => { if (S.value) { S.value = ''; Q.classList.remove('picked'); onPick(null); } hi = 0; draw(); };
    Q.onfocus = () => { if (!S.value) draw(); else Q.select(); };
    Q.onkeydown = e => { if (Lb.hidden) { if (e.key === 'ArrowDown') draw(); return; }
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); hi = Math.max(0, Math.min(shown.length - 1, hi + (e.key === 'ArrowDown' ? 1 : -1))); draw(); }
      else if (e.key === 'Enter') { e.preventDefault(); if (shown[hi]) { set(shown[hi]); const n = $('miNo'); if (n) n.focus(); } }
      else if (e.key === 'Escape') { e.stopPropagation(); Lb.hidden = true; } };
    Lb.onmousedown = e => e.preventDefault();
    Lb.onclick = e => { const b = e.target.closest('[data-sc]'); if (!b) return; set(sups.find(x => String(x.id) === b.dataset.sc)); const n = $('miNo'); if (n) n.focus(); };
    Q.onblur = () => setTimeout(() => { Lb.hidden = true; if (!S.value && shown.length === 1 && Q.value.trim()) set(shown[0]); }, 150);
    const c0 = cur != null && sups.find(x => String(x.id) === String(cur)); if (c0) set(c0, true);
    return { set, clear: () => set(null, true) };
  }
  // نموذج الفاتورة: إدخال جديد (يُحفظ في الخلفية) أو تعديل فاتورة موجودة في الإقرار (o.edit)
  // مصدر كل خانة في نافذة «✏️ تعديل بيانات الفاتورة» (نموذج وافق عليه المستخدم 18 ديسمبر): ملخص أعلى النافذة وشارة بجانب كل خانة.
  // الذكاء الاصطناعي وقراءة النص معًا «قراءة تلقائية» (قرار المستخدم). الخانة التي تغيّرها الآن تصير «✍️ يدوي» وتُسجَّل عند الحفظ (في الخادم)
  const SRC_L = { q: ['🔳', 'الباركود'], t: ['📐', 'القالب'], a: ['📄', 'قراءة تلقائية'], m: ['✍️', 'يدوي'], '?': ['—', 'غير مسجّل'], '-': ['', ''] };
  function srcUi(ed) {
    const code = /^1[qtam\-?]{5}$/.test(ed.Src || '') ? ed.Src : '', F = [['miS', 'miSB'], ['miNo'], ['miD'], ['miT'], ['miV']], NM = ['المورد', 'رقم الفاتورة', 'التاريخ', 'المبلغ', 'الضريبة'];
    const lab = i => { const el = $(F[i][1] || F[i][0]); return el && el.closest('label'); }, val = i => { const e = $(F[i][0]); return e ? String(e.value ?? '') : ''; };
    if (!code || /^1[?\-]{5}$/.test(code)) return; // المصدر غير مسجّل: لا يُعرض شيء (قاعدة المستخدم 18 ديسمبر)
    const orig = F.map((_, i) => val(i));
    const sum = document.createElement('div'); sum.className = 'srcsum'; sum.setAttribute('aria-live', 'polite'); const tn = $('prB').querySelector('.tnote'); (tn || $('prB').firstChild).after(sum);
    const draw = () => { const same = (i, a, b) => a === b || i > 2 && typeof n2(a) === 'number' && n2(a) === n2(b), now = F.map((_, i) => !same(i, val(i), orig[i])), c = F.map((_, i) => now[i] ? 'm' : code ? code[i + 1] : '?');
      F.forEach((_, i) => { const l = lab(i); if (!l) return; const sp = l.querySelector('span'); let b = sp.querySelector('.srcx'); if (!b) { b = document.createElement('em'); b.className = 'srcx'; sp.appendChild(b); }
        const k = c[i], L = k === '?' ? ['', ''] : SRC_L[k] || ['', '']; b.className = 'srcx s-' + (k === '?' ? 'u' : k === '-' ? 'n' : k) + (now[i] ? ' now' : ''); b.textContent = L[0] ? `${L[0]} ${L[1]}${now[i] ? ' (الآن)' : ''}` : '';
        l.classList.toggle('srcm', k === 'm'); l.classList.toggle('srcr', 'qta'.includes(k) && k !== ''); l.classList.toggle('srcu', false); /* ما قُرئ تلقائيًا أخضر خفيف (طلب المستخدم 18 ديسمبر) */ let w = l.querySelector('.srcw'); if (now[i] && i) { if (!w) { w = document.createElement('small'); w.className = 'srcw'; l.appendChild(w); } w.textContent = 'كانت: ' + (orig[i] || '—'); } else if (w) w.remove(); });
      const man = F.map((_, i) => i).filter(i => c[i] === 'm'), known = !!code || man.length, kind = !known ? 'u' : man.length ? 'm' : c.includes('q') ? 'q' : c.includes('t') ? 't' : 'a';
      const msg = { m: (man.length === 5 ? 'إدخال يدوي' : 'معدّلة يدويًا: ' + man.map(i => NM[i]).join('، ')), q: 'من الباركود، ولم يُعدَّل شيء يدويًا', t: 'من قالب المورد، ولم يُعدَّل شيء يدويًا', a: 'قراءة تلقائية، ولم يُعدَّل شيء يدويًا', u: 'المصدر غير مسجّل' }[kind];
      const sub = kind === 'u' ? 'رُفعت قبل تسجيل مصدر القراءة، أو أُدخلت من AppSheet.' : kind === 'm' ? `${man.length} من 5 خانات كُتبت أو عُدّلت باليد.` + (man.some(i => now[i]) ? ' تُسجَّل عند «💾 حفظ التعديل».' : '') : 'كل الخانات كما قرأها التطبيق.';
      sum.className = 'srcsum s-' + kind; sum.innerHTML = `<span class="ic">${{ m: '✍️', q: '🔳', t: '📐', a: '📄', u: '—' }[kind]}</span><span><b>${esc(msg)}</b><small>${esc(sub)}</small></span>`; };
    draw(); $('prB').addEventListener('input', draw); $('prB').addEventListener('change', draw);
  }
  // الرقم الضريبي المحفوظ مع الفاتورة مقارنًا بالمسجَّل لموردها (طلب المستخدم 31 ديسمبر): أحمر مع ملاحظة عند الاختلاف.
  // المقارنة بأول 10 أرقام، لأن سجل الموردين يحفظ الرقم المختصر. للعرض فقط: لا يُحفظ شيء من هنا
  function vatIdHtml(inv, reg) {
    const dg = v => P.normDigits(String(v ?? '')).trim().replace(/\.0+$/, '').replace(/\D/g, ''), a = dg(inv), b = dg(reg), n = v => `<bdi dir="ltr">${esc(v)}</bdi>`, off = !!a && !!b && a.slice(0, 10) !== b.slice(0, 10);
    const t = off ? `⚠ يختلف عن الرقم المسجَّل لهذا المورد: ${n(b)}` : a && b ? '✓ مطابق للمسجَّل لهذا المورد' : a ? 'لا يوجد رقم ضريبي مسجَّل لهذا المورد للمقارنة' : b ? `لم يُحفظ رقم ضريبي مع هذه الفاتورة. المسجَّل للمورد: ${n(b)}` : 'لا يوجد رقم ضريبي للفاتورة ولا للمورد';
    return `<div class="vid${off ? ' off' : a && b ? ' ok' : ''}"><span>الرقم الضريبي في الفاتورة</span><b>${a ? n(a) : '—'}</b><small>${t}</small></div>`;
  }
  function manInv(B, o) {
    const ed = o.edit || null, L = PR.lists || {}, pjs = (L.projects || []).filter(p => (p.active && +p.id >= 0 && +p.id <= 99) || (ed && String(p.id) === String(ed.Project))), sups = PR.sups.slice().sort((a, b) => a.name.localeCompare(b.name, 'ar'));
    const pays = ed && ed.Payment && !PAYS.includes(ed.Payment) ? [ed.Payment, ...PAYS] : PAYS;
    B.innerHTML = (ed ? `<p class="tnote">تعديل الفاتورة InvID <b>${esc(idT(ed.invId))}</b> في الإقرار: يبقى رقمها وصفها كما هما، ولا يتغير اسم ملفها.</p>` : manTabs('inv')) + `<div class="mang">
      <label class="f mw"><span>المورد *</span><div class="sc" id="miSB"></div></label>${ed ? '<div class="mw" id="miVid" aria-live="polite"></div>' : ''}
      <label class="f"><span>رقم الفاتورة *</span><input type="text" id="miNo" dir="ltr" autocomplete="off"></label>
      <label class="f"><span>التاريخ *</span><input type="date" id="miD"></label>
      <label class="f"><span>مبلغ الفاتورة (شامل الضريبة) *</span><input type="text" id="miT" dir="ltr" inputmode="decimal" autocomplete="off"></label>
      <label class="f"><span>الضريبة * <small>(تُحسب 15% تلقائيًا ويمكن تعديلها)</small></span><input type="text" id="miV" dir="ltr" inputmode="decimal" autocomplete="off"></label>
      <label class="f"><span>المنتج</span><select id="miP"><option value="">اختر المورد أولًا</option></select></label>
      <label class="f"><span>المشروع</span><select id="miJ"><option value="">بدون مشروع</option>${pjs.map(p => `<option value="${esc(p.id)}">${esc(p.name)}</option>`).join('')}</select></label>
      <label class="f"><span>طريقة الدفع</span><select id="miM"><option value="">بدون</option>${pays.map(v => `<option>${esc(v)}</option>`).join('')}</select></label>
      <label class="f mw"><span>ملاحظات</span><input type="text" id="miN" maxlength="300" autocomplete="off"></label>
      ${ed ? '' : '<label class="f mw"><span>ملف الفاتورة (اختياري: PDF أو صورة)</span><input type="file" id="miF" accept="application/pdf,image/*"></label>'}</div>`
      + (ed ? `<div id="prM"></div><div class="vdb"><button type="button" class="vgo" id="prOk">💾 حفظ التعديل</button><button type="button" data-prx>إلغاء</button><button type="button" class="del" data-iundo="${esc(String(ed.invId))}">↩ التراجع عن الرفع…</button></div>`
        : manFoot(MAN_OK, 'يُخزَّن رقم المورد (SupID) ورقم المنتج ورقم المشروع. InvID بنفس صيغة AppSheet عند الحفظ (الرقم التالي ثم - وحرفان، مثل 3095-A7C2). بعد الحفظ تُفرَّغ الخانات وينتقل المؤشر إلى خانة المورد.'));
    const PD = $('miP');
    const fillP = keep => { const sid = $('miS').value, mine = PR.links.filter(x => x.s === sid && x.a).map(x => x.p), cur = keep != null ? String(keep) : PD.value;
      const ps = PR.products.filter(p => mine.includes(p.id) || (ed && String(p.id) === cur));
      PD.innerHTML = !sid ? '<option value="">اختر المورد أولًا</option>' : `<option value="">بدون منتج</option>${ps.sort((a, b) => a.name.localeCompare(b.name, 'ar')).map(p => `<option value="${p.id}"${String(p.id) === cur ? ' selected' : ''}>${esc(p.name)}</option>`).join('')}` + (!ps.length ? '<option value="" disabled>لا منتجات مربوطة بهذا المورد</option>' : ''); if (!ed) manLive('inv'); };
    const SC = supCombo($('miSB'), sups, ed ? ed.SupID : o.sup, () => { fillP(); vidUi(); });
    const vidUi = () => { if (!ed) return; const sid = $('miS').value, z = sups.find(x => String(x.id) === sid); $('miVid').innerHTML = sid ? vatIdHtml(ed.VatId, z && z.vat || (sid === String(ed.SupID) ? ed.SupVat : '')) : ''; }; // يتغير فورًا عند تغيير المورد
    vidUi();
    // الضريبة الافتراضية = المبلغ × 15 ÷ 115، ما لم تعدّلها بنفسك
    let vatMan = !!ed; const num = v => { const t = n2(v); return typeof t === 'number' ? t : NaN; };
    $('miT').oninput = () => { const t = num($('miT').value); if (!vatMan) $('miV').value = t > 0 ? money(Math.round(t * 15 / 115 * 100) / 100) : ''; };
    const vChk = () => { const bad = vatOff(num($('miT').value), num($('miV').value)), l = $('miV').closest('label'); l.classList.toggle('vbad', bad); let h = l.querySelector('.vbh'); if (bad && !h) { h = document.createElement('small'); h.className = 'vbh'; l.appendChild(h); } if (h) { if (bad) h.textContent = `⚠ نسبة الضريبة ${vatPct(num($('miT').value), num($('miV').value))} وليست 15%`; else h.remove(); } };
    $('miV').oninput = () => { vatMan = $('miV').value.trim() !== ''; vChk(); }; $('miT').addEventListener('input', vChk);
    $('miNo').oninput = () => { if (!ed) manLive('inv'); };
    if (ed) { $('miNo').value = ed.InvoiceNo || ''; $('miD').value = ed.Date || ''; $('miT').value = money(ed.Total); $('miV').value = money(ed.Vat); $('miJ').value = ed.Project || ''; $('miM').value = ed.Payment || ''; $('miN').value = ed.Note || ''; fillP(ed.Product || ''); vChk(); }
    if (ed) try { srcUi(ed); } catch (e) { console.warn(e); }
    else fillP();
    setTimeout(() => (ed ? $('miNo') : o.sup ? $('miNo') : $('miQ')).focus(), 30);
    const read = () => ({ SupID: $('miS').value, InvoiceNo: P.normDigits($('miNo').value || '').trim(), Date: $('miD').value, Total: num($('miT').value), Vat: num($('miV').value), Product: PD.value, Project: $('miJ').value, Payment: $('miM').value, Note: $('miN').value.trim() });
    const check = inv => { const miss = [[!inv.SupID, 'miQ'], [!inv.InvoiceNo, 'miNo'], [!inv.Date, 'miD'], [!(inv.Total > 0), 'miT'], [!(inv.Vat > 0), 'miV']].filter(x => x[0]).map(x => x[1]);
      if (miss.length) return manBad(miss, '⚠ ناقص أو غير صحيح: الخانات الحمراء'); if (inv.Vat >= inv.Total) return manBad(['miV'], '⚠ الضريبة أكبر من مبلغ الفاتورة أو تساويه'); return true; };
    if (ed) { $('prOk').onclick = async () => { const inv = read(); if (!check(inv)) return; const b = $('prOk'); b.disabled = true; b.textContent = '⏳ جارٍ الحفظ في الإقرار…';
        try { const k = await gsPost({ action: 'invEdit', invId: ed.invId, inv }, { ms: 120000, noRetry: true }); if (!k || !('ok' in k) || (k.error && /غير معروف/.test(k.error))) throw new Error(PR_OLD); if (!k.ok) throw new Error(k.error || 'تعذّر الحفظ');
          $('prDlg').close(); toast(k.changed && k.changed.length ? `✓ حُفظ تعديل الفاتورة ${idT(ed.invId)}` : 'لم يتغير شيء'); if (tabD.data) loadTab('d'); }
        catch (e) { manBad([], '⚠ ' + e.message); b.disabled = false; b.textContent = '💾 حفظ التعديل'; } }; return; }
    let okArm = 0; const okB = $('prOk'), okOff = () => { okArm = 0; clearTimeout(okB._t); if (okB.isConnected && !okB.dataset.t) { okB.textContent = MAN_OK; okB.classList.remove('arm'); } };
    $('prDlg').querySelectorAll('#prB input, #prB select').forEach(el => el.addEventListener('input', okOff)); // تغيّرت البيانات بعد الضغطة الأولى: يُطلب التأكيد من جديد
    $('prOk').onclick = async () => {
      const inv = read(); if (!check(inv)) { okOff(); return; } if (!manLive('inv')) { okOff(); return; }
      // الحفظ اليدوي = اعتماد: ضغطة للتأكيد قبل الكتابة في الإقرار (قرار المستخدم 12 ديسمبر)
      if (!okArm) { okArm = 1; okB.textContent = '⚠ اضغط مرة أخرى للتأكيد: تُعتمد وتُحفظ في الإقرار'; okB.classList.add('arm'); okB._t = setTimeout(okOff, 6000); return; }
      okOff();
      const body = { action: 'invAdd', inv }, f = $('miF').files[0];
      if (f) { if (f.size > 15e6) return manBad(['miF'], '⚠ الملف أكبر من 15 ميغابايت');
        const st = $('manSt'); if (st) { st.className = 'manst wait'; st.innerHTML = '<b class="spn" aria-hidden="true"></b> جاري تجهيز الملف للحفظ…'; }
        const b = new Uint8Array(await f.arrayBuffer()); let bin = ''; for (let i = 0; i < b.length; i += 0x8000) bin += String.fromCharCode.apply(null, b.subarray(i, i + 0x8000));
        body.b64 = btoa(bin); body.mime = f.type || 'application/pdf'; body.ext = (f.name.match(/\.([a-z0-9]+)$/i) || [, 'pdf'])[1].toLowerCase(); }
      manPush({ kind: 'inv', sup: inv.SupID, no: prKey(inv.InvoiceNo), lbl: `فاتورة ${inv.InvoiceNo} · ${prS(inv.SupID)}`, un: `${prS(inv.SupID)} · فاتورة ${inv.InvoiceNo} (إدخال يدوي)`, body });
      SC.clear(); ['miNo', 'miD', 'miT', 'miV', 'miN', 'miF', 'miJ', 'miM'].forEach(id => { $(id).value = ''; }); vatMan = false; fillP(''); $('prM').innerHTML = ''; $('miQ').focus(); };
  }
  const MAN_F = { inv: manInv, sup: manSup, add: manProd, link: manLink };
  $('prDlg').addEventListener('click', e => { const b = e.target.closest('button[data-man]'); if (!b) return; const m = b.dataset.man, sup = b.dataset.msup ? String(b.dataset.msup) : null;
    prCtx = { mode: m, sup }; $('prT').textContent = MAN_T[m]; $('prB').dataset.man = m; MAN_F[m]($('prB'), prCtx); manDrawQ(); });
  $('prDlg').addEventListener('close', () => { delete $('prB').dataset.man; manDrawQ(); });
  $('manPill').onclick = () => prOpen('inv', {});
  function prEdit(note) {
    const id = prCtx.pid, B = $('prEB'); if (!B) return; const p = id && PR.products.find(x => x.id === id); if (!p) { B.innerHTML = ''; return; }
    const ls = PR.links.filter(x => x.p === id), free = PR.sups.filter(s => !ls.some(x => x.s === s.id && x.a)).sort((a, b) => a.name.localeCompare(b.name, 'ar'));
    B.innerHTML = `${note ? prMsg(note) : ''}<label class="f"><span>الاسم</span><input type="text" id="prEN" value="${esc(p.name)}" maxlength="120" autocomplete="off"></label>
      <label class="prck"><input type="checkbox" id="prEA"${p.active ? ' checked' : ''}> Active = TRUE <small class="tnote">(في ProductsT؛ المنتج الجديد يبدأ FALSE)</small></label><div id="prEM"></div>
      <button type="button" class="vgo" id="prES" disabled>حفظ الاسم والحالة</button>
      <h3 class="prh">الموردون المربوطون</h3>
      <div class="prchips">${ls.length ? ls.map(x => `<span class="prchip${x.a ? '' : ' off'}">${esc(prS(x.s))}<button type="button" data-ps="${x.s}" data-pa="${x.a ? 0 : 1}">${x.a ? 'إيقاف' : 'تفعيل'}</button></span>`).join('') : '<span class="tnote">غير مربوط بأي مورد</span>'}</div>
      <label class="f"><span>ربط بمورد آخر</span><select id="prEL"><option value="">اختر المورد</option>${free.map(s => `<option value="${s.id}">${esc(s.name)}${ls.some(x => x.s === s.id) ? ' (ربط موقوف)' : ''}</option>`).join('')}</select></label>
      <button type="button" id="prELb" disabled>🔗 ربط</button>`;
    const N = $('prEN'), A = $('prEA'), sv = $('prES'), M = $('prEM');
    const chk = () => { const v = N.value.trim(), h = v && prDup(v, id); M.innerHTML = h ? prMsg(`الاسم مستخدم لمنتج آخر: «${h.name}» (رقم ${h.id}).`, 'bad') : ''; sv.disabled = !v || !!h || (v.replace(/\s+/g, ' ') === p.name && A.checked === !!p.active); };
    N.oninput = chk; A.onchange = chk;
    const run = async (body, btn) => { try { const k = await prSend(body, btn); prEdit('✓ ' + k.msg); } catch (e) { M.innerHTML = prMsg('⚠ ' + e.message, 'bad'); } };
    sv.onclick = () => run({ op: 'edit', id, name: N.value, active: A.checked }, sv);
    $('prEL').onchange = () => { $('prELb').disabled = !$('prEL').value; };
    $('prELb').onclick = () => run({ op: 'link', sup: $('prEL').value, pid: id, active: true }, $('prELb'));
    B.querySelectorAll('[data-ps]').forEach(b => b.onclick = () => run({ op: 'link', sup: String(b.dataset.ps), pid: id, active: b.dataset.pa === '1' }, b));
  }
  $('prDlg').addEventListener('click', e => { if (e.target.closest('[data-prx]')) $('prDlg').close(); });
  $('sPrNew').onclick = () => prOpen('add', {});
  $('dMan').onclick = $('manBtn').onclick = () => prOpen('inv', {});
  // زر «✏️» بجانب رقم كل فاتورة في صفحة الإقرار: تعديل بياناتها (نفس InvID ونفس الصف)
  function ieOpen(id) {
    const j = tabD.data, E = j && j.lists && deCols(j), r = E && j.rows.find(x => String(x[E.id]) === id); if (!r) return;
    if (deP[r[E.id]] || deIn.has(String(r[E.id]))) { toast('لهذه الفاتورة تعديلات لم تُحفظ بعد: احفظها أولًا'); return; }
    const g = i => i >= 0 ? (r[i] ?? '') : '';
    prOpen('inv', { edit: { invId: r[E.id], InvoiceNo: String(g(E.no)), SupID: String(g(E.sup)), Date: String(g(E.dt)).slice(0, 10), Total: g(E.am), Vat: g(E.vt), Product: String(g(E.pd)), Project: String(g(E.pj)), Payment: String(g(E.pm)), Note: String(g(E.nt)), Src: String(g(E.src)), VatId: String(g(E.ivt)), SupVat: String(g(E.vid)) } }); }
  // ↩ التراجع عن رفع فاتورة (طلب المستخدم 17 ديسمبر): يُحذف سطرها من الإقرار ويُنقل ملفها إلى سلة Drive،
  // ثم إما تعود «تحت المراجعة» في هذا الجهاز بملفها وبياناتها (وتُرفع من جديد برقم جديد) أو تُحذف نهائيًا
  const UN_RSN = ['مكررة', 'ليست فاتورة'];
  document.addEventListener('click', e => { const b = e.target.closest && e.target.closest('[data-iundo]'); if (b) unOpen(b.dataset.iundo); });
  function unOpen(id) {
    const j = tabD.data, E = j && j.lists && deCols(j), r = E && j.rows.find(x => String(x[E.id]) === id); if (!r) { toast('حدّث صفحة الإقرار ثم أعد المحاولة'); return; }
    if (deP[r[E.id]] || deIn.has(String(r[E.id]))) { toast('لهذه الفاتورة تعديلات لم تُحفظ بعد: احفظها أو ألغها أولًا'); return; }
    const pd = $('prDlg'); if (pd && pd.open) pd.close();
    const g = i => i >= 0 && !blank(r[i]) ? r[i] : '', nm = E.nm >= 0 ? r[E.nm] || g(E.sup) : g(E.sup);
    let d = $('unDlg'); if (!d) { d = document.createElement('dialog'); d.id = 'unDlg'; d.className = 'vdlg refdlg'; d.setAttribute('aria-labelledby', 'unT'); document.body.appendChild(d); }
    d.innerHTML = `<h2 id="unT">↩ التراجع عن رفع الفاتورة ${esc(idT(id))}</h2>
      <p class="tnote"><b>${esc(nm)}</b> · فاتورة <bdi>${esc(g(E.no))}</bdi> · ${esc(g(E.dt))}${blank(g(E.am)) ? '' : ' · ' + money(g(E.am))}</p>
      <fieldset class="unopt"><legend>ماذا تريد؟</legend>
        <label><input type="radio" name="unM" value="back" checked> <b>أعدها إلى «تحت المراجعة» لتصحيحها</b><small>يُحذف سطرها من الإقرار، ويعود ملفها وبياناتها إلى هذا الجهاز تحت المراجعة. بعد اعتمادها تُرفع من جديد برقم جديد.</small></label>
        <label><input type="radio" name="unM" value="del"> <b>احذفها نهائيًا</b><small>يُحذف سطرها من الإقرار ولا تعود إلى التطبيق.</small></label></fieldset>
      <p class="note">في الحالتين يُنقل ملفها من مجلد الوجهة إلى سلة Drive (يمكن استرجاعه من السلة خلال 30 يومًا). الفواتير المُدخلة من AppSheet أو المُرحَّلة إلى سجلات المشاريع لا يمكن التراجع عنها من هنا.</p>
      <b>سبب التراجع (إلزامي)</b><div class="rsn unrsn" role="radiogroup" aria-label="سبب التراجع">${UN_RSN.map(t => `<label><input type="radio" name="unR" value="${esc(t)}"> ${esc(t)}</label>`).join('')}<label><input type="radio" name="unR" value=""> أخرى</label></div>
      <input type="text" id="unW" maxlength="300" autocomplete="off" placeholder="اكتب السبب" aria-label="السبب" hidden>
      <div id="unM" aria-live="polite"></div>
      <div class="vdb"><button type="button" id="unNo">إلغاء</button><button type="button" class="del" id="unOk" disabled>↩ تراجع عن الرفع</button></div>`;
    const W = $('unW'), ok = $('unOk'), msg = $('unM'), mode = () => (d.querySelector('[name=unM]:checked') || {}).value || 'back';
    const lbl = () => { ok.textContent = mode() === 'del' ? '🗑 احذفها من الإقرار نهائيًا' : '↩ أعدها إلى المراجعة'; };
    W.oninput = () => { ok.disabled = !W.value.trim(); };
    d.querySelectorAll('[name=unR]').forEach(x => x.onchange = () => { W.hidden = !!x.value; W.value = x.value; ok.disabled = !W.value.trim(); if (!x.value) W.focus(); }); d.querySelectorAll('[name=unM]').forEach(x => x.onchange = lbl); lbl();
    $('unNo').onclick = () => d.close();
    ok.onclick = async () => { const why = W.value.trim(), m = mode(); if (!why) return; ok.disabled = true; $('unNo').disabled = true; ok.textContent = '⏳ جارٍ التراجع في الإقرار…'; msg.innerHTML = '';
      try { const k = await gsPost({ action: 'invPull', invId: id, mode: m, why }, { ms: 180000, noRetry: true });
        if (!k || !('ok' in k) || (k.error && /غير معروف/.test(k.error))) throw new Error(PR_OLD); if (!k.ok) throw new Error(k.error || 'تعذّر التراجع');
        d.close(); udDel(id);
        if (m === 'back' && k.b64) { const bin = atob(k.b64), u = new Uint8Array(bin.length); for (let i = 0; i < bin.length; i++) u[i] = bin.charCodeAt(i);
          const f = new File([u], k.name || ('invoice-' + id + '.pdf'), { type: k.mime || 'application/pdf' }); f.pullPre = Object.assign({}, k.inv || {}, { invId: id, why });
          addFiles0([f], false, 'files', undefined, true, null);
          toast(`✓ حُذفت ${idT(id)} من الإقرار، وعادت إلى «تحت المراجعة» في هذا الجهاز (تُقرأ الآن)`); }
        else toast(`✓ حُذفت الفاتورة ${idT(id)} من الإقرار${k.trashed ? '، ونُقل ملفها إلى سلة Drive' : ''}`);
        if (tabD.data) loadTab('d'); }
      catch (er) { msg.innerHTML = `<p class="err">⚠ ${esc(er.message)}</p>`; ok.disabled = false; $('unNo').disabled = false; lbl(); } };
    d.showModal(); setTimeout(() => $('unNo').focus(), 30); }
  // تحميل القوائم مسبقًا عند فتح صفحة الإضافة أو الإقرار (لفتح نموذج الإدخال بسرعة)
  document.querySelectorAll('#topNav [data-nv=add],#topNav [data-nv=fin]').forEach(b => b.addEventListener('click', () => { if (gs && GURL && (!PR || !PR.at || Date.now() - PR.at > 300000)) prLoad().catch(() => { }); })); $('sSupNew').onclick = () => prOpen('sup', {});
  $('sPrEd').onclick = () => prOpen('edit', {});
  $('sT').addEventListener('click', e => { const b = e.target.closest('[data-sl]'); if (b) prOpen('link', { sup: String(b.dataset.sl) }); });
  const deP = {}; // تعديلات لم تُحفظ بعد: invId → { pj?, pd? }
  const deCount = () => Object.keys(deP).length;
  const deIn = new Set(); // فواتير قيد الحفظ في الخلفية (لا تُعدَّل حتى ينتهي حفظها)
  const deUnsaved = () => Object.keys(deP).filter(k => !deIn.has(k)).length; // تعديلات لم يُبدأ حفظها
  function deBg(t) { const el = $('bgSave'); if (!el) return; el.hidden = !t; el.textContent = t || ''; }
  function deSave() { // من صندوق الحوار: يُسجَّل التعديل محليًا فقط
    const d = $('deDlg'), id = d.dataset.id, j = tabD.data, E = deCols(j), r = j.rows.find(x => String(x[E.id]) === String(id)); if (!r) return;
    const p = Object.assign({}, deP[id]), pj = $('dePj'), pd = $('dePd'), pm = $('dePm');
    const set = (k, el, c) => { if (!el) return; if (el.value === String(r[c] ?? '')) delete p[k]; else p[k] = el.value === '' ? '' : k === 'pm' || k === 'pd' ? el.value : +el.value; };
    set('pj', pj, E.pj); set('pd', pd, E.pd); set('pm', pm, E.pm);
    if (Object.keys(p).length) deP[r[E.id]] = p; else delete deP[r[E.id]];
    d.close(); drawTab('d');
  }
  function deBar() {
    const n = deCount(), u = deUnsaved(), b = $('deBar'); b.hidden = !n; if (!n) return;
    $('deBarT').textContent = u ? `✎ ${u} ${u === 1 ? 'فاتورة معدّلة' : u === 2 ? 'فاتورتان معدّلتان' : 'فواتير معدّلة'} لم تُحفظ في الإقرار بعد` + (deIn.size ? ` · ${deIn.size} قيد الحفظ في الخلفية` : '') : `⏳ ${deIn.size} قيد الحفظ في الخلفية. يمكنك الانتقال إلى أي صفحة أخرى`;
    const sv = $('deSaveAll'); if (deIn.size) { sv.disabled = !u; sv.textContent = u ? '💾 حفظ التعديلات الجديدة بعدها' : sv.dataset.prog || '⏳ جارٍ الحفظ…'; } else { sv.disabled = false; sv.textContent = '💾 حفظ التعديلات'; }
    $('deUndoAll').hidden = !u;
  }
  let deChain = Promise.resolve();
  function deCommit() { // حفظ التعديلات في الخلفية (بالترتيب): يمكن الانتقال إلى أي تبويب أثناءه
    const ids = Object.keys(deP).filter(k => !deIn.has(k)); if (!ids.length) return;
    ids.forEach(k => deIn.add(k)); deBar(); toast(`⏳ بدأ حفظ ${ids.length} ${ids.length === 1 ? 'فاتورة' : 'فواتير'} في الخلفية. يمكنك الانتقال إلى صفحة أخرى`);
    deChain = deChain.then(() => deRun(ids)).catch(e => { console.error(e); ids.forEach(k => deIn.delete(k)); deBg(''); deBar(); });
  }
  async function deRun(ids) {
    const j = tabD.data, E = deCols(j), b = $('deSaveAll'); let done = 0, err = '', appSync = 0; const clash = [];
    // كود الإقرار الجديد: كل التعديلات في طلب واحد (أسرع بكثير). prev = القيم التي حمّلها هذا الجهاز: إن غيّرها جهاز آخر بعدها لا يُكتب فوقها
    if (srv.ver >= 20261237) {
      const rowOf = id => j.rows.find(x => String(x[E.id]) === String(id));
      for (let i = 0; i < ids.length && !err; i += 100) { const part = ids.slice(i, i + 100);
        b.dataset.prog = `⏳ جارٍ حفظ ${part.length} ${part.length === 1 ? 'فاتورة' : 'فواتير'}${ids.length > 100 ? ` (${i + 1}–${i + part.length} من ${ids.length})` : ''}…`; deBg(b.dataset.prog); deBar();
        const items = part.map(id => { const p = deP[id], r = rowOf(id) || [], it = { invId: id, prev: {} };
          if ('pj' in p) { it.projectId = p.pj; if (E.pj >= 0) it.prev.pj = r[E.pj] ?? ''; } if ('pd' in p) { it.productId = p.pd; if (E.pd >= 0) it.prev.pd = r[E.pd] ?? ''; } if ('pm' in p) { it.paymethod = p.pm; if (E.pm >= 0) it.prev.pm = r[E.pm] ?? ''; } return it; });
        let J; try { J = await gsPost({ action: 'invSetMany', items }, { ms: 300000 }); } catch (e) { err = (e && e.message) || 'تعذّر الاتصال بالإقرار'; break; }
        if (!J || !J.many || !Array.isArray(J.results)) { err = (J && J.error) || 'تعذّر الحفظ'; break; }
        part.forEach((id, k) => { const k2 = J.results[k], p = deP[id], r = rowOf(id); if (!k2) return; // لم يصلها الدور: تبقى معلّقة
          if (k2.code === 'conflict') { clash.push(id); if (r && k2.cur) { if ('pj' in k2.cur) r[E.pj] = k2.cur.pj; if ('pd' in k2.cur) r[E.pd] = k2.cur.pd; if ('pm' in k2.cur) r[E.pm] = k2.cur.pm; } return; }
          if (!k2.ok || !k2.invId) { if (!err) err = k2.error || 'تعذّر الحفظ'; return; }
          if (r) { if ('pj' in p) r[E.pj] = p.pj; if ('pd' in p) r[E.pd] = p.pd; if ('pm' in p && k2.pay) r[E.pm] = p.pm; }
          delete deP[id]; deIn.delete(id); done++; });
        if (J.results.length < part.length && !err) err = 'انتهى وقت الطلب قبل حفظ الكل';
      }
      ids.forEach(k => deIn.delete(k)); delete b.dataset.prog; deBg(''); drawTab('d'); deBar();
      if (clash.length) toast(`⚠ ${clash.length} ${clash.length === 1 ? 'فاتورة عدّلها' : 'فواتير عدّلها'} جهاز آخر بعد تحميل الجدول، فلم يُكتب فوق تعديله: ${clash.map(idT).join('، ')}. يظهر الآن ما في الإقرار، وتعديلك باقٍ بالأصفر: راجعه واحفظ مرة أخرى إن أردته`);
      if (err) { toast(`⚠ حُفظت ${done} من ${ids.length} في الإقرار. ${err}. الباقي ما زال معلّقًا في تبويب «الإقرار»`); return false; }
      if (!clash.length) toast(`✓ حُفظت ${done} ${done === 1 ? 'فاتورة' : 'فواتير'} في الإقرار`); return !clash.length;
    }
    for (const id of ids) {
      b.dataset.prog = `⏳ جارٍ الحفظ ${done + 1} من ${ids.length}…`; deBg(`⏳ حفظ تعديلات الإقرار ${done + 1} من ${ids.length}…`); deBar();
      const p = deP[id], body = { action: 'invSet', invId: id }; if ('pj' in p) body.projectId = p.pj; if ('pd' in p) body.productId = p.pd; if ('pm' in p) body.paymethod = p.pm;
      try {
        const k = await gsPost(body);
        if (!k || !k.ok || !k.invId) { err = k && k.error ? k.error : 'كود الإقرار قديم: الصق Code.gs الجديد وانشر نسخة جديدة (New version)'; break; }
        const r = j.rows.find(x => String(x[E.id]) === String(id)); if (r) { if ('pj' in p) r[E.pj] = p.pj; if ('pd' in p) r[E.pd] = p.pd; if ('pm' in p && k.pay) r[E.pm] = p.pm; }
        if ('pm' in p && !k.pay) { // كود الإقرار القديم لا يحفظ طريقة الدفع: تبقى معلّقة
          delete p.pj; delete p.pd; err = 'لم تُحفظ طريقة الدفع: الصق Code.gs الجديد في الإقرار وانشر نسخة جديدة (New version)'; break; }
        // نفس الفاتورة في بيانات التطبيق: المشروع (رقمه) والمنتج حتى لا يرجع الإرسال القادم القيمة القديمة
        const lx = k.appId ? list.concat(trash).find(y => y.id === k.appId) : null;
        if (lx) { const ok = sendState(lx) === 'ok'; if ('pj' in p) lx.project = p.pj === '' ? '' : String(p.pj); if ('pd' in p) lx.productId = p.pd; if ('pm' in p) lx.payment_method = p.pm; if (ok) { lx.sentSig = sentSig(lx); lx.sentVals = sentValsOf(lx); } appSync++; }
        delete deP[id]; deIn.delete(id); done++;
      } catch (e) { err = (e && e.message) || 'تعذّر الاتصال بالإقرار'; break; }
    }
    ids.forEach(k => deIn.delete(k)); delete b.dataset.prog; deBg(''); // ما لم يُحفظ يبقى معلّقًا (أصفر) لتعيد حفظه
    if (appSync) { save(); draw(); } drawTab('d'); deBar();
    if (err) { toast(`⚠ حُفظت ${done} من ${ids.length} في الإقرار. ${err}. الباقي ما زال معلّقًا في تبويب «الإقرار»`); return false; }
    toast(`✓ حُفظت ${done} ${done === 1 ? 'فاتورة' : 'فواتير'} في الإقرار`); return true;
  }
  function deLeave(go) { // قبل الخروج من الجدول وفيه تعديلات غير محفوظة
    const n = deUnsaved(), d = $('deLv'); $('deLvT').textContent = `لديك تعديلات على ${n} ${n === 1 ? 'فاتورة' : 'فواتير'} لم تُحفظ في الإقرار`;
    d.showModal(); $('deLvSave').focus();
    $('deLvSave').onclick = () => { d.close(); deCommit(); go(); }; // الحفظ يكمل في الخلفية
    $('deLvDrop').onclick = () => { d.close(); Object.keys(deP).forEach(k => { if (!deIn.has(k)) delete deP[k]; }); drawTab('d'); go(); };
    $('deLvStay').onclick = () => d.close();
  }
  $('deSaveAll').onclick = () => deCommit();
  // تصدير جدول الإقرار كما يظهر (بعد البحث) إلى ملف Excel: نفس الأعمدة، والأسماء بدل الأرقام
  $('dXl').onclick = () => {
    const j = tabD.data, E = j && j.lists ? deCols(j) : null; if (!j || !j.rows.length) { toast('لا توجد بيانات للتصدير'); return; }
    const q = tq($('dQ').value).trim(), rows = E ? dView(j, E).rows : q ? j.rows.filter(r => r.some(v => tq(v).includes(q))) : j.rows; // الصفوف الظاهرة بعد الفلاتر فقط
    const num = v => { const n = typeof v === 'number' ? v : /^-?[\d.,]+$/.test(String(v ?? '').trim()) ? +String(v).replace(/,/g, '') : NaN; return isNaN(n) ? (v ?? '') : n; };
    let head, body, widths;
    if (E) {
      const C = dOrd().map(k => [E[k], DCOL[k][0], DCOL[k][1]]).filter(c => c[0] >= 0);
      const cv = (r, i) => { const v = r[i];
        if (i === E.sup) return E.nm >= 0 ? r[E.nm] || v : v;
        if (i === E.pj || i === E.pd) return deName(j, i === E.pj, v);
        if (i === E.id) { const n = num(v); return typeof n === 'number' ? { n, s: 0 } : n; }
        if (i === E.am || i === E.vt) return num(v);
        if (i === E.ff) return String(v ?? '').split('/').pop();
        if (i === E.sf) return srcName(r[E.id]);
        return v ?? ''; };
      head = C.map(c => c[1]); body = dSortRows(j, E, rows).map(r => C.map(c => cv(r, c[0]))); widths = C.map(c => c[2]);
    } else { head = j.head; body = rows.map(r => r.map(v => v ?? '')); widths = head.map(() => 16); }
    download(X.xlsx([{ name: 'الإقرار', rows: [head, ...body], widths }]), `الإقرار-${new Date().toISOString().slice(0, 10)}.xlsx`);
    toast(`جارٍ تنزيل ملف Excel (${body.length} ${body.length === 1 ? 'صف' : 'صفوف'})${deCount() ? '. التعديلات غير المحفوظة ليست فيه' : ''}`);
  };
  $('deUndoAll').onclick = () => { Object.keys(deP).forEach(k => { if (!deIn.has(k)) delete deP[k]; }); drawTab('d'); toast('أُلغيت التعديلات غير المحفوظة'); };
  addEventListener('beforeunload', e => { if (deCount() || vr.pend.size || vqN() || vrDirty()) { e.preventDefault(); e.returnValue = ''; } });
  // زر «⏻ إغلاق» (18 ديسمبر): المتصفح لا يسمح بإغلاق صفحة فتحها المستخدم (iPad/iPhone وتطبيق الشاشة الرئيسية)،
  // فالزر (اختيار المستخدم): نافذة تشرح طريقة الإغلاق، وتنبّه أولًا إن كان شيء لم يُحفظ بعد
  function clsPend() { const a = [], nq = queue.length + (busy ? 1 : 0);
    if (saveBad) a.push('آخر تغيير لم يُحفظ على هذا الجهاز (ذاكرة المتصفح ممتلئة)');
    if (ipd.pend.size) a.push(`${ipd.pend.size} ${ipd.pend.size === 1 ? 'فاتورة' : 'فواتير'} قيد الحفظ في الإقرار`);
    if (up.busy) a.push('الرفع إلى الإقرار ما زال جاريًا');
    if (deCount()) a.push(`${deCount()} ${deCount() === 1 ? 'تعديل' : 'تعديلات'} في جدول الإقرار لم تُحفظ (زر «حفظ التعديلات»)`);
    if (vr.pend.size || vqN()) a.push('مراجعة الفواتير ما زالت تُحفظ في الإقرار');
    if (vqN('fail')) a.push(`تعديل ${vrCnt(vqN('fail'))} لم يُحفظ في الإقرار: افتح صفحة «الإقرار» لإكماله`);
    if (nq) a.push('ملفات ما زالت تُقرأ ولم تنتهِ قراءتها');
    if (fi.busy) a.push('جلب الملفات من المجلد ما زال جاريًا');
    return a; }
  $('appClose').onclick = () => { try { flushSave(); } catch { } const a = clsPend();
    $('clsL').innerHTML = a.map(t => `<li>${esc(t)}</li>`).join(''); $('clsW').hidden = !a.length; $('clsOk').hidden = !!a.length; $('clsDlg').showModal(); $('clsBack').focus(); };
  $('clsBack').onclick = () => $('clsDlg').close();
  $('dT').addEventListener('click', e => { const n = e.target.closest('[data-nt]'); if (n) { n.classList.toggle('open'); return; } const h = e.target.closest('[data-sk]'); if (h) { dSetSort(h.dataset.sk); const x = document.querySelector(`#dT [data-sk="${h.dataset.sk}"]`); if (x) x.focus(); return; } const b = e.target.closest('[data-de]'); if (b) { deOpen(b.dataset.de, b.dataset.dk); return; }
    const v = e.target.closest('tr[data-vri]'); if (v && !e.target.closest('button:not(.idb),input,select,a,label,.ck')) vrList(v.dataset.vri); }); // أي مكان آخر في السطر يفتح نافذة الفاتورة
  $('deOk').onclick = deSave; $('deNo').onclick = () => $('deDlg').close();
  $('dQ').addEventListener('input', () => drawTab('d')); $('dQ').addEventListener('keydown', e => { if (e.key !== 'Enter' || e.isComposing) return; e.preventDefault(); drawTab('d'); const L = tabD.rowsShown || []; if (dRep === 't' && $('dQ').value.trim() && L.length === 1) vrList(L[0]); else e.target.blur(); }); // نتيجة واحدة: Enter يفتحها
  $('sQ').addEventListener('input', () => drawTab('s'));
  $('dRe').onclick = () => deIn.size ? toast('⏳ انتظر انتهاء الحفظ في الخلفية ثم حدّث') : deUnsaved() ? deLeave(() => loadTab('d', true)) : loadTab('d', true); $('sRe').onclick = () => loadTab('s', true);
  // ---------- صفحة «خطوات العمل» القديمة حُذفت 18 ديسمبر (كانت مخفية منذ 9 ديسمبر). بقي منها ما تحتاجه مزامنة الأجهزة ----------
  var hm = { devs: [], devAt: 0, devSig: '', devBusy: false };
  const chip = (t, c) => `<span class="chip ${c || 'n'}">${t}</span>`;
  const hmBlocking = x => !upl(x) || x.upErr || edA[x.id] || syncPending(x) || (ipd.pend && ipd.pend.has(x.id));
  function devCounts() { // ما يرسله الجهاز إلى الإقرار: فواتير تحت المراجعة، وبانتظار الرفع، ولكل ربع عدد ما لم يكتمل
    const qs = {}; list.forEach(x => { if (hmBlocking(x)) { const q = cyQ(dOf(x)) || '?'; qs[q] = (qs[q] || 0) + 1; } });
    return { rev: list.filter(x => !x.verified).length, pend: list.filter(pendUp).length, qs };
  }
  // ---------- الأجهزة: كل جهاز يخبر الإقرار بعدد فواتيره غير المرفوعة، ليظهر التنبيه في الأجهزة الأخرى ----------
  const DEVK = 'invoice-simple-dev-v1';
  const hmDev = (() => { let d = null; try { d = JSON.parse(localStorage.getItem(DEVK) || 'null'); } catch { }
    if (!d || !d.id) { const ua = navigator.userAgent, ipad = /iPad/.test(ua) || (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1);
      d = { id: Math.random().toString(36).slice(2, 10), name: (ipad ? 'آيباد' : /iPhone/.test(ua) ? 'آيفون' : /Android/.test(ua) ? 'أندرويد' : /Windows/.test(ua) ? 'كمبيوتر Windows' : /Mac/.test(ua) ? 'ماك' : 'جهاز') + ' ' + Math.random().toString(36).slice(2, 5).toUpperCase() };
      try { localStorage.setItem(DEVK, JSON.stringify(d)); } catch { } }
    return d; })();
  // نفس الجهاز من المتصفح ومن أيقونة الشاشة الرئيسية = مخزنان منفصلان، فيُميَّز الاسم
  const hmWhere = () => { const ua = navigator.userAgent, mob = /iPad|iPhone|iPod|Android/.test(ua) || (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1); if (!mob) return '';
    return navigator.standalone === true || (window.matchMedia && matchMedia('(display-mode: standalone)').matches) ? ' (الشاشة الرئيسية)' : ' (المتصفح)'; };
  function hmDevSoon() { clearTimeout(hmDevSoon.t); hmDevSoon.t = setTimeout(() => hmDevSync(false), 1500); }
  async function hmDevSync(force, forget) {
    if (!srvOn() || hm.devBusy) return;
    const D = devCounts(), me = { id: hmDev.id, name: hmDev.name + hmWhere(), rev: D.rev, pend: D.pend, qs: D.qs }, sig = JSON.stringify(me);
    if (!force && !forget && sig === hm.devSig && Date.now() - hm.devAt < 5 * 60000) return;
    hm.devBusy = true;
    try { const j = await gsPost({ action: 'dev', dev: me, forget: forget || '' }, { ms: 30000, noRetry: true });
      if (j && j.dev && j.ok) { hm.devs = j.devs || []; hm.devSig = sig; hm.devAt = Date.now(); } }
    catch (e) { console.warn(e); } finally { hm.devBusy = false; }
  }
  document.addEventListener('visibilitychange', () => { if (!document.hidden) hmDevSync(true); });
  // ---------- 🔒 كلمة مرور الإعدادات: يتحقق منها الإقرار (لا تُحفظ في التطبيق). بعد أكثر من 3 محاولات خاطئة يرسلها الإقرار إلى بريد المالك ----------
  const SETK = 'invoice-simple-set-ok';
  const setOk = () => { try { return +sessionStorage.getItem(SETK) > Date.now() && (!srv.ver || srv.ver < 20261209 || !!setTok() || sessionStorage.getItem('invoice-simple-set-open') === '1'); } catch { return false; } };
  const setOkSave = () => { try { sessionStorage.setItem(SETK, String(Date.now() + 30 * 60000)); } catch { } };
  let setAfter = null;
  function setGate(fn) {
    if (!srvOn() || setOk()) { fn(); return; }
    setAfter = fn; const d = $('setDlg');
    $('setB').innerHTML = `<p>الإعدادات محمية بكلمة مرور.</p><form id="setForm" class="setf"><input id="setPw" type="password" inputmode="numeric" autocomplete="off" placeholder="كلمة المرور" aria-label="كلمة مرور الإعدادات" required><button class="primary" id="setGo">فتح</button></form><p id="setMsg" role="alert"></p><div class="vdb"><button type="button" id="setX">إلغاء</button></div>`;
    if (!d.open) d.showModal(); setTimeout(() => { const i = $('setPw'); if (i) i.focus(); }, 50);
  }
  async function setTry(pw) {
    const m = $('setMsg'), g = $('setGo'); g.disabled = true; m.className = ''; m.textContent = 'جارٍ التحقق…';
    try { const j = await gsPost({ action: 'setPw', pw }, { ms: 60000, noRetry: true });
      if (!j || !j.setpw || (j.ok && j.none)) { // لم تُفعّل الحماية بعد: نقول السبب بوضوح بدل الفتح بصمت
        m.className = 'bad'; m.innerHTML = !j || !j.setpw ? '⚠ كلمة المرور لا تعمل بعد لأن الإقرار يعمل بالكود القديم: الصق Code.gs الجديد في Apps Script ثم Deploy ← Manage deployments ← Edit ← Version: <b>New version</b> ← Deploy.'
          : '⚠ لم تُعيَّن كلمة مرور بعد: افتح الإقرار ← قائمة «قارئ الفواتير» ← «🔒 كلمة مرور إعدادات التطبيق» واكتبها هناك. (إن لم تظهر القائمة، حدّث صفحة الإقرار.)';
        m.insertAdjacentHTML('beforeend', ' <button type="button" id="setAnyway">فتح الإعدادات الآن بدون حماية</button>'); return; }
      if (j.ok) { setOkSave(); if (j.tok) { try { sessionStorage.setItem('invoice-simple-set-tok', JSON.stringify({ tok: j.tok, until: Date.now() + (j.ttl || 1800) * 1000 - 60000 })); } catch { } } setDone(); return; }
      m.className = 'bad'; m.textContent = '⚠ ' + (j.error || 'كلمة المرور غير صحيحة') + (j.mailed ? '. أُرسلت كلمة المرور إلى بريد مالك الإقرار.' : j.left > 0 ? `. بقيت ${j.left} ${j.left === 1 ? 'محاولة' : 'محاولات'}، ثم تُرسل كلمة المرور إلى بريد مالك الإقرار.` : j.mailErr ? '. تعذّر إرسال البريد: ' + j.mailErr : '');
      const i = $('setPw'); if (i) { i.value = ''; i.focus(); } }
    catch (e) { m.className = 'bad'; m.textContent = '⚠ ' + ((e && e.message) || 'تعذّر الاتصال بالإقرار'); }
    finally { const gg = $('setGo'); if (gg) gg.disabled = false; }
  }
  // 🧹 إزالة كل السجلات من التطبيق (طلب المستخدم 9 ديسمبر): كل فواتير هذا الجهاز وملفاتها مهما كانت حالتها، بعد التأكيد.
  // لا يمس الإقرار ولا «نموذج الفواتير» ولا ملفات Drive ولا القوالب والمشاريع والإعدادات
  const WIPE_W = 'امسح';
  function wipeView() {
    const nl = list.length, nt = trash.length, nr = Object.keys(live).length + queue.length, np = list.filter(pendUp).length, nv = list.filter(x => !x.verified).length;
    $('setB').innerHTML = `<p><b>🧹 إزالة كل السجلات من التطبيق</b></p>
      <p>سيُحذف من هذا الجهاز: <b>${nl}</b> فاتورة (منها ${nv} تحت المراجعة و${np} معتمدة لم تُرفع)، و<b>${nt}</b> في «الفواتير المحذوفة»${nr ? `، و<b>${nr}</b> ملف قيد القراءة` : ''}، مع كل صورها وملفاتها.</p>
      ${np ? `<p class="bad">⚠ ${np} فاتورة معتمدة لم تُرفع إلى الإقرار بعد: ستضيع. ارفعها أولًا إن كنت تحتاجها.</p>` : ''}
      <ul><li>لا يتغير شيء في الإقرار ولا في ملفات Drive.</li><li>تبقى قوالب الموردين والمشاريع والإعدادات.</li><li><b>لا يمكن التراجع.</b></li></ul>
      <label for="wipeCode">للتأكيد اكتب كلمة «${WIPE_W}»</label>
      <input id="wipeCode" autocomplete="off" placeholder="${WIPE_W}" style="font:inherit;font-size:16px;min-height:44px;border:1.5px solid var(--line);border-radius:6px;padding:6px 10px;width:100%">
      <div class="vdb"><button type="button" class="del" data-set="wipego" id="wipeGo" disabled>🧹 أزل كل السجلات</button><button type="button" data-set="hub">رجوع</button></div>`;
    setTimeout(() => { const i = $('wipeCode'); if (i) i.focus(); }, 50);
  }
  const wipeOk = () => (($('wipeCode') || {}).value || '').trim() === WIPE_W;
  document.addEventListener('input', e => { if (e.target.id !== 'wipeCode') return; const g = $('wipeGo'); if (g) g.disabled = !wipeOk() || up.busy; });
  async function wipeGo() {
    if (!wipeOk()) { toast('اكتب «' + WIPE_W + '» للتأكيد'); return; }
    if (up.busy) { toast('انتظر انتهاء الرفع أولًا'); return; }
    const n = list.length + trash.length;
    queue.length = 0; Object.keys(live).forEach(id => { if (curJob && curJob.id === id) { curJob.cancel = true; live[id].cancel = true; } else delete live[id]; });
    if (ipd.open) ipdClose();
    list.length = 0; trash.length = 0; [rvPages, rrS, edA].forEach(o => Object.keys(o).forEach(k => delete o[k]));
    up.sel.clear(); up.rep = ''; up.open = false; if (ipd.pend) ipd.pend.clear(); try { upQSet(null); } catch { }
    try { await IMG.clear(); } catch (e) { console.warn(e); }
    save(); saveTrash(); draw(); $('setDlg').close(); try { hmDevSync(true); } catch { }
    toast(`🧹 أُزيلت ${n} فاتورة وكل ملفاتها من هذا الجهاز`);
  }
  async function setupChk() {
    const el = $('setChk'); if (!el) return; el.innerHTML = '<p class="note">جارٍ الفحص…</p>';
    try { const j = await gsPost({ action: 'setupCheck' }, { ms: 90000 });
      if (!j || !Array.isArray(j.items)) throw new Error(j && j.error || 'كود الإقرار قديم: الصق Code.gs الجديد وانشر نسخة جديدة (New version)');
      el.innerHTML = `<ul class="chkl">${j.items.map(i => `<li class="${i.ok ? 'ok' : 'bad'}">${i.ok ? '✓' : '✗'} ${esc(i.t)}${!i.ok && i.fix ? `<small>${esc(i.fix)}</small>` : ''}</li>`).join('')}</ul>`;
    } catch (e) { el.innerHTML = `<p class="bad">⚠ ${esc(e.message || 'تعذّر الفحص')}</p>`; }
  }
  function setDone() { const d = $('setDlg'), f = setAfter; setAfter = null; if (d.open) d.close(); if (f) f(); }
  function setHub() {
    const d = $('setDlg');
    $('setB').innerHTML = `<div class="seth"><button type="button" data-set="fi"><b>📁 المجلدات والإقرار</b><small>مجلد الفواتير الجديدة ومجلد الفواتير المعتمدة. الإقرار هو «نموذج الفواتير» نفسه</small></button>
      <button type="button" data-set="exp"><b>📒 ملف سجلات المشاريع (ExpensesT)</b><small>رابط الملف الذي تُقرأ منه قوائم الموردين والمنتجات والمشاريع، ويُرحَّل إليه</small></button>
      <button type="button" data-set="chk"><b>🩺 فحص الإعداد</b><small>يتأكد أن الإقرار والمجلدات والأعمدة جاهزة للرفع</small></button>
      <button type="button" data-set="tpl"><b>📐 قوالب الموردين</b><small>خانات كل مورد في فواتيره</small></button>
      <button type="button" data-set="sup"><b>🏢 الموردون والمنتجات</b><small>إضافة مورد أو منتج أو ربط منتج بمورد</small></button>
      <button type="button" data-set="conn"><b>🔗 الربط بالإقرار والقراءة السحابية</b><small>البريد ورمز الدخول، ومفتاح Gemini المجاني</small></button>
      <button type="button" data-set="mem"><b>🧽 ذاكرة الجهاز</b><small>${esc(($('nvMem') || {}).textContent || 'لا فواتير باقية على هذا الجهاز')}. تنظيف البقايا: الفواتير المحفوظة في الإقرار والملفات التي لا تتبع أي فاتورة</small></button>
      <button type="button" data-set="wipe" class="del"><b>🧹 إزالة كل السجلات من التطبيق</b><small>يحذف من هذا الجهاز كل الفواتير والمحذوفات والملفات قيد القراءة، بعد التأكيد</small></button></div>
      <div id="setChk"></div>
      <p class="hmdevn">اسم هذا الجهاز في تنبيهات الأجهزة: <b>${esc(hmDev.name)}</b> <button type="button" class="lnkb" data-set="dev">تغيير</button></p>
      <div class="vdb">${srvOn() ? '<button type="button" data-set="lock">🔒 قفل الإعدادات</button>' : ''}<button type="button" id="setX">إغلاق</button></div>`;
    if (!d.open) d.showModal();
  }
  $('setDlg').addEventListener('submit', e => { if (e.target.id !== 'setForm') return; e.preventDefault(); const v = P.normDigits($('setPw').value || '').trim(); if (v) setTry(v); });
  $('setDlg').addEventListener('click', e => {
    const b = e.target.closest('button'); if (!b) return;
    if (b.id === 'setX') { setAfter = null; $('setDlg').close(); return; }
    if (b.id === 'setAnyway') { try { sessionStorage.setItem('invoice-simple-set-open', '1'); } catch { } setDone(); return; }
    const s = b.dataset.set; if (!s) return;
    if (s === 'fi') { $('setDlg').close(); fiOpen(null, false); return; }
    if (s === 'chk') { setupChk(); return; }
    if (s === 'exp') { expView(); return; }
    if (s === 'expok') { expSave(b); return; }
    if (s === 'mem') { memSweep(true).then(() => { if ($('setDlg').open) setHub(); }); return; }
    if (s === 'wipe') { wipeView(); return; }
    if (s === 'wipego') { wipeGo(); return; }
    if (s === 'hub') { setHub(); return; }
    if (s === 'tpl') { $('setDlg').close(); showTab('z'); nvSet('set'); return; }
    if (s === 'sup') { $('setDlg').close(); showTab('s'); nvSet('set'); return; }
    if (s === 'conn' && !gs) { $('setDlg').close(); lnkOpen(); return; }
    if (s === 'conn') { $('setDlg').close(); showTab('s'); setTimeout(() => { const z = $('zSync'); if (z) z.scrollIntoView({ block: 'start', behavior: RM ? 'auto' : 'smooth' }); }, 80); return; }
    if (s === 'lock') { try { sessionStorage.removeItem(SETK); sessionStorage.removeItem('invoice-simple-set-tok'); sessionStorage.removeItem('invoice-simple-set-open'); } catch { } $('setDlg').close(); toast('🔒 قُفلت الإعدادات'); return; }
    if (s === 'dev') { const p = b.closest('p'); p.innerHTML = `<input id="devNm" value="${esc(hmDev.name)}" maxlength="30" aria-label="اسم هذا الجهاز"> <button type="button" data-set="devok">حفظ</button>`; $('devNm').focus(); return; }
    if (s === 'devok') { const v = ($('devNm').value || '').trim().slice(0, 30); if (v) { hmDev.name = v; try { localStorage.setItem(DEVK, JSON.stringify(hmDev)); } catch { } hmDevSync(true); } setHub(); return; }
  });
  // ⚙ ← «📒 ملف سجلات المشاريع (ExpensesT)»: الرابط فقط (نُقل من نافذة تحديث الموردين القديمة، 18 ديسمبر)
  async function expView() {
    if (!GURL || !gs) { toast('اربط التطبيق بالإقرار أولًا'); return; }
    $('setB').innerHTML = '<p class="note">⏳ أقرأ الملف المحدد الآن…</p>';
    const i = await gsPost({ action: 'refInfo' }).catch(() => null), x = i && i.exp;
    if (!$('setDlg').open) return;
    $('setB').innerHTML = `<h3>📒 ملف سجلات المشاريع (ExpensesT)</h3>
      <p>${x && x.set ? `الملف المحدد الآن: <b>${esc(x.name || '')}</b>.` : x ? 'لم يُحدَّد الملف بعد.' : '⚠ تعذّرت قراءة الملف المحدد الآن.'} منه تُقرأ قوائم الموردين والمنتجات والمشاريع، وإليه تُرحَّل الفواتير عند «🏁 إقفال الربع».</p>
      <label class="f"><span>رابط ملف ExpensesT (Google Sheet)</span><input id="expLink" dir="ltr" inputmode="url" placeholder="https://docs.google.com/spreadsheets/d/…"></label>
      <p class="tnote" id="expLinkN" role="status"></p>
      <div class="vdb"><button type="button" class="primary" data-set="expok">حفظ الرابط</button><button type="button" data-set="hub">رجوع</button><button type="button" id="setX">إغلاق</button></div>`;
    $('expLink').focus();
  }
  async function expSave(b) {
    const v = ($('expLink').value || '').trim(), n = $('expLinkN'); if (!v) { n.textContent = 'الصق الرابط أولًا'; return; }
    b.disabled = true; n.textContent = '⏳ أتحقق من الملف…';
    try { const j = await gsPost({ action: 'refExpSet', link: v }, { ms: 90000 });
      if (j && j.code === 'pw') { n.textContent = '🔒 ' + j.error; return; }
      if (!j || !j.ref) throw new Error(refOld(j && j.error) || PR_OLD); if (!j.ok) throw new Error(j.error);
      toast('✓ حُفظ ملف ExpensesT: ' + j.exp.name);
      gsPost({ action: 'refxNow' }, { ms: 120000 }).catch(() => null).then(() => { supVats = null; try { localStorage.removeItem(SUPK); } catch (e) { } try { supSync(); } catch (e) { } PR = null; tabS.data = null; });
      setHub();
    } catch (er) { n.textContent = '⚠ ' + er.message; } finally { b.disabled = false; }
  }
  // أزرار الإعدادات في الواجهة التفصيلية تمر بكلمة المرور أيضًا
  document.addEventListener('click', e => {
    const b = e.target.closest('#fiCfg,#zsOff,#aiSet,#aiTog'); if (!b || !srvOn() || setOk()) return;
    e.preventDefault(); e.stopImmediatePropagation(); setGate(() => b.click());
  }, true);
  { const f0 = fiOpen; fiOpen = (...a) => setGate(() => f0(...a)); }
  // ---------- 🗂 سجل الملفات (قرار المستخدم 12 ديسمبر): كل ملف أُضيف من أي جهاز وحالته بالنسبة للإقرار ----------
  // الجهاز يرسل أسطر ملفاته (تحت المراجعة، معتمدة، مكررة، محذوفة) إلى ورقة «سجل الملفات»، والخادم يكتب InvID والرفع والحذف والترحيل
  // دون اتصال: يبقى ما لم يُرسل في الجهاز ويُرسل عند عودة الاتصال (بوقت الإضافة الحقيقي). الملفات الجديدة فقط من يوم التفعيل
  const FLK = 'invoice-flog-sent-v1', FLS = 'invoice-flog-start-v1', FLH = 'invoice-flog-have-v1';
  const fl = { busy: false, old: false, rows: null, devs: [], at: 0, f: { q: '', dev: '', st: '', ven: '', qt: '' }, cur: null, err: '' };
  const flStart = (() => { let s = ''; try { s = localStorage.getItem(FLS) || ''; if (!s) { s = new Date().toISOString(); localStorage.setItem(FLS, s); } } catch { s = new Date().toISOString(); } return s; })();
  const flDev = () => { try { return { id: hmDev.id, name: hmDev.name + hmWhere() }; } catch { return null; } };
  const flSrc = x => x.drv ? (x.drv.local ? 'مجلد الكمبيوتر' : 'مجلد Drive') : /الكاميرا|^scan/i.test(String(x.file_name || x.file || '')) ? 'مسح' : 'ملف';
  const flAt = x => x.at || (() => { const t = parseInt(String(x.id || '').split('-')[0], 36); return t > 1.6e12 && t < 4e12 ? new Date(t).toISOString() : new Date().toISOString(); })();
  function flLocal() { // أسطر هذا الجهاز الآن
    const out = [], row = (x, st, note) => ({ id: x.id, f: String(x.file_name || x.file || 'ملف').split('/').pop(), src: flSrc(x), at: flAt(x), vn: x.vendor_name || '', vat: x.vendor_tax_number || '', no: x.invoice_number || '', d: x.invoice_date || '', amt: x.total ?? '', st, note: note || '' });
    list.forEach(x => { if (!x || !x.id || upl(x)) return; const dp = dupLive(x);
      out.push(row(x, dp ? 'dup' : x.verified ? 'approved' : 'review', dp ? 'مكررة مع ' + ((dp.ids || []).join('، ') || 'فاتورة في الإقرار') : x.upErr || x.vNote || '')); });
    trash.forEach(x => { if (!x || !x.id || !x.deletedAt || x.deletedAt < flStart) return; out.push(row(x, 'deleted', x.delReason || '')); });
    return out;
  }
  function flSoon() { clearTimeout(flSoon.t); flSoon.t = setTimeout(() => { flSync().catch(() => { }); }, 8000); }
  // جرد الجهاز (إصلاح 16 ديسمبر): مع الأسطر يُرسل معرّفات كل ما على الجهاز فعلًا (القائمة + المحذوفات)، فالخادم يعلّم ما اختفى
  // من الجهاز دون المرور بالمحذوفات (حذف نهائي، إزالة كل السجلات، ضمّ، تنظيف المحذوفات القديمة) «محذوفة» أو «في الإقرار»
  const flHave = () => list.concat(trash).map(x => x && x.id).filter(Boolean).map(String).sort();
  async function flSync() {
    if (!srvOn() || fl.busy || fl.old || !navigator.onLine) return; const dev = flDev(); if (!dev) return;
    let sent = {}; try { sent = JSON.parse(localStorage.getItem(FLK) || '{}') || {}; } catch { }
    const L = flLocal(), keep = {}, todo = []; L.forEach(r => { const s = JSON.stringify(r); keep[r.id] = s; if (sent[r.id] !== s) todo.push(r); });
    Object.keys(sent).forEach(k => { if (!keep[k]) delete sent[k]; });
    // الجرد لا يُرسل إن تعذّرت قراءة ذاكرة الجهاز (حتى لا تُعلَّم فواتير موجودة محذوفة)
    const have = listBad ? null : flHave(), hSig = have ? have.length + ':' + have.join(',').length + ':' + have.reduce((h, k) => { for (let i = 0; i < k.length; i++) h = (h * 31 + k.charCodeAt(i)) | 0; return h; }, 7) : '';
    let hOld = ''; try { hOld = localStorage.getItem(FLH) || ''; } catch { }
    const needHave = !!have && !fl.noHave && hSig !== hOld;
    if (!todo.length && !needHave) { try { localStorage.setItem(FLK, JSON.stringify(sent)); } catch { } return; }
    fl.busy = true;
    try { const parts = []; for (let i = 0; i < todo.length; i += 100) parts.push(todo.slice(i, i + 100)); if (!parts.length) parts.push([]);
      for (let i = 0; i < parts.length; i++) { const part = parts[i], last = i === parts.length - 1, body = { action: 'flog', dev, rows: part }; if (last && needHave) body.have = have;
        const j = await gsPost(body, { ms: 60000, noRetry: true });
        if (!j || !j.flog) { fl.old = true; break; } if (!j.ok) break; part.forEach(r => { sent[r.id] = keep[r.id]; }); try { localStorage.setItem(FLK, JSON.stringify(sent)); } catch { }
        if (last && needHave) { if (j.have) { try { localStorage.setItem(FLH, hSig); } catch { } } else fl.noHave = true; } } } // خادم قديم بلا جرد: لا يُعاد الإرسال في هذه الجلسة
    catch (e) { console.warn('flog', e); } finally { fl.busy = false; }
  }
  window.addEventListener('online', flSoon); document.addEventListener('visibilitychange', () => { if (!document.hidden) flSoon(); }); setTimeout(flSoon, 4000);
  // الشاشة
  const FLST = { review: ['⏳ تحت المراجعة', 'flc-rev'], approved: ['✓ معتمدة', 'flc-ok'], saved: ['☁ في الإقرار', 'flc-up'], moved: ['🚚 مُرحَّلة', 'flc-tr'], dup: ['♻ مكررة', 'flc-dup'], deleted: ['🗑 محذوفة', 'flc-del'] };
  const flB = () => $('flB'), flPad = n => String(n).padStart(2, '0');
  const flT = s => { const t = new Date(s); return isNaN(t) ? '' : t.getFullYear() + '/' + flPad(t.getMonth() + 1) + '/' + flPad(t.getDate()) + ' ' + flPad(t.getHours()) + ':' + flPad(t.getMinutes()); };
  const flAgo = s => { const h = Math.round((Date.now() - Date.parse(s)) / 36e5); return !(h >= 0) ? '' : h < 1 ? 'الآن' : h < 24 ? 'منذ ' + h + ' ساعة' : 'منذ ' + Math.floor(h / 24) + ' يوم'; };
  const flMoney = v => v === '' || v == null || isNaN(+v) ? '' : (+v).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const flStuck = r => (r.Status === 'review' || r.Status === 'approved') && Date.now() - Date.parse(r.AddedAt) > 7 * 864e5;
  const flChip = r => { const s = FLST[r.Status] || [r.Status, '']; return `<span class="flc ${s[1]}">${esc(s[0])}</span>${r.stuck ? `<span class="flc flc-st">⚠ عالقة ${esc(flAgo(r.AddedAt).replace('منذ ', ''))}</span>` : ''}`; };
  const flDevName = r => { const d = fl.devs.find(z => z.id === r.DeviceID); return (d && d.name) || r.DeviceName || 'جهاز'; };
  async function flOpen() {
    if (!GURL || !gs) { toast('اربط التطبيق بالإقرار أولًا'); return; }
    const d = $('flDlg'); if (!d.open) d.showModal(); fl.cur = null;
    if (!fl.rows) flB().innerHTML = '<p class="note">⏳ أقرأ سجل الملفات من الإقرار… (قراءة فقط)</p>';
    await flLoad();
  }
  async function flLoad() {
    fl.err = ''; try { await flSync(); } catch { }
    try { const j = await gsPost({ action: 'flogList' }, { ms: 90000 });
      if (!j || !j.flog) throw new Error('كود الإقرار المنشور قديم: الصق Code.gs الجديد ثم Deploy → Manage deployments → New version');
      if (!j.ok) throw new Error(j.error || 'تعذّرت قراءة السجل');
      fl.rows = j.rows.map(r => Object.assign(r, { stuck: flStuck(r) })); fl.devs = j.devs || []; fl.at = Date.now(); fl.old = false; }
    catch (e) { fl.err = e.message; }
    if ($('flDlg').open) flDraw();
  }
  function flDraw() {
    if (fl.cur) { flDetail(fl.cur); return; }
    const R = fl.rows || [], F = fl.f;
    if (!fl.rows) { flB().innerHTML = `<p class="refwarn">⚠ ${esc(fl.err)}</p><div class="vdb"><button type="button" data-fl="re">إعادة المحاولة</button><button type="button" data-fl="x">إغلاق</button></div>`; return; }
    const stuck = R.filter(r => r.stuck), byDev = {}; stuck.forEach(r => { const n = flDevName(r); byDev[n] = (byDev[n] || 0) + 1; });
    const devIds = [...new Set(R.map(r => r.DeviceID).filter(Boolean))], vens = [...new Map(R.filter(r => r.VendorName).map(r => [r.VendorName, 1])).keys()].sort((a, b) => a.localeCompare(b, 'ar')), qs = [...new Set(R.map(r => r.Quarter).filter(Boolean))].sort().reverse();
    const ok = r => (!F.dev || r.DeviceID === F.dev) && (F.st === 'stuck' ? r.stuck : !F.st || r.Status === F.st) && (!F.ven || r.VendorName === F.ven) && (!F.qt || r.Quarter === F.qt) &&
      (!F.q || [r.InvID, r.InvoiceNo, r.VendorName, r.VendorVAT, r.FileName].join(' ').toLowerCase().includes(F.q.toLowerCase()));
    const L = R.filter(ok).sort((a, b) => (b.stuck - a.stuck) || (Date.parse(b.AddedAt) - Date.parse(a.AddedAt)));
    const sum = L.filter(r => r.Status !== 'deleted' && r.Status !== 'dup').reduce((s, r) => s + (+r.Amount || 0), 0);
    const opt = (v, t, cur) => `<option value="${esc(v)}"${v === cur ? ' selected' : ''}>${esc(t)}</option>`;
    const kp = [['', 'الكل', R.length]].concat(Object.keys(FLST).map(k => [k, FLST[k][0], R.filter(r => r.Status === k).length]), [['stuck', '⚠ عالقة', stuck.length]]);
    const wide = window.innerWidth > 700;
    const body = !L.length ? `<p class="note">${R.length ? 'لا ملفات بهذه الفلاتر.' : 'السجل فارغ: تظهر هنا الملفات التي تُضاف من الآن.'}</p>` : wide
      ? `<div class="flw"><table class="flt"><thead><tr><th>الملف</th><th>الجهاز والمستخدم</th><th>وقت الإضافة</th><th>المورد</th><th>رقم الفاتورة</th><th>المبلغ</th><th>InvID</th><th>الحالة</th><th>Drive</th></tr></thead><tbody>${L.map(r => `<tr data-flr="${esc(r.FileLogID)}"${r.stuck ? ' class="stk"' : ''}>
          <td><b class="fln">${esc(r.FileName)}</b><small>${esc(r.Source)}</small></td><td>${esc(flDevName(r))}<small>${esc(r.AddedBy)}</small></td>
          <td><span class="num">${esc(flT(r.AddedAt))}</span><small>${esc(flAgo(r.AddedAt))}</small></td><td>${esc(r.VendorName) || '—'}<small class="num">${esc(r.VendorVAT)}</small></td>
          <td class="num">${esc(r.InvoiceNo) || '—'}</td><td class="num"><b>${flMoney(r.Amount) || '—'}</b></td><td>${r.InvID ? `<b class="num">${esc(idT(r.InvID))}</b>` : '<small>يظهر بعد الحفظ</small>'}</td>
          <td>${flChip(r)}${r.StatusNote && (r.Status === 'deleted' || r.Status === 'dup') ? `<small>${esc(r.StatusNote)}</small>` : ''}</td>
          <td>${r.FileUrl ? `<a href="${esc(r.FileUrl)}" target="_blank" rel="noopener">📄 فتح</a>` : '—'}</td></tr>`).join('')}</tbody></table></div>`
      : `<div class="flcards">${L.map(r => `<button type="button" class="flcd${r.stuck ? ' stk' : ''}" data-flr="${esc(r.FileLogID)}"><span class="r1"><b>${esc(r.VendorName) || 'مورد غير معروف'}</b><span>${flChip(r)}</span></span>
          <span class="r2"><span>InvID: ${r.InvID ? `<b class="num">${esc(idT(r.InvID))}</b>` : '—'}</span><span>رقم: <span class="num">${esc(r.InvoiceNo) || '—'}</span></span><b class="num">${flMoney(r.Amount) || '—'}</b></span>
          <small>${esc(flDevName(r))} · ${esc(flT(r.AddedAt))} · ${esc(r.FileName)}</small></button>`).join('')}</div>`;
    flB().innerHTML = `<p class="tnote">كل ملف أُضيف من أي جهاز منذ تفعيل السجل، وحالته الآن بالنسبة للإقرار. قراءة فقط، والسطر يبقى بعد مسح الفاتورة من الجهاز. <button type="button" class="linkb" data-fl="re">↻ تحديث</button></p>
      ${fl.err ? `<p class="refwarn">⚠ ${esc(fl.err)}</p>` : ''}
      ${stuck.length ? `<div class="flal" role="status"><span><b>⚠ ${stuck.length} ${stuck.length === 1 ? 'ملف عالق' : 'ملفات عالقة'} أكثر من 7 أيام:</b> ${Object.keys(byDev).map(k => esc(k) + ' (' + byDev[k] + ')').join('، ')}. افتح التطبيق على ذلك الجهاز لإكمالها.</span><button type="button" data-flk="stuck">اعرضها</button></div>` : ''}
      <div class="flkp" role="group" aria-label="تصفية حسب الحالة">${kp.map(([k, t, n]) => `<button type="button" data-flk="${k}" aria-pressed="${F.st === k}"${k === 'stuck' && n ? ' class="bad"' : ''}><b>${n}</b><span>${esc(t)}</span></button>`).join('')}</div>
      ${devIds.length ? `<div class="fldv" role="group" aria-label="الأجهزة">${devIds.map(id => { const mine = R.filter(r => r.DeviceID === id), st = mine.filter(r => r.stuck).length, on = mine.filter(r => r.Status === 'review' || r.Status === 'approved' || r.Status === 'dup').length, d = fl.devs.find(z => z.id === id || z.flid === id), me = (flDev() || {}).id === id;
        return `<button type="button" data-fld="${esc(id)}" aria-pressed="${F.dev === id}"${st ? ' class="bad"' : ''}><b>${esc(flDevName(mine[0]))}${me ? ' (هذا الجهاز)' : ''}</b><small>${d && d.at ? 'آخر اتصال ' + esc(flAgo(d.at)) : esc(mine[0].AddedBy || '')}${d && d.inv ? ' · آخر جرد ' + esc(flAgo(d.inv)) : ' · لم يُجرد بعد'}</small><span>${mine.length} ملف · على الجهاز ${on}${st ? ` · <b>⚠ ${st} عالقة</b>` : ''}</span></button>`; }).join('')}</div>` : ''}
      <div class="flf"><input type="search" id="flQ" value="${esc(F.q)}" placeholder="🔎 بحث: InvID، رقم الفاتورة، المورد، الرقم الضريبي، اسم الملف" aria-label="بحث">
        <select id="flDev" aria-label="الجهاز">${opt('', 'كل الأجهزة', F.dev)}${devIds.map(id => opt(id, flDevName(R.find(r => r.DeviceID === id)), F.dev)).join('')}</select>
        <select id="flSt" aria-label="الحالة">${opt('', 'كل الحالات', F.st)}${opt('stuck', '⚠ عالقة أكثر من 7 أيام', F.st)}${Object.keys(FLST).map(k => opt(k, FLST[k][0], F.st)).join('')}</select>
        <select id="flVen" aria-label="المورد">${opt('', 'كل الموردين', F.ven)}${vens.map(v => opt(v, v, F.ven)).join('')}</select>
        <select id="flQt" aria-label="الربع">${opt('', 'كل الأرباع', F.qt)}${qs.map(q => opt(q, q, F.qt)).join('')}</select></div>
      <p class="flcn"><span>${L.length} من ${R.length} ملف · مجموع المبالغ (دون المحذوفة والمكررة): <b class="num">${flMoney(sum) || '0.00'}</b></span>${Object.values(F).some(Boolean) ? '<button type="button" data-fl="clr">✕ مسح الفلاتر</button>' : ''}</p>
      ${body}<div class="vdb"><button type="button" data-fl="x">إغلاق</button></div>`;
  }
  function flHist(r) {
    const h = [[r.AddedAt, `أُضيف من ${flDevName(r)} (${r.Source || 'ملف'}) بواسطة ${r.AddedBy || ''}`]];
    if (r.InvID) h.push([r.Status === 'saved' ? r.UpdatedAt : '', `☁ حُفظت في الإقرار برقم InvID ${idT(r.InvID)}${r.FileUrl ? ' ونُقل الملف إلى Drive' : ''}`]);
    if (r.Status === 'dup') h.push([r.UpdatedAt, '♻ لم تُرفع: ' + (r.StatusNote || 'مكررة'), 1]);
    if (r.Status === 'moved') h.push([r.UpdatedAt, '🚚 ' + (r.StatusNote || 'رُحِّلت مع إقفال الربع')]);
    if (r.Status === 'deleted') h.push([r.gone ? '' : r.UpdatedAt, '🗑 ' + (r.StatusNote || 'حُذفت'), 1]);
    if (r.Status === 'approved') h.push([r.UpdatedAt, '✓ اعتُمدت وتنتظر الرفع' + (r.StatusNote ? ': ' + r.StatusNote : '')]);
    if (r.stuck) h.push([new Date().toISOString(), `⚠ ما زالت على ${flDevName(r)} ${flAgo(r.AddedAt)}`, 1]);
    return h;
  }
  function flDetail(id) {
    const r = (fl.rows || []).find(z => z.FileLogID === id); if (!r) { fl.cur = null; flDraw(); return; }
    const here = list.some(x => x.id === r.FileLogID), d = fl.devs.find(z => z.id === r.DeviceID);
    const box = r.stuck && !here ? `<p class="refwarn"><b>هذا الملف موجود على «${esc(flDevName(r))}» فقط.</b>${d && d.at ? ' آخر اتصال للجهاز ' + esc(flAgo(d.at)) + '.' : ''} افتح التطبيق عليه ليكمل ${r.Status === 'approved' ? 'الرفع.' : 'المراجعة والاعتماد.'}</p>`
      : r.StatusNote && r.Status !== 'deleted' ? `<p class="tnote">${esc(r.StatusNote)}</p>` : '';
    const kv = [['InvID', r.InvID ? idT(r.InvID) : '—'], ['الملف', r.FileName], ['الجهاز', flDevName(r) + (r.AddedBy ? ' · ' + r.AddedBy : '')], ['وقت الإضافة', flT(r.AddedAt)], ['المورد', r.VendorName || '—'], ['الرقم الضريبي', r.VendorVAT || '—'], ['رقم الفاتورة', r.InvoiceNo || '—'], ['تاريخ الفاتورة', r.InvDate || '—'], ['المبلغ', flMoney(r.Amount) || '—'], ['الربع', r.Quarter || '—']];
    flB().innerHTML = `<p><button type="button" data-fl="back">→ رجوع إلى السجل</button></p><h3 class="flh">${esc(r.VendorName || 'مورد غير معروف')}</h3><p>${flChip(r)}</p>${box}
      <dl class="flkv">${kv.map(([k, v]) => `<dt>${k}</dt><dd>${esc(v)}</dd>`).join('')}</dl>
      <h4>تاريخ الملف</h4><ol class="fltl">${flHist(r).map(([t, s, x]) => `<li${x ? ' class="x"' : ''}>${t ? `<time>${esc(flT(t))}</time>` : ''}${esc(s)}</li>`).join('')}</ol>
      <div class="vdb">${here ? `<button type="button" class="primary" data-flo="${esc(r.FileLogID)}">🧾 افتحها للمراجعة</button>` : ''}${r.FileUrl ? `<a class="btn" href="${esc(r.FileUrl)}" target="_blank" rel="noopener">📄 فتح الملف في Drive</a>` : ''}<button type="button" data-fl="back">رجوع</button></div>`;
    flB().scrollTop = 0; $('flDlg').scrollTop = 0;
  }
  $('flDlg').addEventListener('click', e => {
    const b = e.target.closest('button'); if (!b) return; const F = fl.f;
    if (b.dataset.fl === 'x') { $('flDlg').close(); return; }
    if (b.dataset.fl === 're') { b.disabled = true; flLoad(); return; }
    if (b.dataset.fl === 'clr') { fl.f = { q: '', dev: '', st: '', ven: '', qt: '' }; flDraw(); return; }
    if (b.dataset.fl === 'back') { fl.cur = null; flDraw(); return; }
    if (b.dataset.flk != null) { F.st = F.st === b.dataset.flk ? '' : b.dataset.flk; flDraw(); return; }
    if (b.dataset.fld) { F.dev = F.dev === b.dataset.fld ? '' : b.dataset.fld; flDraw(); return; }
    if (b.dataset.flo) { $('flDlg').close(); revGo(b.dataset.flo); return; }
    if (b.dataset.flr) { fl.cur = b.dataset.flr; flDraw(); }
  });
  $('flDlg').addEventListener('click', e => { if (e.target.closest('a')) return; const t = e.target.closest('tr[data-flr]'); if (t) { fl.cur = t.dataset.flr; flDraw(); } });
  $('flDlg').addEventListener('input', e => { if (e.target.id === 'flQ') { fl.f.q = e.target.value.trim(); clearTimeout(flDraw.t); flDraw.t = setTimeout(() => { const p = e.target.selectionStart; flDraw(); const q = $('flQ'); if (q) { q.focus(); try { q.setSelectionRange(p, p); } catch { } } }, 250); } });
  $('flDlg').addEventListener('change', e => { const k = { flDev: 'dev', flSt: 'st', flVen: 'ven', flQt: 'qt' }[e.target.id]; if (k) { fl.f[k] = e.target.value; flDraw(); } });
  // نسخة السجل لربع الإقفال (ورقة ثانية في ملف Excel للربع)
  async function flXlsRows(q) {
    try { const j = await gsPost({ action: 'flogList' }, { ms: 90000 }); if (!j || !j.ok || !j.rows) return null;
      const H = ['FileName', 'Source', 'DeviceName', 'AddedBy', 'AddedAt', 'VendorName', 'VendorVAT', 'InvoiceNo', 'InvDate', 'Amount', 'InvID', 'Status', 'StatusNote', 'FileUrl', 'Quarter'];
      const rows = j.rows.filter(r => r.Quarter === q).map(r => H.map(h => h === 'AddedAt' ? flT(r[h]) : h === 'Status' ? ((FLST[r[h]] || [r[h]])[0]) : h === 'Amount' && r[h] !== '' && !isNaN(+r[h]) ? { n: +r[h], s: 0 } : String(r[h] ?? '')));
      return rows.length ? { name: 'سجل الملفات', rows: [H, ...rows], widths: H.map(h => /Name|Note|Url|Vendor/.test(h) ? 28 : 14) } : null; } catch { return null; }
  }
  // ---------- «⋯ المزيد» في الأعلى: تحديث المنتجات والموردين، ترتيب أعمدة الإقرار، تصدير الإقرار إلى Excel، الإعدادات ----------
  function mrShow(on) { const m = $('nvMoreM'), b = $('nvMoreB'); m.hidden = !on; b.setAttribute('aria-expanded', String(on)); if (on) { const f = m.querySelector('button'); if (f) f.focus(); } }
  $('nvMoreB').onclick = e => { e.stopPropagation(); mrShow($('nvMoreM').hidden); };
  document.addEventListener('click', e => { if (!$('nvMoreM').hidden && !e.target.closest('.nvmore')) mrShow(false); });
  $('nvMoreM').addEventListener('keydown', e => { if (e.key === 'Escape') { mrShow(false); $('nvMoreB').focus(); return; }
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return; e.preventDefault(); const a = [...$('nvMoreM').querySelectorAll('button')], i = a.indexOf(document.activeElement); a[(i + (e.key === 'ArrowDown' ? 1 : a.length - 1)) % a.length].focus(); });
  $('nvMoreM').addEventListener('click', e => { const b = e.target.closest('[data-mr]'); if (!b) return; mrShow(false); const k = b.dataset.mr;
    if (k === 'set') { setGate(setHub); return; }
    if (k === 'tr') { setGate(xpOpen); return; }
    if (k === 'wipe') { setGate(wpOpen); return; }
    if (k === 'flog') { flOpen(); return; }
    if (k === 'tpl') { showTab('z'); return; }
    if (k === 'cols' || k === 'xls') { icOpen(); return; }
  });
  const SPD_N = { boot: 'فتح التطبيق', tabData: 'تحميل تبويب الإقرار', invSet: 'حفظ تعديل (فاتورة واحدة)', invSetMany: 'حفظ تعديلات الإقرار (دفعة)', fiApprove: 'رفع فاتورة', fiApproveMany: 'رفع دفعة فواتير', declFile: 'معاينة ملف', invCheck: 'التحقق في الإقرار', invAddMany: 'إدخال يدوي', sup: 'قائمة الموردين', projects: 'قائمة المشاريع', zonesGet: 'القوالب', prodLists: 'المنتجات' };
  function spdOpen() {
    let L = []; try { L = JSON.parse(localStorage.getItem(SPDK) || '[]'); } catch { }
    const g = {}; L.forEach(([at, a, ms, sm, n]) => { const o = g[a] = g[a] || { c: 0, ms: 0, sm: 0, smc: 0, n: 0, max: 0, last: 0 }; o.c++; o.ms += ms; o.n += n || 1; o.max = Math.max(o.max, ms); o.last = Math.max(o.last, at); if (sm != null) { o.sm += sm; o.smc++; } });
    const s = v => (v / 1000).toFixed(1) + ' ث', rows = Object.keys(g).sort((a, b) => g[b].ms / g[b].c - g[a].ms / g[a].c).map(a => { const o = g[a];
      return `<tr><td>${esc(SPD_N[a] || a)}</td><td>${o.c}</td><td><b>${s(o.ms / o.c)}</b></td><td>${o.smc ? s(o.sm / o.smc) : '—'}</td><td>${o.n > o.c ? s(o.ms / o.n) : '—'}</td><td>${s(o.max)}</td></tr>`; }).join('');
    const d = $('spdDlg'); $('spdB').innerHTML = L.length ? `<p class="note">آخر ${L.length} طلب من هذا الجهاز إلى الإقرار. «على الخادم» = وقت عمل كود الإقرار نفسه، والباقي إنترنت وتشغيل Google.</p>
      <div style="overflow-x:auto"><table class="spdt"><thead><tr><th>العملية</th><th>عدد المرات</th><th>متوسط الوقت</th><th>على الخادم</th><th>لكل فاتورة</th><th>الأبطأ</th></tr></thead><tbody>${rows}</tbody></table></div>
      <div class="vdb"><button type="button" id="spdClr">مسح القياسات</button><form method="dialog"><button>إغلاق</button></form></div>`
      : '<p class="note">لا توجد قياسات بعد. استعمل التطبيق قليلًا ثم ارجع هنا.</p><div class="vdb"><form method="dialog"><button>إغلاق</button></form></div>';
    const c = $('spdClr'); if (c) c.onclick = () => { try { localStorage.removeItem(SPDK); } catch { } spdOpen(); };
    if (!d.open) d.showModal();
  } // بند واحد للتصدير: الأعمدة وترتيبها ثم التصدير (قرار المستخدم 11 ديسمبر)
  const refOld = e => /غير معروف/.test(e || '') ? PR_OLD : e;
  // ترتيب أعمدة ملف Excel المُصدَّر فقط (قرار المستخدم 10 ديسمبر: ورقة InvoiceT لا تتغير). يُحفظ على هذا الجهاز بأسماء الأعمدة
  const XLK = 'invoice-xls-cols-v1', XLH = 'invoice-xls-hide-v1', ic = { h0: [], a: [], off: new Set(), off0: new Set() }; // XLH: أعمدة لا تُصدَّر (يختارها المستخدم، على هذا الجهاز)
  const xlOff = () => { try { const a = JSON.parse(localStorage.getItem(XLH)); return new Set(Array.isArray(a) ? a : []); } catch { return new Set(); } };
  const xlOrd = () => { try { const a = JSON.parse(localStorage.getItem(XLK)); return Array.isArray(a) ? a : []; } catch { return []; } };
  const xlApply = head => { const o = xlOrd().filter(n => head.includes(n)); return o.concat(head.filter(n => !o.includes(n))); }; // عمود جديد في الإقرار يأتي في آخر الملف
  async function icOpen() {
    if (!GURL || !gs) { toast('اربط التطبيق بالإقرار أولًا'); return; }
    const d = $('icDlg'); $('icB').innerHTML = '<p class="note">⏳ أقرأ أعمدة الإقرار…</p>'; if (!d.open) d.showModal();
    try { const j = await gsPost({ action: 'declXls', headOnly: 1 }, { ms: 60000 }); if (!j || !j.xls) throw new Error(refOld(j && j.error) || PR_OLD); if (!j.ok) throw new Error(j.error);
      ic.nat = j.head.slice(); ic.h0 = xlApply(j.head); ic.a = ic.h0.slice(); ic.off0 = new Set([...xlOff()].filter(n => j.head.includes(n))); ic.off = new Set(ic.off0); icDraw(); }
    catch (e) { $('icB').innerHTML = `<p class="refwarn">⚠ ${esc(e.message)}</p><div class="vdb"><button type="button" id="icX">إغلاق</button></div>`; }
  }
  function icDraw(fk, dir) {
    const sc = ($('icL') || {}).scrollTop || 0; setTimeout(() => { const l = $('icL'); if (l && fk == null) l.scrollTop = sc; }, 0);
    const a = ic.a, n = a.length, on = a.filter(k => !ic.off.has(k)).length, ch = (a.some((k, i) => k !== ic.h0[i]) || ic.off.size !== ic.off0.size || [...ic.off].some(k => !ic.off0.has(k))) && on > 0, nat = a.some((k, i) => k !== ic.nat[i]);
    $('icB').innerHTML = `<p>اختر الأعمدة التي تُصدَّر بالمربع ☑، وحرّك العمود بالأسهم، ثم «⬇ تصدير». يُحفظ الاختيار والترتيب على هذا الجهاز للمرة القادمة، وورقة InvoiceT في الإقرار لا تتغير.</p>
      <div class="icsel"><b>${on} من ${n} عمودًا ستُصدَّر</b><button type="button" id="icAll"${ic.off.size ? '' : ' disabled'}>☑ تحديد الكل</button><button type="button" id="icNone"${on ? '' : ' disabled'}>☐ إلغاء الكل</button></div>${on ? '' : '<p class="refwarn">اختر عمودًا واحدًا على الأقل.</p>'}
      <ol class="icl" id="icL">${a.map((k, i) => `<li class="${k !== ic.h0[i] ? 'mv' : ''}${ic.off.has(k) ? ' icoff' : ''}"><span class="z">${i + 1}</span><label class="icck"><input type="checkbox" data-ick="${i}"${ic.off.has(k) ? '' : ' checked'}><b>${esc(k)}</b></label><button type="button" data-icf="${i}"${i ? '' : ' disabled'} aria-label="${esc(k)} أولًا" title="أولًا">⤒</button><button type="button" data-icu="${i}"${i ? '' : ' disabled'} aria-label="تقديم ${esc(k)}">▲</button><button type="button" data-icd="${i}"${i < n - 1 ? '' : ' disabled'} aria-label="تأخير ${esc(k)}">▼</button><button type="button" data-icl="${i}"${i < n - 1 ? '' : ' disabled'} aria-label="${esc(k)} أخيرًا" title="أخيرًا">⤓</button></li>`).join('')}</ol>
      <p id="icSt" class="icst" role="status" aria-live="polite" hidden></p><div class="vdb icvdb"><button type="button" class="primary" id="icXl"${on ? '' : ' disabled'}>⬇ تصدير إلى Excel</button><button type="button" id="icOk"${ch ? '' : ' disabled'}>💾 حفظ الاختيار فقط</button><button type="button" id="icNat"${nat ? '' : ' disabled'}>ترتيب الإقرار الأصلي</button><button type="button" id="icX">إغلاق</button></div>`;
    if (fk != null) { const i = a.indexOf(fk), li = document.querySelectorAll('#icL li')[i], b = li && (li.querySelector(`[data-ic${dir}]:not([disabled])`) || li.querySelector('button:not([disabled])')); if (b) b.focus(); }
  }
  const icSave = () => { try { localStorage.setItem(XLK, JSON.stringify(ic.a)); localStorage.setItem(XLH, JSON.stringify([...ic.off])); } catch { } ic.h0 = ic.a.slice(); ic.off0 = new Set(ic.off); };
  $('icDlg').addEventListener('change', e => { const c = e.target.closest('[data-ick]'); if (!c) return; const k = ic.a[+c.dataset.ick]; if (c.checked) ic.off.delete(k); else ic.off.add(k); icDraw(); const x = document.querySelector(`[data-ick="${c.dataset.ick}"]`); if (x) x.focus({ preventScroll: true }); });
  $('icDlg').addEventListener('click', e => { const b = e.target.closest('button'); if (!b) return;
    if (b.id === 'icX') { $('icDlg').close(); return; }
    if (b.id === 'icNat') { ic.a = ic.nat.slice(); icDraw(); return; }
    if (b.id === 'icAll') { ic.off.clear(); icDraw(); return; }
    if (b.id === 'icNone') { ic.off = new Set(ic.a); icDraw(); return; }
    if (b.id === 'icOk') { icSave(); icDraw(); icSt('✓ تم الحفظ على هذا الجهاز: ' + ic.a.filter(k => !ic.off.has(k)).length + ' عمودًا بهذا الترتيب. التصدير القادم يستخدمها.', 'ok'); return; }
    if (b.id === 'icXl') { icSave(); icDraw(); icExport(); return; }
    if (b.id === 'icSh') { icShare(); return; }
    const a = ic.a, ds = b.dataset;
    for (const [k, f] of [['icf', () => 0], ['icu', i => i - 1], ['icd', i => i + 1], ['icl', () => a.length - 1]]) if (k in ds) { const i = +ds[k], x = a.splice(i, 1)[0]; a.splice(f(i), 0, x); icDraw(x, k.slice(2)); return; } });
  // حالة الحفظ والتصدير داخل نافذة الأعمدة (الإشعار العادي قد يختفي خلف النافذة على الجوال)
  const icSt = (m, k) => { const e = $('icSt'); if (e) { e.className = 'icst ' + (k || ''); e.innerHTML = m; e.hidden = false; } };
  let icLast = null;
  const IS_IOS = /iP(hone|ad|od)/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  async function icExport() {
    const bs = [...document.querySelectorAll('#icB .vdb button')]; bs.forEach(b => b.disabled = true);
    icSt('⏳ جارٍ تجهيز ملف Excel من الإقرار… قد يستغرق دقيقة', 'busy');
    const r = await declXls(); icDraw();
    if (r && r.ok) { icLast = r; const sh = navigator.canShare && navigator.canShare({ files: [new File([r.blob], r.name, { type: r.blob.type })] });
      icSt(`✓ تم: ${r.rows} فاتورة و${r.cols} عمودًا في الملف «<bdi dir="ltr">${esc(r.name)}</bdi>». ${IS_IOS ? 'في الآيفون والآيباد تجده في تطبيق «الملفات» ← التنزيلات، أو اضغط «حفظ / مشاركة».' : 'تجده في مجلد التنزيلات.'}` + (sh ? '<br><button type="button" id="icSh" class="primary">📤 حفظ / مشاركة الملف</button>' : ''), 'ok'); }
    else icSt('⚠ ' + esc(r && r.error || 'تعذّر التصدير'), 'bad');
  }
  async function icShare() { const r = icLast; if (!r) return; try { await navigator.share({ files: [new File([r.blob], r.name, { type: r.blob.type })], title: r.name }); } catch (e) { if (e && e.name !== 'AbortError') icSt('⚠ تعذّرت المشاركة: ' + esc(e.message || e), 'bad'); } }
  // تصدير الإقرار كاملًا (كل الصفوف وكل الأعمدة) إلى Excel، من الخادم مباشرة
  let xlBusy = false;
  async function declXls(opt) { opt = opt || {};
    if (xlBusy) { toast('⏳ التصدير جارٍ…'); return { ok: false, error: 'التصدير جارٍ' }; } if (!GURL || !gs) { toast('اربط التطبيق بالإقرار أولًا'); return { ok: false, error: 'اربط التطبيق بالإقرار أولًا' }; }
    xlBusy = true; toast('⏳ جارٍ تجهيز ملف Excel من الإقرار…');
    try { const j = await gsPost({ action: 'declXls', raw: opt.raw ? 1 : 0 }, { ms: 180000 });
      if (!j || !j.xls) throw new Error(refOld(j && j.error) || PR_OLD);
      if (opt.q) { const di = j.head.indexOf('InvDate'), qOf = v => { const t = String(v && typeof v === 'object' && 'd' in v ? v.d : v == null ? '' : v), m = /^(\d{4})[-/](\d{1,2})/.exec(t); return m ? 'Q' + Math.ceil(+m[2] / 3) + '-' + m[1] : ''; }; j.rows = di < 0 ? [] : j.rows.filter(r => qOf(r[di]) === opt.q); } // نسخة Excel من InvoiceT لربع الترحيل فقط (قبل المسح)
      if (!j.rows.length) { if (!opt.q) toast('لا توجد فواتير في الإقرار'); return { ok: false, none: 1, error: opt.q ? 'لا توجد فواتير لهذا الربع في الإقرار' : 'لا توجد فواتير في الإقرار' }; }
      const ser = s => { const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s); return m ? (Date.UTC(+m[1], m[2] - 1, +m[3]) - Date.UTC(1899, 11, 30)) / 864e5 : null; };
      const cell = (v, k) => { if (v == null || v === '') return '';
        if (typeof v === 'object' && 'd' in v) { const n = ser(v.d); return n != null ? { n, s: 3 } : v.d; }
        if (k === 'vat' || k === 's') return String(v);
        if (k === 'n') return typeof v === 'number' ? { n: v, s: 0 } : String(v);
        return v; };
      const off = opt.raw ? new Set() : xlOff(); let ord = opt.raw ? j.head.map((_, i) => i) : xlApply(j.head).filter(n => !off.has(n)).map(n => j.head.indexOf(n)); if (!ord.length) ord = j.head.map((_, i) => i); // الأعمدة المختارة فقط // ترتيب الأعمدة المحفوظ («⇅ إعادة ترتيب أعمدة الإقرار»)
      const body = j.rows.map(r => ord.map(i => cell(r[i], j.kinds[i]))); j.head = ord.map(i => j.head[i]); j.kinds = ord.map(i => j.kinds[i]);
      const widths = j.head.map((h, i) => j.kinds[i] === 'vat' ? 18 : /اسم|note|ملاحظ|file|url|doc/i.test(h) ? 30 : Math.min(28, Math.max(10, String(h).length + 2)));
      const shs = [{ name: opt.sheet || 'الإقرار', rows: [j.head, ...body], widths }]; if (opt.q && opt.flog) { const lg = await flXlsRows(opt.q); if (lg) shs.push(lg); } // 🗂 نسخة سجل الملفات للربع
      const blob = X.xlsx(shs), name = opt.name || `الإقرار-كامل-${new Date().toISOString().slice(0, 10)}.xlsx`; if (!opt.noDl) download(blob, name);
      if (!opt.noDl) toast(`✓ تم تنزيل ملف Excel: ${body.length} فاتورة و${j.head.length} عمودًا`); return { ok: true, blob, name, rows: body.length, cols: j.head.length };
    } catch (e) { toast('⚠ تعذّر التصدير: ' + e.message); return { ok: false, error: 'تعذّر التصدير: ' + e.message }; } finally { xlBusy = false; }
  }
  // ---------- «🏁 إقفال الربع وترحيله إلى سجل المصاريف»: فواتير ربع تختاره ← ExpensesT (إضافة فقط)، بعد نسخة احتياطية سليمة. الترحيل على الخادم في الخلفية ----------
  const xp = { q: '', auto: null, info: null, plan: null, job: null, poll: 0, pumping: false, min: false, hide: '' };
  const xpB = () => $('xpB'), xpId = v => `<bdi dir="ltr">${esc(v == null ? '' : v)}</bdi>`;
  const qLbl = q => { const m = /^Q(\d)-(\d{4})$/.exec(q || ''); return m ? `الربع ${m[1]} · ${m[2]}` : esc(q || ''); };
  const xpWait = ms => new Promise(ok => setTimeout(ok, ms));
  const xpErr = (m, more) => { xpB().innerHTML = `<p class="refwarn">⚠ ${esc(m)}</p><div class="vdb">${more || ''}<button type="button" id="xpX">إغلاق</button></div>`; };
  const xpList = (t, arr, total, f, cls) => total ? `<details class="refd ${cls || ''}"${cls ? ' open' : ''}><summary>${esc(t)} (${total})</summary><ul>${arr.map(f).join('')}${total > arr.length ? `<li>… و${total - arr.length} أخرى (كلها في ورقة «سجل النقل» بالإقرار)</li>` : ''}</ul></details>` : '';
  const xpClashL = c => `<li><b>${esc(c.k || '')} ${xpId(c.id)}</b>: في الإقرار «${esc(c.here)}»، وفي ExpensesT «${esc(c.there)}»</li>`;
  const xpDupL = d => `<li>${xpId(d.id)} ${esc(d.sup)} ${xpId(d.vat)} رقم الفاتورة ${xpId(d.no)} — ${d.twin ? 'مكررة داخل الإقرار مع ' : 'في ExpensesT برقم '}${xpId(d.orig)}</li>`;
  // مراجعة 18 ديسمبر: المُرحَّلة التي لا تطابق حقولها صفها في سجلات المشاريع لا تُمسح من الإقرار
  const xpDiffH = j => j && j.diff && j.diff.length ? `<p class="refwarn">⚠ ${j.diff.length} فاتورة مُرحَّلة لا تطابق صفها في سجلات المشاريع، فلن تُمسح من الإقرار حتى تُصحَّح: ${j.diff.slice(0, 30).map(o => xpId(o.id) + ' (' + esc(o.f.join('، ')) + ')').join('، ')}</p>` : '';
  const xpIdL = d => `<li>${xpId(d.id)} ${esc(d.sup)} رقم الفاتورة ${xpId(d.no)} — هذا الرقم في ExpensesT لفاتورة أخرى${d.orig ? ' (' + esc(d.orig) + ')' : ''}</li>`;
  const xpBlkL = b => `<li>${xpId(b.id)} ${esc(b.sup)} رقم الفاتورة ${xpId(b.no)}: ${esc(b.why)}</li>`;
  const xpRmL = a => `<li>${esc(a.k || '')} «${esc(a.label)}»: ${xpId(a.id)} في الإقرار ← ${xpId(a.to)} في ExpensesT</li>`;
  // جدول الفروق بين الملفين لكل سجل متعارض (قرار المستخدم 11 ديسمبر)
  const xpDiffT = (t, arr) => { if (!arr.length) return ''; const rows = arr.map(c => { const f = c.f && c.f.length ? c.f : [['', c.here, c.there]];
      return f.map((x, i) => `<tr>${i ? '' : `<td rowspan="${f.length}"><b>${esc(c.k || '')} ${xpId(c.id)}</b></td>`}<td><bdi dir="ltr">${esc(x[0])}</bdi></td><td${x[1] !== x[2] ? ' class="xpd"' : ''}>${esc(x[1])}</td><td${x[1] !== x[2] ? ' class="xpd"' : ''}>${esc(x[2])}</td></tr>`).join(''); }).join('');
    return `<details class="refd bad" open><summary>${esc(t)} (${arr.length})</summary><div class="xpscroll"><table class="xpmap xpdiff"><thead><tr><th>السجل</th><th>الحقل</th><th>في الإقرار</th><th>في ExpensesT</th></tr></thead><tbody>${rows}</tbody></table></div></details>`; };
  const xpWarnL = w => `<li>${xpId(w.id)} ${esc(w.sup)} رقم الفاتورة ${xpId(w.no)}: ${esc(w.why)}</li>`;
  const XP_STEPS = [['📅', 'الربع'], ['🔍', 'الفحص'], ['💾', 'النسخة الاحتياطية'], ['🚚', 'الترحيل'], ['🗑️', 'مسح المُرحَّلة'], ['✅', 'النتيجة']];
  const xpPath = (n, skip) => `<ol class="xppath" aria-label="خطوات الترحيل">${XP_STEPS.map((x, i) => i === skip ? `<li class="skip"><span class="c" aria-hidden="true">—</span><span class="t">${x[1]}: لم يتم</span></li>` : `<li class="${i < n ? 'done' : i === n ? 'on' : ''}"${i === n ? ' aria-current="step"' : ''}><span class="c" aria-hidden="true">${i < n ? '✓' : x[0]}</span><span class="t">${x[1]}</span></li>`).join('')}</ol>`;
  const xpHero = (ic, t, p) => `<div class="xphero"><span class="big" aria-hidden="true">${ic}</span><div><h3>${t}</h3>${p ? `<p class="tnote">${p}</p>` : ''}</div></div>`;
  async function xpOpen() { if (!GURL || !gs) { toast('اربط التطبيق بالإقرار أولًا'); return; } const d = $('xpDlg'); if (!d.open) d.showModal(); xpLoad(); }
  // قرار المستخدم 12 ديسمبر: لا يُقفل ربع (ترحيل ومسح) قبل انتهائه؛ قبل ذلك يبقى متاحًا للمراجعة والتعديل فقط
  const qEnd = q => { const m = /^Q([1-4])-(\d{4})$/.exec(q || ''); return m ? new Date(+m[2], +m[1] * 3, 1) : null; }; // أول يوم بعد الربع
  const qOpen = q => { const e = qEnd(q); return !!e && Date.now() < e.getTime(); };
  const qLastDay = q => { const e = qEnd(q); if (!e) return ''; const d = new Date(e.getTime() - 86400000); return d.getDate() + '/' + (d.getMonth() + 1) + '/' + d.getFullYear(); };
  async function xpLoad() {
    xpB().innerHTML = '<p class="note">⏳ أقرأ أرباع الإقرار…</p>';
    try { const j = await gsPost({ action: 'trInfo' }, { ms: 90000 }); if (!j || !j.tr) throw new Error(refOld(j && j.error) || PR_OLD); if (!j.ok) throw new Error(j.error);
      xp.info = j; xpSet(j.job);
      if (!j.exp.set) { xpErr('لم يُحدَّد ملف سجلات المشاريع (ExpensesT) بعد. حدّده من «⋯ المزيد» ← «🔄 تحديث بيانات المنتجات والموردين» ← «تغيير ملف ExpensesT».'); return; }
      if (xp.q && !j.quarters.some(q => q.q === xp.q && q.n > q.t && !qOpen(q.q))) xp.q = '';
      if (!xp.q) { const k = q => { const m = /^Q(\d)-(\d{4})$/.exec(q.q) || [0, 9, 9999]; return +m[2] * 10 + +m[1]; }; const o = j.quarters.filter(q => q.n > q.t && !qOpen(q.q)).sort((a, b) => k(a) - k(b))[0]; if (o) xp.q = o.q; } // الأقدم أولًا
      xpDraw1();
    } catch (e) { xpErr(e.message, '<button type="button" id="xpAgain">إعادة المحاولة</button>'); }
  }
  function xpDraw1() {
    const j = xp.info, J = xp.job, run = J && J.st === 'run';
    xpB().innerHTML = xpPath(0) + xpHero('📅', 'اختر ربع السنة', `حسب تاريخ الفاتورة. يُرحَّل إلى <b>${esc(j.exp.name)}</b> مع الموردين والمنتجات والروابط الجديدة. إضافة فقط: لا يُعدَّل ولا يُحذف فيه أي صف.`) + `
      ${run ? `<p class="refwarn">⏳ يوجد ترحيل جارٍ الآن (${qLbl(J.q)}): ${J.done} من ${J.total}. تابعه في المربع الصغير أسفل الشاشة.</p>` : ''}
      ${J && (J.st === 'err' || J.st === 'stopped') ? `<p class="refwarn">⚠ آخر ترحيل (${qLbl(J.q)}) ${J.st === 'err' ? 'توقف بخطأ' : 'أُوقف'} بعد ${J.done} من ${J.total}${J.err ? ': ' + esc(J.err) : ''}. ما رُحِّل محفوظ ومُعلَّم، وإعادة ترحيل نفس الربع تكمل الباقي.</p>` : ''}
      <div class="xpqs" role="group" aria-label="ربع السنة">${j.quarters.length ? j.quarters.map(q => { const left = q.n - q.t, op = qOpen(q.q); return `<button type="button" class="xpq" data-xpq="${esc(q.q)}" aria-pressed="${xp.q === q.q}"${left && !op ? '' : ' disabled'}><b>${qLbl(q.q)}</b><span>${op ? '🔒 مفتوح للمراجعة والتعديل · يُقفل بعد ' + qLastDay(q.q) : left ? left + ' فاتورة لم تُرحَّل' : '✓ رُحِّل كاملًا'}</span><small>${q.n} فاتورة${q.t ? ' · رُحِّل ' + q.t + (q.last ? ' (آخر ترحيل ' + esc(q.last) + ')' : '') : ''}</small></button>`; }).join('') : '<p class="note">لا توجد فواتير في الإقرار.</p>'}</div>
      ${j.quarters.some(q => qOpen(q.q)) ? `<p class="tnote">🔒 لا يُقفل ربع قبل انتهاء تاريخه: الربع الحالي متاح للمراجعة والتعديل في تبويب الإقرار، والإقفال (الترحيل والمسح) يُتاح بعد آخر يوم فيه.</p>` : ''}
      ${j.noDate ? `<p class="tnote">${j.noDate} فاتورة بلا تاريخ لا تظهر في أي ربع، فلا تُرحَّل.</p>` : ''}
      ${xp.q && !run ? `<div class="xpauto"><p class="tnote">▶ عند الضغط تعمل كل الخطوات تلقائيًا وترى التقدم هنا: الفحص (يُكتب كل عمود من العمود الذي له نفس الاسم)، نسخة احتياطية من ExpensesT والتحقق منها، الترحيل، ثم مسح ما تأكدنا من وجوده في ExpensesT من الإقرار (بعد نسخة احتياطية من الإقرار). يتوقف عند أي مشكلة ويعرضها.</p>
        <label class="xpdel"><input type="checkbox" id="xpXlsOn"${xp.xlsOff ? '' : ' checked'}> عمل نسخة Excel من ورقة InvoiceT لهذا الربع، بترتيب الأعمدة الذي حددته (قبل المسح)</label>
        <label class="xpdel"><input type="checkbox" id="xpDelOn"${xp.delOff ? '' : ' checked'}> مسح الفواتير المُرحَّلة من الإقرار بعد التأكد من وجودها في ExpensesT</label>
        <label class="f" id="xpCodeW"${xp.delOff ? ' hidden' : ''}><span>رمز المسح (يُطلب مرة واحدة هنا)</span><input id="xpCode0" inputmode="numeric" autocomplete="off" placeholder="الرمز"></label></div>` : ''}
      <div class="vdb"><button type="button" class="primary" id="xpAuto"${xp.q && !run ? '' : ' disabled'}>▶ ابدأ الترحيل التلقائي</button>${J && J.st !== 'run' ? '<button type="button" id="xpLast">نتيجة آخر ترحيل</button>' : ''}<button type="button" id="xpX">إغلاق</button></div>`;
  }
  async function xpCheck() {
    xpB().innerHTML = (xp.auto ? xpPath(1) + XP_WORK : '') + `<p class="note">⏳ أقرأ ExpensesT والإقرار وأقارن ${qLbl(xp.q)}… (قراءة فقط، لا يتغير شيء الآن)</p>`;
    try { const j = await gsPost({ action: 'trCheck', q: xp.q }, { ms: 300000 }); if (!j || !j.tr) throw new Error(refOld(j && j.error) || PR_OLD); if (!j.ok) throw new Error(j.error);
      xp.plan = j; if (xp.auto) { xpAutoAfterCheck(j); return; } xpDraw2(j); } catch (e) { xp.auto = null; xpErr(e.message, '<button type="button" id="xpBack">رجوع</button>'); }
  }
  function xpDraw2(j) {
    const nRef = j.sup.add + j.prod.add + j.link.add, n = j.inv + j.already, err = [j.sup.error, j.prod.error, j.link.error].filter(Boolean);
    const clash = [].concat(j.sup.clash.map(c => Object.assign({ k: 'مورد' }, c)), j.prod.clash.map(c => Object.assign({ k: 'منتج' }, c)), j.link.clash.map(c => Object.assign({ k: 'ربط' }, c)));
    const adds = [].concat(j.sup.addL.map(a => 'مورد ' + a.id + ': ' + a.label), j.prod.addL.map(a => 'منتج ' + a.id + ': ' + a.label), j.link.addL.map(a => 'ربط ' + a.id + ': ' + a.label));
    xpB().innerHTML = xpPath(1) + xpHero('🔍', 'فحص ' + qLbl(j.q), `إلى <b>${esc(j.exp)}</b>. قراءة فقط من الملفين: لم يتغير شيء بعد.`) + `
      <div class="xpk"><div class="ok"><b>${n}</b><span>فاتورة ستُرحَّل</span></div>${j.nBlk ? `<div class="bad"><b>${j.nBlk}</b><span>لن تُرحَّل بسبب خطأ</span></div>` : ''}<div class="sk"><b>${j.nDup + j.nIdClash}</b><span>لن تُرحَّل (مكررة أو رقمها مستخدم)</span></div><div><b>${j.sup.add}</b><span>مورد جديد</span></div><div><b>${j.prod.add}</b><span>منتج جديد</span></div><div><b>${j.link.add}</b><span>ربط جديد</span></div>${clash.length ? `<div class="bad"><b>${clash.length}</b><span>سجل متعارض: لن يُنقل</span></div>` : ''}</div>
      ${err.length ? `<p class="refwarn">${esc(err.join('، '))}</p>` : ''}
      ${j.done ? `<p class="tnote">${j.done} فاتورة من هذا الربع رُحِّلت سابقًا.</p>` : ''}${j.already ? `<p class="tnote">${j.already} فاتورة موجودة في ExpensesT بنفس InvID ونفس المورد ورقم الفاتورة: تُعلَّم مُرحَّلة دون إضافتها مرة ثانية.</p>` : ''}
      ${xpDiffT('⚠️ تعارض بين الإقرار و ExpensesT: لا يُضاف، ولا تُرحَّل فواتيره', clash.filter(c => c.k !== 'ربط'))}
      ${xpList('⛔ موردون بلا رقم ضريبي صحيح: لا تُرحَّل فواتيرهم', (j.sup.badVat || []).map(b => ({ k: 'مورد', id: b.id, label: b.label })), (j.sup.badVat || []).length, b => `<li>${xpId(b.id)} ${esc(b.label)}</li>`, 'bad')}
      ${xpList('⛔ فواتير لن تُرحَّل بسبب خطأ: تصبح «غير معتمدة» وعليها رسالة السبب في تبويب الإقرار', j.blk || [], j.nBlk || 0, xpBlkL, 'bad')}
      ${xpList('♻️ موجودة في ExpensesT برقم آخر: لا تُضاف، وتُرحَّل فواتيرها برقم ExpensesT، ويتغير رقمها في الإقرار', [].concat((j.sup.rm || []).map(a => Object.assign({ k: 'مورد' }, a)), (j.prod.rm || []).map(a => Object.assign({ k: 'منتج' }, a))), (j.sup.rm || []).length + (j.prod.rm || []).length, xpRmL, 'sk')}
      ${xpList('روابط لن تُرحَّل', clash.filter(c => c.k === 'ربط'), clash.filter(c => c.k === 'ربط').length, xpClashL)}
      ${xpList('مكررة (نفس الرقم الضريبي للمورد ونفس رقم الفاتورة): تبقى في الإقرار ولا تُرحَّل', j.dup, j.nDup, xpDupL, 'sk')}
      ${xpList('InvID مستخدم في ExpensesT لفاتورة أخرى: لا تُرحَّل', j.idClash, j.nIdClash, xpIdL, 'bad')}
      ${xpList('ما سيُضاف غير الفواتير', adds, nRef, t => `<li>${esc(t)}</li>`)}
      <div class="vdb">${n || nRef || j.nBlk || (j.sup.rm || []).length || (j.prod.rm || []).length ? `<button type="button" class="primary" id="xpCont">${j.nBlk || [].concat(j.sup.clash, j.prod.clash).length ? '▶ ترحيل الباقي رغم ذلك' : '▶ متابعة الترحيل'}</button>` : '<p class="refok">لا يوجد ما يُرحَّل في هذا الربع.</p>'}<button type="button" id="xpBack">رجوع</button><button type="button" id="xpX">إغلاق</button></div>`;
    $('xpDlg').scrollTop = 0;
  }
  // ▶ الترحيل التلقائي (طلب المستخدم 12 ديسمبر): كل الخطوات تعمل وحدها مع إظهار التقدم، ويتوقف عند أي مشكلة. رمز المسح يُطلب مرة واحدة في البداية
  const XP_WORK = '<p class="xpwork" role="status"><span class="xpclock" aria-hidden="true">⏳</span> جاري العمل، أرجو الانتظار</p>';
  const xpBkA = (t, b) => b && b.url ? ` <a href="${esc(b.url)}" target="_blank" rel="noopener">${esc(t)}: «${esc(b.name)}» ↗</a>` : b && b.name ? ` ${esc(t)}: «${esc(b.name)}»` : ''; // طلب المستخدم 12 ديسمبر: رابط للنسخ الاحتياطية فقط (استثناء من «لا روابط إلى الشيت»)
  const xpLogH = () => xp.auto ? xp.auto.log.map(t => `<li>${esc(t)}</li>`).join('') : '';
  async function xpAutoStart() {
    if (qOpen(xp.q)) { toast('لا يُقفل ' + qLbl(xp.q) + ' قبل انتهائه (' + qLastDay(xp.q) + ')'); return; }
    const del = !!($('xpDelOn') || {}).checked, code = ($('xpCode0') || {}).value || '';
    if (del && !(await bdCodeOk(code))) { toast('رمز المسح غير صحيح. اكتبه أو ألغِ خيار المسح'); const c = $('xpCode0'); if (c) c.focus(); const a = $('xpAuto'); if (a) a.disabled = false; return; }
    xp.auto = { del, code, xls: !!($('xpXlsOn') || {}).checked, log: [], st: 'run', job: '' }; xpCheck();
  }
  function xpAutoAfterCheck(j) {
    const err = [j.sup.error, j.prod.error, j.link.error].filter(Boolean), go = j.inv + j.already || j.sup.add + j.prod.add + j.link.add || j.nBlk || (j.sup.rm || []).length || (j.prod.rm || []).length;
    if (err.length || !go) { xp.auto = null; xpDraw2(j); return; } // مشكلة أو لا شيء: يتوقف ويعرض الفحص
    xp.auto.log.push(`✓ الفحص: ${j.inv + j.already} فاتورة ستُرحَّل${j.nBlk ? '، ' + j.nBlk + ' لن تُرحَّل بسبب خطأ' : ''}${j.nDup + j.nIdClash ? '، ' + (j.nDup + j.nIdClash) + ' مكررة أو رقمها مستخدم' : ''}`);
    if (j.nBlk || [].concat(j.sup.clash, j.prod.clash).length) { xpDraw2(j); return; } // قرار المستخدم 12 ديسمبر: عند أي اختلاف يتوقف ويعرض المشكلة
    xpAutoMap();
  }
  // لا خطوة ربط أعمدة (قرار المستخدم 12 ديسمبر): يُكتب كل عمود من العمود الذي له نفس الاسم. إن غاب عمود أساسي أو ورقة: يتوقف ويعرض المشكلة
  async function xpAutoMap() {
    xpB().innerHTML = xpPath(1) + XP_WORK + `<ul class="xpchk">${xpLogH()}<li>⏳ مقارنة أعمدة الملفين…</li></ul>`;
    try { const j = await gsPost({ action: 'trMapGet' }, { ms: 120000 }); if (!j || !j.tr) throw new Error(refOld(j && j.error) || PR_OLD); if (!j.ok) throw new Error(j.error);
      xp.map = j; xp.mapEd = {}; const bad = [];
      j.tabs.forEach(T => { if (T.noSheet) { bad.push(`الورقة ${T.name} غير موجودة في أحد الملفين`); return; } const dl = T.decl.map(d => d.toLowerCase());
        T.cols.forEach(c => { if (!c.t) return; const nat = T.decl.find(d => d.toLowerCase() === c.t.toLowerCase()) || '';
          if (c.locked && !nat) bad.push(`العمود الأساسي ${c.t} موجود في ExpensesT وغير موجود في الإقرار (${T.name})`);
          if (!c.locked && XP_MAP_TABS.some(x => x[0] === T.name) && (c.src || '') !== nat) (xp.mapEd[T.name] = xp.mapEd[T.name] || {})[c.t] = nat; }); });
      if (bad.length) { xp.auto = null; xpErr('⛔ توقف الترحيل: اختلاف في أعمدة الملفين.<ul>' + bad.map(t => `<li>${esc(t)}</li>`).join('') + '</ul>صحّح أسماء الأعمدة ثم أعد المحاولة. لم يتغير شيء.', '<button type="button" id="xpBack">رجوع</button>'); return; }
      if (Object.keys(xp.mapEd).length) await xpMapSave(); // ربط قديم مخصص: يعود إلى «نفس الاسم»
      xp.auto.log.push('✓ الأعمدة: كل عمود من العمود الذي له نفس الاسم'); xpGo();
    } catch (e) { xp.auto = null; xpErr(e.message, '<button type="button" id="xpBack">رجوع</button>'); }
  }
  // الربط سليم: حُفظ مرة، والأوراق موجودة، والأعمدة الأساسية لها مصدر، وكل مصدر ما زال موجودًا في الإقرار
  async function xpAutoClear(J) {
    const A = xp.auto, redraw = () => { if ($('xpDlg').open && $('xpB').dataset.live === J.id) xpDrawDone(J); };
    if (A.xls) { A.st = 'clr'; A.xlsBusy = 1; redraw(); // طلب المستخدم 12 ديسمبر: نسخة Excel من المُرحَّلة قبل المسح (افتراضيًا مع المسح)
      const r = await declXls({ q: J.q, sheet: 'InvoiceT', flog: 1, noDl: 1, name: `الإقرار-InvoiceT-${J.q}-${new Date().toISOString().slice(0, 10)}.xlsx` }); A.xlsBusy = 0;
      if (r && r.ok) { A.xlsR = r; A.log.push(`✓ نسخة Excel من InvoiceT للربع: ${r.rows} فاتورة في الملف «${r.name}»`); }
      else if (r && r.none) A.log.push('— نسخة Excel: لا توجد فواتير لهذا الربع في الإقرار');
      else { A.st = 'end'; A.clr = { err: 'لم تُعمل نسخة Excel (' + (r && r.error || 'خطأ') + ')، فلم يُمسح شيء من الإقرار. أعد المحاولة من «🧹 مسح سجلات من الإقرار»' }; redraw(); return; } }
    if (!A.del) { A.st = 'end'; A.log.push('— مسح المُرحَّلة: لم يُطلب'); redraw(); return; }
    A.st = 'clr'; redraw();
    // التنزيل بعد المسح: على الآيفون قد يقطع حفظُ الملف طلبَ المسح الجاري
    const fin = c => { A.clr = c; A.st = 'end'; if (A.xlsR && !A.xlsDl) { A.xlsDl = 1; try { download(A.xlsR.blob, A.xlsR.name); } catch { } } if (c.ok) A.log.push(`✓ مسح المُرحَّلة: حُذفت ${c.cleared} فاتورة من الإقرار${c.bk ? ' (نسخة الإقرار قبل المسح: «' + c.bk.name + '»)' : ''}`);
      dSt.at = dSt.errAt = 0; tabD.data = null; if (curTab === 'd') loadTab('d', true); xpMenuAt = 0; if ($('xpDlg').open && $('xpB').dataset.live === J.id) xpDrawDone(J); if (c.ok) toast('✅ حُذفت ' + c.cleared + ' فاتورة مُرحَّلة من الإقرار'); };
    // انقطاع الاتصال: تُعاد المحاولة حتى 3 مرات، وفي كل مرة يُعاد العدّ أولًا (إن كان المسح تم فعلًا لا يُمسح شيء مرتين)
    let last = null;
    for (let t = 0; t < 3; t++) { if (t) await xpWait(5000 * t);
      try { let d = null; for (let i = 0; i < 3; i++) { d = await gsPost({ action: 'trClear', dry: 1 }, { ms: 180000 }); if (!(d && (d.busy || d.error && /جارٍ/.test(d.error)))) break; await xpWait(4000); }
        if (!d || !d.tr) throw new Error(refOld(d && d.error) || PR_OLD); if (!d.ok) throw new Error(d.error);
        if (!d.n) { fin({ ok: true, cleared: last ? A.cleared0 || 0 : 0, kept: d.kept }); return; }
        const j = await gsPost({ action: 'trClear', code: A.code, n: d.n }, { ms: 300000, noRetry: true });
        if (j && j.code === 'changed') { last = j; continue; }
        if (!j || !j.tr) throw new Error(refOld(j && j.error) || PR_OLD); if (!j.ok) throw new Error(j.error);
        fin(j); return;
      } catch (e) { last = e; if (!/تعذّر الوصول|انتهت مهلة|رد غير متوقع|مشغول/.test(e.message || '')) break; } }
    fin({ err: 'انقطع الاتصال بالإقرار أثناء المسح (' + ((last && last.message) || 'خطأ') + '). الترحيل تم بنجاح ولم يتأثر؛ امسح الفواتير المُرحَّلة من «⋯ المزيد ← 🧹 مسح سجلات من الإقرار»' });
  }
  // 🔗 ربط الأعمدة (قرار المستخدم 11 ديسمبر): لكل عمود في ExpensesT يُختار عمود الإقرار الذي يُكتب فيه. لا تتغير عناوين الأعمدة ولا ترتيبها في أي من الملفين
  // الفواتير والموردون فقط (المنتجات وروابطها تُرحَّل كما هي: قرار المستخدم)
  const XP_MAP_TABS = [['InvoiceT', '🧾 الفواتير (InvoiceT)'], ['SuppliersT', '🏢 الموردون (SuppliersT)']];
  const xpMapCur = (T, c) => { const e = (xp.mapEd[T.name] || {})[c.t]; return e !== undefined ? e : c.src; };
  function xpMapDraw(msg) {
    const T = xp.map.tabs.find(t => t.name === xp.mapTab) || xp.map.tabs[0], dirty = Object.keys(xp.mapEd).some(k => Object.keys(xp.mapEd[k]).length);
    const used = new Set(T.cols.filter(c => c.t).map(c => xpMapCur(T, c)).filter(Boolean).map(v => v.toLowerCase())), un = T.decl.filter(d => !used.has(d.toLowerCase()));
    const rows = T.cols.map(c => { if (!c.t) return `<tr><td class="z">(عمود بلا عنوان)</td><td>—</td><td></td><td><span class="xpchip none">يبقى فارغًا</span></td></tr>`;
      const v = xpMapCur(T, c), same = v && v.toLowerCase() === c.t.toLowerCase();
      const chip = c.locked ? '<span class="xpchip lock">🔒 أساسي</span>' : !v ? '<span class="xpchip none">يبقى فارغًا</span>' : same ? '<span class="xpchip same">نفس الاسم</span>' : '<span class="xpchip man">اخترته</span>';
      return `<tr><td><bdi dir="ltr">${esc(c.t)}</bdi></td><td>${c.locked ? `<bdi dir="ltr">${esc(v)}</bdi>` : `<select data-xpm="${esc(c.t)}" aria-label="عمود الإقرار الذي يُكتب في ${esc(c.t)}"><option value="">— لا شيء (يبقى فارغًا) —</option>${T.decl.map(d => `<option${v && d.toLowerCase() === v.toLowerCase() ? ' selected' : ''}>${esc(d)}</option>`).join('')}</select>`}</td><td class="xpsv"><bdi>${esc(v ? T.sample[v] || '' : '')}</bdi></td><td>${chip}</td></tr>`; }).join('');
    xpB().innerHTML = xpPath(2) + xpHero('🔗', 'ربط الأعمدة', 'لكل عمود في ExpensesT اختر عمود الإقرار الذي يُكتب فيه. الافتراضي: العمود الذي له نفس الاسم. لا تتغير عناوين الأعمدة ولا ترتيبها في أي من الملفين. الربط محفوظ لكل الأجهزة.')
      + `<div class="xptabs" role="tablist">${XP_MAP_TABS.map(([k, l]) => `<button type="button" role="tab" data-xpt="${k}" aria-selected="${T.name === k}">${l}</button>`).join('')}</div>`
      + (T.noSheet ? '<p class="refwarn">الورقة غير موجودة في أحد الملفين.</p>' : `<div class="xpscroll"><table class="xpmap"><thead><tr><th>العمود في ExpensesT</th><th>يُؤخذ من عمود الإقرار</th><th>مثال (آخر صف في الإقرار)</th><th>الحالة</th></tr></thead><tbody>${rows}</tbody></table></div>`)
      + `<p class="tnote"><b>أعمدة في الإقرار لن تُرحَّل (${un.length}):</b> ${un.map(u => `<bdi dir="ltr" class="xpun">${esc(u)}</bdi>`).join(' ') || '—'}</p>`
      + (msg ? `<p class="${/^⚠/.test(msg) ? 'refwarn' : 'refok'}">${esc(msg)}</p>` : '')
      + `<p class="tnote">التالي: نسخة كاملة من ExpensesT في مجلد «نسخ ExpensesT الاحتياطية» والتحقق أنها مطابقة للأصل، ثم يبدأ الترحيل في الخلفية. إن لم تتطابق النسخة لا يُرحَّل شيء.</p>`
      + `<div class="vdb"><button type="button" class="primary" id="xpGo">${dirty ? '💾 حفظ الربط، ثم ' : ''}التالي: 💾 النسخة الاحتياطية والترحيل</button><button type="button" id="xpMapNat">↺ نفس الاسم للكل</button><button type="button" id="xpBackChk">رجوع</button><button type="button" id="xpX">إغلاق</button></div>`;
  }
  async function xpMapSave() {
    const put = {}; xp.map.tabs.filter(t => XP_MAP_TABS.some(x => x[0] === t.name)).forEach(T => { const m = {}; T.cols.forEach(c => { if (c.t && !c.locked) m[c.t] = xpMapCur(T, c) || ''; }); put[T.name] = m; });
    const j = await gsPost({ action: 'trMapSet', map: put }, { ms: 120000, noRetry: true });
    if (j && j.code === 'pw') throw new Error('🔒 ' + j.error); if (!j || !j.tr) throw new Error(refOld(j && j.error) || PR_OLD); if (!j.ok) throw new Error(j.error);
    xp.map = j; xp.mapEd = {};
  }
  async function xpGo() {
    if (xp.mapEd && Object.keys(xp.mapEd).some(k => Object.keys(xp.mapEd[k]).length) && !xp.auto) { try { await xpMapSave(); } catch (e) { xpMapDraw('⚠ ' + e.message); return; } }
    xpB().innerHTML = xpPath(2) + XP_WORK + xpHero('💾', 'نسخة احتياطية والتحقق', '') + '<ul class="xpchk">' + xpLogH() + '<li>⏳ نسخ ملف ExpensesT كاملًا إلى مجلد النسخ الاحتياطية، ثم مطابقة الأوراق والصفوف والأعمدة وأول وآخر InvID… قد يستغرق دقيقة أو دقيقتين</li></ul>';
    try { const j = await gsPost({ action: 'trStart', q: xp.q }, { ms: 360000, noRetry: true });
      if (j && j.code === 'pw') { $('xpDlg').close(); toast('🔒 ' + j.error); return; }
      if (!j || !j.tr) throw new Error(refOld(j && j.error) || PR_OLD);
      if (!j.ok) { xp.auto = null; if (j.job) xpSet(j.job); xpErr(j.code === 'backup' ? '⛔ ' + j.error : j.error, '<button type="button" id="xpBack">رجوع</button>'); return; }
      xp.hide = ''; const b = j.job.bk || {};
      if (xp.auto) { xp.auto.job = j.job.id; xp.auto.log.push(`✓ النسخة الاحتياطية من ExpensesT سليمة: «${b.name}»`); xpB().dataset.live = j.job.id; xpSet(j.job); xpDrawDone(j.job); return; }
      xpSet(j.job);
      xpB().dataset.live = j.job.id; xpB().innerHTML = xpPath(3) + xpHero('🚚', 'الترحيل في الخلفية', '') + `<p class="refok">✅ النسخة الاحتياطية سليمة: «${esc(b.name)}» (${b.sheets} أوراق، InvoiceT ${b.rows} صفًا، InvID من ${xpId(b.ends)}).</p>
        <p>بدأ الترحيل في الخلفية: الموردون والمنتجات والروابط الجديدة أولًا، ثم الفواتير بالتاريخ. التقدم في المربع الصغير أسفل الشاشة، ويمكنك إغلاق هذه النافذة ومتابعة عملك.</p>
        ${j.job.noTrig ? '<p class="refwarn">إكمال الترحيل بعد إغلاق التطبيق غير مفعّل بعد: أبقِ التطبيق مفتوحًا حتى ينتهي، أو فعّله مرة واحدة من قائمة «قارئ الفواتير» في الإقرار ← «⏱ تفعيل الرفع في الخلفية».</p>' : ''}
        <div class="vdb"><button type="button" class="primary" id="xpX">إغلاق النافذة والمتابعة في الخلفية</button></div>`;
    } catch (e) { xp.auto = null; xpErr(e.message, '<button type="button" id="xpBack">رجوع</button>'); }
  }
  function xpDrawDone(J) {
    if (!J) { xpLoad(); return; } const r = J.refs || { sup: 0, prod: 0, link: 0 };
    const A = xp.auto && xp.auto.job === J.id ? xp.auto : null, C = A && A.clr, pc = J.total ? Math.round(J.done / J.total * 100) : 100;
    const busy = J.st === 'run' || (A && A.st === 'clr');
    xpB().innerHTML = xpPath(J.st === 'run' ? 3 : A && A.st === 'clr' ? 4 : 5, J.st !== 'run' && !(A && (A.st === 'clr' || C && C.ok)) ? 4 : -1) + (A && busy ? XP_WORK : A && J.st === 'done' && !(C && C.err) ? '<p class="xpfin" role="status">✅ تم الانتهاء وتم الترحيل</p>' : '') + (A ? '' : `<p class="tnote">نتيجة ترحيل سابق${J.end ? ' (' + esc(new Date(J.end).toLocaleString('en-GB', { year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' })) + ')' : ''}. هذه النافذة تعرض آخر نتيجة محفوظة فقط، ولا تعني أن الفواتير ما زالت في الإقرار.</p>`) + (A ? `<ul class="xpchk">${xpLogH()}${J.st === 'run' ? `<li>⏳ الترحيل: ${J.done} من ${J.total}${J.cur ? ' · الآن ' + xpId(J.cur) : ''}<div class="xpbar"><i style="width:${pc}%"></i></div></li>` : ''}${A.st === 'clr' ? (A.xlsBusy ? '<li>⏳ عمل نسخة Excel من ورقة InvoiceT لهذا الربع…</li>' : '<li>⏳ مسح الفواتير المُرحَّلة من الإقرار: نسخة من الإقرار أولًا، ثم التحقق من وجود كل فاتورة في ExpensesT، ثم الحذف…</li>') : ''}</ul>` : '')
      + (C && C.err ? `<p class="refwarn">⚠ لم يتم مسح المُرحَّلة: ${esc(C.err)}</p>` : '')
      + (J.st === 'done' ? `<p class="refok">✅ اكتمل ترحيل ${qLbl(J.q)}: ${J.done} فاتورة، ${r.sup} مورد، ${r.prod} منتج، ${r.link} ربط.${C && C.ok ? ` ثم حُذفت ${C.cleared} فاتورة مُرحَّلة من الإقرار.` : ''}</p>`
      : J.st === 'run' ? (A ? '' : `<p>⏳ الترحيل جارٍ (${qLbl(J.q)}): ${J.done} من ${J.total}.</p><div class="xpbar"><i style="width:${pc}%"></i></div>`)
      : `<p class="refwarn">${J.st === 'stopped' ? '⏹ أُوقف' : '⚠ توقف'} ترحيل ${qLbl(J.q)} بعد ${J.done} من ${J.total}${J.err ? ': ' + esc(J.err) : ''}. ما رُحِّل محفوظ ومُعلَّم، وإعادة ترحيل نفس الربع تكمل الباقي.</p>`)
      + `<p class="tnote">بعد كل دفعة تحقّق التطبيق أن كل InvID موجود في ExpensesT قبل كتابة وقت الترحيل في عمود TransferredAt. التفاصيل كاملة في ورقة «سجل النقل» بالإقرار.</p>`
      + `<p class="xpbks"><b>💾 النسخ الاحتياطية (في مجلد «نسخ ExpensesT الاحتياطية»):</b>${xpBkA('نسخة ExpensesT قبل الترحيل', J.bk)}${C && C.bk ? xpBkA('نسخة الإقرار قبل المسح', C.bk) : ''}</p>`
      + xpDiffT('⚠️ تعارض بين الإقرار و ExpensesT: لم يُضف', J.clash.filter(c => c.k !== 'ربط'))
      + xpList('⛔ لم تُرحَّل بسبب خطأ: صارت «غير معتمدة» وعليها رسالة السبب في تبويب الإقرار. صحّح الخطأ ثم رحّل الربع مرة أخرى', J.blk || [], J.nBlk || 0, xpBlkL, 'bad')
      + xpList('♻️ تغيّر رقمها في الإقرار إلى رقمها في ExpensesT', J.rm || [], (J.rm || []).length, xpRmL, 'sk')
      + xpList('روابط لم تُرحَّل', J.clash.filter(c => c.k === 'ربط'), J.clash.filter(c => c.k === 'ربط').length, xpClashL)
      + xpList('فواتير رُحِّلت برقم مورد أو منتج متعارض (صحّحها في ExpensesT)', J.warn, J.warn.length, xpWarnL, J.warn.length ? 'bad' : '')
      + xpList('مكررة لم تُرحَّل (بقيت في الإقرار)', J.dup, J.nDup, xpDupL)
      + xpList('InvID مستخدم في ExpensesT لفاتورة أخرى: لم تُرحَّل', J.idClash, J.nIdClash, xpIdL)
      + xpDiffH(C) + (C && C.kept && C.kept.length ? `<p class="tnote">بقيت ${C.kept.length} فاتورة عليها وقت ترحيل لكنها غير موجودة في ExpensesT، فلم تُحذف: ${C.kept.slice(0, 30).map(xpId).join('، ')}</p>` : '')
      + (A && A.xlsR && !busy ? `<p class="xpbks"><b>📄 نسخة Excel:</b> «<bdi dir="ltr">${esc(A.xlsR.name)}</bdi>» (${A.xlsR.rows} فاتورة) ${IS_IOS ? 'في تطبيق «الملفات» ← التنزيلات.' : 'في مجلد التنزيلات.'} <span><button type="button" id="xpXlsDl">⬇ تنزيل مرة أخرى</button>${navigator.canShare ? ' <button type="button" id="xpXlsSh">حفظ / مشاركة</button>' : ''}</span></p>` : '')
      + `<div class="vdb">${J.st !== 'run' && !(A && A.st === 'clr') ? `<button type="button" id="xpBack">📅 ترحيل ربع آخر</button>` : ''}<button type="button" id="xpX">${J.st === 'run' || (A && A.st === 'clr') ? 'إغلاق النافذة (يكمل في الخلفية)' : 'إغلاق'}</button></div>`;
  }
  // المربع العائم: المطلوب، المنقول، InvID الجاري. يبقى حتى يُغلق بعد انتهاء الترحيل
  function xpFl() {
    const el = $('xpFl'), J = xp.job; if (!el) return;
    if (!J || (J.st !== 'run' && (xp.hide === J.id + J.st || (J.end && Date.now() - Date.parse(J.end) > 15 * 60e3)))) { el.hidden = true; return; }
    const p = J.total ? Math.round(J.done / J.total * 100) : 100, st = { run: '⏳ يعمل', done: '✅ اكتمل', stopped: '⏹ أُوقف', err: '⚠ توقف بخطأ' }[J.st] || J.st;
    el.hidden = false; el.classList.toggle('min', xp.min);
    el.innerHTML = `<div class="xpfh"><b>🏁 إقفال الربع وترحيله · ${qLbl(J.q)}</b><span><button type="button" id="xpFlMin" aria-label="${xp.min ? 'تكبير' : 'تصغير'}">${xp.min ? '▢' : '▁'}</button>${J.st !== 'run' ? '<button type="button" id="xpFlX" aria-label="إغلاق">✕</button>' : ''}</span></div>
      <div class="xpfb"><div class="xpfr"><span>المطلوب: <b>${J.total}</b></span><span>رُحِّل: <b>${J.done}</b></span></div><div class="xpbar"><i style="width:${p}%"></i></div>
      <div class="xpfr"><span>${J.st === 'run' ? 'الآن: <b>' + xpId(J.cur || (J.refs ? '…' : 'الموردون والمنتجات')) + '</b>' : ''}</span><span>${st}</span></div>
      ${J.st === 'run' ? '<p class="tnote">يعمل على الخادم. يمكنك إكمال عملك أو إغلاق الصفحة.</p>' : ''}${J.st === 'err' ? `<p class="refwarn">${esc(J.err)}</p>` : ''}
      <div class="xpfa">${J.st === 'run' ? '<button type="button" id="xpFlStop">⏹ إيقاف</button>' : ''}<button type="button" id="xpFlD">التفاصيل</button></div></div>`;
  }
  function xpSet(J) {
    const was = xp.job; xp.job = J || null; xpFl();
    if (J && J.st === 'run') { xpPump(); if (!xp.poll) xp.poll = setTimeout(xpPoll, 3000); }
    if (J && was && was.id === J.id && was.st === 'run' && J.st !== 'run' && xp.auto && xp.auto.job === J.id) { if (J.st === 'done') { xp.auto.log.push(`✓ الترحيل: ${J.done} فاتورة`); xpAutoClear(J); } else xp.auto.st = 'end'; }
    if (J && was && was.id === J.id && was.st === 'run' && J.st !== 'run') { dSt.at = dSt.errAt = 0; tabD.data = null; if (curTab === 'd') loadTab('d', true); if ($('xpDlg').open) xpDrawDone(J); toast(J.st === 'done' ? '✅ اكتمل الترحيل إلى سجلات المشاريع: ' + J.done + ' فاتورة' : '⚠ توقف الترحيل إلى سجلات المشاريع'); }
    else if (J && $('xpDlg').open && $('xpB').dataset.live === J.id) xpDrawDone(J);
  }
  // ما دام التطبيق مفتوحًا يدفع الترحيل خطوة بعد خطوة (المؤقت على الخادم يكمله إن أُغلق)، ويقرأ التقدم كل 3 ثوانٍ
  async function xpPump() { if (xp.pumping) return; xp.pumping = true;
    try { while (xp.job && xp.job.st === 'run') { let j = null;
      try { j = await gsPost({ action: 'trStep' }, { ms: 150000, noRetry: true }); } catch { await xpWait(6000); continue; }
      if (j && j.tr && j.ok) xpSet(j.job); else await xpWait(j && j.busy ? 3000 : 8000); } }
    finally { xp.pumping = false; } }
  async function xpPoll() { xp.poll = 0; if (!xp.job || xp.job.st !== 'run') return;
    try { const j = await gsPost({ action: 'trStatus' }, { ms: 30000, noRetry: true }); if (j && j.tr && j.ok) xpSet(j.job); } catch { }
    if (xp.job && xp.job.st === 'run' && !xp.poll) xp.poll = setTimeout(xpPoll, 3000); }
  // حذف المُرحَّلة من الإقرار: يدوي فقط، بكلمة مرور الإعدادات + رمز التأكيد. الخادم يتحقق من وجود كل فاتورة في ExpensesT لحظة الحذف
  $('xpDlg').addEventListener('click', e => { const q = e.target.closest('[data-xpq]'); if (q) { xp.q = q.dataset.xpq; xpDraw1(); const c = $('xpChk'); if (c) c.focus(); return; }
    const b = e.target.closest('button'); if (!b) return; xpB().dataset.live = '';
    if (b.id === 'xpX') { $('xpDlg').close(); return; }
    if (b.id === 'xpXlsDl' && xp.auto && xp.auto.xlsR) { download(xp.auto.xlsR.blob, xp.auto.xlsR.name); return; }
    if (b.id === 'xpXlsSh' && xp.auto && xp.auto.xlsR) { const r = xp.auto.xlsR; navigator.share({ files: [new File([r.blob], r.name, { type: r.blob.type })], title: r.name }).catch(() => { }); return; }
    if (b.id === 'xpAuto') { b.disabled = true; xpAutoStart(); return; }
    if (b.id === 'xpAgain' || b.id === 'xpBack') { if (!xp.auto || xp.auto.st === 'end') xp.auto = null; xpLoad(); return; }
    if (b.id === 'xpChk' || b.id === 'xpBackChk') { xpCheck(); return; }
    if (b.id === 'xpCont') { b.disabled = true; if (!xp.auto) xp.auto = { del: false, code: '', xls: false, log: [], st: 'run', job: '' }; xpAutoMap(); return; }
    if (b.id === 'xpMapNat') { xp.map.tabs.forEach(T => { const e = xp.mapEd[T.name] = {}; T.cols.forEach(c => { if (c.t && !c.locked) { const n = T.decl.find(d => d.toLowerCase() === c.t.toLowerCase()) || ''; if (n !== c.src) e[c.t] = n; } }); }); xpMapDraw(); return; }
    if (b.dataset.xpt) { xp.mapTab = b.dataset.xpt; xpMapDraw(); return; }
    if (b.id === 'xpGo') { b.disabled = true; xpGo(); return; }
    if (b.id === 'xpLast') { xpB().dataset.live = xp.job ? xp.job.id : ''; xpDrawDone(xp.job); return; }
    if (b.id === 'xpClr') { $('xpDlg').close(); setGate(wpOpen); return; } });
  $('xpDlg').addEventListener('change', e => { if (e.target.id === 'xpXlsOn') { xp.xlsOff = !e.target.checked; return; } if (e.target.id === 'xpDelOn') { xp.delOff = !e.target.checked; const w = $('xpCodeW'); if (w) w.hidden = xp.delOff; return; } const sl = e.target.closest('[data-xpm]'); if (!sl || !xp.map) return; const T = xp.map.tabs.find(t => t.name === xp.mapTab), c = T.cols.find(x => x.t === sl.dataset.xpm);
    const ed = xp.mapEd[T.name] = xp.mapEd[T.name] || {}; if (sl.value === c.src) delete ed[c.t]; else ed[c.t] = sl.value; xpMapDraw(); const n = document.querySelector(`[data-xpm="${CSS.escape(c.t)}"]`); if (n) n.focus(); });
  $('xpFl').addEventListener('click', async e => { const b = e.target.closest('button'); if (!b) return;
    if (b.id === 'xpFlMin') { xp.min = !xp.min; xpFl(); return; }
    if (b.id === 'xpFlX') { xp.hide = xp.job ? xp.job.id + xp.job.st : ''; xpFl(); return; }
    if (b.id === 'xpFlD') { const d = $('xpDlg'); if (!d.open) d.showModal(); xpB().dataset.live = xp.job ? xp.job.id : ''; xpDrawDone(xp.job); return; }
    if (b.id === 'xpFlStop') { setGate(async () => { try { const j = await gsPost({ action: 'trStop' }, { ms: 60000 }); if (j && j.code === 'pw') { toast('🔒 ' + j.error); return; } if (j && j.tr && j.ok) xpSet(j.job); else toast('⚠ ' + (j && j.error || 'تعذّر الإيقاف')); } catch (er) { toast('⚠ ' + er.message); } }); } });
  // 🧹 مسح سجلات من الإقرار (قرار المستخدم 12 ديسمبر): كل فواتير الإقرار مع حالة ترحيلها الآن في ExpensesT، يختار المستخدم ما يُمسح
  // الافتراضي: المُرحَّلة فقط مختارة. تحذير + تأكيد فقط إن كانت بين المختارة فاتورة لم تُرحَّل فعلًا. رمز المسح مطلوب، ونسخة من الإقرار قبل المسح (على الخادم)
  const wp = { rows: [], sel: new Set(), ack: false, code: '', exp: '' };
  // رمز الحالة عند InvID (قرار المستخدم 12 ديسمبر): ✓ مرفوعة مسبقًا، ♻ مكررة في ExpensesT، ! لم تُرفع وغير مكررة (لا تحذفها)
  const ST_IC = { up: ['✓', 'مرفوعة مسبقًا (موجودة في ExpensesT)'], dx: ['♻', 'مكررة: موجودة في ExpensesT برقم آخر'], no: ['!', 'لم تُرفع وغير مكررة: لا تحذفها'] };
  const stIc = k => ST_IC[k] ? `<span class="sic ${k}" title="${ST_IC[k][1]}" role="img" aria-label="${ST_IC[k][1]}">${ST_IC[k][0]}</span>` : '';
  const wpK = r => r.st === 'ok' ? 'up' : (r.dupX || []).length ? 'dx' : 'no';
  const wpBad = r => r.st !== 'ok' && !(r.dupX || []).length; // يحتاج تحذيرًا: لم يُرحَّل وليس له نسخة مكررة في ExpensesT
  const wpSt = r => { const k = wpK(r); return k === 'up' ? '<span class="wpc ok">✓ مرفوعة مسبقًا</span>' : k === 'dx' ? `<span class="wpc mid">♻ مكررة في ExpensesT برقم ${r.dupX.map(xpId).join('، ')}</span>` : `<span class="wpc no">⛔ لم تُرفع وغير مكررة${r.st === 'mid' ? ' (عليها وقت ترحيل لكنها غير موجودة في ExpensesT)' : ''}</span>`; };
  const wpB = () => $('wpB'), WP_ST = { ok: '<span class="wpc ok">✓ مُرحَّلة · موجودة في ExpensesT</span>', mid: '<span class="wpc mid">⚠ عليها وقت ترحيل لكنها غير موجودة في ExpensesT</span>', no: '<span class="wpc no">✗ لم تُرحَّل</span>' };
  async function wpOpen(msg) { if (!GURL || !gs) { toast('اربط التطبيق بالإقرار أولًا'); return; } const d = $('wpDlg'); if (!d.open) d.showModal();
    wpB().innerHTML = '<p class="note">⏳ أقرأ فواتير الإقرار وأتحقق من حالة ترحيل كل فاتورة في ExpensesT… (قراءة فقط)</p>';
    try { const j = await gsPost({ action: 'trList' }, { ms: 180000 });
      if (j && j.code === 'pw') { d.close(); toast('🔒 ' + j.error); return; }
      if (!j || !j.list) throw new Error(refOld(j && j.error) || PR_OLD); if (!j.ok) throw new Error(j.error);
      wp.rows = j.rows; wp.exp = j.exp; wp.f = ''; wp.sel = new Set(j.rows.filter(r => r.st === 'ok' || (r.dupX || []).length).map(r => r.id)); wp.ack = false; wpDraw(msg);
    } catch (e) { wpB().innerHTML = `<p class="refwarn">⚠ ${esc(e.message)}</p><div class="vdb"><button type="button" id="wpAgain">إعادة المحاولة</button><button type="button" id="wpX">إغلاق</button></div>`; } }
  function wpDraw(msg) {
    const R = wp.rows, cnt = k => R.filter(r => wpK(r) === k).length, ok = cnt('up'), nDx = cnt('dx'), nNo = cnt('no'), bad = R.filter(r => wp.sel.has(r.id) && wpBad(r)), RV = wp.f ? R.filter(r => wpK(r) === wp.f) : R, dsel = R.filter(r => wp.sel.has(r.id) && r.st !== 'ok' && (r.dupX || []).length);
    if (!R.length) { wpB().innerHTML = '<p>لا توجد فواتير في الإقرار.</p><div class="vdb"><button type="button" id="wpX">إغلاق</button></div>'; return; }
    wpB().innerHTML = `<p class="tnote">حالة الترحيل فُحصت الآن في <b>${esc(wp.exp)}</b> (قراءة فقط). يُمسح من ورقة InvoiceT في الإقرار فقط ما تختاره، مع صفوفه في «تفاصيل الفواتير». تُؤخذ نسخة كاملة من الإقرار قبل المسح. لا يتغير شيء في ExpensesT، ولا تُحذف ملفات الفواتير من Drive.</p>
      ${msg ? `<p class="refwarn">${esc(msg)}</p>` : ''}
      <div class="xpk wpk" role="group" aria-label="تصفية حسب الحالة">${[['', '', R.length, 'فاتورة في الإقرار'], ['up', 'ok', ok, 'مرفوعة مسبقًا'], ['dx', 'sk', nDx, 'مكررة في ExpensesT'], ['no', 'bad', nNo, 'لم تُرفع وغير مكررة']].map(([k, c, n, t]) => `<button type="button" class="${c}" data-wpf="${k}" aria-pressed="${(wp.f || '') === k}"><b>${k ? stIc(k) : ''}${n}</b><span>${t}</span></button>`).join('')}</div>
      <div class="wpq"><button type="button" id="wpSelOk">✓ اختر المُرحَّلة فقط</button>${nDx ? '<button type="button" id="wpSelDx">♻ أضف المكررة في ExpensesT</button>' : ''}<button type="button" id="wpSelAll">اختر الكل</button><button type="button" id="wpSelNone">إلغاء الاختيار</button></div>
      <div class="wpscroll"><table class="wpt"><thead><tr><th><input type="checkbox" id="wpAll" aria-label="اختيار الكل"${wp.sel.size === R.length ? ' checked' : ''}></th><th>InvID</th><th>المورد</th><th>رقم الفاتورة</th><th>التاريخ</th><th>المبلغ</th><th>الحالة</th></tr></thead><tbody>
      ${RV.map(r => `<tr class="${wp.sel.has(r.id) ? 'sel' : wpK(r) === 'no' ? 'nodel' : ''}"><td><input type="checkbox" data-wp="${esc(r.id)}"${wp.sel.has(r.id) ? ' checked' : ''} aria-label="اختيار ${esc(r.id)}"></td><td class="idc">${stIc(wpK(r))}${xpId(r.id)}</td><td>${esc(r.sup)}</td><td>${xpId(r.no)}</td><td>${xpId(r.date)}</td><td>${esc(r.amt)}</td><td>${wpSt(r)}</td></tr>`).join('')}</tbody></table></div>
      ${bad.length ? `<div class="wpwarn" role="alert"><b>⚠️ تحذير: ${bad.length} من الفواتير المختارة لم تُرحَّل إلى سجلات المشاريع.</b><br>إن مسحتها فلن تبقى في الإقرار ولا في ExpensesT. تبقى فقط في نسخة الإقرار الاحتياطية، وتبقى ملفاتها في Drive.<div class="tnote">${bad.slice(0, 40).map(r => xpId(r.id) + ' ' + esc(r.sup)).join('، ')}</div><label><input type="checkbox" id="wpAck"${wp.ack ? ' checked' : ''}> أفهم ذلك وأريد مسحها رغم أنها لم تُرحَّل</label></div>`
        : wp.sel.size ? `<p class="refok">✓ كل الفواتير المختارة ${dsel.length ? 'إما مُرحَّلة وإما موجودة في ExpensesT كنسخة مكررة' : 'مُرحَّلة وموجودة في ExpensesT'}.</p>` : ''}
      ${dsel.length ? `<p class="tnote">♻ ${dsel.length} من المختارة لم تُرحَّل لكن لها نسخة مكررة في ExpensesT (نفس الرقم الضريبي للمورد ونفس رقم الفاتورة)، فلا تُفقد بمسحها.</p>` : ''}
      <label class="f"><span>رمز المسح</span><input id="wpCode" inputmode="numeric" autocomplete="off" placeholder="الرمز" value="${esc(wp.code)}"></label>
      <div class="vdb"><button type="button" class="danger" id="wpGo" disabled>🧹 مسح ${wp.sel.size} فاتورة من الإقرار</button><button type="button" id="wpX">إلغاء</button></div>`;
    wpUpd();
  }
  async function wpUpd() { const g = $('wpGo'); if (!g) return; const bad = wp.rows.some(r => wp.sel.has(r.id) && wpBad(r)); const okc = await bdCodeOk(wp.code); if ($('wpGo') === g) g.disabled = !wp.sel.size || !okc || (bad && !wp.ack); }
  async function wpGo() {
    const ids = [...wp.sel], n = ids.length, bad = wp.rows.some(r => wp.sel.has(r.id) && wpBad(r));
    wpB().innerHTML = `<ul class="xpchk"><li>⏳ نسخة كاملة من الإقرار، ثم إعادة فحص الحالة في ExpensesT، ثم مسح ${n} فاتورة… قد يستغرق دقيقة</li></ul>`;
    try { const j = await gsPost({ action: 'trDel', ids, code: wp.code, ack: bad && wp.ack ? 1 : 0 }, { ms: 300000, noRetry: true });
      if (j && j.code === 'pw') { $('wpDlg').close(); toast('🔒 ' + j.error); return; }
      if (j && j.code === 'ack') { wpOpen('⚠ تغيّرت حالة بعض الفواتير منذ فتح النافذة: ' + j.error + '. راجع القائمة.'); return; }
      if (!j || !j.tr) throw new Error(refOld(j && j.error) || PR_OLD); if (!j.ok) throw new Error(j.error);
      wp.code = ''; wpB().innerHTML = `<p class="refok">✅ مُسحت ${j.cleared} فاتورة من الإقرار${j.notMoved ? ` (منها ${j.notMoved} لم تُرحَّل، بتأكيدك)` : ''}.</p>${j.bk ? `<p class="xpbks"><b>💾 النسخة الاحتياطية:</b>${xpBkA('نسخة الإقرار قبل المسح', j.bk)}</p><p class="tnote">في مجلد «نسخ ExpensesT الاحتياطية». التفاصيل في ورقة «سجل النقل».</p>` : ''}<div class="vdb"><button type="button" id="wpX">تم</button></div>`;
      dSt.at = dSt.errAt = 0; tabD.data = null; if (curTab === 'd') loadTab('d', true); xpMenuAt = 0; toast('✅ مُسحت ' + j.cleared + ' فاتورة من الإقرار');
    } catch (e) { wpB().innerHTML = `<p class="refwarn">⚠ ${esc(e.message)}</p><div class="vdb"><button type="button" id="wpAgain">رجوع إلى القائمة</button><button type="button" id="wpX">إغلاق</button></div>`; }
  }
  $('wpDlg').addEventListener('click', e => { const b = e.target.closest('button'); if (!b) return;
    if (b.id === 'wpX') { $('wpDlg').close(); return; } if (b.id === 'wpAgain') { wpOpen(); return; }
    if (b.id === 'wpSelOk') { wp.sel = new Set(wp.rows.filter(r => r.st === 'ok').map(r => r.id)); wpDraw(); return; }
    if (b.dataset.wpf !== undefined) { wp.f = b.dataset.wpf; wpDraw(); return; }
    if (b.id === 'wpSelDx') { wp.rows.filter(r => (r.dupX || []).length).forEach(r => wp.sel.add(r.id)); wpDraw(); return; }
    if (b.id === 'wpSelAll') { wp.sel = new Set(wp.rows.map(r => r.id)); wpDraw(); return; }
    if (b.id === 'wpSelNone') { wp.sel = new Set(); wpDraw(); return; }
    if (b.id === 'wpGo') { b.disabled = true; wpGo(); } });
  $('wpDlg').addEventListener('change', e => { const t = e.target;
    if (t.dataset.wp) { t.checked ? wp.sel.add(t.dataset.wp) : wp.sel.delete(t.dataset.wp); if (!wp.rows.some(r => wp.sel.has(r.id) && wpBad(r))) wp.ack = false; const y = $('wpB').querySelector('.wpscroll').scrollTop; wpDraw(); $('wpB').querySelector('.wpscroll').scrollTop = y; const n = $('wpB').querySelector(`[data-wp="${CSS.escape(t.dataset.wp)}"]`); if (n) n.focus(); return; }
    if (t.id === 'wpAll') { wp.sel = t.checked ? new Set(wp.rows.map(r => r.id)) : new Set(); wpDraw(); return; }
    if (t.id === 'wpAck') { wp.ack = t.checked; wpUpd(); } });
  $('wpDlg').addEventListener('input', e => { if (e.target.id === 'wpCode') { wp.code = e.target.value; wpUpd(); } });
  // حالة زري الترحيل والحذف في «⋯ المزيد»: معطّل إن لم يوجد ما يُرحَّل أو يُحذف (طلب المستخدم 11 ديسمبر)
  let xpMenuAt = 0;
  async function xpMenuSync(force) {
    const a = document.querySelector('[data-mr="tr"]'), d = document.querySelector('[data-mr="wipe"]'); if (!a || !d || !GURL || !gs) return;
    if (!force && Date.now() - xpMenuAt < 20000) return; xpMenuAt = Date.now();
    try { const j = await gsPost({ action: 'trInfo' }, { ms: 60000, noRetry: true }); if (!j || !j.tr || !j.ok) return;
      const run = j.job && j.job.st === 'run';
      if (j.left == null && Array.isArray(j.quarters)) { j.left = j.quarters.reduce((s, o) => s + (o.n || 0) - (o.t || 0), 0); j.moved = j.quarters.reduce((s, o) => s + (o.t || 0), 0); } // كود إقرار أقدم لا يرسل العددين
      if (Array.isArray(j.quarters)) { j.leftAll = j.left; j.left = j.quarters.reduce((s, o) => s + (qOpen(o.q) ? 0 : (o.n || 0) - (o.t || 0)), 0); j.openQ = j.quarters.filter(o => qOpen(o.q) && o.n > o.t); }
      a.disabled = !j.left && !run && !(j.openQ && j.openQ.length); a.querySelector('.cnt').textContent = j.left ? j.left + ' جاهزة' : ''; a.querySelector('small').textContent = run ? '⏳ ترحيل جارٍ الآن' : !j.left && j.openQ && j.openQ.length ? '🔒 ' + j.openQ.map(o => qLbl(o.q)).join('، ') + ' مفتوح للمراجعة والتعديل، ويُقفل بعد ' + qLastDay(j.openQ[0].q) : j.left ? 'تلقائي: فحص، نسخة احتياطية، ترحيل، نسخة Excel للإقرار، ثم تنظيف الإقرار' : j.noDate ? `${j.noDate} فاتورة بلا تاريخ صحيح لا تُرحَّل: صحّح التاريخ في تبويب الإقرار` : 'لا توجد فواتير لم تُرحَّل';
      const all = (j.quarters || []).reduce((s, o) => s + (o.n || 0), 0) + (j.noDate || 0);
      d.disabled = !all || run; d.querySelector('.cnt').textContent = all ? all + ' فاتورة' : ''; d.querySelector('small').textContent = run ? 'انتظر حتى ينتهي الترحيل' : all ? 'اختر الفواتير التي تُمسح من الإقرار، مع حالة ترحيل كل فاتورة' : 'لا توجد فواتير في الإقرار';
    } catch { } }
  $('nvMoreB').addEventListener('click', () => { if (!$('nvMoreM').hidden) xpMenuSync(); });
  // عند فتح التطبيق: إن كان ترحيل جارٍ (أو انتهى قريبًا) يظهر المربع الصغير
  setTimeout(async () => { if (!GURL || !gs) return; try { const j = await gsPost({ action: 'trStatus' }, { ms: 30000, noRetry: true }); if (j && j.tr && j.ok) xpSet(j.job); } catch { } }, 4000);
  pwExpired = () => { try { ['invoice-simple-set-ok', 'invoice-simple-set-tok'].forEach(k => sessionStorage.removeItem(k)); } catch { } setGate(() => toast('🔓 فُتحت الإعدادات. أعد المحاولة')); };
  document.querySelectorAll('[data-hmgo]').forEach(b => { b.onclick = () => { showTab(b.dataset.hmgo); window.scrollTo(0, 0); }; });
  // صور الفواتير تُحفظ في IndexedDB: في Safari «التصفح الخاص» (Private) يمسحها المتصفح عند إغلاق التبويب أو تعليقه، فننبّه عند فقدها
  setTimeout(async () => { upKeep(); try { const xs = list.filter(x => !upl(x)).slice(0, 60); let miss = 0;
    for (const x of xs) { const r = await IMG.get(x.id); if (!r || (!(r.pages || []).length && !r.buf && !r.blob)) miss++; }
    if (miss && !$('pvWarn')) { const el = document.createElement('div'); el.id = 'pvWarn'; el.className = 'pvwarn'; el.setAttribute('role', 'alert');
      el.innerHTML = `⚠ <b>${miss} فاتورة على هذا الجهاز بلا صورة أو ملف محفوظ.</b> السبب غالبًا فتح التطبيق في <b>التصفح الخاص (Private)</b> في Safari: يمسح الملفات عند إغلاق التبويب أو تعليقه. افتح التطبيق في نافذة عادية (ليست Private)، وأرفق الملف للفواتير الناقصة من «إرفاق ملف الفاتورة». <button type="button" class="lnkb">إخفاء</button>`;
      el.querySelector('button').onclick = () => el.remove(); const m = document.querySelector('main'); if (m) m.prepend(el); } } catch (e) { console.warn(e); } }, 2500);
  const hashTab = Object.keys(TABS).find(k => TABS[k][1] && TABS[k][1] === location.hash); if (!hashTab) nvCur = 'rev'; showTab(hashTab || 'i'); hmDevSync(true);
  // صفحة الدخول = خيارات الإضافة الأربعة (طلب المستخدم 2026-12-16): لا يُفتح نموذج الإدخال اليدوي تلقائيًا
  // قوائم «⋯» (details.more): تُغلق عند الضغط خارجها أو بعد اختيار بند منها
  // القائمة تُعرض فوق كل شيء (position:fixed) فلا تقصّها حواف البطاقة أو المجموعة، وتُفتح للأعلى إن لم يتسع ما تحتها (iPad 18 ديسمبر)
  const morePos = d => { const p = d.querySelector(':scope>.pop'), s = d.querySelector(':scope>summary'); if (!p || !s || !d.open) return;
    p.style.position = 'fixed'; p.style.insetInlineEnd = 'auto'; p.style.insetInlineStart = 'auto'; p.style.top = '0px'; p.style.left = '0px'; p.style.maxHeight = '';
    const r = s.getBoundingClientRect(), vw = document.documentElement.clientWidth, vh = window.innerHeight, w = p.offsetWidth, h = p.offsetHeight, rtl = getComputedStyle(d).direction === 'rtl';
    let x = d.closest('.upm') ? (rtl ? r.right - w : r.left) : (rtl ? r.left : r.right - w); x = Math.max(6, Math.min(x, vw - w - 6));
    const below = vh - r.bottom - 8, above = r.top - 8; let y;
    if (h <= below || below >= above) { y = r.bottom + 4; if (h > below) p.style.maxHeight = Math.max(120, below) + 'px'; }
    else { y = Math.max(6, r.top - 4 - h); if (h > above) p.style.maxHeight = Math.max(120, above) + 'px'; }
    p.style.left = x + 'px'; p.style.top = y + 'px'; p.style.overflowY = 'auto'; };
  document.addEventListener('toggle', e => { const d = e.target; if (d && d.matches && d.matches('details.more') && d.open) morePos(d); }, true);
  const moreAll = () => document.querySelectorAll('details.more[open]').forEach(morePos);
  window.addEventListener('scroll', moreAll, { passive: true, capture: true }); window.addEventListener('resize', moreAll);
  document.addEventListener('click', e => { document.querySelectorAll('details.more[open]').forEach(d => { if (!d.contains(e.target) || e.target.closest('.pop button, .pop label')) setTimeout(() => { d.open = false; }, 250); }); });

  // العمل دون اتصال: sw.js يحفظ نسخة من التطبيق ومكتباته. الصفحة تُجلب من الشبكة أولًا، فالتحديثات تصل كالمعتاد.
  if ('serviceWorker' in navigator && (location.protocol === 'https:' || location.hostname === 'localhost')) try {
    navigator.serviceWorker.register('sw.js', { updateViaCache: 'none' }).then(r => { const warm = () => { const w = r.active || navigator.serviceWorker.controller; if (w && navigator.onLine) { w.postMessage('warm'); fetch('ocr-worker.js?v=' + (window.APP_VERSION || '')).catch(() => { }); } }; navigator.serviceWorker.ready.then(() => setTimeout(warm, 15000)); }).catch(e => console.warn('sw', e));
  } catch (e) { }
  // شريط «دون اتصال»: ما يعمل وما ينتظر عودة الإنترنت
  const offBar = () => { const b = $('offBar'); if (b) b.hidden = navigator.onLine; };
  addEventListener('online', () => { offBar(); toast('عاد الاتصال بالإنترنت: يُستأنف الرفع والتحديث تلقائيًا'); }); addEventListener('offline', offBar); offBar();
  if (window.CaptureReview) CaptureReview.init({ P, money, n2, nmKey, misSame, twinsOf, noSup, supOk: x => !!supVats && !!vatShort(x.vendor_tax_number) && supVats.has(vatShort(x.vendor_tax_number)), invNameDiff, regName, boxFor, pgFor, extract, readRegion, regionWords, pickAnchor, loadSrc, getRec, projHtml, pays: PAYS, toast, save, draw, set: (x, k, v) => { ipd.mute = true; try { setFld(x, k, v); } finally { ipd.mute = false; } },
    status: () => rdNow.m, alive: x => list.includes(x) && !x.verified, camBusy: () => queue.some(isCam) || (busy && isCam(curJob) && !curJob.cancel && !!live[curJob.id]),
    scanning: () => { const u = $('dsU'); return !!u && u.classList.contains('on'); }, idle: () => !document.hidden && curTab === 'i' && !ipd.open && !document.querySelector('dialog[open]'),
    scan: () => $('scanBtn').click(), order: revList, full: x => { ipdOpen(); ipdSel(x.id); }, closed: () => { if (spWait.length && !ipd.open) setTimeout(() => { if (!ipd.open && !CaptureReview.open) spwGo(true); }, 300); },
    delHtml: x => `<b>سبب الحذف (إلزامي)</b>${rsnHtml('cuRw')}<input id="cuRw" autocomplete="off" placeholder="اكتب السبب" aria-label="السبب" hidden>${srcOptHtml(x)}`,
    del: (x, w) => { if (!list.includes(x) || ipd.pend.has(x.id)) return false; srcOptVal(x); trashInv(x, (x.drv ? 'مرفوضة: ' : '') + w); return !list.includes(x); },
    approve: x => { const m = must(x); if (m.length) return mustMsg(m); x.verAt = new Date().toISOString(); upKeep(); ipdVerify([x], '✓ اعتُمدت الفاتورة'); delete x.capOk; save(); upWarnCheck([x]); return ''; } });
  draw();
  window.__invoiceApp = { addFiles, zones: () => zones, rr: rrS, tpl: { pickAnchor, readZone, regionWords, anchorRect, loadSrc, getRec }, redraw: () => draw(), extract, get busy() { return busy || queue.length > 0; }, get list() { return list; } };
})();
