/* scan.js — ماسح مستندات خفيف بلغة JavaScript فقط (بدون مكتبات، ~10 كيلوبايت)
   DocScan.detect(canvas)            → أربع زوايا للورقة [{x,y}×4] بترتيب: أعلى يسار، أعلى يمين، أسفل يمين، أسفل يسار (أو null)
   DocScan.tracker()                 → تتبّع الإطار بين لقطات الكاميرا: push(quad|null, diag, shift, still) يعيد الإطار الثابت، و stable عدد اللقطات الثابتة
   DocScan.warp(canvas, quad, max)   → canvas مقصوصة ومصححة المنظور
   DocScan.enhance(canvas, mode)     → 'color' | 'clean' (تبييض الورقة وإزالة الظل) | 'bw' (أبيض وأسود عالي التباين)
   DocScan.rotate(canvas)            → تدوير 90° مع عقارب الساعة */
(function () {
  'use strict';
  const mk = (w, h) => { const c = document.createElement('canvas'); c.width = w; c.height = h; return c; };

  function small(src, maxSide) {
    const sw = src.videoWidth || src.naturalWidth || src.width, sh = src.videoHeight || src.naturalHeight || src.height;
    const s = Math.min(1, maxSide / Math.max(sw, sh));
    const c = mk(Math.max(1, Math.round(sw * s)), Math.max(1, Math.round(sh * s)));
    c.getContext('2d', { willReadFrequently: true }).drawImage(src, 0, 0, c.width, c.height);
    return { c, s, sw, sh };
  }

  function grayOf(c) {
    const d = c.getContext('2d', { willReadFrequently: true }).getImageData(0, 0, c.width, c.height).data;
    const n = c.width * c.height, g = new Float32Array(n);
    for (let i = 0, j = 0; i < n; i++, j += 4) g[i] = 0.299 * d[j] + 0.587 * d[j + 1] + 0.114 * d[j + 2];
    return g;
  }

  function boxBlur(a, w, h, r) {
    const t = new Float32Array(a.length), o = new Float32Array(a.length), k = 2 * r + 1;
    for (let y = 0; y < h; y++) {
      let s = 0; const row = y * w;
      for (let x = -r; x <= r; x++) s += a[row + Math.min(w - 1, Math.max(0, x))];
      for (let x = 0; x < w; x++) {
        t[row + x] = s / k;
        s += a[row + Math.min(w - 1, x + r + 1)] - a[row + Math.max(0, x - r)];
      }
    }
    for (let x = 0; x < w; x++) {
      let s = 0;
      for (let y = -r; y <= r; y++) s += t[Math.min(h - 1, Math.max(0, y)) * w + x];
      for (let y = 0; y < h; y++) {
        o[y * w + x] = s / k;
        s += t[Math.min(h - 1, y + r + 1) * w + x] - t[Math.max(0, y - r) * w + x];
      }
    }
    return o;
  }

  function sobel(g, w, h) {
    const m = new Float32Array(g.length);
    for (let y = 1; y < h - 1; y++) for (let x = 1; x < w - 1; x++) {
      const i = y * w + x;
      const gx = g[i - w + 1] + 2 * g[i + 1] + g[i + w + 1] - g[i - w - 1] - 2 * g[i - 1] - g[i + w - 1];
      const gy = g[i + w - 1] + 2 * g[i + w] + g[i + w + 1] - g[i - w - 1] - 2 * g[i - w] - g[i - w + 1];
      m[i] = Math.hypot(gx, gy);
    }
    return m;
  }

  function otsu(g) {
    const hist = new Float64Array(256);
    for (let i = 0; i < g.length; i++) hist[Math.min(255, g[i] | 0)]++;
    let sum = 0; for (let i = 0; i < 256; i++) sum += i * hist[i];
    let sB = 0, wB = 0, best = 0, t = 128;
    for (let i = 0; i < 256; i++) {
      wB += hist[i]; if (!wB) continue; const wF = g.length - wB; if (!wF) break;
      sB += i * hist[i]; const mB = sB / wB, mF = (sum - sB) / wF, v = wB * wF * (mB - mF) * (mB - mF);
      if (v > best) { best = v; t = i; }
    }
    return t;
  }

  function morph(m, w, h, r, dilate) { // مربع r — فصل للصفوف ثم الأعمدة
    const t = new Uint8Array(m.length), o = new Uint8Array(m.length), want = dilate ? 1 : 0;
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      let v = dilate ? 0 : 1;
      for (let k = -r; k <= r; k++) { const xx = x + k; if (xx < 0 || xx >= w) continue; if (m[y * w + xx] === want) { v = want; break; } }
      t[y * w + x] = v;
    }
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      let v = dilate ? 0 : 1;
      for (let k = -r; k <= r; k++) { const yy = y + k; if (yy < 0 || yy >= h) continue; if (t[yy * w + x] === want) { v = want; break; } }
      o[y * w + x] = v;
    }
    return o;
  }

  // مكوّنات متصلة: يعيد لكل مكوّن كبير نقاط أطرافه (أقصى يسار/يمين في كل صف) ومساحته
  function components(m, w, h, minArea) {
    const lab = new Int32Array(m.length), out = [], stack = new Int32Array(m.length);
    let id = 0;
    for (let s = 0; s < m.length; s++) {
      if (!m[s] || lab[s]) continue;
      id++; let sp = 0, area = 0, border = 0; stack[sp++] = s; lab[s] = id;
      const minX = new Int32Array(h).fill(w), maxX = new Int32Array(h).fill(-1);
      while (sp) {
        const i = stack[--sp], x = i % w, y = (i / w) | 0; area++;
        if (x === 0 || y === 0 || x === w - 1 || y === h - 1) border++;
        if (x < minX[y]) minX[y] = x; if (x > maxX[y]) maxX[y] = x;
        if (x > 0 && m[i - 1] && !lab[i - 1]) { lab[i - 1] = id; stack[sp++] = i - 1; }
        if (x < w - 1 && m[i + 1] && !lab[i + 1]) { lab[i + 1] = id; stack[sp++] = i + 1; }
        if (y > 0 && m[i - w] && !lab[i - w]) { lab[i - w] = id; stack[sp++] = i - w; }
        if (y < h - 1 && m[i + w] && !lab[i + w]) { lab[i + w] = id; stack[sp++] = i + w; }
      }
      if (area < minArea) continue;
      const pts = [];
      for (let y = 0; y < h; y++) if (maxX[y] >= 0) { pts.push([minX[y], y]); if (maxX[y] !== minX[y]) pts.push([maxX[y], y]); }
      out.push({ area, border, pts });
    }
    return out;
  }

  function hull(p) {
    p = p.slice().sort((a, b) => a[0] - b[0] || a[1] - b[1]);
    const cr = (o, a, b) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
    const lo = [], up = [];
    for (const q of p) { while (lo.length >= 2 && cr(lo[lo.length - 2], lo[lo.length - 1], q) <= 0) lo.pop(); lo.push(q); }
    for (let i = p.length - 1; i >= 0; i--) { const q = p[i]; while (up.length >= 2 && cr(up[up.length - 2], up[up.length - 1], q) <= 0) up.pop(); up.push(q); }
    up.pop(); lo.pop(); return lo.concat(up);
  }

  const polyArea = q => { let a = 0; for (let i = 0; i < q.length; i++) { const p = q[i], r = q[(i + 1) % q.length]; a += p[0] * r[1] - r[0] * p[1]; } return Math.abs(a) / 2; };

  // أكبر رباعي داخل المضلع المحدب (زوايا الورقة هي رؤوس الغلاف)
  function bestQuad(H) {
    let P = H;
    if (P.length > 28) { // تبسيط: نبقي الرؤوس ذات الزوايا الأحدّ
      const sc = P.map((p, i) => {
        const a = P[(i - 1 + P.length) % P.length], b = P[(i + 1) % P.length];
        const v1 = [a[0] - p[0], a[1] - p[1]], v2 = [b[0] - p[0], b[1] - p[1]];
        const cos = (v1[0] * v2[0] + v1[1] * v2[1]) / (Math.hypot(...v1) * Math.hypot(...v2) + 1e-9);
        return { i, s: cos };
      }).sort((x, y) => y.s - x.s).slice(0, 28).map(o => o.i).sort((x, y) => x - y);
      P = sc.map(i => P[i]);
    }
    const n = P.length; if (n < 4) return null;
    let best = null, ba = -1;
    for (let a = 0; a < n; a++) for (let b = a + 1; b < n; b++) for (let c = b + 1; c < n; c++) for (let d = c + 1; d < n; d++) {
      const ar = polyArea([P[a], P[b], P[c], P[d]]);
      if (ar > ba) { ba = ar; best = [P[a], P[b], P[c], P[d]]; }
    }
    return best;
  }

  function order(q) { // أعلى يسار، أعلى يمين، أسفل يمين، أسفل يسار
    const pts = q.map(p => ({ x: p[0] !== undefined ? p[0] : p.x, y: p[1] !== undefined ? p[1] : p.y }));
    const cx = pts.reduce((s, p) => s + p.x, 0) / 4, cy = pts.reduce((s, p) => s + p.y, 0) / 4;
    pts.sort((a, b) => Math.atan2(a.y - cy, a.x - cx) - Math.atan2(b.y - cy, b.x - cx)); // يبدأ من الأعلى يسارًا تقريبًا
    let k = 0, m = Infinity; pts.forEach((p, i) => { if (p.x + p.y < m) { m = p.x + p.y; k = i; } });
    return pts.slice(k).concat(pts.slice(0, k));
  }

  // مقدار وجود حواف حقيقية على أضلاع الرباعي (للمقارنة بين المرشحين)
  function edgeSupport(E, w, h, q, emax) {
    let s = 0, n = 0;
    for (let i = 0; i < 4; i++) {
      const a = q[i], b = q[(i + 1) % 4], L = Math.hypot(b.x - a.x, b.y - a.y), steps = Math.max(8, L | 0);
      for (let t = 0; t <= steps; t++) {
        const x = a.x + (b.x - a.x) * t / steps, y = a.y + (b.y - a.y) * t / steps;
        let m = 0;
        for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) {
          const xx = Math.round(x + dx), yy = Math.round(y + dy);
          if (xx > 0 && yy > 0 && xx < w - 1 && yy < h - 1) m = Math.max(m, E[yy * w + xx]);
        }
        s += Math.min(1, m / emax); n++;
      }
    }
    return s / n;
  }

  // تحسين دقة الزوايا: نحرّك كل زاوية قليلًا حتى تنطبق الأضلاع على أقوى حافة مستقيمة
  function lineScore(G, w, h, a, b, emax, cx, cy) { // فرق الإضاءة بين داخل الضلع وخارجه (حافة الورقة، لا خطوط الجدول)
    const L = Math.hypot(b.x - a.x, b.y - a.y), steps = Math.max(10, (L / 1.5) | 0);
    let nx = -(b.y - a.y) / L, ny = (b.x - a.x) / L;
    const mx = (a.x + b.x) / 2, my = (a.y + b.y) / 2; if ((cx - mx) * nx + (cy - my) * ny < 0) { nx = -nx; ny = -ny; } // نحو الداخل
    const at = (x, y) => { const xi = Math.round(x), yi = Math.round(y); return xi < 0 || yi < 0 || xi >= w || yi >= h ? null : G[yi * w + xi]; };
    let s = 0, n = 0; const o = 3;
    for (let t = 1; t < steps; t++) {
      const x = a.x + (b.x - a.x) * t / steps, y = a.y + (b.y - a.y) * t / steps;
      const vi = at(x + nx * o, y + ny * o), vo = at(x - nx * o, y - ny * o); n++;
      if (vi === null) continue;
      // الضلع على طرف الصورة ليس حافة ورقة (كان يُحسب أوضح حافة، فيمتد الإطار إلى أطراف الكاميرا)، والورقة عادة أفتح مما حولها
      s += vo === null ? 0.12 : Math.min(1, (vi > vo ? vi - vo : (vo - vi) * 0.5) / emax);
    }
    return s / n;
  }
  function refine(E, w, h, q, emax) {
    q = q.map(p => ({ x: p.x, y: p.y }));
    const tot = () => { const cx = (q[0].x + q[1].x + q[2].x + q[3].x) / 4, cy = (q[0].y + q[1].y + q[2].y + q[3].y) / 4; let s = 0; for (let i = 0; i < 4; i++) s += lineScore(E, w, h, q[i], q[(i + 1) % 4], emax, cx, cy); return s; };
    let cur = tot(); const q0 = q.map(p => ({ x: p.x, y: p.y })), lim = Math.max(w, h) * 0.05;
    for (let step = Math.max(w, h) * 0.04; step >= 0.5; step /= 2) {
      let moved = true, guard = 0;
      while (moved && guard++ < 12) {
        moved = false;
        for (let i = 0; i < 4; i++) for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [-1, -1], [1, -1], [-1, 1]]) {
          const ox = q[i].x, oy = q[i].y;
          q[i].x = Math.max(0, Math.min(w - 1, ox + dx * step)); q[i].y = Math.max(0, Math.min(h - 1, oy + dy * step));
          if (Math.hypot(q[i].x - q0[i].x, q[i].y - q0[i].y) > lim) { q[i].x = ox; q[i].y = oy; continue; }
          const v = tot();
          if (v > cur + 1e-4) { cur = v; moved = true; } else { q[i].x = ox; q[i].y = oy; }
        }
      }
    }
    return q;
  }

  // شريط داكن أو أعمدة ثقوب على طرف الفاتورة قد تُحسب خارج الورقة: يُدفع كل ضلع إلى الخارج (حتى 12%) إن وُجدت بعده حافة مستقيمة على طوله
  function expand(G, w, h, q) {
    q = q.map(p => ({ x: p.x, y: p.y }));
    const at = (x, y) => { const xi = Math.round(x), yi = Math.round(y); return xi < 0 || yi < 0 || xi >= w || yi >= h ? NaN : G[yi * w + xi]; };
    const edge = (a, b, nx, ny) => { // متوسط الفرق إن كان بنفس الاتجاه على 75% من الطول، وإلا 0
      const n = Math.max(20, Math.hypot(b.x - a.x, b.y - a.y) / 2 | 0); let up = 0, dn = 0, su = 0, sd = 0;
      for (let t = 1; t < n; t++) { const x = a.x + (b.x - a.x) * t / n, y = a.y + (b.y - a.y) * t / n, d = at(x - nx * 3, y - ny * 3) - at(x + nx * 3, y + ny * 3); if (d > 9) { up++; su += d; } else if (d < -9) { dn++; sd -= d; } }
      return up >= n * 0.75 ? su / n : dn >= n * 0.75 ? sd / n : 0;
    };
    for (let i = 0; i < 4; i++) {
      const a = q[i], b = q[(i + 1) % 4], c = q[(i + 2) % 4], d = q[(i + 3) % 4];
      const La = Math.hypot(a.x - d.x, a.y - d.y), Lb = Math.hypot(b.x - c.x, b.y - c.y), max = Math.min(La, Lb) * 0.12;
      const ua = { x: (a.x - d.x) / La, y: (a.y - d.y) / La }, ub = { x: (b.x - c.x) / Lb, y: (b.y - c.y) / Lb };
      let nx = -(b.y - a.y), ny = b.x - a.x; const l = Math.hypot(nx, ny); nx /= l; ny /= l; if (nx * ua.x + ny * ua.y < 0) { nx = -nx; ny = -ny; }
      const line = (t, k) => [{ x: a.x + ua.x * (t + k), y: a.y + ua.y * (t + k) }, { x: b.x + ub.x * (t - k), y: b.y + ub.y * (t - k) }];
      // الحافة الجديدة قريبة في وضوحها من الحالية، وإلا فهي خط في الخلفية (درزة كرسي أو تعريق خشب)
      let cur = 0; for (let t = -2; t <= 2; t++) for (let k = -2; k <= 2; k++) { const L = line(t, k); cur = Math.max(cur, edge(L[0], L[1], nx, ny)); }
      let best = null;
      for (let t = max; t >= 4 && !best; t--) for (let k = -3; k <= 3; k++) { const [A, B] = line(t, k); if (edge(A, B, nx, ny) > cur * 0.4) { best = { v: 0 }; // أبعد حافة، ثم أوضح موضع لها
        for (let t2 = t; t2 >= Math.max(3, t - 6); t2--) for (let k2 = -4; k2 <= 4; k2++) { const L = line(t2, k2), v = edge(L[0], L[1], nx, ny); if (v > best.v) best = { v, L }; }
        break; } }
      if (best && best.L) { q[i] = best.L[0]; q[(i + 1) % 4] = best.L[1]; }
    }
    return q;
  }

  function detect(src, opts) {
    opts = opts || {};
    const { c, s } = small(src, opts.size || 420), w = c.width, h = c.height, N = w * h;
    let g = grayOf(c); g = boxBlur(boxBlur(g, w, h, 2), w, h, 2);
    const E = sobel(g, w, h);
    const es = Array.from(E.filter((v, i) => i % 7 === 0)).sort((a, b) => a - b), emax = Math.max(40, es[(es.length * 0.97) | 0]);
    const cands = [];
    const addFrom = (mask, tag) => {
      if (opts.debug) { const dc = mk(w, h), dx = dc.getContext('2d'), di = dx.createImageData(w, h); for (let i = 0; i < N; i++) { di.data[i * 4] = di.data[i * 4 + 1] = di.data[i * 4 + 2] = mask[i] * 255; di.data[i * 4 + 3] = 255; } dx.putImageData(di, 0, 0); (window._dbg = window._dbg || []).push(tag + '|' + dc.toDataURL()); }
      for (const cp of components(mask, w, h, N * 0.08)) {
        if (cp.area > N * 0.985) continue;
        const H = hull(cp.pts); const q = bestQuad(H); if (!q) continue;
        const qa = polyArea(q); if (qa < N * 0.1) continue;
        const oq = order(q);
        const fill = cp.area / Math.max(1, polyArea(H)); // مدى امتلاء الشكل (الورقة ممتلئة)
        const sup = edgeSupport(E, w, h, oq, emax);
        const shape = Math.min(1, cp.area / qa) * Math.min(1, qa / Math.max(1, polyArea(H))); // 1 = رباعي ممتلئ تمامًا
        cands.push({ q: oq, score: sup * 0.75 + Math.min(1, fill) * 0.25 - (cp.border / (2 * (w + h))) * 0.6, tag, area: qa / N, sup, shape });
      }
    };
    // 1) الورقة أفتح من الخلفية
    const t = otsu(g); let m = new Uint8Array(N); for (let i = 0; i < N; i++) m[i] = g[i] > t ? 1 : 0;
    m = morph(morph(m, w, h, 2, false), w, h, 2, true); addFrom(m, 'bright');
    // درجات إضاءة أعلى: تفصل الورقة عن أرضية أو سجادة فاتحة تلامسها
    const br = Array.from(g.filter((v, i) => i % 5 === 0 && v > t)).sort((a, b) => a - b), top = br[(br.length * 0.97) | 0] || 255;
    for (let k = 1; k <= 5; k++) {
      const tk = t + (top - t) * k / 6; m = new Uint8Array(N); for (let i = 0; i < N; i++) m[i] = g[i] > tk ? 1 : 0;
      addFrom(morph(morph(m, w, h, 2, true), w, h, 4, false), 'level' + k); // إغلاق ثغرات الكتابة ثم فصل الملامس
    }
    // 2) الحواف: المنطقة المغلقة بالحواف (حين تكون الخلفية فاتحة أيضًا)
    const thr = Math.max(25, es[(es.length * 0.85) | 0]);
    let em = new Uint8Array(N); for (let i = 0; i < N; i++) em[i] = E[i] > thr ? 1 : 0;
    em = morph(em, w, h, 2, true);
    const bg = new Uint8Array(N), st = []; // تعبئة الخلفية من أطراف الصورة
    const push = i => { if (!em[i] && !bg[i]) { bg[i] = 1; st.push(i); } };
    for (let x = 0; x < w; x++) { push(x); push((h - 1) * w + x); }
    for (let y = 0; y < h; y++) { push(y * w); push(y * w + w - 1); }
    while (st.length) { const i = st.pop(), x = i % w; if (x > 0) push(i - 1); if (x < w - 1) push(i + 1); if (i >= w) push(i - w); if (i < N - w) push(i + w); }
    const inside = new Uint8Array(N); for (let i = 0; i < N; i++) inside[i] = bg[i] ? 0 : 1;
    addFrom(inside, 'edges');
    if (!cands.length) return null;
    // نحسّن كل مرشح ثم نختار صاحب أوضح حواف على أضلاعه الأربعة (أضعف ضلع له وزن كبير)
    // أفضل 6 مرشحين مختلفين فقط (التحسين بطيء)
    cands.sort((a, b) => b.score + b.shape - a.score - a.shape);
    const uniq = []; for (const cd of cands) if (uniq.length < 6 && !uniq.some(u => quadDist(align(cd.q, u.q), u.q) < 4)) uniq.push(cd);
    cands.length = 0; cands.push(...uniq);
    if (opts.refine !== false) for (const cd of cands) {
      cd.q = refine(g, w, h, cd.q, 60);
      const cx = cd.q.reduce((a, p) => a + p.x, 0) / 4, cy = cd.q.reduce((a, p) => a + p.y, 0) / 4;
      const ls = [0, 1, 2, 3].map(i => lineScore(g, w, h, cd.q[i], cd.q[(i + 1) % 4], 60, cx, cy));
      cd.side = Math.min(...ls) * 0.6 + ls.reduce((a, b) => a + b, 0) / 4 * 0.4;
      cd.score = cd.score * 0.3 + cd.side * 0.5 + cd.shape * 0.2;
    }
    // near: مكان الورقة في اللقطة السابقة (بإحداثيات المصدر). يُفضَّل المرشح القريب منه عند تقارب الدرجات، فلا يقفز الإطار بين شكلين
    if (opts.near) { const nq = opts.near.map(p => ({ x: p.x * s, y: p.y * s })), dg = Math.hypot(w, h); for (const cd of cands) cd.score += 0.15 * Math.max(0, 1 - quadDist(align(cd.q, nq), nq) / dg / 0.08); }
    // شريط عريض قليل الارتفاع: سطر أسفل الفاتورة أو رأس جدولها، لا ورقة
    for (let i = cands.length - 1; i >= 0; i--) { const q = cands[i].q, W = Math.max(...q.map(p => p.x)) - Math.min(...q.map(p => p.x)), H = Math.max(...q.map(p => p.y)) - Math.min(...q.map(p => p.y)); if (W > H * 3.2 && H < h * 0.3) cands.splice(i, 1); }
    if (!cands.length) return null;
    if (opts.live) { const ok = cands.filter(cd => sane(cd.q)); cands.length = 0; cands.push(...ok); if (!ok.length) return null; } // شكل ملتوٍ لا يشبه ورقة: ليس الفاتورة
    cands.sort((a, b) => b.score - a.score);
    if (opts.debug) console.log(JSON.stringify(cands.map(c => ({ tag: c.tag, s: +c.score.toFixed(2), sup: +c.sup.toFixed(2), side: c.side && +c.side.toFixed(2), a: +c.area.toFixed(2) }))));
    const b = cands[0]; if (opts.refine !== false) b.q = expand(g, w, h, b.q);
    if (b.sup < (opts.minSupport || 0.35)) return null;
    return { quad: b.q.map(p => ({ x: p.x / s, y: p.y / s })), score: b.score, how: b.tag };
  }

  const quadDist = (a, b) => Math.max(...a.map((p, i) => Math.hypot(p.x - b[i].x, p.y - b[i].y)));
  // نفس الزوايا بالترتيب الأقرب إلى ref (ترتيب الزوايا قد يدور بين لقطة وأخرى)
  function align(q, ref) {
    let best = q, bd = Infinity;
    for (let k = 0; k < 4; k++) { const r = q.slice(k).concat(q.slice(0, k)), d = quadDist(r, ref); if (d < bd) { bd = d; best = r; } }
    return best;
  }
  function sane(q) { // كل زاوية بين 50 و130 درجة تقريبًا
    for (let i = 0; i < 4; i++) {
      const p = q[i], a = q[(i + 3) % 4], b = q[(i + 1) % 4], ux = a.x - p.x, uy = a.y - p.y, vx = b.x - p.x, vy = b.y - p.y;
      if (Math.abs((ux * vx + uy * vy) / (Math.hypot(ux, uy) * Math.hypot(vx, vy) + 1e-9)) > 0.64) return false;
    }
    return true;
  }
  // تتبّع إطار الورقة بين لقطات الكاميرا: ينعّم الارتجاف، ولا ينتقل إلى مكان بعيد إلا إذا تكرر 3 لقطات متتالية، ويبقى عند ضياع لقطات قليلة
  // الاكتشاف في لقطة واحدة قد يخطئ (جدول داخل الفاتورة، طاولة فاتحة)، فالإطار هو رأي أغلب اللقطات الأخيرة لا آخر لقطة.
  // shift: كم تحركت الصورة منذ اللقطة السابقة (scene أدناه)، فتُنقل اللقطات القديمة معها ولا يتأخر الإطار عن اليد. still: اليد ثابتة
  function tracker() {
    const KEEP = 10; let hist = [], miss = 0;
    const T = {
      q: null, stable: 0,
      reset() { T.q = null; T.stable = miss = 0; hist = []; },
      push(d, diag, shift, still) {
        const mv = q => q.map(p => ({ x: p.x + shift.x, y: p.y + shift.y }));
        if (shift && (shift.x || shift.y)) { hist = hist.map(mv); if (T.q) T.q = mv(T.q); }
        if (still === false) T.stable = Math.max(0, T.stable - 2);
        if (!d) { if (++miss > 8) T.reset(); else if (miss > 2) T.stable = Math.max(0, T.stable - 1); return T.q; }
        miss = 0; hist.push(d); if (hist.length > KEEP) hist.shift();
        const close = (a, b) => quadDist(align(a, b), b) / diag < 0.05;
        // المجموعة الأكثر تكرارًا. للإطار الحالي أفضلية صوتين حتى لا يتنقل بين شكلين متقاربين
        // والأكبر أولى عند التقارب: الجدول داخل الورقة ليس الورقة
        const A = q => polyArea(q.map(p => [p.x, p.y])), big = Math.max(...hist.map(A));
        let best = null;
        for (const h of hist) { const g = hist.filter(o => close(o, h)), n = (g.length + (T.q && close(T.q, h) ? 2 : 0)) * Math.sqrt(A(h) / big); if (!best || n >= best.n) best = { n, g, h }; }
        const t = [0, 1, 2, 3].map(k => { let X = 0, Y = 0, W = 0; best.g.forEach((o, a) => { const r = align(o, best.h)[k], w = a + 2; X += r.x * w; Y += r.y * w; W += w; }); return { x: X / W, y: Y / W }; });
        const same = T.q && close(T.q, t);
        if (!same) { T.q = t; T.stable = 0; }
        else { const r = align(t, T.q); T.q = T.q.map((p, k) => ({ x: p.x + (r[k].x - p.x) * 0.5, y: p.y + (r[k].y - p.y) * 0.5 })); if (still !== false && best.g.length >= 4 && close(d, T.q)) T.stable++; }
        return T.q;
      }
    };
    return T;
  }
  // حركة الصورة بين لقطتين: يعيد دالة تأخذ الفيديو وتعطي { x, y } بوحدات المصدر و still
  function scene() {
    const W = 96; let last = null;
    return src => {
      const { c, s } = small(src, W), w = c.width, h = c.height, g = grayOf(c), old = last; last = { g, w, h };
      if (!old || old.w !== w || old.h !== h) return { x: 0, y: 0, still: false };
      const R = 8, m = R + 1; let best = null, ga = 0, oa = 0; for (let i = 0; i < g.length; i++) { ga += g[i]; oa += old.g[i]; } const off = (ga - oa) / g.length; // تغيّر الإضاءة ليس حركة
      const cost = (dx, dy) => { let e = 0, n = 0; for (let y = m; y < h - m; y += 2) for (let x = m; x < w - m; x += 2) { e += Math.abs(g[y * w + x] - off - old.g[(y - dy) * w + x - dx]); n++; } return e / n; };
      const zero = cost(0, 0); best = { e: zero * 0.97, x: 0, y: 0 };
      for (let dy = -R; dy <= R; dy++) for (let dx = -R; dx <= R; dx++) { const e = cost(dx, dy); if (e < best.e) best = { e, x: dx, y: dy }; }
      return { x: best.x / s, y: best.y / s, still: Math.abs(best.x) <= 1 && Math.abs(best.y) <= 1 };
    };
  }

  function solve(A, B) { // حذف غاوس
    const n = B.length;
    for (let i = 0; i < n; i++) {
      let p = i; for (let r = i + 1; r < n; r++) if (Math.abs(A[r][i]) > Math.abs(A[p][i])) p = r;
      [A[i], A[p]] = [A[p], A[i]]; [B[i], B[p]] = [B[p], B[i]];
      for (let r = i + 1; r < n; r++) { const f = A[r][i] / A[i][i]; for (let c = i; c < n; c++) A[r][c] -= f * A[i][c]; B[r] -= f * B[i]; }
    }
    const x = new Array(n);
    for (let i = n - 1; i >= 0; i--) { let s = B[i]; for (let c = i + 1; c < n; c++) s -= A[i][c] * x[c]; x[i] = s / A[i][i]; }
    return x;
  }

  function warp(src, quad, maxSide) {
    maxSide = maxSide || 3200;
    const sw = src.naturalWidth || src.width, sh = src.naturalHeight || src.height;
    // نقرأ المصدر بحد أقصى 4032 بكسل (صورة 12 ميجابكسل) لتوفير الذاكرة على الجوال
    const ss = Math.min(1, 4032 / Math.max(sw, sh));
    const sc = mk(Math.round(sw * ss), Math.round(sh * ss));
    sc.getContext('2d').drawImage(src, 0, 0, sc.width, sc.height);
    const q = quad.map(p => ({ x: p.x * ss, y: p.y * ss }));
    const d = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
    let W = Math.max(d(q[0], q[1]), d(q[3], q[2])), H = Math.max(d(q[0], q[3]), d(q[1], q[2]));
    const k = Math.min(1, maxSide / Math.max(W, H)); W = Math.max(1, Math.round(W * k)); H = Math.max(1, Math.round(H * k));
    const dst = [[0, 0], [W, 0], [W, H], [0, H]], A = [], B = [];
    for (let i = 0; i < 4; i++) {
      const [x, y] = dst[i], u = q[i].x, v = q[i].y;
      A.push([x, y, 1, 0, 0, 0, -u * x, -u * y]); B.push(u);
      A.push([0, 0, 0, x, y, 1, -v * x, -v * y]); B.push(v);
    }
    const [a, b, c, dd, e, f, g, hh] = solve(A, B);
    const sd = sc.getContext('2d', { willReadFrequently: true }).getImageData(0, 0, sc.width, sc.height).data, SW = sc.width, SH = sc.height;
    const out = mk(W, H), oc = out.getContext('2d'), od = oc.createImageData(W, H), o = od.data;
    for (let y = 0; y < H; y++) {
      for (let x = 0; x < W; x++) {
        const z = g * x + hh * y + 1, u = (a * x + b * y + c) / z, v = (dd * x + e * y + f) / z;
        const x0 = Math.max(0, Math.min(SW - 2, u | 0)), y0 = Math.max(0, Math.min(SH - 2, v | 0));
        const fx = Math.max(0, Math.min(1, u - x0)), fy = Math.max(0, Math.min(1, v - y0));
        const i00 = (y0 * SW + x0) * 4, i10 = i00 + 4, i01 = i00 + SW * 4, i11 = i01 + 4, j = (y * W + x) * 4;
        for (let ch = 0; ch < 3; ch++) {
          const top = sd[i00 + ch] + (sd[i10 + ch] - sd[i00 + ch]) * fx, bot = sd[i01 + ch] + (sd[i11 + ch] - sd[i01 + ch]) * fx;
          o[j + ch] = top + (bot - top) * fy;
        }
        o[j + 3] = 255;
      }
    }
    oc.putImageData(od, 0, 0);
    return out;
  }

  // تقدير لون الورقة في كل منطقة (لإزالة الظل وتفاوت الإضاءة)
  // حدة الكتابة من 0 (مهتزة) إلى 1 تقريبًا: نُنعّم الصورة ونقيس كم ضعفت حواف الحروف. الصورة المهتزة لا تكاد تتغير. وتُحسب مع الإضاءة (متوسط الورقة 0-255)
  function quality(src, quad, side) {
    let c; if (quad) c = warp(src, quad, side || 1400); else c = small(src, side || 1400).c;
    const w = c.width, h = c.height, g = grayOf(c), b = boxBlur(g, w, h, 1); let sum = 0;
    const v = []; for (let y = 3; y < h - 3; y++) for (let x = 3; x < w - 3; x++) { const i = y * w + x; sum += g[i]; const d = Math.max(Math.abs(g[i + 1] - g[i - 1]), Math.abs(g[i + w] - g[i - w])); if (d > 24) v.push(d, Math.max(Math.abs(b[i + 1] - b[i - 1]), Math.abs(b[i + w] - b[i - w]))); }
    const n = v.length / 2; if (n < w * h * 0.002) return { sharp: null, light: sum / (w * h) }; // لا كتابة تكفي للحكم
    let D = 0, B = 0; for (let k = 0; k < v.length; k += 2) { D += v[k]; B += v[k + 1]; }
    return { sharp: 1 - B / D, light: sum / (w * h) };
  }

  function background(c) {
    const f = Math.max(8, Math.round(Math.max(c.width, c.height) / 90));
    const w = Math.ceil(c.width / f), h = Math.ceil(c.height / f);
    const s = mk(w, h), sx = s.getContext('2d', { willReadFrequently: true });
    sx.imageSmoothingQuality = 'high'; sx.drawImage(c, 0, 0, w, h);
    const d = sx.getImageData(0, 0, w, h);
    for (let ch = 0; ch < 3; ch++) {
      let a = new Float32Array(w * h); for (let i = 0; i < w * h; i++) a[i] = d.data[i * 4 + ch];
      for (let it = 0; it < 2; it++) { // تمدد بأعظم قيمة: يزيل الكتابة الداكنة ويبقي لون الورقة
        const b = new Float32Array(a.length);
        for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
          let m = 0; for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) {
            const xx = Math.min(w - 1, Math.max(0, x + dx)), yy = Math.min(h - 1, Math.max(0, y + dy)); m = Math.max(m, a[yy * w + xx]);
          }
          b[y * w + x] = m;
        }
        a = b;
      }
      a = boxBlur(a, w, h, 2);
      for (let i = 0; i < w * h; i++) d.data[i * 4 + ch] = a[i];
    }
    sx.putImageData(d, 0, 0);
    const big = mk(c.width, c.height), bx = big.getContext('2d', { willReadFrequently: true });
    bx.imageSmoothingQuality = 'high'; bx.drawImage(s, 0, 0, c.width, c.height);
    return bx.getImageData(0, 0, c.width, c.height).data;
  }

  // معامل التوضيح حسب إضاءة النقطة نسبةً إلى الورقة (0 – 1024)
  const CLEAN = new Float32Array(1025);
  for (let i = 0; i <= 1024; i++) { const v = Math.max(1, i) / 1024; CLEAN[i] = 255 * Math.pow(Math.min(1, v / 0.97), 2.2) / v; }

  function enhance(src, mode) {
    const out = mk(src.width, src.height), ox = out.getContext('2d', { willReadFrequently: true });
    ox.drawImage(src, 0, 0);
    if (mode === 'color' || !mode) return out;
    const id = ox.getImageData(0, 0, out.width, out.height), p = id.data, bg = background(src);
    for (let i = 0; i < p.length; i += 4) {
      let r = Math.min(1, p[i] / Math.max(1, bg[i])), g = Math.min(1, p[i + 1] / Math.max(1, bg[i + 1])), b = Math.min(1, p[i + 2] / Math.max(1, bg[i + 2]));
      if (mode === 'bw') {
        let v = 0.299 * r + 0.587 * g + 0.114 * b;
        v = v > 0.82 ? 1 : v < 0.45 ? 0 : (v - 0.45) / 0.37; // تباين قوي مع إبقاء حواف الحروف ناعمة
        v = Math.pow(v, 1.6) * 255; p[i] = p[i + 1] = p[i + 2] = v;
      } else { // clean: الورقة فقط تصير بيضاء، والحبر الباهت يُغمَّق ولا يُمسح (29 ديسمبر: كان كل ما هو أفتح من 90% يصير أبيض فتختفي طباعة الفواتير الباهتة)
        const f = CLEAN[Math.min(1024, (0.299 * r + 0.587 * g + 0.114 * b) * 1024 | 0)];
        p[i] = r * f; p[i + 1] = g * f; p[i + 2] = b * f; // نفس المعامل للألوان الثلاثة: يبقى لون الختم كما هو
      }
    }
    ox.putImageData(id, 0, 0);
    return out;
  }

  function rotate(c) {
    const o = mk(c.height, c.width), x = o.getContext('2d');
    x.translate(o.width, 0); x.rotate(Math.PI / 2); x.drawImage(c, 0, 0);
    return o;
  }

  window.DocScan = { quality, scene, tracker, detect, warp, enhance, rotate, order };
})();
