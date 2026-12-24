/* qr.js — قراءة رمز QR الضريبي (24 ديسمبر 2026)
   ZXing على الصورة بدقتها الأصلية (قبل التصغير والتحسين)، و jsQR احتياطيًا إن لم يُقرأ أو تعذّر تحميل ZXing.
   QR.read(canvas, { quick })  → { zatca, raw, found } أو null. quick: محاولة واحدة على الصورة كلها
   QR.old(canvas)              → القارئ القديم (jsQR)، نفس شكل النتيجة
   QR.full(img)                → canvas بالدقة الأصلية ضمن حد Safari
   QR.parse(raw)               → نتيجة من نص رمز محفوظ
   raw: نص الرمز، و found: وُجد رمز ولو لم يُقرأ */
(function () {
  'use strict';
  const MAXPX = 16e6; // أقصى مساحة لوحة رسم في Safari على الآيفون
  const abs = p => new URL(p, document.baseURI).href;
  const mk = (w, h) => { const c = document.createElement('canvas'); c.width = Math.max(1, Math.round(w)); c.height = Math.max(1, Math.round(h)); return c; };
  const tick = () => new Promise(r => setTimeout(r, 0));
  const parse = raw => ({ zatca: window.InvoiceParse.parseZatcaQR(raw), raw, found: true });

  let ready = null;
  function load() {
    return ready || (ready = new Promise((ok, no) => {
      if (window.ZXingWASM) { ok(); return; }
      const s = document.createElement('script'); s.src = abs('vendor/zxing-reader.js'); s.onload = ok; s.onerror = () => no(new Error('zxing')); document.head.appendChild(s);
    }).then(() => ZXingWASM.prepareZXingModule({ overrides: { locateFile: f => f.endsWith('.wasm') ? abs('vendor/zxing_reader.wasm') : f }, fireImmediately: true }))
      .catch(e => { ready = null; throw e; }));
  }

  function full(img) {
    const w = img.naturalWidth || img.videoWidth || img.width, h = img.naturalHeight || img.videoHeight || img.height;
    const k = Math.min(1, Math.sqrt(MAXPX / (w * h))), c = mk(w * k, h * k), x = c.getContext('2d', { willReadFrequently: true });
    x.fillStyle = '#fff'; x.fillRect(0, 0, c.width, c.height); x.imageSmoothingQuality = 'high'; x.drawImage(img, 0, 0, c.width, c.height); return c;
  }

  // يقرأ منطقة من الصورة مكبّرة up مرة، ويعيد أماكن الرموز بإحداثيات الصورة
  async function readAt(src, x, y, w, h, up) {
    const c = mk(w * up, h * up), g = c.getContext('2d', { willReadFrequently: true });
    g.imageSmoothingQuality = 'high'; g.drawImage(src, x, y, w, h, 0, 0, c.width, c.height);
    const d = g.getImageData(0, 0, c.width, c.height); c.width = c.height = 0;
    const rs = await ZXingWASM.readBarcodes(d, { formats: ['QRCode'], tryHarder: true, tryRotate: true, tryInvert: true, tryDownscale: true, returnErrors: true, maxNumberOfSymbols: 4 });
    return rs.map(r => {
      const p = r.position, a = [p.topLeft, p.topRight, p.bottomLeft, p.bottomRight], xs = a.map(q => q.x / up + x), ys = a.map(q => q.y / up + y);
      const l = Math.min(...xs), t = Math.min(...ys);
      return { raw: !r.error && r.text ? r.text : '', box: { x: l, y: t, w: Math.max(...xs) - l, h: Math.max(...ys) - t } };
    }).filter(r => r.raw || (r.box.w > 20 && r.box.h > 20));
  }

  async function read(src, o) {
    try { await load(); } catch (e) { console.warn('zxing', e); return null; }
    const W = src.width, H = src.height; let text = '', seen = null;
    const use = rs => { // أول رمز ضريبي، مع تذكّر أي رمز آخر وُجد
      for (const r of rs) { if (r.raw) { const z = parse(r.raw); if (z.zatca) return z; text = text || r.raw; } else seen = seen || r.box; }
      return null;
    };
    const rest = () => text ? { zatca: null, raw: text, found: true } : seen ? { zatca: null, raw: '', found: true } : null;
    try {
      let g = use(await readAt(src, 0, 0, W, H, 1)); if (g) return g;
      if (o && o.quick) return rest();
      if (seen) { // عُرف مكانه ولم يُقرأ: تُكبَّر منطقته وحدها
        const b = seen, m = Math.max(b.w, b.h) * 0.2, x = Math.max(0, b.x - m), y = Math.max(0, b.y - m), w = Math.min(W - x, b.w + 2 * m), h = Math.min(H - y, b.h + 2 * m);
        for (const up of [2, 3]) if (Math.max(w, h) * up < 4000) { await tick(); g = use(await readAt(src, x, y, w, h, up)); if (g) return g; }
      }
      // أجزاء متداخلة ومكبّرة، من أسفل الفاتورة إلى أعلاها (الرمز غالبًا في الأسفل)
      const nx = W > H ? 3 : 2, ny = W > H ? 2 : 3, w = W / nx * 1.35, h = H / ny * 1.35, up = Math.min(2, 2800 / Math.max(w, h));
      for (let j = ny - 1; j >= 0; j--) for (let i = 0; i < nx; i++) {
        await tick(); g = use(await readAt(src, (W - w) * i / (nx - 1), (H - h) * j / (ny - 1), w, h, up)); if (g) return g;
      }
    } catch (e) { console.warn('zxing', e); }
    return rest();
  }

  function old(canvas) {
    if (!window.jsQR) return null;
    const W = canvas.width, H = canvas.height; let text = '';
    const R = [[0, 0, W, H, 1000], [0, 0, W, H, 1800], [0, H / 2, W, H / 2, 1400], [0, 0, W, H / 2, 1400],
      [0, H / 2, W / 2, H / 2, 1000], [W / 2, H / 2, W / 2, H / 2, 1000], [0, 0, W / 2, H / 2, 1000], [W / 2, 0, W / 2, H / 2, 1000],
      [0, H / 3, W, H / 3, 1400], [0, 2 * H / 3, W, H / 3, 1400]];
    for (const [sx, sy, sw, sh, t] of R) {
      const r = Math.min(1.5, t / Math.max(sw, sh)), c = mk(sw * r, sh * r), x = c.getContext('2d', { willReadFrequently: true });
      x.drawImage(canvas, sx, sy, sw, sh, 0, 0, c.width, c.height);
      const s = jsQR(x.getImageData(0, 0, c.width, c.height).data, c.width, c.height, { inversionAttempts: 'attemptBoth' });
      if (s && s.data) { const z = parse(s.data); if (z.zatca) return z; text = text || s.data; }
    }
    return text ? { zatca: null, raw: text, found: true } : null;
  }

  window.QR = { load, full, read, old, parse };
})();
