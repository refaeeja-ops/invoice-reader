/* قارئ النص الأساسي داخل المتصفح (عامل في الخلفية): PaddleOCR PP-OCR عبر ONNX Runtime Web. مجاني ومفتوح المصدر، ولا تخرج الصورة من الجهاز.
   1) det: يحدد أماكن الأسطر (PP-OCRv6 tiny).  2) rec-ar: يقرأ العربي واللاتيني (PP-OCRv5).  3) rec-latin: يعيد قراءة الأرقام واللاتيني وحدها لأنه أدق فيها (PP-OCRv6 small). */
'use strict';
importScripts('vendor/pp/ort.wasm.min.js');
const V = new URL('vendor/pp/', self.location.href).href;
ort.env.wasm.wasmPaths = { wasm: V + 'ort-wasm-simd-threaded.wasm', mjs: V + 'ort-wasm-simd-threaded.mjs' };
ort.env.wasm.numThreads = 1; ort.env.logLevel = 'error';
let S = null, keep = null, chain = Promise.resolve();
const get = async n => { const r = await fetch(V + n); if (!r.ok) throw new Error(n + ' ' + r.status); return r; };
// تنزيل مع إرسال النسبة إلى الصفحة. الأحجام بعد فك الضغط (تُحدَّث عند تغيير النماذج)
const SIZE = 14848852 + 934370 + 4046168 + 6085927; let got = 0, sent = 0;
async function bytes(n) {
  const r = await get(n); if (!r.body || !r.body.getReader) { const b = new Uint8Array(await r.arrayBuffer()); got += b.length; return b; }
  const rd = r.body.getReader(), a = []; let len = 0;
  for (;;) { const { done, value } = await rd.read(); if (done) break; a.push(value); len += value.length; got += value.length; const p = Math.min(100, Math.floor(100 * got / SIZE)); if (p > sent) { sent = p; postMessage({ dl: p }); } }
  const out = new Uint8Array(len); let i = 0; for (const c of a) { out.set(c, i); i += c.length; } return out;
}
function load() {
  if (!S) S = (async () => {
    got = sent = 0; ort.env.wasm.wasmBinary = (await bytes('ort-wasm-simd-threaded.wasm')).buffer;
    const dict = await (await get('dict.json')).json(), mk = async n => ort.InferenceSession.create(await bytes(n), { executionProviders: ['wasm'], graphOptimizationLevel: 'all', enableCpuMemArena: false, enableMemPattern: false, logSeverityLevel: 3 });
    const det = await mk('det.onnx'), ar = await mk('rec-ar.onnx'), la = await mk('rec-latin.onnx'); ort.env.wasm.wasmBinary = undefined; // لا نُبقي نسخة ثانية في الذاكرة
    return { det, ar: { s: ar, d: [...dict.ar] }, la: { s: la, d: [...dict.latin] } };
  })().catch(e => { S = null; throw e; });
  return S;
}

// ---------- الصورة ----------
// عينة من الصورة على شبكة: نقطة البداية o ومتجها العرض u والارتفاع v (بالبكسل)، والناتج W×H بقنوات BGR. نأخذ متوسط عدة نقاط عند التصغير
function sample(I, o, u, v, W, H, mean, std) {
  const { data: a, width: w, height: h } = I, n = W * H, out = new Float32Array(3 * n);
  const ux = u[0] / W, uy = u[1] / W, vx = v[0] / H, vy = v[1] / H;
  const nx = Math.max(1, Math.min(4, Math.round(Math.hypot(ux, uy)))), ny = Math.max(1, Math.min(4, Math.round(Math.hypot(vx, vy)))), k = 1 / (nx * ny);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    let r = 0, g = 0, b = 0;
    for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
      const s = x + (i + 0.5) / nx, t = y + (j + 0.5) / ny;
      let X = o[0] + s * ux + t * vx - 0.5, Y = o[1] + s * uy + t * vy - 0.5;
      X = X < 0 ? 0 : X > w - 1.001 ? w - 1.001 : X; Y = Y < 0 ? 0 : Y > h - 1.001 ? h - 1.001 : Y;
      const x0 = X | 0, y0 = Y | 0, fx = X - x0, fy = Y - y0, p = (y0 * w + x0) * 4, q = p + w * 4;
      const A = (1 - fx) * (1 - fy), B = fx * (1 - fy), C = (1 - fx) * fy, D = fx * fy;
      r += A * a[p] + B * a[p + 4] + C * a[q] + D * a[q + 4]; g += A * a[p + 1] + B * a[p + 5] + C * a[q + 1] + D * a[q + 5]; b += A * a[p + 2] + B * a[p + 6] + C * a[q + 2] + D * a[q + 6];
    }
    const m = y * W + x; out[m] = (b * k / 255 - mean[0]) / std[0]; out[n + m] = (g * k / 255 - mean[1]) / std[1]; out[2 * n + m] = (r * k / 255 - mean[2]) / std[2];
  }
  return out;
}

// ---------- أماكن الأسطر ----------
async function detect(I, side) {
  const s = Math.min(1, side / Math.max(I.width, I.height)), W = Math.max(32, Math.round(I.width * s / 32) * 32), H = Math.max(32, Math.round(I.height * s / 32) * 32);
  const x = sample(I, [0, 0], [I.width, 0], [0, I.height], W, H, [.485, .456, .406], [.229, .224, .225]);
  const det = (await load()).det, r = await det.run({ [det.inputNames[0]]: new ort.Tensor('float32', x, [1, 3, H, W]) }), m = r[det.outputNames[0]].data;
  const seen = new Uint8Array(W * H), st = new Int32Array(W * H), out = [], kx = I.width / W, ky = I.height / H;
  for (let i0 = 0; i0 < W * H; i0++) {
    if (seen[i0] || !(m[i0] > .3)) continue;
    let n = 0, sum = 0, cnt = 0; const lo = new Map(), hi = new Map(); st[n++] = i0; seen[i0] = 1;
    while (n) {
      const p = st[--n], X = p % W, Y = (p / W) | 0; sum += m[p]; cnt++;
      if (!lo.has(Y) || X < lo.get(Y)) lo.set(Y, X); if (!hi.has(Y) || X > hi.get(Y)) hi.set(Y, X);
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) { const a = X + dx, b = Y + dy, q = b * W + a; if (a >= 0 && b >= 0 && a < W && b < H && !seen[q] && m[q] > .3) { seen[q] = 1; st[n++] = q; } }
    }
    if (cnt < 8 || sum / cnt < .5) continue;
    const pts = []; for (const [y, a] of lo) pts.push([a, y], [hi.get(y) + 1, y], [a, y + 1], [hi.get(y) + 1, y + 1]);
    const R = minRect(hull(pts)); if (Math.min(R.w, R.h) < 3) continue;
    const d = R.w * R.h * 1.5 / (2 * (R.w + R.h)); let w = R.w + 2 * d, h = R.h + 2 * d, a = R.a;
    while (a > Math.PI / 4) { a -= Math.PI / 2; [w, h] = [h, w]; } while (a <= -Math.PI / 4) { a += Math.PI / 2; [w, h] = [h, w]; }
    const c = Math.cos(a), z = Math.sin(a), u = [w * c * kx, w * z * ky], v = [-h * z * kx, h * c * ky];
    out.push({ o: [R.cx * kx - (u[0] + v[0]) / 2, R.cy * ky - (u[1] + v[1]) / 2], u, v });
  }
  return out;
}
function hull(p) {
  p.sort((a, b) => a[0] - b[0] || a[1] - b[1]); const cr = (o, a, b) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
  const half = q => { const h = []; for (const x of q) { while (h.length > 1 && cr(h[h.length - 2], h[h.length - 1], x) <= 0) h.pop(); h.push(x); } h.pop(); return h; };
  return half(p).concat(half(p.slice().reverse()));
}
function minRect(h) {
  let best = null;
  for (let i = 0; i < h.length; i++) {
    const p = h[i], q = h[(i + 1) % h.length], a = Math.atan2(q[1] - p[1], q[0] - p[0]), c = Math.cos(a), s = Math.sin(a); let x0 = 1e9, x1 = -1e9, y0 = 1e9, y1 = -1e9;
    for (const [x, y] of h) { const X = x * c + y * s, Y = y * c - x * s; if (X < x0) x0 = X; if (X > x1) x1 = X; if (Y < y0) y0 = Y; if (Y > y1) y1 = Y; }
    const A = (x1 - x0) * (y1 - y0); if (!best || A < best.A) { const mx = (x0 + x1) / 2, my = (y0 + y1) / 2; best = { A, a, w: x1 - x0, h: y1 - y0, cx: mx * c - my * s, cy: mx * s + my * c }; }
  }
  return best;
}

// ---------- قراءة سطر ----------
async function rec(M, I, b) {
  const bw = Math.hypot(...b.u), bh = Math.hypot(...b.v), W = Math.max(16, Math.min(1600, Math.ceil(48 * bw / bh)));
  const x = sample(I, b.o, b.u, b.v, W, 48, [.5, .5, .5], [.5, .5, .5]);
  const r = (await M.s.run({ [M.s.inputNames[0]]: new ort.Tensor('float32', x, [1, 3, 48, W]) }))[M.s.outputNames[0]], [, T, C] = r.dims, y = r.data;
  let s = '', p = 0, n = 0, last = 0; const at = [];
  for (let t = 0; t < T; t++) { let k = 0, v = -1; for (let c = 0, o = t * C; c < C; c++) if (y[o + c] > v) { v = y[o + c]; k = c; } if (k && k !== last) { s += M.d[k - 1] || ' '; at.push((t + .5) / T); p += v; n++; } last = k; }
  return { s, p: n ? p / n : 0, at };
}
const AR = /[\u0621-\u064A\u066E-\u06D3\uFB50-\uFDFB]/, EA = /[\u0660-\u0669\u06F0-\u06F9]/;
// قائمة الأسطر: s النص كما في الصورة من اليسار لليمين، a = قراءة النموذج العربي للسطر نفسه (للمقارنة)
async function read(I, opt) {
  const M = await load(), t0 = performance.now(); let bs = opt.boxes || await detect(I, opt.side || 1920); const t1 = performance.now();
  const len = b => [Math.hypot(...b.u), Math.hypot(...b.v)], tall = b => { const [w, h] = len(b); return h > w * 1.5; };
  const nt = bs.filter(tall).length, turn = !opt.boxes && nt > 6 && nt > bs.length * .6; // الصفحة مصوّرة على جنبها
  if (turn) return { turn: true };
  if (!opt.boxes) bs = bs.filter(b => { const [w, h] = len(b); return h >= 12 && w >= h * .55; }); // الثقوب والنقاط والأختام الجانبية
  if (opt.detOnly) return { boxes: bs, ms: [Math.round(t1 - t0), 0] };
  const out = [];
  for (let i = 0; i < bs.length; i++) {
    const b = bs[i], a = await rec(M.ar, I, b), ar = AR.test(a.s), ea = EA.test(a.s), num = /\d/.test(a.s); let r = a, k = 'ar';
    // اللاتيني والأرقام: قارئ ثانٍ أدق. وكذلك سطر عربي أقصر من مربعه (رقم باهت ملاصق للتسمية لم يُقرأ)
    const [bw, bh] = len(b), thin = ar && !num && !ea && bw > bh * 5 && a.s.trim().length < bw / bh * 1.8;
    if (!ar && !ea && (a.p < .95 || num) || !ar && ea && num || ar && a.p < .8 && num && !ea) { const l = await rec(M.la, I, b); if (!ar || l.p > .93 && l.p > a.p + .1) { r = l; k = 'la'; } }
    else if (thin) {
      const l = await rec(M.la, I, b), re = /\d[\d\-\/.,]{3,}/g; let m;
      while (m = re.exec(l.s)) { const t0 = Math.max(0, l.at[m.index] - .02), t1 = Math.min(1, l.at[m.index + m[0].length - 1] + .02), c = { o: [b.o[0] + b.u[0] * t0, b.o[1] + b.u[1] * t0], u: [b.u[0] * (t1 - t0), b.u[1] * (t1 - t0)], v: b.v }, q = await rec(M.la, I, c); if (/\d{3}/.test(q.s)) out.push({ s: q.s, p: Math.min(q.p, .9), k: 'la', a: '', at: q.at, o: c.o, u: c.u, v: c.v }); }
    }
    // رقم طويل (رقم فاتورة، رقم ضريبي): قد يقطع المربع خانة باهتة في طرفه، فنقرأه مرة أخرى أوسع قليلًا
    let B = b; if (k === 'la' && /^[A-Z\d][A-Z\d\-\/]{3,17}$/.test(r.s.trim()) && /\d{4}/.test(r.s)) {
      const e = .8 * bh / bw, c = { o: [b.o[0] - b.u[0] * e, b.o[1] - b.u[1] * e], u: [b.u[0] * (1 + 2 * e), b.u[1] * (1 + 2 * e)], v: b.v }, q = await rec(M.la, I, c), t = r.s.trim(), n = q.s.trim();
      if (n.length > t.length && n.length <= t.length + 2 && q.p > .93 && n.includes(t) && /^\d*$/.test(n.replace(t, ''))) { r = q; B = c; }
    }
    if (r.s.trim()) out.push({ s: r.s, p: r.p, k, a: k === 'la' ? a.s : '', at: r.at, o: B.o, u: B.u, v: B.v });
    if (i % 8 === 7) postMessage({ prog: (i + 1) / bs.length });
  }
  return { lines: out, ms: [Math.round(t1 - t0), Math.round(performance.now() - t1)] };
}
onmessage = e => { const { id, img, opt } = e.data; chain = chain.then(async () => {
  try { if (opt && opt.boxes && !img) { postMessage({ id, ok: await read(keep, opt) }); return; } if (img && opt && opt.detOnly) keep = img; if (!img) { await load(); postMessage({ id, ok: 1 }); return; } postMessage({ id, ok: await read(img, opt || {}) }); } catch (err) { postMessage({ id, err: String(err && err.message || err) }); } }); };
