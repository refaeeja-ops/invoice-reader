/* شاشة المراجعة بعد التصوير بالكاميرا (1 يناير 2027)
   تظهر بعد كل فاتورة ممسوحة: على الجوال تبويبان «البيانات» و«الصورة»، وعلى الشاشة العريضة جنبًا إلى جنب.
   القيم المسجّلة تبقى أسفل الصورة للمقارنة، وضغط أي خانة يسمح بتحديث مكانها. يُحفظ المكان في قالب المورد عند الاعتماد فقط.
   لا تغيّر أي شاشة أخرى. simple.js يمرر لها ما تحتاجه عبر init(api)، ولا تعمل بدونه.
     CaptureReview.wait()   بعد إرسال المسح للقراءة: شاشة انتظار
     CaptureReview.show(x)  بعد قراءة فاتورة من الكاميرا
     CaptureReview.browse(x) «مراجعة» على الجوال: الشاشة نفسها مع السابقة والتالية و⋯ للحذف وبقية الخيارات */
(function () {
  'use strict';
  const K = { invoice_number: ['رقم الفاتورة', 'رقم الفاتورة'], invoice_date: ['التاريخ', 'التاريخ'], total: ['المبلغ شامل الضريبة', 'المبلغ'], tax_amount: ['ضريبة القيمة المضافة', 'الضريبة'], vendor_name: ['اسم المورد', 'المورد'], vendor_tax_number: ['الرقم الضريبي للمورد', 'الرقم الضريبي'] };
  const KS = Object.keys(K), FORM = ['vendor_name', 'vendor_tax_number', 'invoice_number', 'invoice_date', 'total', 'tax_amount'];
  const css = `
#capU{width:100%;height:100dvh;max-width:none;max-height:none;margin:0;padding:0;border:0;background:#fff;color:var(--ink);overflow:hidden}
#capU[open]{display:flex;flex-direction:column}#capU *{box-sizing:border-box;min-width:0}#capU button{border-radius:12px;font-weight:600;min-height:46px;padding:0 14px;touch-action:manipulation}
#capU .cpH{flex:none;background:var(--band);color:#fff;padding:max(10px,env(safe-area-inset-top)) 16px 10px;display:flex;gap:10px;align-items:center}.cpH>div{flex:1}#capU h2{font-size:18px;line-height:1.35;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.cpH small{font-size:13px;display:block}#cuX{flex:none}
#cuW{flex:1;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:10px;text-align:center;padding:24px}#cuW i{width:44px;height:44px;border:5px solid var(--cardline);border-top-color:var(--blue);border-radius:50%;animation:cpr .8s linear infinite}@keyframes cpr{to{transform:rotate(1turn)}}#cuW b{font-size:19px}
#cuT{flex:none;display:flex;background:var(--band);padding:0 12px;gap:6px}#capU #cuT button{flex:1;border:0;border-radius:12px 12px 0 0;background:#0f2789;color:#fff;min-height:50px;font-size:17px}#capU #cuT [aria-selected=true]{background:#fff;color:var(--blue)}#cuN{background:#c62828;color:#fff;border-radius:99px;padding:0 9px;font-size:14px}
#cuB{flex:1;min-height:0;display:flex}#cuD,#cuI{flex:1;min-height:0}#cuD{overflow:auto;padding:14px 16px 24px}#cuD h3{font-size:15px;margin:18px 0 8px}#cuD h3:first-child{margin-top:0}
.cpF{border:1.5px solid var(--cardline);border-radius:14px;padding:10px 12px;margin-bottom:10px;background:#fff}.cpF.miss,.cpF.bad{border-color:var(--stamp);background:#fff1f1}.cpF.doubt{border-color:#c98200;background:#fff7e3}.cpF.man,.cpF.pick,.cpF.conf{border-color:var(--ok);background:#effaf3}.cpF.on{box-shadow:0 0 0 3px #ffbf00}.cpF.fl{animation:cpf 1.2s}@keyframes cpf{0%,60%{box-shadow:0 0 0 4px #ffbf00}}
.cpF label,.cpO label{font-size:14px;font-weight:600;display:block}.cpR{display:flex;gap:8px;margin-top:3px}
.cpR>input,.cpO select{flex:1;width:100%;height:48px;border:1.5px solid var(--line);border-radius:10px;background:#fff;color:inherit;padding:0 12px;font:600 17px/1.2 inherit;font-family:inherit;text-align:right;-webkit-appearance:none;appearance:none}
#capU .cpP{flex:none;min-width:48px;padding:0 11px;color:var(--blue);border-color:var(--blue);font-size:14px}.cpP svg{flex:none}
.cpC{position:relative;flex:none;width:48px;height:48px;border:1.5px solid var(--line);border-radius:12px;display:grid;place-items:center;overflow:hidden}.cpC:focus-within{outline:3px solid #ffbf00}.cpC input,.cpC input::-webkit-calendar-picker-indicator{position:absolute;inset:0;width:100%;height:100%;margin:0;opacity:0;cursor:pointer}
.cpM{display:flex;gap:8px;align-items:center;font-size:14px;margin-top:6px;color:var(--mute)}.cpM span{flex:1}.miss .cpM,.bad .cpM{color:var(--stamp)}.doubt .cpM{color:#8a5200}.man .cpM,.pick .cpM,.conf .cpM{color:var(--ok)}#capU .cpM button{min-height:44px;font-size:14px;color:var(--ink)}
.cpO{border:1.5px solid var(--cardline);border-radius:14px;padding:0 12px;margin-top:14px}.cpO summary{min-height:50px;display:flex;align-items:center;font-weight:600;cursor:pointer}.cpO label{margin-bottom:10px}
#cuI{display:flex;flex-direction:column;background:#5f6578}.cpZ{flex:none;display:flex;gap:8px;align-items:center;padding:8px 12px;background:var(--soft);border-bottom:1px solid var(--cardline);font-size:14px;font-weight:600}.cpZ span{flex:1}#capU .cpZ button{min-height:44px;font-size:14px}#capU .cpZ .q{width:46px;padding:0;font-size:22px}.cpk .cpZ{background:#ffdf70}
#cuV{flex:1;min-height:0;overflow:auto;direction:ltr;padding:10px;overscroll-behavior:contain;touch-action:pan-x pan-y}.cpk #cuV{touch-action:none;cursor:crosshair;user-select:none;-webkit-user-select:none}#cuP{position:relative;width:calc(100%*var(--z,1));margin:0 auto;background:#fff}#cuP img{display:block;width:100%;pointer-events:none;-webkit-user-drag:none}
.cpK{position:absolute;border:3px solid #d97800;background:rgba(255,221,0,.25);border-radius:5px;pointer-events:none}.cpK.ex{border-style:dashed}.cpK.dr{border:2px dashed var(--blue);background:rgba(24,56,184,.12)}
#cuC{flex:none;background:#fff;padding:8px 0 10px;border-top:3px solid var(--blue)}#cuS{display:flex;gap:8px;align-items:center;padding:0 14px 8px}#cuS p{flex:1;margin:0}#cuS small{display:block;font-size:13px;color:var(--mute);font-weight:600}#cuS strong{display:block;font-size:28px;line-height:1.35;overflow-wrap:anywhere;text-align:right}#cuS3{margin-inline-start:10px;color:var(--stamp)}#cuS3.g{color:var(--ok);font-size:16px}
#cuL{display:flex;gap:8px;overflow-x:auto;padding:3px 14px}#capU #cuL button{flex:none;display:block;min-height:54px;max-width:240px;padding:4px 12px;text-align:start;line-height:1.35}#cuL small{display:block;font-size:13px;font-weight:400}#cuL bdi{display:block;font-size:15px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}#cuL .w{border-color:var(--stamp);color:var(--stamp);background:#fff1f1}#cuL .d{border-color:#c98200;color:#8a5200;background:#fff7e3}#cuL [aria-pressed=true]{box-shadow:0 0 0 2px var(--blue);border-color:var(--blue)}
#cuR{flex:none;background:#fff;padding:12px 16px;border-top:3px solid var(--blue)}#cuR p{margin:0;font-size:15px;font-weight:600;display:flex;gap:12px}#cuR2{color:var(--stamp)}#cuR strong{display:block;font-size:36px;line-height:1.3;margin:2px 0 10px;text-align:right;overflow-wrap:anywhere}#cuR.no{border-color:var(--stamp)}#cuR.no strong{font-size:17px;color:var(--stamp)}#cuRb{display:flex;gap:8px}#capU #cuRb button{flex:1;min-height:50px}#capU #cuA{flex:1.8}
#cuF{flex:none;display:flex;gap:10px;padding:10px 14px max(10px,env(safe-area-inset-bottom));border-top:1px solid var(--cardline);background:#fff}#capU #cuF button{min-height:56px;display:block}#capU #cuNx{flex:1;font-size:15px;padding:0 8px;line-height:1.35}#capU #cuOk{flex:1.7;font-size:17px;line-height:1.3}#cuOk small{display:block;font-size:13px;font-weight:400}#capU .cpG{background:var(--ok);border-color:var(--ok);color:#fff}#capU #cuOk.wt{background:#fff;color:var(--stamp);border-color:var(--stamp)}
#capU.t1 #cuI,#capU.t2 #cuD{display:none}#capU.sp #cuT,#capU.sp #cuC{display:none}#capU.sp #cuI{display:flex}#capU.sp #cuD{display:block;flex:0 0 42%;max-width:520px;border-inline-end:1px solid var(--cardline)}#capU.sp #cuF{justify-content:flex-end}#capU.sp #cuNx,#capU.sp #cuOk{flex:0 0 240px}
#capU .cpH{position:relative}#capU #cuO{flex:none;width:48px;padding:0;font-size:24px}#cuOm{position:absolute;top:calc(100% - 4px);inset-inline-end:16px;z-index:5;background:#fff;border:1.5px solid var(--line);border-radius:14px;padding:8px;display:grid;gap:8px;width:230px;box-shadow:0 8px 24px rgba(0,0,0,.25)}#capU #cuDel,#capU #cuDy{color:var(--stamp);border-color:var(--stamp)}
#capU .cpV{flex:0 0 76px;padding:0 4px;font-size:14px;line-height:1.25}#cuDl{position:absolute;inset:0;z-index:6;background:rgba(15,18,34,.5);display:flex;align-items:flex-end}#cuDl>div{width:100%;max-height:90%;overflow:auto;background:#fff;border-radius:18px 18px 0 0;padding:18px 16px max(18px,env(safe-area-inset-bottom))}#cuDl h3{margin:0 0 10px;color:var(--stamp)}#cuDl .rsn{display:grid;gap:8px}#cuDl .rsn label{min-height:46px;border:1.5px solid var(--cardline);border-radius:10px;padding:0 12px;display:flex;align-items:center;gap:8px}#cuRw{width:100%;height:48px;border:1.5px solid var(--line);border-radius:10px;padding:0 12px;font:inherit;margin-top:8px}.cpY{display:flex;gap:10px;margin-top:14px}#capU .cpY button{flex:1;min-height:52px}#capU #cuDy:not(:disabled){background:var(--stamp);color:#fff}
#capU #gBusy{display:none!important}#capU .toast{bottom:96px;width:max-content;pointer-events:none}
@media(prefers-reduced-motion:reduce){#capU *{animation:none!important}}`;
  const html = `<div class="cpH"><div><h2 id="cuH"></h2><small id="cuHs"></small></div><button type="button" id="cuO" aria-haspopup="true" aria-expanded="false" aria-label="خيارات أخرى للفاتورة" hidden>⋯</button><button type="button" id="cuX">✕ إغلاق</button><div id="cuOm" hidden><button type="button" id="cuAll">كل خيارات المراجعة</button><button type="button" id="cuDel">🗑 حذف الفاتورة…</button></div></div>
<div id="cuW" role="status"><i></i><b>جارٍ قراءة الفاتورة</b><small id="cuWs"></small></div>
<div id="cuT" role="tablist"><button type="button" role="tab" id="cuT1" aria-controls="cuD">البيانات <span id="cuN"></span></button><button type="button" role="tab" id="cuT2" aria-controls="cuI">الصورة</button></div>
<div id="cuB"><div id="cuD" role="tabpanel" aria-label="البيانات"></div>
<div id="cuI" role="tabpanel" aria-label="الصورة"><div class="cpZ"><span id="cuZ" aria-live="polite"></span><button type="button" id="cuZx" hidden>إلغاء</button><button type="button" id="cuPg" hidden></button><button type="button" class="q" id="cuZo" aria-label="تصغير">−</button><button type="button" class="q" id="cuZi" aria-label="تكبير">+</button></div>
<div id="cuV" tabindex="0" aria-label="صورة الفاتورة"><div id="cuP"><img id="cuG" alt="صورة الفاتورة"></div></div>
<div id="cuC"><div id="cuS"><p><small><span id="cuS1"></span><b id="cuS3"></b></small><strong id="cuS2"></strong></p><button type="button" id="cuSo" hidden>صحيح</button></div><div id="cuL" aria-label="القيم المسجّلة"></div></div>
<div id="cuR" hidden aria-live="polite"><p><span id="cuR1"></span><b id="cuR2"></b></p><strong id="cuR3"></strong><div id="cuRb"><button type="button" id="cuA" class="cpG">طبّق القراءة المحدثة</button><button type="button" id="cuI2">تجاهل</button></div></div></div></div>
<div id="cuDl" hidden><div role="dialog" aria-modal="true" aria-labelledby="cuDh"><h3 id="cuDh">🗑 حذف الفاتورة؟</h3><div id="cuDb"></div><div class="cpY"><button type="button" id="cuDn">إلغاء، لا تحذف</button><button type="button" id="cuDy" disabled>احذف الفاتورة</button></div></div></div>
<div id="cuF"><button type="button" id="cuPv" class="cpV" hidden>→<br>السابقة</button><button type="button" id="cuNx">صوّر التالية<br>وراجع لاحقًا</button><button type="button" id="cuOk"></button><button type="button" id="cuNv" class="cpV" hidden>←<br>التالية</button></div>`;
  const X = '<svg width="20" height="20" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><circle cx="10" cy="10" r="5.5"/><path d="M10 0v6M10 14v6M0 10h6M14 10h6"/></svg>';
  const $ = i => document.getElementById(i), tick = ms => new Promise(r => setTimeout(r, ms));
  let A = null, D = null, x = null, pend = [], timer = 0, sig = '', top = [];
  let br = false, rt = 0; // br: فُتحت من «مراجعة» لا من الكاميرا
  let sel = '', pk = '', from = 1, got = null, tok = 0, dr = null, z = 1, pg = 0, cmp = {}, ps = null, anch = null;
  const blank = v => v === '' || v == null, isAmt = k => k === 'total' || k === 'tax_amount';
  const disp = (k, v) => blank(v) ? '' : isAmt(k) ? A.money(v) : k === 'invoice_date' ? String(v).replace(/^(\d{4})-(\d{2})-(\d{2})$/, '$3/$2/$1') : String(v);
  const same = (k, a, b) => k === 'vendor_name' ? A.nmKey(a) === A.nmKey(b) : A.misSame(k, a, b);
  // حالة كل خانة. الشروط الأساسية هي نفسها شروط الاعتماد في التطبيق (must).
  // قاعدة المستخدم (1 يناير 2027): لا اعتماد قبل قبول كل قراءة غير محققة، ولا مع خطأ في حساب الضريبة، حتى تُصحَّح أو يُضغط «صحيح»
  // القبول مربوط بالقيمة نفسها ويُحفظ مع الفاتورة (y.capOk)، فإن تغيّرت القيمة يُطلب من جديد
  const due = y => Math.round(+A.n2(y.total) * 15 / 115 * 100) / 100;
  const taxOff = y => +A.n2(y.total) > 0 && +A.n2(y.tax_amount) > 0 && Math.abs(due(y) - +A.n2(y.tax_amount)) > .1; // عشر هللات: تقريب المورد
  const okv = (k, y) => k === 'tax_amount' ? y.total + '|' + y.tax_amount : String(y[k]);
  const yes = (k, y) => !!y.capOk && y.capOk[k] === okv(k, y);
  const accept = (k, y) => { (y.capOk = y.capOk || {})[k] = okv(k, y); };
  const dOdd = v => { const n = (Date.parse(v) - Date.now()) / 864e5; return n > 1 ? 2 : n < -365 ? 1 : 0; };
  // ما الذي يثبت القراءة؟ الباركود، أو قالب المورد، أو سجل الموردين، أو حساب 15%، أو أنك كتبتها أو أخذتها من الصورة
  function proven(k, y) {
    const e = f => !!(y.edited && y.edited[f]), q = f => !e(f) && !y.noQr && (!y.qrF || !!y.qrF[f]), src = f => y.zsrc && y.zsrc[f];
    if (k === 'tax_amount') return true; // تُفحص بالحساب
    if (e(k) || q(k)) return true;
    if (k === 'vendor_name' || k === 'vendor_tax_number') return A.supOk(y);
    if (src(k) === 'tpl') return true;
    if (k === 'total') return !y.taxCalc && !blank(y.tax_amount) && (!e('tax_amount') || src('tax_amount') === 'pick'); // ضريبة مقروءة وحدها تطابق 15% من المبلغ
    return false;
  }
  function st(k, y) {
    y = y || x; const v = y[k]; if (blank(v) || !String(v).trim()) return 'miss';
    if (k === 'vendor_tax_number' && (!/^3\d{13}3$/.test(A.P.normDigits(String(v)).replace(/\D/g, '')) || A.P.blockedVat(v))) return 'bad';
    if (k === 'invoice_date' && (!/^\d{4}-\d{2}-\d{2}$/.test(v) || isNaN(new Date(v + 'T00:00:00').getTime()))) return 'bad';
    if (isAmt(k) && !(+A.n2(v) > 0) || k === 'tax_amount' && +A.n2(y.total) > 0 && +A.n2(v) >= +A.n2(y.total)) return 'bad';
    if (k === 'invoice_number' && A.twinsOf(y).length) return 'bad';
    if (y.mis && y.mis[k]) return 'doubt';
    if (!yes(k, y)) { if (k === 'tax_amount' && taxOff(y) || k === 'invoice_date' && dOdd(v) || !proven(k, y)) return 'doubt'; } else return 'conf';
    return y.edited && y.edited[k] ? (y.zsrc && y.zsrc[k] === 'pick' ? 'pick' : 'man') : 'ok';
  }
  const BAD = { vendor_tax_number: 'الرقم الضريبي 15 خانة، ويبدأ وينتهي بالرقم 3', invoice_date: 'اكتب التاريخ هكذا: يوم/شهر/سنة', total: 'اكتب مبلغًا أكبر من صفر', tax_amount: 'اكتب ضريبة أكبر من صفر وأقل من المبلغ', invoice_number: 'مكررة: فاتورة أخرى في التطبيق بنفس المورد والرقم' };
  function note(k, s, x) {
    if (s === 'miss') return 'لم تُقرأ. اكتبها أو حدّدها على الصورة'; if (s === 'bad') return k === 'vendor_tax_number' && A.P.blockedVat(x[k]) ? 'هذا رقمنا كمشترٍ. اكتب رقم المورد' : BAD[k];
    if (s === 'doubt') {
      if (x.mis && x.mis[k]) return 'قراءتان مختلفتان: ' + [x.mis[k].tpl, x.mis[k].ai].filter(v => !blank(v)).map(v => '\u2066' + disp(k, v) + '\u2069').join(' أو ');
      if (k === 'tax_amount') return `لا تساوي 15%. المحسوبة \u2066${A.money(due(x))}\u2069`;
      if (k === 'invoice_date' && dOdd(x[k])) return dOdd(x[k]) === 2 ? 'تاريخ لم يأتِ بعد. تأكد منه' : 'مضى عليه أكثر من سنة. تأكد من السنة';
      if (/vendor/.test(k) && A.noSup(x)) return k === 'vendor_name' ? 'مورد جديد. تأكد من الاسم' : 'مورد جديد. تأكد من الرقم';
      return 'قراءة غير محققة. قارنها بالصورة';
    }
    if (k === 'vendor_tax_number' && A.noSup(x)) return 'مورد جديد، يُضاف عند الرفع'; if (k === 'vendor_name' && A.invNameDiff(x)) return 'الاسم في الفاتورة: ' + A.invNameDiff(x);
    return s === 'man' ? '✓ كتبتها أنت' : s === 'pick' ? '✓ أُخذت من الصورة' : s === 'conf' ? '✓ أكدت أنها صحيحة' : '';
  }
  const left = y => FORM.filter(k => /miss|bad|doubt/.test(st(k, y)));
  const cnt = n => n === 1 ? 'خانة واحدة' : n === 2 ? 'خانتان' : n + ' خانات';
  const setSig = () => JSON.stringify([br ? A.order().length : 0, FORM.map(k => x[k]), x.mis || 0, x.capOk || 0, A.supOk(x), x.project || '', x.payment_method || '']);

  function build() {
    if (D) return;
    const s = document.createElement('style'); s.textContent = css; document.head.appendChild(s);
    D = document.createElement('dialog'); D.id = 'capU'; D.setAttribute('aria-labelledby', 'cuH'); D.innerHTML = html; document.body.appendChild(D);
    new ResizeObserver(() => D.classList.toggle('sp', D.clientWidth >= 900)).observe(D);
    D.addEventListener('cancel', e => { e.preventDefault(); if (!$('cuDl').hidden) $('cuDl').hidden = true; else if (!$('cuOm').hidden) menu(false); else if (pk) cancelPick(); else close(); });
    $('cuO').onclick = () => menu($('cuOm').hidden); D.addEventListener('click', e => { if (!e.target.closest('#cuO,#cuOm')) menu(false); });
    $('cuPv').onclick = () => go(-1); $('cuNv').onclick = () => go(1); $('cuAll').onclick = () => { const y = x; close(); A.full(y); };
    $('cuDel').onclick = () => { menu(false); blur(); $('cuDb').innerHTML = A.delHtml(x); $('cuDy').disabled = true; $('cuDl').hidden = false; };
    $('cuDn').onclick = () => { $('cuDl').hidden = true; };
    const why = () => { $('cuDy').disabled = !$('cuRw').value.trim(); }; $('cuDl').addEventListener('input', why); $('cuDl').addEventListener('change', () => setTimeout(why, 0));
    $('cuDy').onclick = () => { const w = $('cuRw').value.trim(), y = x; if (!w || !y) return; const n = after(y); if (!A.del(y, w)) return; $('cuDl').hidden = true; n ? review(n, true) : close(); if (D.open && $('undo')) D.append($('undo')); }; // «تراجع» يظهر فوق الشاشة
    $('cuX').onclick = close; $('cuT1').onclick = () => { if (pk) endPick(); tab(1); }; $('cuT2').onclick = () => { blur(); tab(2); if (!pk) card(sel); };
    $('cuNx').onclick = () => { blur(); const t = 'الفاتورة في «تحت المراجعة»'; close(); A.toast(t); next(true); };
    $('cuOk').onclick = save; $('cuZi').onclick = () => zoom(z * 1.4); $('cuZo').onclick = () => zoom(z / 1.4);
    $('cuPg').onclick = async () => { clr(); await page((pg + 1) % ps.pages.length); };
    $('cuZx').onclick = cancelPick; $('cuI2').onclick = cancelPick; $('cuA').onclick = apply; $('cuSo').onclick = () => sureOf(sel);
    $('cuL').onclick = e => { const b = e.target.closest('[data-l]'); if (b) card(b.dataset.l, true); };
    const d = $('cuD');
    d.addEventListener('click', e => { const b = e.target.closest('button'); if (!b) return; blur(); if (b.dataset.cp) startPick(b.dataset.cp); else if (b.dataset.cc) sureOf(b.dataset.cc); });
    let tm = 0; const commit = t => { clearTimeout(tm); if (t.dataset.mk) put(t.dataset.mk, t.value); };
    d.addEventListener('input', e => { const t = e.target; if (!t.dataset.mk) return; if (t.dataset.mk === 'invoice_date') slash(t, e); clearTimeout(tm); tm = setTimeout(() => { if (x && D.open) commit(t); }, 500); });
    d.addEventListener('change', e => { const t = e.target; if (t.id === 'cuDp') { if (t.value) { put('invoice_date', t.value); fill('invoice_date'); } return; }
      if (t.id === 'cuPay') { A.set(x, 'payment_method', t.value); sig = setSig(); return; } if (t.dataset.proj) { sig = setSig(); return; } if (t.dataset.mk) { commit(t); fill(t.dataset.mk); } });
    d.addEventListener('keydown', e => { if (e.key === 'Enter' && e.target.matches('input')) { e.preventDefault(); e.target.blur(); } });
    d.addEventListener('focusin', e => { const k = e.target.dataset && e.target.dataset.mk; if (!k) return; sel = k; cards(); if (D.classList.contains('sp') && !pk) locate(k); });
    viewer();
  }
  const menu = on => { $('cuOm').hidden = !on; $('cuO').setAttribute('aria-expanded', on); };
  // التنقل في «مراجعة»: كل ما لم يُعتمد بعد، بترتيب القائمة
  const after = y => { const o = A.order(), i = o.indexOf(y); return o[i + 1] || o[i - 1] || null; };
  function go(d) { blur(); const o = A.order(), n = o[o.indexOf(x) + d]; if (n) review(n, true); }
  function nav() { const o = br && x ? A.order() : [], i = o.indexOf(x); $('cuPv').disabled = i < 1; $('cuNv').disabled = i < 0 || i >= o.length - 1; ['cuO'].forEach(k => { $(k).hidden = !br || !x; }); ['cuPv', 'cuNv'].forEach(k => { $(k).hidden = !br || o.length < 2; }); $('cuNx').hidden = br; return o.length > 1 ? `${i + 1} من ${o.length} · ` : ''; }
  const blur = () => { const a = document.activeElement; if (a && D.contains(a) && a.matches('input,select')) a.blur(); };
  function slash(t, e) { if (/^delete/.test(e.inputType || '') || t.selectionStart !== t.value.length) return; let p = A.P.normDigits(t.value);
    if (/^\d{2}$|^\d{1,2}\/\d{2}$/.test(p)) p += '/'; else if (/^\d{3,8}$/.test(p)) p = p.slice(0, 2) + '/' + p.slice(2, 4) + (p.length > 4 ? '/' + p.slice(4) : ''); t.value = p; }
  // كل تعديل يمر بنفس معالج صفحة المراجعة (setFld) فيُحفظ ويُعلَّم بنفس الطريقة
  function put(k, v) { const o = x[k]; A.set(x, k, v); if (String(o ?? '') !== String(x[k] ?? '')) { delete cmp[k]; if (k === 'vendor_tax_number' && A.regName(x)) { A.save(); fill('vendor_name'); } } marks(); }
  const fill = k => { const i = $('cu-' + k); if (i) i.value = disp(k, x[k]); if (k === 'invoice_date') $('cuDp').value = /^\d{4}-\d{2}-\d{2}$/.test(x[k] || '') ? x[k] : ''; };
  function agree(k, y) { if (y.mis && y.mis[k]) { delete y.mis[k]; if (!Object.keys(y.mis).length) delete y.mis; } accept(k, y); A.save(); }
  function sureOf(k) { agree(k, x); marks(); }

  function box(k) {
    return `<div class="cpF" id="cub-${k}"><label for="cu-${k}">${K[k][0]}</label><div class="cpR"><input id="cu-${k}" data-mk="${k}" type="text" autocomplete="off" ${k === 'vendor_name' ? '' : 'dir="ltr"'} ${isAmt(k) ? 'inputmode="decimal"' : /tax_number|date/.test(k) ? 'inputmode="numeric"' : ''} ${k === 'invoice_date' ? 'placeholder="يوم/شهر/سنة" maxlength="10"' : ''}>${k === 'invoice_date' ? '<span class="cpC"><svg width="22" height="22" viewBox="0 0 22 22" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><rect x="2" y="4" width="18" height="16" rx="2"/><path d="M2 9h18M7 1v5M15 1v5"/></svg><input id="cuDp" type="date" aria-label="اختيار التاريخ من التقويم"></span>' : ''}<button type="button" class="cpP" data-cp="${k}" aria-label="حدّد ${K[k][0]} على الصورة">${X}${top.includes(k) ? 'من الصورة' : ''}</button></div><div class="cpM"></div></div>`;
  }
  function marks() {
    FORM.forEach(k => { const f = $('cub-' + k), s = st(k), t = note(k, s, x), m = f.querySelector('.cpM'); ['miss', 'bad', 'doubt', 'man', 'pick', 'conf', 'ok'].forEach(c => f.classList.toggle(c, c === s)); m.hidden = !t; m.innerHTML = `<span></span>${s === 'doubt' ? `<button type="button" data-cc="${k}">صحيح</button>` : ''}`; m.firstChild.textContent = t; });
    const n = left().length; $('cuN').textContent = n; $('cuN').hidden = !n; $('cuOk').className = n ? 'wt' : 'cpG'; $('cuOk').innerHTML = n ? `اعتماد وحفظ<small>باقي ${cnt(n)}</small>` : '✓ اعتماد وحفظ';
    $('cuH').textContent = x.vendor_name || 'فاتورة جديدة'; $('cuHs').textContent = nav() + (n ? `راجع ${cnt(n).replace('خانتان', 'خانتين')} ثم احفظ` : 'البيانات مكتملة، ويمكنك الحفظ'); cards(); sig = setSig();
  }
  function cards() {
    const l = left(), o = [...l, ...KS.filter(k => !l.includes(k))]; sel = sel || o[0];
    $('cuL').innerHTML = o.map(k => { const s = st(k); return `<button type="button" data-l="${k}" aria-pressed="${k === sel}" class="${/miss|bad/.test(s) ? 'w' : s === 'doubt' ? 'd' : ''}"><small>${K[k][1]}</small><bdi></bdi></button>`; }).join('');
    o.forEach((k, i) => { $('cuL').children[i].querySelector('bdi').textContent = disp(k, x[k]) || 'فارغة'; });
    const v = disp(sel, x[sel]), e = $('cuS2'); $('cuS1').textContent = K[sel][1]; e.textContent = v || 'لم تُسجّل'; e.dir = v && sel !== 'vendor_name' ? 'ltr' : 'auto'; e.style.fontSize = v.length > 17 ? '18px' : v.length > 13 ? '21px' : ''; $('cuSo').hidden = st(sel) !== 'doubt'; if (!cmp[sel] || cmp[sel].v !== x[sel]) say(0);
  }
  const say = n => { $('cuS3').textContent = n === 1 ? '✓ مطابق' : n === 2 ? 'يوجد اختلاف' : ''; $('cuS3').className = n === 1 ? 'g' : '';
    if (n && D.classList.contains('sp')) { $('cuZ').innerHTML = `${K[sel][1]} <b style="margin-inline-start:10px;color:var(--${n === 1 ? 'ok' : 'stamp'})">${$('cuS3').textContent}</b>`; } };
  const tab = n => { D.classList.toggle('t1', n === 1); D.classList.toggle('t2', n === 2); $('cuT1').setAttribute('aria-selected', n === 1); $('cuT2').setAttribute('aria-selected', n === 2); };

  // ---------- الصورة ----------
  const view = on => { $('cuW').hidden = on; ['cuT', 'cuB', 'cuF'].forEach(i => { $(i).hidden = !on; }); };
  function page(i) { pg = i; const n = ps.pages.length; $('cuPg').hidden = n < 2; $('cuPg').textContent = `صفحة ${i + 1} من ${n}`; const g = $('cuG');
    return new Promise(ok => { if (g.dataset.u === ps.pages[i] && g.complete && g.naturalWidth) { ok(); return; } g.hidden = false; g.onload = () => ok(); g.onerror = () => { g.hidden = true; if (n < 2) ps.pages = []; ok(); }; g.dataset.u = g.src = ps.pages[i] || ''; if (!ps.pages[i]) { g.removeAttribute('src'); g.hidden = true; ok(); } }); }
  function zoom(n, px, py) { const V = $('cuV'), E = $('cuP'); n = Math.max(1, Math.min(5, n)); const b = V.getBoundingClientRect(); if (px == null) { px = b.left + b.width / 2; py = b.top + b.height / 2; }
    const a = E.getBoundingClientRect(), fx = (px - a.left) / (a.width || 1), fy = (py - a.top) / (a.height || 1); z = n; E.style.setProperty('--z', z); const c = E.getBoundingClientRect(); V.scrollLeft += c.left + fx * c.width - px; V.scrollTop += c.top + fy * c.height - py; }
  const clr = () => $('cuP').querySelectorAll('.cpK').forEach(m => m.remove());
  const frame = (r, c) => { clr(); const m = document.createElement('div'); m.className = 'cpK ' + (c || ''); Object.assign(m.style, { left: r.x * 100 + '%', top: r.y * 100 + '%', width: r.w * 100 + '%', height: r.h * 100 + '%' }); $('cuP').append(m); };
  const grow = r => ({ x: Math.max(0, r.x - .008), y: Math.max(0, r.y - .004), w: r.w + .016, h: r.h + .008 });
  const hint = () => { $('cuZ').textContent = pk ? `اضغط مكان «${K[pk][1]}» أو ارسم حوله` : 'كبّر بإصبعين أو بالزرين'; };
  function endPick() { tok++; pk = ''; got = null; dr = null; $('cuI').classList.remove('cpk'); $('cuR').hidden = true; $('cuC').hidden = false; $('cuZx').hidden = true; clr(); hint(); D.querySelectorAll('.cpF.on').forEach(f => f.classList.remove('on')); }
  function arm(k, f) { pk = sel = k; from = f; $('cuI').classList.add('cpk'); $('cuZx').hidden = false; hint(); }
  function startPick(k) { endPick(); arm(k, 1); cards(); $('cuC').hidden = true; $('cub-' + k).classList.add('on'); tab(2); locate(k, true); }
  function cancelPick() { const k = pk; if (!k) return; if (from === 1) back(k); else card(k); }
  function back(k) { endPick(); tab(1); const b = $('cub-' + k); b.scrollIntoView({ block: 'center' }); b.classList.remove('fl'); void b.offsetWidth; b.classList.add('fl'); }
  function card(k, on) { endPick(); sel = k; cards(); if (on) arm(k, 2); locate(k, on); const L = $('cuL'), c = L.querySelector(`[data-l="${k}"]`); if (c) L.scrollLeft += c.getBoundingClientRect().right - L.getBoundingClientRect().right + 14; }
  async function locate(k, quiet) {
    const t = ++tok, X0 = x; clr(); say(0); const b = ps.pages.length ? A.boxFor(x, k, ps.pages.length) : null;
    if (!b) { zoom(1); if (!quiet) $('cuZ').textContent = ps.pages.length ? `اضغط مكان «${K[k][1]}»` : 'لا توجد صورة لهذه الفاتورة'; return; }
    await page(b.pg); if (t !== tok || x !== X0 || !D.open) return;
    zoom(Math.max(1, Math.min(3, .55 / Math.max(b.w, .12)))); const V = $('cuV'), a = $('cuP').getBoundingClientRect(), v = V.getBoundingClientRect();
    V.scrollLeft += a.left + (b.x + b.w / 2) * a.width - v.left - v.width / 2; V.scrollTop += a.top + (b.y + b.h / 2) * a.height - v.top - v.height / 2; frame(grow(b)); if (!quiet) $('cuZ').textContent = '';
    if (blank(x[k])) { frame(grow(b), 'ex'); return; }
    // القيمة التي قُرئت من هذا المكان نفسه ولم تُعدَّل: مطابقة. وإلا نقرأ المكان ونقارن
    let c = cmp[k]; if (!c || c.v !== x[k]) {
      if (!(x.edited && x.edited[k]) && !(k === 'vendor_name' && x.invName)) c = { v: x[k], r: 1 };
      else { let r = ''; try { r = A.extract(k, await A.readRegion(await src(b.pg), grow(b))); } catch (e) { console.warn(e); } if (t !== tok || x !== X0) return; c = { v: x[k], r: blank(r) ? 0 : same(k, r, x[k]) ? 1 : 2 }; }
      cmp[k] = c; }
    frame(grow(b), c.r === 2 ? 'ex' : ''); say(c.r); if (quiet) hint();
  }
  const src = i => A.loadSrc(ps, i);
  const ok = (k, v) => !blank(v) && (k !== 'vendor_tax_number' || /^\d{15}$/.test(v) && !A.P.blockedVat(String(v))) && (!isAmt(k) || v > 0);
  const union = a => { const l = Math.min(...a.map(w => w.x)), t = Math.min(...a.map(w => w.y)); return { x: l, y: t, w: Math.max(...a.map(w => w.x + w.w)) - l, h: Math.max(...a.map(w => w.y + w.h)) - t }; };
  const txt = a => { const ar = /[\u0600-\u06FF]/.test(a.map(w => w.s).join('')); return a.slice().sort((p, q) => ar ? q.x - p.x : p.x - q.x).map(w => w.s).join(' '); };
  // حدود المكتوب تحت الإصبع من الصورة نفسها: نبدأ من مكان الضغط ونتوسع حتى فراغ أعرض من gap (نسبة من ارتفاع السطر)
  function inkBox(s, p, gaps) {
    const C = s.canvas, W = C.width, H = C.height, x0 = Math.max(0, Math.round((p.x - .25) * W)), y0 = Math.max(0, Math.round((p.y - .03) * H)), w = Math.min(W, Math.round((p.x + .25) * W)) - x0, h = Math.min(H, Math.round((p.y + .03) * H)) - y0;
    if (w < 20 || h < 10) return []; const d = C.getContext('2d', { willReadFrequently: true }).getImageData(x0, y0, w, h).data, g = new Uint8Array(w * h), hs = new Uint32Array(256);
    for (let i = 0; i < g.length; i++) { g[i] = (d[i * 4] * 77 + d[i * 4 + 1] * 150 + d[i * 4 + 2] * 29) >> 8; hs[g[i]]++; }
    const q = f => { let n = 0; for (let i = 0; i < 256; i++) if ((n += hs[i]) >= g.length * f) return i; return 255; }, bg = q(.6), th = bg - Math.max(30, (bg - q(.01)) * .45), ink = (X, Y) => g[Y * w + X] < th;
    const tx = Math.round(p.x * W) - x0, ty = Math.round(p.y * H) - y0, r = Math.round(W * .03), a = Math.max(0, tx - r), b = Math.min(w, tx + r), row = [];
    for (let Y = 0; Y < h; Y++) { let n = 0; for (let X = a; X < b; X++) if (ink(X, Y)) n++; row[Y] = n > 0 && n < (b - a) * .9; } // سطر كامل من الحبر = خط جدول
    let c = -1; for (let o = 0; o < H * .012 && c < 0; o++) c = row[ty - o] ? ty - o : row[ty + o] ? ty + o : -1; if (c < 0) return [];
    let t = c, e = c; while (t > 0 && (row[t - 1] || row[t - 2])) t--; while (e < h - 1 && (row[e + 1] || row[e + 2])) e++; const lh = e - t + 1; if (lh < 5) return [];
    const col = []; for (let X = 0; X < w; X++) { let n = 0; for (let Y = t; Y <= e; Y++) if (ink(X, Y)) n++; col[X] = n > 0 && !(n >= lh * .95 && t > 3 && e < h - 4 && ink(X, t - 3) && ink(X, e + 3)); } // خط عمودي
    let m = -1; for (let o = 0; o < lh * 1.2 && m < 0; o++) m = col[tx - o] ? tx - o : col[tx + o] ? tx + o : -1; if (m < 0) return [];
    return gaps.map(f => { const G = Math.max(2, lh * f); let l = m, z2 = m; for (let X = m - 1; X >= 0 && l - X <= G; X--) if (col[X]) l = X; for (let X = m + 1; X < w && X - z2 <= G; X++) if (col[X]) z2 = X; return { x: (x0 + l) / W, y: (y0 + t) / H, w: (z2 - l + 1) / W, h: lh / H }; }).filter((o, i, A2) => !i || o.w !== A2[i - 1].w);
  }
  async function findTap(k, s, p) {
    let f = null; // أول قراءة صالحة، ثم أضيق إطار يعطي القيمة نفسها (بلا العنوان المجاور)
    if (k !== 'vendor_name') for (const r of inkBox(s, p, [.8, .45, .3])) { const v = A.extract(k, await A.readRegion(s, r)), g = ok(k, v); if (f && !(g && same(k, v, f.v))) break; if (g) f = { v, r }; }
    if (f) return f;
    return findWord(k, s, p);
  }
  async function findWord(k, s, p) { // الكلمة التي تحت الإصبع (ومعها ما يلاصقها إن لم تكفِ وحدها)
    const ws = await A.regionWords(s, { x: 0, y: p.y - .03, w: 1, h: .06 }); if (!ws.length) return null; const ar = s.canvas.height / s.canvas.width;
    const far = w => Math.hypot(Math.max(w.x - p.x, 0, p.x - w.x - w.w), Math.max(w.y - p.y, 0, p.y - w.y - w.h) * ar), c = ws.slice().sort((a, b) => far(a) - far(b))[0]; if (far(c) > .05) return null;
    const line = ws.filter(w => Math.abs(w.y + w.h / 2 - c.y - c.h / 2) < Math.max(w.h, c.h) * .6).sort((a, b) => a.x - b.x), i = line.indexOf(c); let a = i, b = i; const gap = Math.max(.012, c.h * ar * 1.1);
    while (a > 0 && line[a].x - line[a - 1].x - line[a - 1].w < gap) a--; while (b < line.length - 1 && line[b + 1].x - line[b].x - line[b].w < gap) b++;
    if (k === 'vendor_name') { const g = line.slice(a, b + 1), v = A.extract(k, txt(g)); return ok(k, v) ? { v, r: union(g) } : null; }
    for (let n = 1; n <= b - a + 1; n++) for (let j = Math.max(a, i - n + 1); j <= i && j + n - 1 <= b; j++) { const g = line.slice(j, j + n), v = A.extract(k, txt(g)); if (ok(k, v)) return { v, r: union(g) }; }
    return null;
  }
  async function findBox(k, s, r) { const ws = await A.regionWords(s, r); let v = ws.length ? A.extract(k, k === 'vendor_name' ? txt(ws) : ws.map(w => w.s).join(' ')) : ''; if (!ok(k, v)) v = A.extract(k, await A.readRegion(s, r)); if (!ok(k, v)) return null; const hit = ws.filter(w => ok(k, A.extract(k, w.s)) && same(k, A.extract(k, w.s), v)); return { v, r: hit.length && k !== 'vendor_name' ? union(hit) : r }; }
  async function read(r, tap) {
    const k = pk, t = ++tok, X0 = x; if (!ps.pages.length) return; frame(tap ? { x: r.x - .01, y: r.y - .006, w: .02, h: .012 } : r, 'dr');
    $('cuC').hidden = true; $('cuR').hidden = false; $('cuR').className = ''; $('cuRb').hidden = true; $('cuR1').textContent = K[k][1]; $('cuR2').textContent = ''; const e = $('cuR3'); e.style.fontSize = '20px'; e.dir = 'rtl'; e.textContent = 'جارٍ القراءة…';
    let f = null, s = null; try { s = await src(pg); f = tap ? await findTap(k, s, r) : await findBox(k, s, r); } catch (er) { console.warn(er); }
    if (t !== tok || x !== X0 || pk !== k) return;
    if (!f) { $('cuR').className = 'no'; e.style.fontSize = ''; e.textContent = 'لم تُقرأ، حدّد مرة أخرى'; return; }
    const pos = { pg, r: f.r }; frame(grow(f.r));
    if (!blank(x[k]) && same(k, f.v, x[k])) { place(k, pos, s); if (k !== 'tax_amount' && !(k === 'invoice_date' && dOdd(x[k])) && !(x.mis && x.mis[k])) { accept(k, x); A.save(); } cmp[k] = { v: x[k], r: 1 }; done(k); return; }
    got = { k, v: f.v, pos, s }; const v = disp(k, f.v); $('cuR2').textContent = blank(x[k]) ? '' : 'يوجد اختلاف'; e.dir = k === 'vendor_name' ? 'auto' : 'ltr'; e.style.fontSize = v.length > 17 ? '24px' : v.length > 13 ? '29px' : ''; e.textContent = v; $('cuRb').hidden = false;
  }
  function apply() { if (!got) return; const g = got, k = g.k, f = from; put(k, String(g.v)); (x.zsrc = x.zsrc || {})[k] = 'pick'; place(k, g.pos, g.s); cmp[k] = { v: x[k], r: 1 }; fill(k); marks(); if (f === 1 && !D.classList.contains('sp')) back(k); else done(k); }
  function done(k) { endPick(); sel = k; marks(); locate(k).then(() => { if (sel === k && !pk && !D.classList.contains('sp')) $('cuZ').textContent = 'يُحفظ المكان للمورد عند الاعتماد'; }); }
  // المكان الجديد: يظهر لهذه الفاتورة فورًا، ويُحفظ في قالب المورد عند اعتمادها (capPosSave في simple.js)
  function place(k, pos, s) { anch = placeOn(x, k, pos, s, ps.pages.length); }
  function placeOn(X0, k, pos, s, n) {
    const r = grow(pos.r), q = { pg: A.pgFor(k, pos.pg, n), x: r.x, y: r.y, w: r.w, h: r.h }; (X0.zrect = X0.zrect || {})[k] = q; const c = (X0.capPos = X0.capPos || {})[k] = Object.assign({}, q); A.save();
    return (async () => { try { const up = Math.max(4 * r.h, .06), ws = await A.regionWords(s, { x: 0, y: r.y - up, w: 1, h: r.h + up + r.h * .5 }), a = A.pickAnchor(ws, r, s.canvas.height / s.canvas.width); if (a && X0.capPos && X0.capPos[k] === c) { c.a = a; A.save(); } } catch (e) { console.warn(e); } })();
  }
  function viewer() {
    const V = $('cuV'); let pn = null;
    const at = (X1, Y1) => { const a = $('cuP').getBoundingClientRect(); return { x: Math.max(0, Math.min(1, (X1 - a.left) / a.width)), y: Math.max(0, Math.min(1, (Y1 - a.top) / a.height)) }; };
    const rc = () => { const p = at(Math.min(dr.x, dr.X), Math.min(dr.y, dr.Y)), q = at(Math.max(dr.x, dr.X), Math.max(dr.y, dr.Y)); return { x: p.x, y: p.y, w: q.x - p.x, h: q.y - p.y }; };
    V.addEventListener('pointerdown', e => { if (e.button || !pk && D.classList.contains('sp')) return; if (!e.isPrimary) { dr = null; return; } dr = { x: e.clientX, y: e.clientY, X: e.clientX, Y: e.clientY }; if (pk) V.setPointerCapture(e.pointerId); });
    V.addEventListener('pointermove', e => { if (!dr || !e.isPrimary) return; dr.X = e.clientX; dr.Y = e.clientY; if (pk && Math.hypot(dr.X - dr.x, dr.Y - dr.y) > 10) frame(rc(), 'dr'); });
    V.addEventListener('pointerup', e => { if (!dr || !e.isPrimary) return; const d = dr, r = rc(), tap = Math.abs(d.X - d.x) < 11 && Math.abs(d.Y - d.y) < 11; dr = null; if (!pk) { if (!tap) return; arm(sel, 2); } if (tap) read(at(d.x, d.y), true); else if (r.w > .008 && r.h > .004) read(r, false); });
    V.addEventListener('pointercancel', () => { dr = null; });
    const two = e => { const [a, b] = e.touches; return { d: Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY), x: (a.clientX + b.clientX) / 2, y: (a.clientY + b.clientY) / 2 }; };
    V.addEventListener('touchstart', e => { if (e.touches.length === 2) { dr = null; pn = Object.assign(two(e), { z }); } }, { passive: true });
    V.addEventListener('touchmove', e => { if (!pn || e.touches.length !== 2) return; e.preventDefault(); const t = two(e); V.scrollLeft -= t.x - pn.x; V.scrollTop -= t.y - pn.y; pn.x = t.x; pn.y = t.y; zoom(pn.z * t.d / pn.d, t.x, t.y); }, { passive: false });
    V.addEventListener('touchend', () => { pn = null; });
  }

  // ---------- فتح وإغلاق وحفظ ----------
  function openD() { build(); if (!D.open) D.showModal(); D.classList.toggle('sp', D.clientWidth >= 900); document.body.style.overflow = 'hidden'; clearInterval(timer); timer = setInterval(poll, 700); }
  function close() { blur(); clearInterval(timer); tok++; if (x) { pk = ''; x = null; } if (D && $('undo') && D.contains($('undo'))) document.body.append($('undo')); if (D && D.open) D.close(); document.body.style.overflow = ''; rt++; A.draw(); A.closed(); }
  function poll() {
    if (!D || !D.open) { clearInterval(timer); return; }
    if (!x) { $('cuWs').textContent = A.status(); if (!A.camBusy()) close(); return; } // حُذف الملف من قائمة القراءة
    if (!A.alive(x)) { close(); return; }
    const a = document.activeElement; if (sig !== setSig() && !(a && D.contains(a) && a.matches('input,select'))) { FORM.forEach(fill); marks(); } // ملأها الذكاء الاصطناعي في الخلفية
  }
  async function review(y, b) {
    br = !!b; openD(); menu(false); $('cuDl').hidden = true; if (!b) view(false); x = null; const t = ++rt; const rec = await A.getRec(y.id, y).catch(() => null); let pages = (rec && rec.pages) || [];
    if (!pages.length && rec && rec.blob && /^image\//.test(rec.blob.type || '')) pages = [URL.createObjectURL(rec.blob)];
    if (!D.open || t !== rt) return; x = y; ps = { rec, pages, src: [], pdf: null }; cmp = {}; sel = ''; anch = null; z = 1; $('cuP').style.setProperty('--z', 1);
    top = left(); const rest = FORM.filter(k => !top.includes(k)), pays = A.pays;
    $('cuD').innerHTML = (top.length ? `<h3>تحتاج مراجعتك</h3>${top.map(box).join('')}` : '') + (rest.length ? `<h3>${top.length ? 'قراءات محققة' : 'كل القراءات محققة'}</h3>${rest.map(box).join('')}` : '')
      + `<details class="cpO"><summary>المشروع وطريقة الدفع (اختياري)</summary>${A.projHtml(x)}<label>طريقة الدفع<select id="cuPay"><option value="">بدون</option>${pays.map(p => `<option${p === x.payment_method ? ' selected' : ''}>${p}</option>`).join('')}</select></label></details>`;
    view(true); endPick(); FORM.forEach(fill); tab(1); marks(); $('cuD').scrollTop = 0; page(0);
  }
  function next(cam) { // بعد الحفظ أو التأجيل: فاتورة جاهزة من الكاميرا، أو التي تُقرأ الآن، وإلا الكاميرا
    pend = pend.filter(y => A.alive(y)); if (!cam && pend.length) { review(pend.shift()); return; }
    if (!cam && A.camBusy()) { wait(); return; } A.scan(); }
  async function save() {
    blur(); await tick(0); if (!x || !D.open) return; const l = left();
    if (l.length) { back(l[0]); A.toast(`راجع «${K[l[0]][1]}» قبل الحفظ`); return; }
    const b = $('cuOk'), y = x, nx = br ? after(y) : null; if (b.disabled) return; b.disabled = true; b.textContent = 'جارٍ الحفظ…';
    try { if (anch) await Promise.race([anch, tick(4000)]); if (x !== y || !A.alive(y)) return; if (left().length) { marks(); return; } const e = A.approve(y); if (e) { A.toast(e); return; } } finally { b.disabled = false; if (x) marks(); }
    if (br) { const n = nx; n && A.alive(n) ? review(n, true) : close(); A.toast('✓ اعتُمدت الفاتورة' + (y.invoice_number ? ' ' + y.invoice_number : '')); return; }
    close(); A.toast('✓ اعتُمدت الفاتورة' + (y.invoice_number ? ' ' + y.invoice_number : '')); next();
  }
  function wait() { pend = pend.filter(y => A.alive(y)); if (pend.length) { review(pend.shift()); return; } build(); br = false; rt++; x = null; openD(); view(false); nav(); menu(false); $('cuDl').hidden = true; $('cuH').textContent = 'فاتورة من الكاميرا'; $('cuHs').textContent = ''; $('cuWs').textContent = ''; }
  function show(y) { // فاتورة من الكاميرا انتهت قراءتها
    if (D && D.open) { if (!x) review(y); else pend.push(y); return; }
    if (A.scanning()) { pend.push(y); return; } if (A.idle()) review(y); }
  window.CaptureReview = { init(api) { A = api; }, wait() { if (A) wait(); }, show(y) { if (A) show(y); }, browse(y) { if (A) review(y, true); }, left(y) { return A ? left(y) : []; }, agree(k, y) { agree(k, y); },
    // لصفحة المراجعة على الآيباد والكمبيوتر (شاشة واحدة): نفس القراءة والمقارنة وحفظ المكان
    readAt: (k, s, r, tap) => tap ? findTap(k, s, r) : findBox(k, s, r), same: (k, a, b) => same(k, a, b), disp: (k, v) => disp(k, v), placeOn: (y, k, pos, s, n) => placeOn(y, k, pos, s, n), grow: r => grow(r),
    took(k, y) { if (k !== 'tax_amount' && !(k === 'invoice_date' && dOdd(y[k])) && !(y.mis && y.mis[k])) { accept(k, y); A.save(); } },
    doubts(y) { return A ? FORM.filter(k => st(k, y) === 'doubt').map(k => ({ k, n: K[k][0], v: disp(k, y[k]), t: note(k, 'doubt', y) })) : []; }, get open() { return !!D && D.open; } };
})();
