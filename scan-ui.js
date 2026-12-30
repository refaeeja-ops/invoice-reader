/* scan-ui.js — شاشة «📷 مسح فاتورة» داخل التطبيق (تعتمد على scan.js)
   DocScanUI.open(onDone)       يفتح الكاميرا المباشرة؛ إن لم تُتح يفتح كاميرا الجهاز (input#cam) ثم تمر الصورة بالماسح
   DocScanUI.addFile(file, cb)  يمرر صورة من كاميرا الجهاز عبر الماسح (قص + تصحيح + تحسين)
   في النهاية: صفحة واحدة → ملف JPEG، عدة صفحات → ملف PDF واحد (فاتورة واحدة)، ثم onDone([file]) */
(function () {
  'use strict';
  const css = `
#dsU{position:fixed;inset:0;z-index:9000;background:#fff;color:#0f1222;display:none;font:16px/1.5 -apple-system,"Segoe UI",Tahoma,sans-serif;direction:rtl;overflow:auto}
#dsU.on{display:block}
#dsU .dsS{display:none;padding:12px 14px calc(20px + env(safe-area-inset-bottom));max-width:760px;margin:0 auto}
#dsU .dsS.on{display:block}
#dsU h2{font-size:18px;margin:4px 0 8px}
#dsU .dsN{color:#2f3550;font-size:14px;margin:4px 0}
#dsU .dsB{display:flex;flex-direction:column;align-items:center;justify-content:center;gap:2px;flex:1;min-height:50px;padding:8px 10px;border:2px solid #0f1222;border-radius:12px;background:#fff;color:#0f1222;font:inherit;font-weight:700;cursor:pointer;margin:5px 0}
#dsU .dsB.p{background:#1838b8;border-color:#1838b8;color:#fff}
#dsU .dsB.ok{background:#0b6a35;border-color:#0b6a35;color:#fff}
#dsU .dsR{display:flex;gap:8px}
#dsU .dsC{display:flex;gap:6px;margin:6px 0}
#dsU .dsC button{flex:1;min-height:44px;border:2px solid #0f1222;background:#fff;color:#0f1222;border-radius:22px;font:inherit;font-weight:700;cursor:pointer}
#dsU .dsC button[aria-pressed="true"]{background:#0f1222;color:#fff}
#dsU #dsImg{width:100%;max-height:56vh;object-fit:contain;border:1px solid #a9b1c8;border-radius:6px;display:block;background:#fff}
#dsU #dsQr{margin:6px 0;font-weight:700}
#dsU #dsQr.y{color:#0b6a35}
#dsU #dsQr.n{color:#8a4b00}
#dsU #dsQr .dsB{width:100%;color:#0f1222}
#dsU .dsPg{display:flex;gap:8px;overflow-x:auto;padding:4px 0 8px}
#dsU .dsPg button{flex:0 0 auto;width:64px;padding:0;border:2px solid #a9b1c8;border-radius:6px;background:#fff;font:inherit;font-size:12px;cursor:pointer}
#dsU .dsPg button[aria-current="true"]{border-color:#1838b8;border-width:3px}
#dsU .dsPg img{width:100%;height:80px;object-fit:cover;display:block}
#dsLive{position:fixed;inset:0;background:#000;display:none;z-index:9001}
#dsLive.on{display:block}
#dsLive video,#dsLive canvas{position:absolute;inset:0;width:100%;height:100%;object-fit:contain}
#dsMsg{position:absolute;top:max(12px,env(safe-area-inset-top));left:118px;right:12px;text-align:center;color:#fff;background:rgba(0,0,0,.6);padding:8px 10px;border-radius:10px;font-weight:700}
#dsLive .dsBar{position:absolute;bottom:max(18px,env(safe-area-inset-bottom));left:0;right:0;display:flex;align-items:center;justify-content:space-around}
#dsLive .dsBar button{background:rgba(0,0,0,.55);color:#fff;border:2px solid #fff;border-radius:24px;padding:10px 12px;font:inherit;font-weight:700;min-width:86px}
#dsLive .dsBar{min-height:76px;pointer-events:none}
#dsLive .dsBar button{pointer-events:auto}
#dsLive #dsShut{position:absolute;left:50%;top:0;margin-left:-38px;width:76px;height:76px;min-width:0;border-radius:50%;background:#fff;border:6px solid rgba(255,255,255,.5);background-clip:padding-box;padding:0}
#dsLive #dsLX{position:absolute;top:max(12px,env(safe-area-inset-top));left:12px;min-height:44px;background:#c21616;color:#fff;border:2px solid #fff;border-radius:22px;padding:6px 16px;font:inherit;font-weight:700;cursor:pointer}
#dsLive #dsTorch[aria-pressed="true"]{background:#ffd400;color:#0f1222}
#dsLive #dsTorch.hint{box-shadow:0 0 0 4px #ffd400}
#dsLive #dsDoneL{background:#0b6a35;border-color:#0b6a35}
#dsU .dsH{display:flex;align-items:center;justify-content:space-between;gap:8px}
#dsU #dsCancel{flex:0 0 auto;min-height:44px;background:#c21616;border-color:#c21616;color:#fff;padding:4px 14px}
#dsU .dsGo{position:sticky;bottom:0;background:#fff;border-top:1px solid #a9b1c8;padding:4px 0 max(4px,env(safe-area-inset-bottom));z-index:1}
#dsU #dsWarn{border:2px solid #c21616;background:#fff1f0;color:#8a0f0f;border-radius:12px;padding:8px 10px;margin:6px 0;font-weight:700}
#dsU #dsWarn .dsB{width:100%;background:#c21616;border-color:#c21616;color:#fff}
#dsEw{position:relative;touch-action:none;user-select:none;-webkit-user-select:none;margin:6px 0}
#dsEw canvas{display:block;margin:0 auto}
#dsLp{position:fixed;width:120px;height:120px;border-radius:50%;border:3px solid #fff;box-shadow:0 0 0 2px #1838b8,0 4px 12px rgba(0,0,0,.4);pointer-events:none;display:none;z-index:9003}
#dsBz{position:fixed;inset:0;background:rgba(255,255,255,.8);display:none;align-items:center;justify-content:center;z-index:9002;font-weight:700;font-size:18px;color:#0f1222}
#dsBz.on{display:flex}`;
  const html = `
<section class="dsS" id="dsRes">
  <div class="dsH"><h2>📄 الصفحة <span id="dsResN"></span></h2><button type="button" class="dsB" id="dsCancel">✕ إلغاء المسح</button></div>
  <div id="dsWarn" role="alert" hidden><span id="dsWarnT"></span><button type="button" class="dsB" id="dsAgain">📷 أعد تصوير الصفحة</button></div>
  <div class="dsC" role="group" aria-label="شكل الصفحة"><button type="button" data-m="clean">✨ محسّنة</button><button type="button" data-m="bw">⚫ أبيض وأسود</button><button type="button" data-m="color">🎨 أصلية</button></div>
  <div id="dsQr" role="status"></div>
  <img id="dsImg" alt="الفاتورة بعد المسح">
  <div class="dsPg" id="dsPg"></div>
  <div class="dsR"><button type="button" class="dsB" id="dsRot">↻ تدوير</button><button type="button" class="dsB" id="dsEdB">✂️ تعديل الحواف</button><button type="button" class="dsB" id="dsDel">🗑 حذف الصفحة</button></div>
  <div class="dsR dsGo"><button type="button" class="dsB" id="dsMore">➕ صفحة أخرى<small style="font-weight:400">لنفس الفاتورة</small></button><button type="button" class="dsB ok" id="dsOk">✓ تم، اقرأ الفاتورة</button></div>
</section>
<section class="dsS" id="dsFb">
  <h2>📷 مسح فاتورة</h2>
  <p class="dsN">لم يسمح المتصفح بفتح الكاميرا داخل الصفحة. افتح كاميرا الجهاز وصوّر الفاتورة، ثم يقصّها الماسح ويصححها بنفس الطريقة.</p>
  <label class="dsB p" style="position:relative">📸 افتح كاميرا الجهاز<input id="dsFbIn" type="file" accept="image/*" capture="environment" style="position:absolute;inset:0;opacity:0;width:100%"></label>
  <div class="dsR"><button type="button" class="dsB" id="dsFbX">رجوع</button></div>
</section>
<section class="dsS" id="dsEd">
  <h2>✂️ اسحب الزوايا الأربع إلى أطراف الفاتورة</h2>
  <p class="dsN" id="dsEdMsg"></p>
  <div id="dsEw"><canvas id="dsEc"></canvas></div>
  <div class="dsR"><button type="button" class="dsB" id="dsRe">🔍 اكتشاف تلقائي</button><button type="button" class="dsB" id="dsFull">⛶ الصورة كاملة</button></div>
  <div class="dsR"><button type="button" class="dsB" id="dsEdX">رجوع</button><button type="button" class="dsB p" id="dsEdOk">✓ قص وتصحيح</button></div>
</section>
<div id="dsLive" aria-label="الكاميرا"><video id="dsV" playsinline muted autoplay></video><canvas id="dsOv"></canvas><div id="dsMsg">وجّه الكاميرا إلى الفاتورة</div>
  <button type="button" id="dsLX">✕ إغلاق</button>
  <div class="dsBar"><button type="button" id="dsTorch" aria-pressed="false">💡 إضاءة</button><button type="button" id="dsShut" aria-label="التقاط"></button><span id="dsSp" style="min-width:86px"></span></div>
  <div class="dsBar" style="bottom:calc(max(18px,env(safe-area-inset-bottom)) + 92px)"><button type="button" id="dsDoneL" hidden></button></div></div>
<canvas id="dsLp" width="120" height="120"></canvas>
<div id="dsBz">⏳ جارٍ المعالجة…</div>`;

  let root, pages = [], cur = -1, onDone = null, edSrc = null, edQuad = null, edIdx = -1;
  const SIDE = 3200; // أطول ضلع للصفحة المحفوظة (نحو 275 نقطة/بوصة لورقة A4)
  const $ = id => document.getElementById(id);
  const mk = (w, h) => { const c = document.createElement('canvas'); c.width = w; c.height = h; return c; };
  const tick = () => new Promise(r => setTimeout(r, 30));
  const busy = (on, t) => { $('dsBz').textContent = t || '⏳ جارٍ المعالجة…'; $('dsBz').classList.toggle('on', !!on); };
  const show = id => { root.querySelectorAll('.dsS').forEach(s => s.classList.toggle('on', s.id === id)); root.scrollTop = 0; };
  function toCanvas(img, max) {
    const w = img.naturalWidth || img.videoWidth || img.width, h = img.naturalHeight || img.videoHeight || img.height;
    const s = Math.min(1, (max || 4032) / Math.max(w, h)), c = mk(Math.round(w * s), Math.round(h * s));
    c.getContext('2d').drawImage(img, 0, 0, c.width, c.height); return c;
  }
  const area = q => Math.abs(q.reduce((a, p, i) => { const r = q[(i + 1) % 4]; return a + p.x * r.y - r.x * p.y; }, 0)) / 2;
  const fullQuad = c => { const m = Math.min(c.width, c.height) * 0.03; return [{ x: m, y: m }, { x: c.width - m, y: m }, { x: c.width - m, y: c.height - m }, { x: m, y: c.height - m }]; };

  function build() {
    if (root) return;
    const st = document.createElement('style'); st.textContent = css; document.head.appendChild(st);
    root = document.createElement('div'); root.id = 'dsU'; root.setAttribute('role', 'dialog'); root.setAttribute('aria-label', 'مسح فاتورة'); root.innerHTML = html;
    document.body.appendChild(root);
    root.querySelectorAll('.dsC button').forEach(b => b.onclick = async () => { const p = pages[cur]; p.mode = b.dataset.m; busy(true); await tick(); await wake(p); await render(p); busy(false); showRes(); });
    $('dsRot').onclick = async () => { const p = pages[cur]; p.rot = (p.rot + 1) % 4; busy(true); await tick(); await wake(p); await render(p); busy(false); showRes(); };
    $('dsEdB').onclick = async () => { const p = pages[cur], i = cur; if (!p.src) { busy(true); await tick(); await wake(p); busy(false); } openEdit(p.src, p.quad, i); };
    $('dsDel').onclick = () => { const p = pages.splice(cur, 1)[0]; if (p && p.url) URL.revokeObjectURL(p.url); cur = pages.length - 1; if (pages.length) showRes(); else openLive(); };
    $('dsAgain').onclick = () => { const p = pages[cur]; if (p) p.redo = true; openLive(); };
    $('dsMore').onclick = () => { pages.forEach(p => delete p.redo); openLive(); };
    $('dsTorch').onclick = async () => { const t = L.stream && L.stream.getVideoTracks()[0]; if (!t) return; const on = !L.torch; try { await t.applyConstraints({ ...CAM, advanced: [{ torch: on }] }); L.torch = on; } catch (e) { $('dsTorch').hidden = true; } $('dsTorch').setAttribute('aria-pressed', L.torch); $('dsTorch').classList.remove('hint'); };
    $('dsOk').onclick = finish;
    $('dsCancel').onclick = () => { if (!pages.length || confirm('إلغاء المسح وحذف ' + pages.length + ' صفحة ممسوحة؟')) close(); };
    $('dsRe').onclick = () => { const d = DocScan.detect(edSrc); if (d) { edQuad = d.quad; $('dsEdMsg').textContent = 'تم الاكتشاف التلقائي.'; } else $('dsEdMsg').textContent = 'لم أجد حدودًا واضحة؛ اسحب الزوايا يدويًا.'; drawEdit(); };
    $('dsFull').onclick = () => { edQuad = fullQuad(edSrc); drawEdit(); };
    $('dsEdX').onclick = () => { edSrc = null; if (edIdx >= 0 || pages.length) { cur = edIdx >= 0 ? edIdx : cur; showRes(); } else openLive(); };
    $('dsEdOk').onclick = async () => {
      busy(true, '⏳ قص وتصحيح الميل…'); await tick();
      const q = DocScan.order(edQuad), p = edIdx >= 0 ? pages[edIdx] : { src: edSrc, mode: 'clean', rot: 0, qr: edSrc.qr };
      p.quad = q; p.warp = DocScan.warp(edSrc, q, SIDE); await render(p); p.q = judge(p);
      if (edIdx < 0) addPage(p); else cur = edIdx;
      edSrc = null; busy(false); showRes();
    };
    const cv = $('dsEc');
    cv.addEventListener('pointerdown', e => {
      const p = evPos(e); let best = -1, bd = 40 / E.k;
      edQuad.forEach((q, i) => { const d = Math.hypot(q.x - p.x, q.y - p.y); if (d < bd) { bd = d; best = i; } });
      if (best < 0) return; E.drag = best; cv.setPointerCapture(e.pointerId); loupe(p); drawEdit(); e.preventDefault();
    });
    cv.addEventListener('pointermove', e => { if (E.drag < 0) return; const p = evPos(e); edQuad[E.drag] = { x: Math.max(0, Math.min(edSrc.width, p.x)), y: Math.max(0, Math.min(edSrc.height, p.y)) }; loupe(p); drawEdit(); });
    const end = () => { E.drag = -1; $('dsLp').style.display = 'none'; if (edSrc) drawEdit(); };
    cv.addEventListener('pointerup', end); cv.addEventListener('pointercancel', end);
    $('dsFbIn').onchange = async e => { const f = e.target.files[0]; e.target.value = ''; if (!f) return; await window.DocScanUI.addFile(f); };
    $('dsFbX').onclick = () => { if (pages.length) showRes(); else close(); };
    $('dsShut').onclick = capture;
    $('dsLX').onclick = () => { closeLive(); if (pages.length) showRes(); else close(); };
    $('dsDoneL').onclick = () => { closeLive(); showRes(); };
    window.addEventListener('resize', () => { if (edSrc && $('dsEd').classList.contains('on')) drawEdit(); });
  }

  async function render(p) {
    let c = DocScan.enhance(p.warp, p.mode);
    for (let i = 0; i < p.rot; i++) c = DocScan.rotate(c);
    const blob = await new Promise(r => c.toBlob(r, 'image/jpeg', 0.92));
    if (p.url) URL.revokeObjectURL(p.url);
    p.blob = blob; p.url = URL.createObjectURL(blob);
  }
  // الصفحات السابقة تُحفظ مضغوطة، وتُعاد عند تعديلها فقط، حتى لا تمتلئ ذاكرة الجوال بالصور عالية الدقة
  async function park(keep) {
    for (const p of pages) {
      if (p === keep || !p.src) continue;
      if (!p.srcB) p.srcB = await new Promise(r => p.src.toBlob(r, 'image/jpeg', 0.95));
      if (!p.srcB) continue; // لم تُضغط: تبقى كما هي
      p.src.width = p.src.height = 0; p.warp.width = p.warp.height = 0; p.src = p.warp = null;
    }
  }
  async function wake(p) {
    if (p.src) return;
    await park(p);
    p.src = await fromBlob(p.srcB, i => toCanvas(i)); p.warp = DocScan.warp(p.src, p.quad, SIDE);
  }
  async function fromBlob(b, fn) { const u = URL.createObjectURL(b); try { const im = new Image(); im.src = u; await im.decode(); return fn(im); } finally { URL.revokeObjectURL(u); } }
  // big: الصورة بدقتها الأصلية. يُقرأ منها الباركود أولًا، ثم تُصغَّر للقص والتحسين
  async function addSource(big, seen) {
    root.classList.add('on'); busy(true, '⏳ قراءة الباركود…'); await tick(); await park();
    const r = await window.QR.read(big), src = toCanvas(big); big.width = big.height = 0; src.qr = r;
    busy(true, '⏳ اكتشاف حدود الفاتورة…'); await tick();
    // seen: الإطار الذي ظهر على الكاميرا (نِسب من 0 إلى 1)، ليُقص نفس ما رآه المستخدم
    let det = DocScan.detect(src, seen ? { near: seen.map(p => ({ x: p.x * src.width, y: p.y * src.height })) } : undefined);
    // جزء من الفاتورة (شريط في أسفلها أو جدول) بدل الورقة كلها: نرجع إلى الإطار الذي رآه المستخدم
    if (seen) { const sq = seen.map(p => ({ x: p.x * src.width, y: p.y * src.height })); if (!det || area(det.quad) < area(sq) * .6) det = { quad: sq }; }
    if (!det) { busy(false); openEdit(src, fullQuad(src), -1, 'لم أجد حدود الورقة بوضوح، حرّك الزوايا إلى أطراف الفاتورة.'); return; }
    const p = { src, quad: det.quad, mode: 'clean', rot: 0, qr: src.qr };
    busy(true, '⏳ قص وتصحيح الميل…'); await tick();
    p.warp = DocScan.warp(src, p.quad, SIDE); await render(p);
    p.q = judge(p); addPage(p); busy(false); showRes();
  }
  // صفحة جديدة، أو بدل الصفحة التي طلب المستخدم إعادة تصويرها. الباركود المقروء من القديمة يبقى إن لم يُقرأ من الجديدة
  function addPage(p) {
    const i = pages.findIndex(x => x.redo); if (i < 0) { pages.push(p); cur = pages.length - 1; return; }
    const o = pages[i]; if (o.url) URL.revokeObjectURL(o.url); if (o.qr && o.qr.zatca && !(p.qr && p.qr.zatca)) p.qr = o.qr; pages[i] = p; cur = i;
  }
  // هل تصلح الصورة للقراءة؟ الحدود من تجربة القارئ على فواتير مموّهة بدرجات: تحت 0.18 تبدأ الأخطاء
  const BLUR = 0.18;
  function judge(p) {
    try {
      const d = (a, b) => Math.hypot(a.x - b.x, a.y - b.y), q = p.quad, len = Math.max(d(q[0], q[1]), d(q[1], q[2]), d(q[2], q[3]), d(q[3], q[0]));
      const m = DocScan.quality(p.warp);
      return m.sharp != null && m.sharp < BLUR ? 'الصورة مهتزة أو غير واضحة، وقد تُقرأ الأرقام خطأ.' : len < 1100 ? 'الفاتورة صغيرة في الصورة، وقد لا تُقرأ الأرقام. قرّب الجوال أكثر.' : m.light < 60 ? 'الصورة مظلمة، وقد تُقرأ الأرقام خطأ. زد الإضاءة.' : '';
    } catch (e) { console.warn(e); return ''; }
  }
  function showRes() {
    L.qr = L.deep = false; pages.forEach(p => delete p.redo);
    const p = pages[cur]; if (!p) { openLive(); return; }
    $('dsWarn').hidden = !p.q; $('dsWarnT').textContent = p.q ? '⚠ ' + p.q : '';
    $('dsResN').textContent = pages.length > 1 ? (cur + 1) + ' من ' + pages.length : '';
    $('dsImg').src = p.url; drawQr(p);
    root.querySelectorAll('.dsC button').forEach(b => b.setAttribute('aria-pressed', b.dataset.m === p.mode));
    const pg = $('dsPg'); pg.innerHTML = ''; pg.hidden = pages.length < 2;
    pages.forEach((q, i) => { const b = document.createElement('button'); b.type = 'button'; b.setAttribute('aria-current', i === cur); b.innerHTML = `<img src="${q.url}" alt="">صفحة ${i + 1}`; b.onclick = () => { cur = i; showRes(); }; pg.appendChild(b); });
    $('dsOk').firstChild.textContent = pages.length > 1 ? `✓ تم، اقرأ الفاتورة (${pages.length} صفحات)` : '✓ تم، اقرأ الفاتورة';
    show('dsRes');
  }

  // ----- الباركود: نتيجته تحت العنوان، واللقطة القريبة اختيارية -----
  const hasQr = () => pages.some(p => p.qr && p.qr.zatca);
  function drawQr(p) {
    const el = $('dsQr'), z = p.qr && p.qr.zatca; el.className = z ? 'y' : 'n'; el.textContent = '';
    if (z) { el.textContent = '✓ قُرئ الباركود: ' + z.seller; return; }
    if (hasQr()) return; // قُرئ من صفحة أخرى لنفس الفاتورة
    el.append(p.qr && p.qr.raw ? 'وُجد رمز، لكنه ليس باركود فاتورة ضريبية' : p.qr ? 'وُجد الباركود ولم يُقرأ' : 'لم يُعثر على باركود');
    const b = document.createElement('button'); b.type = 'button'; b.className = 'dsB'; b.innerHTML = '🔍 لقطة قريبة للباركود<small style="font-weight:400">اختياري</small>';
    b.onclick = () => openLive(true); el.appendChild(b);
  }
  function gotQr(r) { if (navigator.vibrate) navigator.vibrate(40); closeLive(); pages[cur].qr = r; showRes(); }
  async function qrTick() { // الكاميرا مفتوحة للباركود: تُقرأ اللقطات وحدها حتى يُقرأ، وزر الالتقاط يحاول بعمق
    const v = $('dsV'); if (!L.qr || !v.videoWidth || L.busy) return; L.busy = true; const s = L.stream, deep = L.deep; L.deep = false;
    try {
      const r = await window.QR.read(window.QR.full(v), { quick: !deep });
      if (L.stream !== s || !L.qr) return; // أُغلقت الكاميرا أثناء القراءة
      if (r && r.zatca) gotQr(r); else if (deep) $('dsMsg').textContent = 'لم يُقرأ. قرّب الجوال قليلًا أو ابتعد، وتجنّب اللمعان';
    } finally { L.busy = false; }
  }
  async function closeShot(c) { // لقطة قريبة من كاميرا الجهاز
    busy(true, '⏳ قراءة الباركود…'); await tick(); const r = await window.QR.read(c); busy(false);
    if (r && r.zatca) gotQr(r); else { showRes(); $('dsQr').prepend('لم يُقرأ من اللقطة القريبة. '); }
  }

  // ----- تعديل الحواف -----
  const E = { k: 1, drag: -1 };
  function openEdit(src, quad, idx, msg) {
    edSrc = src; edQuad = quad.map(p => ({ x: p.x, y: p.y })); edIdx = idx;
    $('dsEdMsg').textContent = msg || 'عدّل الزوايا فقط إن لزم.'; show('dsEd'); requestAnimationFrame(drawEdit);
  }
  function drawEdit() {
    const cv = $('dsEc'), W = $('dsEw').clientWidth || 340, H = window.innerHeight * 0.6;
    E.k = Math.min(W / edSrc.width, H / edSrc.height);
    cv.width = Math.round(edSrc.width * E.k); cv.height = Math.round(edSrc.height * E.k);
    const x = cv.getContext('2d'); x.drawImage(edSrc, 0, 0, cv.width, cv.height);
    const q = edQuad.map(p => ({ x: p.x * E.k, y: p.y * E.k }));
    x.save(); x.fillStyle = 'rgba(0,0,0,.45)'; x.beginPath(); x.rect(0, 0, cv.width, cv.height);
    x.moveTo(q[0].x, q[0].y); for (let i = 3; i >= 0; i--) x.lineTo(q[i].x, q[i].y); x.closePath(); x.fill('evenodd'); x.restore();
    x.strokeStyle = '#19c25b'; x.lineWidth = 3; x.beginPath(); q.forEach((p, i) => i ? x.lineTo(p.x, p.y) : x.moveTo(p.x, p.y)); x.closePath(); x.stroke();
    q.forEach((p, i) => { x.beginPath(); x.arc(p.x, p.y, 14, 0, 7); x.fillStyle = i === E.drag ? '#1838b8' : 'rgba(255,255,255,.9)'; x.fill(); x.lineWidth = 3; x.strokeStyle = '#19c25b'; x.stroke(); });
  }
  function evPos(e) { const r = $('dsEc').getBoundingClientRect(); return { x: (e.clientX - r.left) / E.k, y: (e.clientY - r.top) / E.k, cx: e.clientX, cy: e.clientY }; }
  function loupe(p) {
    const Lp = $('dsLp'), x = Lp.getContext('2d'), z = 1.5 / E.k;
    Lp.style.display = 'block'; Lp.style.left = (p.cx - 60) + 'px'; Lp.style.top = Math.max(4, p.cy - 170) + 'px';
    x.fillStyle = '#000'; x.fillRect(0, 0, 120, 120);
    x.drawImage(edSrc, p.x - 60 * z, p.y - 60 * z, 120 * z, 120 * z, 0, 0, 120, 120);
    x.strokeStyle = '#19c25b'; x.lineWidth = 2; x.beginPath(); x.moveTo(60, 40); x.lineTo(60, 80); x.moveTo(40, 60); x.lineTo(80, 60); x.stroke();
  }

  // ----- الكاميرا المباشرة -----
  const CAM = { facingMode: { ideal: 'environment' }, width: { ideal: 3840 }, height: { ideal: 2160 } }; // applyConstraints يستبدل القيود كلها، فتُعاد معه وإلا انخفضت الدقة
  const L = { stream: null, timer: 0, tr: DocScan.tracker(), busy: false, qr: false, deep: false, torch: false, scene: null, raf: 0, view: null, prog: 0, tip: null, tn: 0 };
  async function openLive(qr) {
    L.qr = qr === true;
    root.classList.add('on');
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) { fallback(); return; }
    try {
      L.stream = await navigator.mediaDevices.getUserMedia({ audio: false, video: CAM });
    } catch (e) { fallback(); return; }
    const v = $('dsV'); v.srcObject = L.stream; $('dsLive').classList.add('on');
    try { await v.play(); } catch (e) {}
    L.torch = false; $('dsTorch').hidden = true; $('dsTorch').classList.remove('hint'); $('dsTorch').setAttribute('aria-pressed', 'false');
    try { // زر الإضاءة إن كان الجهاز يدعمه
      const t = L.stream.getVideoTracks()[0], c = t.getCapabilities ? t.getCapabilities() : {}; $('dsTorch').hidden = !c.torch;
    } catch (e) {}
    L.tr.reset(); if (L.qr) $('dsMsg').textContent = 'قرّب الجوال حتى يملأ الباركود نصف الشاشة';
    $('dsDoneL').hidden = L.qr || !pages.length; $('dsDoneL').textContent = '✓ انتهيت (' + pages.length + (pages.length > 1 ? ' صفحات)' : ' صفحة)');
    L.scene = DocScan.scene(); L.view = L.tip = null; L.tn = L.prog = 0; cancelAnimationFrame(L.raf); if (!L.qr) L.raf = requestAnimationFrame(paint);
    clearTimeout(L.timer); L.timer = setTimeout(loop, 220);
  }
  function fallback() { show('dsFb'); } // الكاميرا داخل الصفحة غير متاحة: زر لكاميرا الجهاز (يحتاج لمسة من المستخدم) والصورة تمر بالماسح
  function closeLive() {
    clearTimeout(L.timer); cancelAnimationFrame(L.raf); $('dsLive').classList.remove('on');
    if (L.stream) L.stream.getTracks().forEach(t => t.stop()); L.stream = null;
    const o = $('dsOv'); o.getContext('2d').clearRect(0, 0, o.width, o.height);
  }
  // إرشاد قبل الالتقاط: بُعد الورقة وإضاءتها ولمعانها، من نسخة مصغّرة من الإطار
  function advice(v, q) {
    const X = q.map(p => p.x / v.videoWidth), Y = q.map(p => p.y / v.videoHeight), w = Math.max(...X) - Math.min(...X), h = Math.max(...Y) - Math.min(...Y);
    const c = mk(160, 200), x = c.getContext('2d', { willReadFrequently: true }), bx = Math.max(0, Math.min(...X)) * v.videoWidth, by = Math.max(0, Math.min(...Y)) * v.videoHeight;
    x.drawImage(v, bx + w * v.videoWidth * .1, by + h * v.videoHeight * .1, w * v.videoWidth * .8, h * v.videoHeight * .8, 0, 0, 160, 200);
    const d = x.getImageData(0, 0, 160, 200).data, H = new Uint32Array(256); for (let i = 0; i < d.length; i += 4) H[(d[i] * 3 + d[i + 1] * 6 + d[i + 2]) / 10 | 0]++;
    const n = 32000, pct = k => { let s = 0; for (let i = 0; i < 256; i++) if ((s += H[i]) >= n * k) return i; return 255; }, paper = pct(.6); let hot = 0; for (let i = 251; i < 256; i++) hot += H[i];
    if (paper < 85) return { m: L.torch || $('dsTorch').hidden ? '🌑 الإضاءة ضعيفة، انتقل إلى مكان أضوأ' : '🌑 الإضاءة ضعيفة، اضغط «💡 إضاءة»', dark: true };
    if (Math.max(w, h) < .55) return { m: '🔍 اقترب أكثر حتى تملأ الفاتورة الشاشة' };
    if (paper < 215 && hot > n * .02) return { m: '✨ يوجد لمعان على الورقة، أمِل الجوال قليلًا' };
    return null;
  }
  function loop() { const t0 = performance.now(), s = L.stream; try { liveTick(); } catch (e) { console.warn(e); } if (L.stream && L.stream === s) L.timer = setTimeout(loop, Math.max(60, 200 - (performance.now() - t0))); }
  // الإطار يُرسم مع كل تحديث للشاشة وينساب نحو مكانه الجديد، فلا يقفز بين لقطات الاكتشاف
  function paint(now) {
    L.raf = requestAnimationFrame(paint);
    const v = $('dsV'), o = $('dsOv'), W = o.clientWidth, H = o.clientHeight, x = o.getContext('2d'); if (!v.videoWidth || L.busy) return;
    if (o.width !== W || o.height !== H) { o.width = W; o.height = H; } x.clearRect(0, 0, W, H);
    const q = L.tr.q; if (!q) { L.view = null; return; }
    const f = 1 - Math.exp(-Math.min(100, now - (L.pt || now)) / 90); L.pt = now;
    L.view = L.view ? L.view.map((p, i) => ({ x: p.x + (q[i].x - p.x) * f, y: p.y + (q[i].y - p.y) * f })) : q.map(p => ({ x: p.x, y: p.y }));
    const k = Math.min(W / v.videoWidth, H / v.videoHeight), ox = (W - v.videoWidth * k) / 2, oy = (H - v.videoHeight * k) / 2;
    x.fillStyle = L.tip ? 'rgba(255,170,0,.2)' : 'rgba(25,194,91,' + (0.15 + L.prog * 0.25) + ')'; x.strokeStyle = L.tip ? '#ffaa00' : '#19c25b'; x.lineWidth = 4; x.lineJoin = 'round';
    x.beginPath(); L.view.forEach((p, i) => { const X = ox + p.x * k, Y = oy + p.y * k; i ? x.lineTo(X, Y) : x.moveTo(X, Y); }); x.closePath(); x.fill(); x.stroke();
  }
  const say = t => { const m = $('dsMsg'); if (m.textContent !== t) m.textContent = t; };
  function liveTick() {
    const v = $('dsV'); if (!v.videoWidth || L.busy) return;
    if (L.qr) { qrTick(); return; }
    const mv = L.scene(v);
    const d = DocScan.detect(v, { size: 300, live: true }), q = L.tr.push(d && d.quad, Math.hypot(v.videoWidth, v.videoHeight), mv, mv.still);
    if (!q) { L.tip = null; L.tn = L.prog = 0; say('وجّه الكاميرا إلى الفاتورة (ضعها على سطح داكن إن أمكن)'); return; }
    // التنبيه يظهر إذا تكرر ثلاث لقطات ويختفي بعد أربع بدونه، فلا يومض
    let a = null; try { a = advice(v, q); } catch (e) {}
    if ((a && a.m) === (L.tip && L.tip.m)) L.tn = 0; else if (++L.tn >= (L.tip ? 4 : 3)) { L.tip = a; L.tn = 0; }
    const tip = L.tip; $('dsTorch').classList.toggle('hint', !!(tip && tip.dark && !L.torch));
    const need = 6; L.prog = Math.min(1, L.tr.stable / need);
    // الالتقاط بزر المستخدم فقط (أُلغي التلقائي بطلبه 30 ديسمبر)
    say(tip ? tip.m : L.prog < 1 ? 'ثبّت الجوال ثم اضغط زر الالتقاط' : '✓ جاهز، اضغط زر الالتقاط');
  }
  // صورة ثابتة من الكاميرا بدقتها الكاملة (لقطة الفيديو أقل دقة وأكثر تشويشًا). null إن لم يدعمها المتصفح أو تعذّرت
  async function still(v) {
    const t = L.stream && L.stream.getVideoTracks()[0]; if (!t || !window.ImageCapture) return null;
    let late; const limit = new Promise(r => { late = setTimeout(r, 7000, null); });
    try {
      const ic = new ImageCapture(t); if (!ic.takePhoto) return null;
      const shot = (async () => {
        let set; try { const c = await ic.getPhotoCapabilities(), w = c.imageWidth && c.imageWidth.max, h = c.imageHeight && c.imageHeight.max; if (w && h) { const k = Math.min(1, 4032 / Math.max(w, h)); set = { imageWidth: Math.round(w * k), imageHeight: Math.round(h * k) }; } } catch (e) {}
        try { return await ic.takePhoto(set); } catch (e) { if (!set) throw e; return ic.takePhoto(); }
      })();
      shot.catch(() => {});
      const b = await Promise.race([shot, limit]); if (!b || !b.size) return null;
      return await fromBlob(b, im => { const w = im.naturalWidth, h = im.naturalHeight, W = v.videoWidth, H = v.videoHeight;
        return w * h > W * H && (w > h) === (W > H) ? window.QR.full(im) : null; }); // أقل دقة من الفيديو أو باتجاه مختلف: تُستخدم لقطة الفيديو
    } catch (e) { console.warn('takePhoto', e); return null; } finally { clearTimeout(late); }
  }
  async function capture() {
    if (L.qr) { L.deep = true; $('dsMsg').textContent = 'جارٍ القراءة… ثبّت الجوال'; qrTick(); return; }
    const v = $('dsV'); if (!v.videoWidth || L.busy) return; L.busy = true;
    let c = window.QR.full(v); const s = L.stream, W = v.videoWidth, H = v.videoHeight, q = L.tr.q; if (navigator.vibrate) navigator.vibrate(40);
    $('dsMsg').textContent = '📸 جارٍ التصوير بدقة عالية… ثبّت الجوال';
    const fits = k => Math.abs(k.width / k.height / (W / H) - 1) < 0.02; // الصورة الثابتة قد تكون أوسع من الفيديو فلا تنطبق النسب
    try { const hi = await still(v); if (hi) { c.width = c.height = 0; c = hi; } } finally { L.busy = false; }
    if (L.stream !== s) return; // أغلق المستخدم الكاميرا أثناء التصوير
    const same = fits(c);
    closeLive(); await addSource(c, q && same ? q.map(p => ({ x: p.x / W, y: p.y / H })) : null);
  }

  function stamp() { const d = new Date(), p = n => String(n).padStart(2, '0'); return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`; }
  function lib() {
    return window.PDFLib ? Promise.resolve(window.PDFLib) : new Promise((ok, no) => { const s = document.createElement('script'); s.src = 'vendor/pdf-lib.min.js'; s.onload = () => window.PDFLib ? ok(window.PDFLib) : no(new Error('pdf-lib')); s.onerror = () => no(new Error('تعذّر تحميل مكتبة PDF')); document.head.appendChild(s); });
  }
  async function finish() {
    if (!pages.length) return;
    busy(true, '⏳ تجهيز ملف الفاتورة…'); await tick();
    let file;
    try {
      if (pages.length === 1) file = new File([pages[0].blob], 'مسح-' + stamp() + '.jpg', { type: 'image/jpeg' });
      else {
        const P = await lib(), doc = await P.PDFDocument.create();
        for (const p of pages) {
          const img = await doc.embedJpg(new Uint8Array(await p.blob.arrayBuffer())), W = 595, H = W * img.height / img.width;
          doc.addPage([W, H]).drawImage(img, { x: 0, y: 0, width: W, height: H });
        }
        file = new File([await doc.save()], 'مسح-' + stamp() + '.pdf', { type: 'application/pdf' });
        file.scanOne = true; // صفحات فاتورة واحدة: لا يُسأل عن التقسيم
      }
    } catch (e) { busy(false); alert('تعذّر تجهيز الملف: ' + (e.message || e)); return; }
    const q = pages.find(p => p.qr && p.qr.zatca); if (q) file.qr = q.qr.raw;
    busy(false);
    const cb = onDone; close();
    if (cb) cb([file]);
  }
  function close() {
    L.qr = L.deep = false;
    closeLive(); pages.forEach(p => p.url && URL.revokeObjectURL(p.url)); pages = []; cur = -1; edSrc = null;
    if (root) root.classList.remove('on');
  }

  window.DocScanUI = {
    open(cb) { build(); onDone = cb; pages = []; cur = -1; openLive(); },
    async addFile(file, cb) { // صورة من كاميرا الجهاز (عند تعذّر الكاميرا داخل الصفحة)
      build(); if (cb) onDone = cb;
      const u = URL.createObjectURL(file);
      try { const im = new Image(); im.src = u; await im.decode(); const c = window.QR.full(im); if (L.qr) await closeShot(c); else await addSource(c); }
      catch (e) { close(); if (onDone) onDone([file]); } // صورة لا يقرؤها المتصفح: تُقرأ كما هي
      finally { URL.revokeObjectURL(u); }
    }
  };
})();
