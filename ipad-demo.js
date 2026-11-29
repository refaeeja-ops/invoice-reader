// بيانات وأدوات مشتركة لنماذج لوحة المراجعة على الآيباد (تجربة فقط، لا تلمس بيانات التطبيق)
(function () {
  const PAY = ['نقدي', 'بطاقة- مدى', 'Apple Pay', 'تحويل بنكي', 'آجل', 'حساب دائن'];
  const PROJ = ['3', '5', '6', '7'];
  const F = [
    ['vendor_name', 'اسم المورد', 'text'], ['vendor_tax_number', 'الرقم الضريبي', 'vat'],
    ['invoice_number', 'رقم الفاتورة', 'text'], ['invoice_date', 'التاريخ', 'date'],
    ['total', 'الإجمالي', 'num'], ['tax_amount', 'الضريبة', 'num'],
    ['payment_method', 'طريقة الدفع', 'pay'], ['project', 'المشروع', 'proj']];
  const V = [
    { n: 'مؤسسة الصفوة لمواد البناء', v: '300512345600003', c: '#1838b8', it: [['أسمنت مقاوم 50 كجم', 18.5], ['حديد تسليح 12 مم (طن)', 2650], ['بلوك 20 سم', 3.2], ['رمل أحمر (نقلة)', 420]] },
    { n: 'شركة النور للأدوات الكهربائية', v: '310987654300003', c: '#a34400', it: [['كيبل 4 مم (لفة)', 245], ['قاطع 32 أمبير', 38], ['لوحة توزيع 12 خط', 310], ['أفياش ثلاثية', 12.5]] },
    { n: 'محطة وقود الطريق', v: '302233445500003', c: '#0b6a35', it: [['ديزل (لتر)', 1.66], ['بنزين 91 (لتر)', 2.18]] },
    { n: 'مؤسسة الأمانة للسباكة', v: '301122334400003', c: '#6a1b9a', it: [['مواسير PPR 1 بوصة', 27], ['خلاط مغسلة', 145], ['محبس زاوية', 19]] }];
  const r2 = x => Math.round(x * 100) / 100;
  // [مورد, رقم, تاريخ, بنود [رقم البند, كمية], دفع, مشروع, أخطاء القراءة]
  const RAW = [
    [0, 'INV-24871', '2026-11-02', [[0, 120], [2, 800]], 1, '5', {}],
    [0, 'INV-24903', '2026-11-05', [[1, 1.5]], 3, '5', { total: 'swap' }],
    [0, 'INV-24966', '2026-11-11', [[0, 60], [3, 2]], 1, '6', { invoice_number: '' }],
    [0, 'INV-25010', '2026-11-18', [[2, 1500], [0, 40]], 4, '', { tax: 'wrong' }],
    [0, 'INV-25044', '2026-11-24', [[3, 3]], 0, '6', {}],
    [1, '7781', '2026-11-03', [[0, 4], [1, 10]], 1, '3', {}],
    [1, '7799', '2026-11-09', [[2, 2], [3, 40]], 2, '3', { invoice_date: '2026-11-90' }],
    [1, '7799', '2026-11-09', [[2, 2], [3, 40]], 2, '3', { dup: 1 }],
    [1, '7830', '2026-11-21', [[0, 6]], 3, '7', {}],
    [2, '55102', '2026-11-04', [[0, 180]], 1, '', {}],
    [2, '55388', '2026-11-12', [[1, 55]], 2, '', { total: 'swap' }],
    [2, '55901', '2026-11-26', [[0, 210]], 1, '7', {}],
    [3, 'A-0192', '2026-11-08', [[0, 40], [1, 2], [2, 6]], 4, '5', { vendor: 'blocked' }],
    [3, 'A-0207', '2026-11-19', [[1, 4]], 0, '5', { vendor: 'noname' }]];
  function build() {
    return RAW.map(([vi, no, d, items, pi, pj, err], i) => {
      const ven = V[vi];
      const lines = items.map(([k, q]) => ({ d: ven.it[k][0], q, p: ven.it[k][1], t: r2(q * ven.it[k][1]) }));
      const sub = r2(lines.reduce((a, l) => a + l.t, 0)), tax = r2(sub * 0.15), tot = r2(sub + tax);
      const truth = { vendor_name: ven.n, vendor_tax_number: ven.v, invoice_number: no, invoice_date: d, total: tot, tax_amount: tax, payment_method: PAY[pi], sub, lines, color: ven.c };
      const x = Object.assign({ id: 'i' + (i + 1), file: '\u2066' + (vi === 2 ? 'IMG_' + (4410 + i) + '.jpg' : 'invoice-' + no + '.pdf') + '\u2069', status: 'new', project: pj, edited: {} }, truth);
      delete x.lines; delete x.sub; delete x.color;
      if (err.total === 'swap') x.total = r2(tot + 90); // قراءة خاطئة لرقم
      if (err.dup) x.file = '\u2066invoice-' + no + ' (2).pdf\u2069';
      if (err.tax === 'wrong') x.tax_amount = r2(tax * 1.3);
      if ('invoice_number' in err) x.invoice_number = err.invoice_number;
      if (err.invoice_date) x.invoice_date = err.invoice_date;
      if (err.vendor === 'blocked') x.vendor_tax_number = '311273401600003';
      if (err.vendor === 'noname') { x.vendor_name = ''; x.vendor_tax_number = ''; }
      x.truth = truth;
      return x;
    });
  }
  const blank = v => v === '' || v == null;
  const money = v => blank(v) ? '' : (isFinite(+v) ? (+v).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) : String(v));
  const short = v => String(v || '').replace(/\D/g, '').slice(0, 10);
  const vatMsg = v => {
    if (blank(v)) return 'الرقم الضريبي غير مقروء';
    const s = String(v).replace(/\D/g, '');
    if (s === '311273401600003') return 'هذا رقمنا كمشترٍ، لا يُقبل كرقم للمورد';
    if (s.length !== 15) return 'الرقم الضريبي يجب أن يكون 15 رقمًا';
    if (s[0] !== '3' || s[14] !== '3') return 'الرقم الضريبي يبدأ وينتهي بالرقم 3';
    return '';
  };
  // ملاحظات لكل حقل: {key: نص}
  function issues(x, all) {
    const w = {};
    if (blank(x.vendor_name)) w.vendor_name = 'اسم المورد غير مقروء';
    const vm = vatMsg(x.vendor_tax_number); if (vm) w.vendor_tax_number = vm;
    if (blank(x.invoice_number)) w.invoice_number = 'رقم الفاتورة غير مقروء';
    if (blank(x.invoice_date)) w.invoice_date = 'التاريخ غير مقروء';
    else if (!/^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/.test(x.invoice_date)) w.invoice_date = 'التاريخ غير صحيح';
    if (blank(x.total)) w.total = 'الإجمالي غير مقروء';
    const T = +x.total, VV = +x.tax_amount;
    if (blank(x.tax_amount)) w.tax_amount = 'الضريبة غير مقروءة';
    else if (isFinite(T) && isFinite(VV) && T > VV && Math.abs(VV - (T - VV) * 0.15) > Math.max(0.05, T * 0.002))
      { w.tax_amount = 'لا تساوي 15% (المتوقع ' + money(r2(T / 1.15 * 0.15)) + ')'; w.total = 'لا يتوافق مع الضريبة'; }
    if (all && !blank(x.invoice_number)) {
      const tw = all.filter(y => y !== x && y.status !== 'del' && y.invoice_number === x.invoice_number && gkey(y) === gkey(x));
      if (tw.length) w.invoice_number = 'مكررة: نفس رقم الفاتورة عند نفس المورد (' + tw.map(y => y.file).join('، ') + ')';
    }
    return w;
  }
  const gkey = x => !vatMsg(x.vendor_tax_number) ? 'vat:' + short(x.vendor_tax_number) : (x.vendor_name ? 'name:' + x.vendor_name : 'none');
  function groups(list) {
    const m = new Map();
    for (const x of list) {
      if (x.status === 'del') continue;
      const k = gkey(x);
      if (!m.has(k)) m.set(k, { key: k, name: '', vat: '', items: [] });
      const g = m.get(k); g.items.push(x);
      if (!g.name && x.vendor_name) g.name = x.vendor_name;
      if (!g.vat && !vatMsg(x.vendor_tax_number)) g.vat = x.vendor_tax_number;
    }
    const out = [...m.values()];
    for (const g of out) {
      if (!g.name) g.name = 'مورد غير معروف';
      g.total = r2(g.items.reduce((a, x) => a + (+x.total || 0), 0));
      g.done = g.items.filter(x => x.status === 'ok').length;
      g.bad = g.items.filter(x => x.status !== 'ok' && Object.keys(issues(x, list)).length).length;
    }
    out.sort((a, b) => (a.key === 'none') - (b.key === 'none') || b.items.length - a.items.length);
    return out;
  }
  // صورة فاتورة مرسومة (SVG) مع مواضع الحقول لتظليلها
  const BOX = { vendor_name: [30, 28, 540, 46], vendor_tax_number: [30, 80, 540, 26], invoice_number: [300, 128, 270, 28], invoice_date: [30, 128, 260, 28], tax_amount: [30, 0, 540, 26], total: [30, 0, 540, 34], payment_method: [30, 0, 540, 26] };
  const esc = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  function svg(x, hl) {
    const t = x.truth, L = t.lines;
    let y = 178, rows = '';
    rows += `<rect x="30" y="${y}" width="540" height="30" fill="#eef0f6"/><text x="560" y="${y + 20}" class="b">البيان</text><text x="300" y="${y + 20}" class="b">الكمية</text><text x="200" y="${y + 20}" class="b">السعر</text><text x="40" y="${y + 20}" class="b" text-anchor="end">المجموع</text>`;
    y += 30;
    for (const l of L) { rows += `<text x="560" y="${y + 22}">${esc(l.d)}</text><text x="300" y="${y + 22}">${l.q}</text><text x="200" y="${y + 22}">${money(l.p)}</text><text x="40" y="${y + 22}" text-anchor="end">${money(l.t)}</text><line x1="30" x2="570" y1="${y + 32}" y2="${y + 32}" stroke="#d8dbe6"/>`; y += 32; }
    y = Math.max(y + 20, 420);
    const pos = { sub: y, tax_amount: y + 30, total: y + 64, payment_method: y + 112 };
    const B = Object.assign({}, BOX); B.tax_amount = [30, pos.tax_amount - 4, 540, 28]; B.total = [30, pos.total - 4, 540, 36]; B.payment_method = [30, pos.payment_method - 4, 540, 28];
    let qr = ''; const qy = pos.payment_method + 50; let s = 0; for (const ch of t.invoice_number + t.vendor_tax_number) s = (s * 31 + ch.charCodeAt(0)) >>> 0;
    for (let i = 0; i < 12; i++) for (let j = 0; j < 12; j++) { s = (s * 1103515245 + 12345) >>> 0; const corner = (i < 3 && j < 3) || (i < 3 && j > 8) || (i > 8 && j < 3); if (corner || (s >> 16) & 1) qr += `<rect x="${40 + j * 8}" y="${qy + i * 8}" width="8" height="8" fill="#111"/>`; }
    const H = qy + 120;
    let hlr = '';
    if (hl && B[hl]) { const [a, b, c, d] = B[hl]; hlr = `<rect x="${a - 6}" y="${b - 4}" width="${c + 12}" height="${d + 8}" fill="#ffe60055" stroke="#b3121f" stroke-width="3" rx="4"/>`; }
    return `<svg viewBox="0 0 600 ${H}" xmlns="http://www.w3.org/2000/svg" font-family="IBM Plex Sans Arabic,system-ui" font-size="15" text-anchor="start" direction="rtl" style="background:#fff">
<style>.b{font-weight:700}.m{fill:#555}</style>
<rect x="0" y="0" width="600" height="8" fill="${t.color}"/>
${hlr}
<text x="570" y="62" font-size="26" class="b" fill="${t.color}">${esc(t.vendor_name)}</text>
<text x="570" y="99" class="m">الرقم الضريبي: ${t.vendor_tax_number}</text>
<text x="300" y="30" text-anchor="middle" font-size="13" class="m">فاتورة ضريبية مبسطة</text>
<text x="570" y="148">رقم الفاتورة: <tspan class="b">${esc(t.invoice_number)}</tspan></text>
<text x="280" y="148">التاريخ: <tspan class="b">\u2066${t.invoice_date}\u2069</tspan></text>
${rows}
<text x="570" y="${pos.sub + 18}">المجموع قبل الضريبة</text><text x="40" y="${pos.sub + 18}" text-anchor="end">${money(t.sub)}</text>
<text x="570" y="${pos.tax_amount + 18}">ضريبة القيمة المضافة 15%</text><text x="40" y="${pos.tax_amount + 18}" text-anchor="end">${money(t.tax_amount)}</text>
<text x="570" y="${pos.total + 24}" font-size="20" class="b">الإجمالي شامل الضريبة</text><text x="40" y="${pos.total + 24}" font-size="20" class="b" text-anchor="end">${money(t.total)} ر.س</text>
<text x="570" y="${pos.payment_method + 18}">طريقة الدفع: ${esc(t.payment_method)}</text>
${qr}
<text x="570" y="${qy + 60}" class="m" font-size="13">شكرًا لتعاملكم</text>
</svg>`;
  }
  // حقل تحرير واحد
  function input(x, k, type, cls) {
    const v = x[k] == null ? '' : x[k];
    if (type === 'pay') return `<select data-k="${k}" class="${cls || ''}">${(PAY.includes(v) ? PAY : [v, ...PAY]).map(o => `<option${o === v ? ' selected' : ''}>${esc(o)}</option>`).join('')}</select>`;
    if (type === 'proj') return `<select data-k="${k}" class="${cls || ''}"><option value="">— بدون —</option>${PROJ.map(o => `<option${o === v ? ' selected' : ''}>${o}</option>`).join('')}</select>`;
    const im = type === 'num' ? 'decimal' : (type === 'vat' ? 'numeric' : 'text');
    return `<input data-k="${k}" value="${esc(type === 'num' ? (blank(v) ? '' : (+v).toFixed(2)) : v)}" inputmode="${im}" dir="${type === 'text' && k === 'vendor_name' ? 'auto' : 'ltr'}" class="${cls || ''}" autocomplete="off">`;
  }
  function setField(x, k, val) {
    const type = (F.find(f => f[0] === k) || [])[2];
    if (type === 'num') { const s = String(val).replace(/[٬,\s]/g, ''); x[k] = s === '' ? '' : (isFinite(+s) ? +s : s); }
    else x[k] = String(val).trim();
    x.edited[k] = 1;
    if (x.status === 'ok') x.status = 'new';
  }
  window.IR = { F, PAY, PROJ, build, issues, groups, gkey, money, svg, input, setField, esc, vatMsg, blank };
})();
// عارض بسيط: تكبير بالأزرار أو بإصبعين، ونقرتان للتكبير السريع
(function () {
  IR.viewer = function (box) {
    const st = { z: 1 };
    box.classList.add('vwrap');
    box.innerHTML = '<div class="vw"><div class="pg"></div></div><div class="zoom"><button type="button" data-z="1" aria-label="تكبير">+</button><button type="button" data-z="-1" aria-label="تصغير">−</button><button type="button" data-z="0">ملء</button></div>';
    const pg = box.querySelector('.pg'), sc = box.querySelector('.vw');
    const apply = () => { pg.style.width = (st.z * 96) + '%'; };
    box.querySelector('.zoom').addEventListener('click', e => { const b = e.target.closest('button'); if (!b) return; const d = +b.dataset.z; st.z = d ? Math.min(4, Math.max(.6, st.z + d * .4)) : 1; apply(); });
    let pd = 0, pz = 1;
    sc.addEventListener('touchstart', e => { if (e.touches.length === 2) { pd = Math.hypot(e.touches[0].clientX - e.touches[1].clientX, e.touches[0].clientY - e.touches[1].clientY); pz = st.z; } }, { passive: true });
    sc.addEventListener('touchmove', e => { if (e.touches.length === 2 && pd) { e.preventDefault(); const d = Math.hypot(e.touches[0].clientX - e.touches[1].clientX, e.touches[0].clientY - e.touches[1].clientY); st.z = Math.min(4, Math.max(.6, pz * d / pd)); apply(); } }, { passive: false });
    sc.addEventListener('touchend', () => { pd = 0; });
    sc.addEventListener('dblclick', () => { st.z = st.z > 1.2 ? 1 : 2; apply(); });
    apply();
    return {
      show(x, hl) {
        pg.innerHTML = IR.svg(x, hl);
        if (hl) { const r = pg.querySelector('rect[stroke="#b3121f"]'); if (r) { const sv = pg.querySelector('svg'); const vb = sv.viewBox.baseVal; const y = (+r.getAttribute('y')) / vb.height * pg.offsetHeight; sc.scrollTo({ top: Math.max(0, y - sc.clientHeight / 3), behavior: 'smooth' }); } }
      },
      zoom(z) { st.z = z; apply(); }
    };
  };
  IR.toast = function (t, undo) {
    document.querySelectorAll('.toast').forEach(e => e.remove());
    const d = document.createElement('div'); d.className = 'toast'; d.setAttribute('role', 'status');
    d.innerHTML = '<span></span>'; d.firstChild.textContent = t;
    if (undo) { const b = document.createElement('button'); b.textContent = 'تراجع'; b.onclick = () => { undo(); d.remove(); }; d.append(b); }
    document.body.append(d); setTimeout(() => d.remove(), 4000);
  };
  IR.nav = function (cur) {
    const L = [['ipad-a.html', 'النموذج 1: عرض مقسوم'], ['ipad-b.html', 'النموذج 2: بطاقات'], ['ipad-c.html', 'النموذج 3: جدول']];
    return '<nav>' + L.map(([h, t]) => `<a href="${h}"${h === cur ? ' aria-current="page"' : ''}>${t}</a>`).join('') + '</nav>';
  };
})();
