/* العمل دون اتصال (11 ديسمبر 2026)
   - الصفحة نفسها: من الشبكة أولًا دائمًا (أحدث نسخة متى وُجد الإنترنت)، ومن الذاكرة فقط إن لم تتوفر الشبكة.
   - ملفات التطبيق ذات الإصدار (?v=…): تُحفظ لكل إصدار، وتُمسح نسخ الإصدارات القديمة تلقائيًا.
   - المكتبات (vendor/): تُحفظ مرة واحدة. لتحديثها غيّر LIB أدناه.
   - كل ما ليس من موقع التطبيق (الإقرار، Google، Drive…) لا يمر من هنا أبدًا، ولا يُحفظ.
   - version.json و sw.js لا يُحفظان أبدًا، فالتحديث التلقائي يبقى كما هو. */
const APP = 'ir-app-v1', LIB = 'ir-lib-v1', FONT = 'ir-font-v1', KEEP = [APP, LIB, FONT];
const LIBS = ['vendor/pp/ort.wasm.min.js', 'vendor/pp/ort-wasm-simd-threaded.mjs', 'vendor/pp/ort-wasm-simd-threaded.wasm', 'vendor/pp/det.onnx', 'vendor/pp/rec-ar.onnx', 'vendor/pp/rec-latin.onnx', 'vendor/pp/dict.json',
  'vendor/pdf.min.js', 'vendor/pdf.worker.min.js', 'vendor/jsQR.js', 'vendor/zxing-reader.js', 'vendor/zxing_reader.wasm', 'vendor/tesseract.min.js', 'vendor/worker.min.js', 'vendor/pdf-lib.min.js',
  'vendor/core/tesseract-core-simd-lstm.wasm.js', 'vendor/core/tesseract-core-lstm.wasm.js',
  'vendor/lang/ara.traineddata.gz', 'vendor/lang/eng.traineddata.gz', 'vendor/lang/Arabic.traineddata.gz', 'vendor/digits-model.json'];
const BASE = new URL('./', self.location).href, BASEP = new URL(BASE).pathname;
const MAIN = ['', 'index.html'];

self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', e => {
  e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => !KEEP.includes(k)).map(k => caches.delete(k))))
    .then(() => self.clients.claim()));
});
// تنزيل المكتبات في الخلفية (بعد أن يفتح التطبيق) حتى تعمل القراءة دون اتصال
self.addEventListener('message', e => {
  if (e.data !== 'warm') return;
  e.waitUntil(caches.open(LIB).then(async c => {
    for (const p of LIBS) { const u = new URL(p, BASE).href; if (await c.match(u)) continue; try { const r = await fetch(u, { cache: 'no-cache' }); if (r.ok && !r.redirected) await c.put(u, r); } catch { return; } }
  }));
});

const rel = u => u.origin === self.location.origin && u.pathname.startsWith(BASEP) ? u.pathname.slice(BASEP.length) : null;

// يُبقي ملفات الإصدار الحالي فقط
async function prune(v) {
  const c = await caches.open(APP);
  for (const req of await c.keys()) { const m = /[?&]v=(\d+)/.exec(req.url); if (m && m[1] !== v) await c.delete(req); }
}

async function page(req, path) {
  const c = await caches.open(APP), key = new URL(path || './', BASE).href, main = MAIN.includes(path);
  try {
    const ctl = new AbortController(), tm = setTimeout(() => ctl.abort(), 8000);
    const r = await fetch(req, { signal: ctl.signal }); clearTimeout(tm);
    if (r.ok && !r.redirected) { // صفحة دخول Cloudflare لا تُحفظ مكان التطبيق
      const cp = r.clone();
      cp.text().then(async t => {
        await c.put(main ? new URL('./', BASE).href : key, new Response(t, { headers: { 'Content-Type': 'text/html; charset=utf-8' } }));
        const m = /var V = '(\d+)'/.exec(t); if (m && main) await prune(m[1]);
      }).catch(() => { });
    }
    return r;
  } catch (err) {
    const hit = await c.match(main ? new URL('./', BASE).href : key);
    if (hit) return hit; throw err;
  }
}

async function cacheFirst(name, req, key) {
  const c = await caches.open(name), hit = await c.match(key || req);
  if (hit) return hit;
  const r = await fetch(req);
  // Cloudflare Access: عند انتهاء الجلسة يُعاد التوجيه لصفحة الدخول، فلا نحفظ إلا ردًا سليمًا من الموقع نفسه (والخطوط فقط قد تكون opaque)
  if ((r.ok && !r.redirected) || (r.type === 'opaque' && name === FONT)) { const cp = r.clone(); c.put(key || req, cp).catch(() => { }); }
  return r;
}

self.addEventListener('fetch', e => {
  const req = e.request; if (req.method !== 'GET') return;
  const u = new URL(req.url);
  if (u.hostname === 'fonts.googleapis.com' || u.hostname === 'fonts.gstatic.com') { e.respondWith(cacheFirst(FONT, req).catch(() => fetch(req))); return; }
  const p = rel(u); if (p == null) return; // ليس من التطبيق: لا نتدخل
  if (p === 'version.json' || p === 'sw.js') return; // دائمًا من الشبكة
  if (req.mode === 'navigate' || p === '' || p.endsWith('.html')) { e.respondWith(page(req, p)); return; }
  if (p.startsWith('vendor/')) { e.respondWith(cacheFirst(LIB, req, u.origin + u.pathname)); return; }
  if (/[?&]v=\d+/.test(u.search)) { e.respondWith(cacheFirst(APP, req)); return; }
  // باقي ملفات الموقع: من الشبكة، ومن الذاكرة إن انقطعت
  e.respondWith(fetch(req).then(r => { if (r.ok && !r.redirected) { const cp = r.clone(); caches.open(APP).then(c => c.put(req, cp)); } return r; })
    .catch(() => caches.match(req).then(h => h || Promise.reject(new Error('offline')))));
});
