/* تجربة: قراءة باركود الفاتورة من الصورة الأصلية قبل التصغير والتحسين.
   صفحة مستقلة تستعمل ملفات التطبيق (parse.js و scan.js و jsQR) كما هي ولا تغيّرها، ولا ترسل شيئًا. */
(function () {
  const $ = id => document.getElementById(id), P = window.InvoiceParse;
  const esc = s => String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const mk = (w, h) => { const c = document.createElement('canvas'); c.width = Math.max(1, Math.round(w)); c.height = Math.max(1, Math.round(h)); return c; };
  const say = m => { $('msg').textContent = m || ''; }, tick = () => new Promise(r => setTimeout(r, 30));
  const blobOf = (c, q) => new Promise(r => c.toBlob(r, 'image/jpeg', q));
  const kb = b => b.size > 1e6 ? (b.size / 1048576).toFixed(1) + ' ميجابايت' : Math.round(b.size / 1024) + ' كيلوبايت';
  const MAXPX = 16e6; // أقصى مساحة يقبلها Safari في الآيفون للوحة الرسم
  function draw(src, max) {
    const w = src.videoWidth || src.naturalWidth || src.width, h = src.videoHeight || src.naturalHeight || src.height;
    const k = Math.min(1, (max || 1e9) / Math.max(w, h), Math.sqrt(MAXPX / (w * h))), c = mk(w * k, h * k), x = c.getContext('2d', { willReadFrequently: true });
    x.imageSmoothingQuality = 'high'; x.drawImage(src, 0, 0, c.width, c.height); return c;
  }
  async function load(blob) { const u = URL.createObjectURL(blob); try { const i = new Image(); i.src = u; await i.decode(); return draw(i); } finally { URL.revokeObjectURL(u); } }

  // ---------- الطريقة الحالية في التطبيق (نسخة من scanQR في simple.js) ----------
  function oldScan(canvas) {
    const W = canvas.width, H = canvas.height;
    const R = [[0, 0, W, H, 1000], [0, 0, W, H, 1800], [0, H / 2, W, H / 2, 1400], [0, 0, W, H / 2, 1400], [0, H / 2, W / 2, H / 2, 1000], [W / 2, H / 2, W / 2, H / 2, 1000], [0, 0, W / 2, H / 2, 1000], [W / 2, 0, W / 2, H / 2, 1000], [0, H / 3, W, H / 3, 1400], [0, 2 * H / 3, W, H / 3, 1400]];
    for (const [sx, sy, sw, sh, t] of R) {
      const r = Math.min(1.5, t / Math.max(sw, sh)), c = mk(sw * r, sh * r), x = c.getContext('2d', { willReadFrequently: true });
      x.drawImage(canvas, sx, sy, sw, sh, 0, 0, c.width, c.height);
      const d = x.getImageData(0, 0, c.width, c.height), q = jsQR(d.data, c.width, c.height, { inversionAttempts: 'attemptBoth' });
      const z = q && q.data && P.parseZatcaQR(q.data); if (z) return z;
    }
    return null;
  }
  function pageCopy(src) { // ما يحفظه ماسح التطبيق: قص وتعديل ميل بحد 2400 ثم تحسين
    const d = DocScan.detect(src); if (!d) return null;
    return DocScan.enhance(DocScan.warp(src, d.quad, 2400), 'clean');
  }
  async function oldWay(src, scanned) {
    let c = scanned ? pageCopy(src) : null;
    c = c ? draw(await load(await blobOf(c, 0.88)), 2400) : draw(src, 2400);
    return oldScan(c);
  }

  // ---------- الطريقة الجديدة: ZXing على الصورة الأصلية ----------
  let zxP = null;
  const zx = () => zxP || (zxP = ZXingWASM.prepareZXingModule({ overrides: { locateFile: f => f.endsWith('.wasm') ? new URL('zxing_reader.wasm?v=1', location.href).href : f }, fireImmediately: true }).catch(e => { zxP = null; throw e; }));
  async function readAt(canvas, x, y, w, h, up) { // يقرأ منطقة من الأصل، ويعيد أماكن الرموز بإحداثيات الأصل
    const c = mk(w * up, h * up), g = c.getContext('2d', { willReadFrequently: true }); g.imageSmoothingQuality = 'high'; g.drawImage(canvas, x, y, w, h, 0, 0, c.width, c.height);
    const rs = await ZXingWASM.readBarcodes(g.getImageData(0, 0, c.width, c.height), { formats: ['QRCode'], tryHarder: true, tryRotate: true, tryInvert: false, tryDownscale: true, returnErrors: true, maxNumberOfSymbols: 4 });
    return rs.map(r => {
      const p = r.position, xs = [p.topLeft, p.topRight, p.bottomLeft, p.bottomRight].map(q => q.x / up + x), ys = [p.topLeft, p.topRight, p.bottomLeft, p.bottomRight].map(q => q.y / up + y);
      const box = { x: Math.min(...xs), y: Math.min(...ys), w: Math.max(...xs) - Math.min(...xs), h: Math.max(...ys) - Math.min(...ys) };
      return { z: !r.error && r.text ? P.parseZatcaQR(r.text) : null, read: !r.error && !!r.text, box };
    }).filter(r => r.box.w > 20 && r.box.h > 20);
  }
  async function newWay(src) {
    await zx(); let seen = null;
    const W = src.width, H = src.height, use = rs => { const g = rs.find(r => r.z); if (g) return g; if (!seen && rs.length) seen = rs.find(r => r.read) || rs[0]; return null; };
    let g = use(await readAt(src, 0, 0, W, H, 1)); if (g) return g;
    if (seen && !seen.read) { // عرفنا مكانه ولم نقرأه: نكبّر منطقته وحدها
      const b = seen.box, m = b.w * 0.15, x = Math.max(0, b.x - m), y = Math.max(0, b.y - m), w = Math.min(W - x, b.w + 2 * m), h = Math.min(H - y, b.h + 2 * m);
      for (const up of [2, 3]) if (Math.max(w, h) * up < 4000) { g = use(await readAt(src, x, y, w, h, up)); if (g) return g; }
    }
    const nx = W > H ? 3 : 2, ny = W > H ? 2 : 3, w = W / nx * 1.35, h = H / ny * 1.35, up = Math.min(2, 2800 / Math.max(w, h)); // أجزاء متداخلة ومكبّرة
    for (let j = ny - 1; j >= 0; j--) for (let i = 0; i < nx; i++) {
      await tick(); g = use(await readAt(src, (W - w) * i / (nx - 1), (H - h) * j / (ny - 1), w, h, up)); if (g) return g;
    }
    return seen;
  }
  function crop(src, b) { const m = Math.max(b.w, b.h) * 0.08, x = Math.max(0, b.x - m), y = Math.max(0, b.y - m), w = Math.min(src.width - x, b.w + 2 * m), h = Math.min(src.height - y, b.h + 2 * m), c = mk(w, h); c.getContext('2d').drawImage(src, x, y, w, h, 0, 0, c.width, c.height); return c; }

  // ---------- الفاتورة الحالية والنتائج ----------
  let cur = null, urls = [], busy = false;
  const LK = 'invoice-qr-trial-v1', logs = () => { try { return JSON.parse(localStorage.getItem(LK)) || []; } catch { return []; } };
  const url = b => { const u = URL.createObjectURL(b); urls.push(u); return u; };
  const NAME = { cam: 'المسح', native: 'كاميرا الجهاز', file: 'صورة محفوظة' };
  function lock(v) { busy = v; document.querySelectorAll('main button, main input').forEach(b => { b.disabled = v; }); }
  async function run(src, how, frame) {
    if (busy) return; lock(true);
    $('res').hidden = true;
    try {
      say('جارٍ البحث عن الباركود في الصورة الأصلية…'); await tick();
      const t0 = performance.now(), n = await newWay(src), ms = performance.now() - t0;
      say('جارٍ المقارنة بالطريقة الحالية…'); await tick();
      const o = await oldWay(frame || src, how !== 'file');
      const copy = draw(pageCopy(src) || src, 2400);
      cur = { how, w: src.width, h: src.height, n, o, ms, close: 0, qr: n ? await blobOf(crop(src, n.box), 0.95) : null, qw: n ? Math.round(n.box.w) : 0, copy: await blobOf(copy, 0.88), cw: copy.width, ch: copy.height };
      const L = logs(); L.push({ id: cur.id = Date.now(), how, w: cur.w, h: cur.h, qw: cur.qw, n: n && n.z ? 1 : 0, o: o ? 1 : 0, c: 0 }); localStorage.setItem(LK, JSON.stringify(L.slice(-60)));
      say(''); show();
    } catch (e) { console.error(e); say('تعذّرت قراءة الصورة: ' + (e.message || e)); }
    lock(false);
  }
  async function runClose(src) { // لقطة قريبة للباركود وحده، تكمل الفاتورة نفسها
    if (busy || !cur) return; lock(true); say('جارٍ قراءة اللقطة القريبة…'); await tick();
    try {
      const n = await newWay(src);
      if (n && n.z) {
        cur.n = n; cur.close = 1; cur.qr = await blobOf(crop(src, n.box), 0.95); cur.qw = Math.round(n.box.w); say('');
        const L = logs(), l = L.find(a => a.id === cur.id); if (l) { l.c = 1; localStorage.setItem(LK, JSON.stringify(L)); }
      } else say('لم يُقرأ الباركود من اللقطة القريبة. ثبّت الجوال واجعل الباركود يملأ نصف الشاشة، ثم أعد المحاولة.');
      show();
    } catch (e) { console.error(e); say('تعذّرت قراءة الصورة: ' + (e.message || e)); }
    lock(false);
  }
  const money = v => v == null ? '—' : Number(v).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  function show() {
    urls.forEach(u => URL.revokeObjectURL(u)); urls = [];
    const c = cur, z = c.n && c.n.z, el = $('res'); el.hidden = false;
    const d = z && (P.findDate(z.timestamp) || String(z.timestamp).slice(0, 10));
    el.innerHTML = `<h2 class="st ${z ? 'ok' : 'no'}">${z ? `✓ قُرئ الباركود${c.close ? ' من اللقطة القريبة' : ''}` : c.n && c.n.read ? 'وُجد رمز، لكنه ليس باركود فاتورة ضريبية' : c.n ? 'وُجد الباركود ولم يُقرأ' : 'لم يُعثر على باركود'}</h2>
      ${z ? `<div class="scr"><table><tr><th>المورد</th><td>${esc(z.seller)}</td></tr><tr><th>الرقم الضريبي</th><td><bdi>${esc(z.vat_number)}</bdi></td></tr><tr><th>التاريخ</th><td><bdi>${esc(d || z.timestamp)}</bdi></td></tr><tr><th>الإجمالي</th><td>${money(z.total)}</td></tr><tr><th>الضريبة</th><td>${money(z.vat)}</td></tr></table></div>`
        : `<p style="margin:0">قرّب الجوال حتى يملأ الباركود نصف الشاشة، والتقط له صورة وحده.</p><div class="acts"><button type="button" class="main" id="close">🔍 لقطة قريبة للباركود</button><label class="file">📸 بكاميرا الجهاز<input type="file" id="closeF" accept="image/*" capture="environment"></label></div>`}
      <div class="scr"><table><tr><th></th><th>الطريقة الجديدة</th><th>الطريقة الحالية</th></tr>
        <tr><th>قراءة الباركود</th><td class="${z ? 'y' : 'n'}">${z ? '✓ قُرئ' : '✕ لم يُقرأ'}</td><td class="${c.o ? 'y' : 'n'}">${c.o ? '✓ قُرئ' : '✕ لم يُقرأ'}</td></tr></table></div>
      <div class="two">${c.qr ? `<figure><img alt="قصاصة الباركود" src="${url(c.qr)}"><figcaption>قصاصة الباركود بدقتها الكاملة: عرضه ${c.qw} بكسل · ${kb(c.qr)}</figcaption></figure>` : ''}
        <figure><img alt="نسخة الفاتورة" src="${url(c.copy)}"><figcaption>نسخة الفاتورة: ${c.cw}×${c.ch} · ${kb(c.copy)}</figcaption></figure></div>
      <small>${NAME[c.how]} · الصورة الأصلية ${c.w}×${c.h} بكسل · زمن قراءة الباركود ${(c.ms / 1000).toFixed(1)} ثانية</small>`;
    const b = $('close'), f = $('closeF'); if (b) b.onclick = () => openCam(true); if (f) f.onchange = e => file(e, runClose);
    showLog(); el.scrollIntoView({ block: 'start' });
  }
  function showLog() {
    const L = logs(), el = $('log'); el.hidden = !L.length; if (!L.length) return;
    const s = k => L.filter(l => l[k]).length;
    el.innerHTML = `<h2>نتائج التجربة: ${L.length} صورة</h2><p style="margin:0">قُرئ الباركود بالطريقة الجديدة في <b>${s('n')}</b>، وبالطريقة الحالية في <b>${s('o')}</b>${s('c') ? `، وباللقطة القريبة في <b>${s('c')}</b> إضافية` : ''}.</p>
      <div class="scr"><table><tr><th>دقة الصورة</th><th>عرض الباركود</th><th>الجديدة</th><th>الحالية</th></tr>${L.map(l => `<tr><td><bdi>${l.w}×${l.h}</bdi><br><small>${NAME[l.how]}</small></td><td>${l.qw || '—'}</td><td class="${l.n || l.c ? 'y' : 'n'}">${l.n ? '✓' : l.c ? '✓ قريبة' : '✕'}</td><td class="${l.o ? 'y' : 'n'}">${l.o ? '✓' : '✕'}</td></tr>`).reverse().join('')}</table></div>
      <button type="button" id="clr">مسح النتائج</button>`;
    $('clr').onclick = () => { localStorage.removeItem(LK); showLog(); };
  }

  // ---------- الكاميرا: صورة ثابتة بأعلى دقة، ولقطة الفيديو للمقارنة ----------
  let stream = null, forQr = false, shooting = false;
  function closeCam() { if (stream) stream.getTracks().forEach(t => t.stop()); stream = null; $('v').srcObject = null; $('cam').hidden = true; }
  async function openCam(close) {
    forQr = !!close; say('');
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) { say('الكاميرا داخل الصفحة غير متاحة في هذا المتصفح. استعمل «📸 كاميرا الجهاز».'); return; }
    try { stream = await navigator.mediaDevices.getUserMedia({ audio: false, video: { facingMode: { ideal: 'environment' }, width: { ideal: 3840 }, height: { ideal: 2160 } } }); }
    catch (e) { say('لم تُفتح الكاميرا. اسمح بها من إعدادات المتصفح، أو استعمل «📸 كاميرا الجهاز».'); return; }
    $('camT').textContent = forQr ? 'قرّب حتى يملأ الباركود نصف الشاشة' : 'اجعل الفاتورة تملأ الشاشة، وثبّت الجوال';
    $('cam').hidden = false; $('v').srcObject = stream; try { await $('v').play(); } catch (e) { } $('shot').focus();
  }
  async function still(track) {
    if (!window.ImageCapture) return null;
    try {
      const ic = new ImageCapture(track); let o;
      try { const c = await ic.getPhotoCapabilities(); if (c.imageWidth && c.imageWidth.max && c.imageHeight && c.imageHeight.max) o = { imageWidth: c.imageWidth.max, imageHeight: c.imageHeight.max }; } catch (e) { }
      const wait = p => Promise.race([p, new Promise((_, no) => setTimeout(() => no(new Error('timeout')), 8000))]);
      let b; try { b = await wait(ic.takePhoto(o)); } catch (e) { if (!o) throw e; b = await wait(ic.takePhoto()); }
      return await load(b);
    } catch (e) { console.warn('takePhoto', e); return null; }
  }
  $('shot').onclick = async () => {
    const v = $('v'); if (shooting || !stream || !v.videoWidth) return; shooting = true; $('shot').disabled = true; $('shot').textContent = '⏳ ثبّت الجوال…';
    try {
      const frame = draw(v), ph = await still(stream.getVideoTracks()[0]), closeUp = forQr;
      if (!stream) return; // أُغلقت الكاميرا أثناء الالتقاط
      const best = ph && ph.width * ph.height > frame.width * frame.height ? ph : frame; closeCam();
      if (closeUp) await runClose(best); else await run(best, 'cam', frame);
    } finally { shooting = false; $('shot').disabled = false; $('shot').textContent = '📷 التقط الصورة'; }
  };
  $('camX').onclick = closeCam;
  document.addEventListener('keydown', e => { if (e.key === 'Escape' && !$('cam').hidden) closeCam(); });
  addEventListener('pagehide', closeCam);
  $('go').onclick = () => openCam(false);
  async function file(e, f) { const b = e.target.files[0]; e.target.value = ''; if (!b) return; say('جارٍ فتح الصورة…'); let c; try { c = await load(b); } catch (er) { say('لم يستطع المتصفح فتح هذه الصورة. جرّب صورة JPG أو PNG.'); return; } await f(c); }
  $('native').onchange = e => file(e, c => run(c, 'native'));
  $('pick').onchange = e => file(e, c => run(c, 'file'));
  showLog(); zx().catch(e => console.warn(e));
})();
