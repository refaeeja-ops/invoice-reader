/* واجهة القارئ الأساسي (ocr-worker.js) + استخراج الخانات من أماكنها على الفاتورة.
   PPOcr.read(canvas) → أسطر {s, x, y, w, h, p} (نسبة من الصفحة). PPOcr.fields(أسطر) → رقم الفاتورة والتاريخ والمبالغ والرقم الضريبي مع أماكنها. */
(function (root) {
  'use strict';
  const P = root.InvoiceParse || (typeof require === 'function' ? require('./parse.js') : null);
  const ARL = /[\u0621-\u064A\u066E-\u06D3\uFB50-\uFDFB]/;

  // ---------- النص: من ترتيب الصورة (يسار لليمين) إلى ترتيب القراءة ----------
  const MIR = { '(': ')', ')': '(', '[': ']', ']': '[', '{': '}', '}': '{', '<': '>', '>': '<', '«': '»', '»': '«' };
  // يعيد الحروف بترتيب القراءة، ومعها مكان كل حرف
  function logical(s, at) {
    const ch = [...s].map((c, i) => ({ c, t: at ? at[i] : 0 }));
    if (!ARL.test(s)) return ch;
    const out = []; let i = ch.length - 1;
    const ltr = c => /[A-Za-z0-9\u0660-\u0669\u06F0-\u06F9]/.test(c), mid = c => /[-./:,_#%٫٬]/.test(c);
    while (i >= 0) {
      if (!ltr(ch[i].c)) { const o = ch[i--]; out.push({ c: MIR[o.c] || o.c, t: o.t }); continue; }
      let j = i; while (j > 0 && (ltr(ch[j - 1].c) || (mid(ch[j - 1].c) && j > 1 && ltr(ch[j - 2].c)))) j--;
      for (let k = j; k <= i; k++) out.push(ch[k]); i = j - 1;
    }
    return out;
  }
  // أخطاء متكررة: نقطة العشرات الباهتة تُقرأ فراغًا (3,200 01)
  const fixMoney = s => /^[^\dA-Za-z]{0,3}\d{1,3}(?:,\d{3})* \d{2}$/.test(s) || /^[^\dA-Za-z]{0,3}\d{1,6} \d{2}$/.test(s) ? s.replace(/ (\d{2})$/, '.$1') : s;
  function toLines(res, W, H) {
    return res.lines.map(l => {
      const c = [l.o, [l.o[0] + l.u[0], l.o[1] + l.u[1]], [l.o[0] + l.v[0], l.o[1] + l.v[1]], [l.o[0] + l.u[0] + l.v[0], l.o[1] + l.u[1] + l.v[1]]];
      const xs = c.map(p => p[0] / W), ys = c.map(p => p[1] / H), x = Math.min(...xs), y = Math.min(...ys), w = Math.max(...xs) - x, h = Math.max(...ys) - y;
      const cs = logical(l.s, l.at), s0 = cs.map(o => o.c).join(''), s = fixMoney(s0.trim());
      // الكلمات بأماكنها
      const ws = []; let cur = null; const cw = w / Math.max(6, [...l.s].length);
      const put = (o) => { const X = x + o.t * w; if (!cur) ws.push(cur = { s: '', a: X, b: X }); cur.s += o.c; cur.a = Math.min(cur.a, X); cur.b = Math.max(cur.b, X); };
      if (s !== s0.trim()) ws.push({ s, a: x + cw / 2, b: x + w - cw / 2 }); else cs.forEach(o => { if (o.c === ' ') cur = null; else put(o); });
      const words = ws.map(q => { const a = Math.max(x, q.a - cw * .6), b = Math.min(x + w, q.b + cw * .6); return { s: q.s, x: a, y, w: b - a, h }; });
      return { s, x, y, w, h, p: l.p, k: l.k, alt: l.a || '', words };
    }).filter(l => l.s);
  }
  // أسطر الصفحة: كل ما على ارتفاع واحد، العربي من اليمين والإنجليزي من اليسار
  function rows(ls) {
    const out = [];
    ls.slice().sort((a, b) => a.y + a.h / 2 - b.y - b.h / 2).forEach(l => {
      const cy = l.y + l.h / 2, r = out.find(q => Math.abs(q.cy - cy) < Math.min(q.h, l.h) * .5 && !q.ls.some(o => Math.min(o.x + o.w, l.x + l.w) - Math.max(o.x, l.x) > Math.min(o.w, l.w) * .3));
      if (r) { r.ls.push(l); r.cy = r.ls.reduce((s, o) => s + o.y + o.h / 2, 0) / r.ls.length; } else out.push({ cy, h: l.h, ls: [l] });
    });
    out.sort((a, b) => a.cy - b.cy);
    out.forEach(r => { const ar = r.ls.filter(l => ARL.test(l.s)).length > r.ls.filter(l => /[A-Za-z]{2}/.test(l.s)).length; r.ls.sort((a, b) => ar ? b.x + b.w - a.x - a.w : a.x - b.x); });
    return out;
  }
  const text = ls => rows(ls).map(r => r.ls.map(l => l.s).join('  ')).join('\n');
  const wordLines = ls => rows(ls).map(r => r.ls.flatMap(l => l.words));

  // ---------- استخراج الخانات ----------
  const N = s => P.normDigits(s).replace(/[ىی]/g, 'ي').replace(/[أإآ]/g, 'ا').replace(/ة/g, 'ه').replace(/ـ/g, '');
  const L = {
    no: /(^invoice$|رقم\s*(ال)?فاتوره|فاتوره\s*رق|in[vw][a-z]{2,4}e?\W{0,2}\s*(n[o0]\b|number|num\b|#|id\b)|inv\.?\s*(n[o0]\b|#)|bill\s*(n[o0]\b|#|number))/i,
    noWeak: /(رقم\s*(المستند|السند|الايصال)|(doc(ument)?|receipt|voucher)\.?\s*(n[o0]\b|#|number))/i,
    noNot: /(مرجع|طلب|عميل|order|customer|ref|p\.?o\b|original|الاصليه)/i,
    date: /(تاريخ|\bdate\b)/i, dateGood: /(فاتوره|اصدار|invoice|issue)/i, dateNot: /(استحقاق|توريد|طلب|تسليم|due|order|delivery|supply|expiry|انتهاء)/i,
    vat: /(ضريبي|vat\s*(n[o0]|reg|number|#|id)|tax\s*(id|n[o0]|reg)|\btrn\b)/i, cust: /(عميل|مشتري|customer|client|buyer|bill\s*to|sold\s*to)/i,
    grand: /(شامل|مستحق|صافي|net\s*(amount|total)|incl|amount\s*due|total\s*due|payable|المجموع\s*الكلي|الاجمالي\s*الكلي|grand)/i,
    sub: /(قبل|غير\s*شامل|بدون|فرعي|exclu|excl\b|without|before|sub\s*-?\s*total|taxable|خاضع)/i,
    tax: /(ضريب|\bvat\b|\btax\b)/i, tot: /(اجمالي|مجموع|total|amount)/i, disc: /(خصم|discount)/i
  };
  const cx = b => b.x + b.w / 2, cy = b => b.y + b.h / 2;
  // قرب خانة القيمة من التسمية: على نفس السطر (أي جهة) أو تحتها مباشرة. الأصغر أفضل، وInfinity = ليست بجوارها
  function gap(lab, v, ar) {
    const dy = cy(v) - cy(lab), H = Math.max(lab.h, v.h);
    if (Math.abs(dy) < H * 1.25) { const d = Math.max(v.x - lab.x - lab.w, lab.x - v.x - v.w); if (d > -.01 && d < .45 && (Math.abs(dy) < H * .7 || d < .15)) return Math.max(d, 0) + Math.abs(dy) * (Math.abs(dy) < H * .7 ? .5 : 3); if (Math.abs(dy) < H * .7) return d < .45 ? Math.max(d, 0) : Infinity; }
    const ov = Math.min(lab.x + lab.w, v.x + v.w) - Math.max(lab.x, v.x);
    if (dy > 0 && dy < H * 4.5 && (ov > 0 || Math.abs(cx(lab) - cx(v)) < .06)) return .02 + (dy - H * .7) * ar * .9 + Math.abs(cx(lab) - cx(v)) * .3;
    return Infinity;
  }
  // هل بين التسمية والقيمة على السطر نفسه (أو تحتها) تسمية أخرى؟
  const under = (ls, a, v) => cy(v) - cy(a) > Math.max(a.h, v.h) * .7 && ls.some(o => o !== a && o !== v && cy(o) > cy(a) + a.h * .4 && cy(o) < cy(v) + v.h * .5 && !L.no.test(o.n) && /[A-Za-z\u0621-\u064A]{3}/.test(o.n) && Math.min(a.x + a.w, o.x + o.w) - Math.max(a.x, o.x) > 0 && (L.date.test(o.n) !== L.date.test(a.n)));
  const between = (ls, a, v) => under(ls, a, v) || ls.some(o => o !== a && o !== v && Math.abs(cy(o) - cy(v)) < Math.max(o.h, v.h) * .5 && cx(o) > Math.min(cx(a), cx(v)) && cx(o) < Math.max(cx(a), cx(v)) && (/\d{2}/.test(N(o.s)) || L.no.test(N(o.s)) || L.date.test(N(o.s))));
  function dist(a, b) { // عدد الأرقام المختلفة بين رقمين بنفس الطول
    if (a.length !== b.length) return 99; let n = 0; for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) n++; return n;
  }
  const isBuyer = v => P.blockedVat(v) || (v.length === 15 && (P.BLOCKED_VAT || []).some(b => dist(b, v.slice(0, 10)) <= 2));
  const MON = /^(?:[^\dA-Za-z]{0,3}|(?:SAR|SR|ر\.?س)\.?\s*)(-?\d{1,3}(?:,\d{3})+(?:\.\d{2})?|-?\d+\.\d{2})(?:\s*(?:SAR|SR|ر\.?س|ريال|﷼|[^\w\s%]))*$/i;

  function fields(ls, ar) {
    const out = {}, put = (k, v, b, sc) => { out[k] = { v, r: b && { x: b.x, y: b.y, w: b.w, h: b.h }, p: b && b.p, sc }; };
    ls.forEach(l => { l.n = N(l.s); });

    // رقم الفاتورة
    const cand = l => { let t = l.n; const m = t.match(L.no) || t.match(L.noWeak); if (m) t = t.slice(m.index + m[0].length) || t.slice(0, m.index); if (/[\u0621-\u064A]{2}/.test(t) || L.date.test(t)) return ''; const c = P.invCands(t.replace(/^[\s:：#.\-|/]+/, '')).filter(o => o.t.replace(/\D/g, '').length >= 2 && !P.findDate(o.t) && !/^[A-Za-z]+\s/.test(o.t.trim())); return c.length && c[0].t.length >= t.trim().replace(/[\s:：#.\-|/]/g, '').length * .6 ? c[0].t : ''; };
    let bestNo = null;
    ls.forEach(a => {
      const strong = L.no.test(a.n), weak = !strong && L.noWeak.test(a.n); if (!strong && !weak || L.noNot.test(a.n)) return;
      const own = cand(a); if (own && own.length >= 3) { const sc = weak ? .3 : 0; if (!bestNo || sc < bestNo.sc) bestNo = { v: own, b: a, sc }; return; }
      ls.forEach(v => { if (v === a) return; const c = cand(v); if (!c) return; const g = gap(a, v, ar); if (g === Infinity || between(ls, a, v)) return; const sc = g + (weak ? .3 : 0) + (v.p < .7 ? .1 : 0); if (!bestNo || sc < bestNo.sc) bestNo = { v: c, b: v, sc }; });
    });
    if (bestNo) put('invoice_number', bestNo.v, bestNo.b, bestNo.sc);

    // التاريخ
    let bestD = null;
    const okD = d => { const n = (Date.parse(d) - Date.now()) / 864e5; return n <= 40 && n >= -900; };
    // حرف من اسم الشهر قُرئ رقمًا أو حرفًا آخر: 01-Oc1-2026، ‏02-0ec-2026
    const MO = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
    const month = v => { const m = /(?:^|\D)(\d{1,2})[\s.\-\/]{1,2}([A-Za-z0-9]{3})[\s.\-\/]{1,2}(20\d{2})(?!\d)/.exec(v.n); if (!m || !/[A-Za-z]/.test(m[2])) return ''; const h = MO.filter(o => dist(o, m[2].toLowerCase()) <= 1); return h.length === 1 ? P.findDate(m[1] + '-' + String(MO.indexOf(h[0]) + 1).padStart(2, '0') + '-' + m[3]) : ''; };
    // فواصل التاريخ قد لا تُقرأ: «01 022026» ‏= 01-02-2026، بشرط أن تجاورها كلمة التاريخ
    const glued = v => { const m = /^\D{0,3}(\d{2})[\s.\-\/|]{0,2}(\d{2})[\s.\-\/|]{0,2}(20\d{2})\D{0,2}$/.exec(v.n); return m && ls.some(a => a !== v && L.date.test(a.n) && !L.dateNot.test(a.n) && gap(a, v, ar) < .2) ? P.findDate(m[1] + '-' + m[2] + '-' + m[3]) : ''; };
    ls.forEach(v => {
      let d = P.findDate(v.n) || glued(v) || month(v); if (v.alt && (!d || !okD(d))) { const e = P.findDate(N(v.alt)); if (e && okD(e)) d = e; } if (!d || /هـ/.test(d)) return;
      let sc = v.n.replace(/[^\d]/g, '').length > 14 ? .9 : .7; // بلا تسمية
      ls.forEach(a => { if (!L.date.test(a.n) || a !== v && P.findDate(a.n)) return; const g = a === v ? 0 : gap(a, v, ar); if (g === Infinity || a !== v && between(ls, a, v)) return; const s = g + (L.dateNot.test(a.n) ? .5 : 0) - (L.dateGood.test(a.n) ? .1 : 0) + cy(v) * .15; if (s < sc) sc = s; });
      const days = (Date.parse(d) - Date.now()) / 864e5; if (days > 40 || days < -900) sc += 2;
      // سنة غير معقولة: خط الجدول يشوّه الرقم، والأغلب أن التاريخ مكرر في الفاتورة أوضح
      if (!bestD || sc < bestD.sc) bestD = { v: d, b: v, sc };
    });
    if (bestD && bestD.sc < 1.2) put('invoice_date', bestD.v, bestD.b, bestD.sc);

    // الرقم الضريبي للمورد: كل رقم 15 خانة يبدأ وينتهي بـ 3 عدا رقم المشتري
    const vats = new Map();
    ls.forEach(l => { (l.n.replace(/[\s-]/g, '').match(/\d{15,}/g) || []).forEach(m => { if (!/^3\d{13}3$/.test(m) || isBuyer(m)) return;
      const cust = ls.some(a => L.cust.test(a.n) && L.vat.test(a.n) && (a === l || gap(a, l, ar) < .2));
      const s = (cust ? -3 : 0) + (L.vat.test(l.n) ? 1 : 0) + l.p + (1 - l.y) * .5; const o = vats.get(m); if (!o) vats.set(m, { v: m, b: l, sc: s }); else o.sc = Math.max(o.sc, s) + 1; }); });
    const V = [...vats.values()].sort((a, b) => b.sc - a.sc)[0]; if (V && V.sc > 0) put('vendor_tax_number', V.v, V.b, V.sc);

    else { const e = ls.filter(l => /[\u0660-\u0669]/.test(l.s) && !L.cust.test(l.n) && /\d{7}/.test(l.n) && (L.vat.test(l.n) || ls.some(a => L.vat.test(a.n) && !L.cust.test(a.n) && gap(a, l, ar) < .1)) && (l.n.match(/\d/g) || []).length >= 7).sort((a, b) => a.y - b.y)[0]; if (e) out._eastVat = { x: e.x, y: e.y, w: e.w, h: e.h, d: (e.n.match(/\d{7,}/g) || ['']).sort((a, b) => b.length - a.length)[0] }; }

    // اسم المورد: أكبر سطر في رأس الفاتورة، والأفضل العربي الذي فيه مؤسسة/شركة…
    let nm = null; const KW = /(مؤسس|موسس|شركه|مصنع|متجر|معرض|محلات|للتجاره|التجاريه|مطاعم|مطعم|\best\b|\bco\b|company|trading|factory|corp|\bltd\b|store)/i;
    ls.forEach(l => { const t = l.n, let_ = (t.match(/[A-Za-z\u0621-\u064A]/g) || []).length; if (l.y > .3 || let_ < 6 || l.p < .75 || (t.match(/\d/g) || []).length > 3 || L.no.test(t) || L.vat.test(t) || L.cust.test(t) || /(فاتوره|invoice|page|صفحه)/i.test(t)) return;
      if (ls.some(a => a !== l && L.cust.test(a.n) && gap(a, l, ar) < .3)) return;
      const sc = l.h * ar * 12 + (KW.test(t) ? .5 : 0) + (ARL.test(t) ? .25 : 0) + l.p * .3 - l.y; if (!nm || sc > nm.sc) nm = { v: l.s.replace(/^[^A-Za-z\u0621-\u064A]+|[\s\-:|]+$/g, ''), b: l, sc }; });
    if (nm) put('vendor_name', nm.v, nm.b, nm.sc);

    // المبالغ: نقبل فقط ثلاثية تتطابق حسابيًا (قبل الضريبة + 15% − خصم = الإجمالي)، ونفضّل الأكبر والأقرب لتسمياتها
    const nums = []; ls.forEach(l => { const m = l.n.match(MON) || l.n.match(/(?:^|[\s:])(\d{1,3}(?:,\d{3})*\.\d{2})$/); if (m) { const n = P.toNum(m[1]); if (n >= 0 && n < 1e8) nums.push({ n, b: l }); } });
    const labs = ls.filter(a => /[A-Za-z\u0621-\u064A]{2}/.test(a.n) && (L.tot.test(a.n) || L.tax.test(a.n) || L.grand.test(a.n) || L.disc.test(a.n)));
    const side = v => labs.filter(a => a !== v.b && Math.abs(cy(a) - cy(v.b)) < Math.max(a.h, v.b.h) * .75).concat(L.tot.test(v.b.n) || L.tax.test(v.b.n) ? [v.b] : []).map(a => a.n).join(' ');
    nums.forEach(o => { const t = side(o); o.lt = t; o.tax = L.tax.test(t) && !L.sub.test(t) && !/(شامل|incl)/i.test(t); o.sub = L.sub.test(t); o.disc = L.disc.test(t); o.tot = L.tot.test(t) || L.grand.test(t); });
    let best = null; const near = (a, b, e) => Math.abs(a - b) <= e;
    const D = [{ n: 0 }].concat(nums.filter(o => o.disc && o.n > 0));
    nums.forEach(v => { if (v.n < .15) return; nums.forEach(t => {
      if (t.n <= v.n * 5 || t.n > v.n * 9) return;
      for (const d of D) {
        const s = t.n - v.n + d.n, base = nums.filter(o => o !== t && o !== v && near(o.n, s, .025));
        const okRate = near(s * .15, v.n, Math.max(.03, s * .00012)) || near((s - d.n) * .15, v.n, Math.max(.03, s * .00012));
        if (!okRate) continue;
        let sc = (base.length ? 3 : 0) + (v.tax ? 2 : 0) + (t.tot && !t.tax ? 1 : 0) + (L.grand.test(t.lt) && !t.sub ? 1 : 0) + (base.some(o => o.sub || o.tot) ? 1 : 0) + (cy(t.b) > .5 ? .5 : 0) + (cy(v.b) > .5 ? .5 : 0) - (d.n ? .2 : 0) + Math.log10(t.n + 1) * 1.2 + t.b.p * .5;
        if (!best || sc > best.sc) best = { sc, t, v, s, d, base: base[0] };
      }
    }); });
    // الإجمالي سقط آخره (115.0 بدل 115.05): نكمله من المبلغ قبل الضريبة والضريبة إن طابقا 15% بالهللة
    if (!best || best.sc < 4) ls.forEach(l => { const m = /^\D{0,6}(\d[\d,]*\.\d)$/.exec(l.n.trim()); if (!m) return; const cut = m[1].replace(/,/g, '');
      nums.forEach(v => { if (!v.tax || v.n < .15) return; nums.forEach(b => { if (b === v || !near(b.n * .15, v.n, .011)) return; const t = Math.round((b.n + v.n) * 100) / 100; if (t.toFixed(2).startsWith(cut)) best = { sc: 5, t: { n: t, b: l }, v, s: b.n, d: { n: 0 }, base: b }; }); }); });
    // رقم ضريبة قُرئ خطأً بهللات (15.03 بدل 15.09): إن وُجد المبلغ قبل الضريبة وطابق 15% والإجمالي بالهللة نعتمد الناتج
    if (best && best.sc >= 4 && !best.base) { const e = nums.find(o => o !== best.t && o !== best.v && near(o.n, best.s, 1) && near(best.t.n - o.n + best.d.n, (o.n - best.d.n) * .15, .011)); if (e) { best.v = { n: Math.round((best.t.n - e.n + best.d.n) * 100) / 100, b: best.v.b }; best.s = e.n; best.base = e; } }
    if (best && best.sc >= 4) { put('total', best.t.n, best.t.b, best.sc); put('tax_amount', best.v.n, best.v.b, best.sc); put('subtotal', Math.round(best.s * 100) / 100, best.base && best.base.b, best.sc); if (best.d.n) put('discount', best.d.n, best.d.b, best.sc); }
    return out;
  }

  // ---------- التشغيل ----------
  // عاملان على الأجهزة ذات 4 أنوية فأكثر: يتقاسمان الأسطر فتنتهي القراءة في نصف الوقت تقريبًا
  let id = 0, last = 0, dead = 0, n = 0; const W = [null, null];
  // حماية: إن أُغلقت الصفحة فجأة أثناء القراءة (ذاكرة الجوال) نعمل في المرة التالية بعامل واحد، وإن تكرر نستعمل القارئ الاحتياطي. تُنسى بعد يوم
  const GK = 'invoice-ocr-guard-v1'; let crash = 0;
  const G = (() => { try { const o = JSON.parse(root.localStorage.getItem(GK) || '{}'); return Date.now() - (o.t || 0) < 864e5 ? o : {}; } catch (e) { return {}; } })();
  crash = (G.c || 0) + (G.on ? 1 : 0);
  const mark = on => { try { if (!on && !crash) root.localStorage.removeItem(GK); else root.localStorage.setItem(GK, JSON.stringify({ t: Date.now(), c: crash, on: on ? 1 : 0 })); } catch (e) { } };
  if (G.on) mark(false);
  if (crash > 1) dead = 2;
  if (root.addEventListener) root.addEventListener('pagehide', () => { if (n) mark(false); }); // خروج عادي من المستخدم
  // متصفح آيفون وآيباد يغلق الصفحة إذا كبرت ذاكرتها، فيكفيه عامل واحد
  const two = () => { const v = root.navigator || {}; return !crash && (v.hardwareConcurrency || 2) >= 4 && !(v.deviceMemory && v.deviceMemory <= 4) && !/iPhone|iPad|iPod/.test(v.userAgent || '') && !(/Macintosh/.test(v.userAgent || '') && v.maxTouchPoints > 1); };
  // حالة تجهيز القارئ لمن يعرض التقدم: null إن كان جاهزًا أو لم يُطلب بعد
  const RK = 'invoice-ocr-ready-v1';
  function prep() { const o = W[0]; if (!o || o.up) return null; let first = false; try { first = !root.localStorage.getItem(RK); } catch (e) { } return { pc: o.dl, first }; }
  function get(i) {
    if (W[i]) return W[i]; if (typeof Worker === 'undefined' || typeof WebAssembly === 'undefined') throw new Error('no worker');
    const o = W[i] = { w: new Worker('ocr-worker.js?v=' + (root.APP_VERSION || '')), wait: new Map(), ready: null, dl: 0, up: false };
    o.w.onmessage = e => { const m = e.data; if (m.dl != null) { o.dl = m.dl; return; } if (m.prog != null) { for (const q of o.wait.values()) if (q.prog) q.prog(m.prog); return; } const q = o.wait.get(m.id); if (!q) return; o.wait.delete(m.id); m.err ? q.no(new Error(m.err)) : q.ok(m.ok); };
    o.w.onerror = e => { kill(i, new Error(e.message || 'worker')); };
    o.ready = ask(o, null, null, null, 120000); o.ready.then(() => { o.up = true; try { root.localStorage.setItem(RK, '1'); } catch (e) { } }).catch(() => { });
    return o;
  }
  function kill(i, er) { const o = W[i]; if (!o) return; W[i] = null; o.w.terminate(); for (const q of o.wait.values()) q.no(er || new Error('stopped')); o.wait.clear(); }
  const stop = () => { kill(0); kill(1); };
  function ask(o, img, opt, prog, ms) {
    last = Date.now();
    return new Promise((ok, no) => { const k = ++id, tm = setTimeout(() => { if (o.wait.has(k)) { const i = W.indexOf(o); if (i >= 0) kill(i, new Error('timeout')); } }, ms || 90000);
      o.wait.set(k, { ok: v => { clearTimeout(tm); last = Date.now(); ok(v); }, no: e => { clearTimeout(tm); no(e); }, prog }); o.w.postMessage({ id: k, img, opt }, img ? [img.data.buffer] : []); });
  }
  const pix = c => c.getContext('2d', { willReadFrequently: true }).getImageData(0, 0, c.width, c.height);
  // تجهيز القارئ مسبقًا (عند فتح الماسح أو اختيار ملف) حتى لا ينتظر المستخدم تحميله
  function warm() { if (dead > 1) return; try { get(0); if (two()) get(1); last = Date.now(); } catch (e) { dead = 2; } }
  async function run(canvas, opt, prog, ms) {
    if (dead > 1) throw new Error('off'); if (!n++) mark(true); // فشل مرتين على هذا الجهاز: نستعمل القارئ الاحتياطي
    try {
      const a = get(0); await a.ready; let r;
      if (!two() || opt.part) r = await ask(a, pix(canvas), opt, prog, ms);
      else {
        const b = get(1), t0 = Date.now(), d = await ask(a, pix(canvas), { ...opt, detOnly: true }, null, ms); if (d.turn) return { turn: true };
        const A = [], B = []; let la = 0, lb = 0; d.boxes.map(x => [Math.hypot(...x.u) / Math.hypot(...x.v), x]).sort((p, q) => q[0] - p[0]).forEach(([k, x]) => { if (la <= lb) { A.push(x); la += k + 4; } else { B.push(x); lb += k + 4; } }); // توزيع متوازن حسب الطول
        const one = () => ask(a, null, { boxes: d.boxes }, prog, ms);
        if (B.length < 4) r = await one();
        else {
          const pa = ask(a, null, { boxes: A }, prog, ms), pb = b.ready.then(() => ask(b, pix(canvas), { boxes: B }, null, ms)).catch(e => { console.warn('ocr b', e); return null; });
          const x = await pa, y = await pb || await ask(a, null, { boxes: B }, null, ms); r = { lines: x.lines.concat(y.lines) };
        }
        r.ms = [d.ms[0], Date.now() - t0 - d.ms[0]];
      }
      if (r.turn) return { turn: true };
      dead = 0; return { lines: toLines(r, canvas.width, canvas.height), ms: r.ms };
    } catch (e) { dead++; throw e; } finally { if (!--n) mark(false); }
  }
  const read = (canvas, prog) => run(canvas, {}, prog);
  // قراءة مستطيل واحد (قوالب الموردين)
  const region = async canvas => (await run(canvas, { side: Math.max(320, Math.min(1920, Math.max(canvas.width, canvas.height))), part: true }, null, 30000)).lines || [];
  const idle = ms => { if (!n && (W[0] || W[1]) && Date.now() - last > ms) stop(); };

  const api = { read, region, warm, idle, prep, toLines, logical, rows, text, wordLines, fields };
  if (typeof module !== 'undefined' && module.exports) module.exports = api; else root.PPOcr = api;
})(typeof self !== 'undefined' ? self : this);
