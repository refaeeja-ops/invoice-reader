/* أزرار الإغلاق حمراء في كل التطبيق (طلب المستخدم 18 ديسمبر): يُعلَّم كل زر نصه «إغلاق» أو «✕ إغلاق» أو «✕ خروج»،
   أو زر ✕ وحده وصفه «إغلاق…»، بالصنف xcl (أحمر). يعمل أيضًا على الأزرار التي تُرسم لاحقًا. */
(function () {
  'use strict';
  var TXT = /^[✕×]?\s*(إغلاق|خروج)(\s*[✕×])?$/, ICON = /^[✕×]$/, LBL = /^(إغلاق|خروج)/;
  function isClose(b) { var t = (b.textContent || '').replace(/\s+/g, ' ').trim();
    if (b.id === 'appClose' || TXT.test(t)) return true;
    return ICON.test(t) && LBL.test(b.getAttribute('aria-label') || b.title || ''); }
  // زر الإغلاق في أعلى كل نموذج (طلب المستخدم 18 ديسمبر): إن لم يكن زر إغلاق النافذة في أعلاها أصلًا،
  // يُخفى ويظهر بدلًا منه «✕ إغلاق» ثابت في أعلى النافذة يضغط الزر الأصلي نفسه (فيبقى عمله كما هو).
  function own(d) { return [].filter.call(d.querySelectorAll('button.xcl'), function (b) { return !b.classList.contains('dxtop') && b.closest('dialog') === d; }); }
  function orig(d) { var c = own(d), v = c.filter(function (b) { return b.parentElement && b.parentElement.offsetParent !== null; }); return v[0] || c[0] || null; }
  function prep(d) { if (!d.open) return; var c = own(d); if (!c.length) return;
    var h = d.firstElementChild; if (h && h.classList.contains('dxw')) h = h.nextElementSibling;
    var keep = !!h && !h.querySelector('input,select,textarea') && c.some(function (b) { return h.contains(b); }); // الزر أصلًا في شريط عنوان النافذة
    if (keep) return;
    var t = d.querySelector(':scope > .dxw .dxtop');
    if (!t) { t = document.createElement('button'); t.type = 'button'; t.className = 'dxtop xcl'; t.textContent = '✕ إغلاق'; t.setAttribute('aria-label', 'إغلاق');
      t.addEventListener('click', function () { var o = orig(d); if (o) { if (!o.disabled) o.click(); } else d.close(); }); var w = document.createElement('div'); w.className = 'dxw'; var bar = document.createElement('div'); bar.className = 'dxbar'; bar.appendChild(t); w.appendChild(bar); d.insertBefore(w, d.firstChild); d.dataset.xtop = '1'; }
    // زر «❓ مساعدة» في النافذة كان في الزاوية نفسها فيختفي تحت «✕ إغلاق» (تداخل، 18 ديسمبر): يُنقل بجانبه في الشريط نفسه
    var hp = d.querySelector(':scope > .hlpd'), br = t.parentElement; if (hp && br && br.classList.contains('dxbar')) { br.appendChild(hp); d.dataset.xtop = '2'; }
    c.forEach(function (b) { b.classList.add('xhid'); }); var o = orig(d); t.disabled = !!(o && o.disabled); }
  function scan() { pend = false; var a = document.getElementsByTagName('button');
    for (var i = 0; i < a.length; i++) { var on = isClose(a[i]); if (on !== a[i].classList.contains('xcl')) a[i].classList.toggle('xcl', on); }
    var ds = document.querySelectorAll('dialog[open]'); for (var j = 0; j < ds.length; j++) prep(ds[j]); }
  var pend = false; function soon() { if (!pend) { pend = true; requestAnimationFrame(scan); } }
  var CSS = 'button.xcl,button.xcl:hover,button.xcl:focus,button.xcl:active{background:#c62828!important;color:#fff!important;border-color:#c62828!important;box-shadow:0 0 0 1px rgba(255,255,255,.6)}button.xcl:disabled{opacity:.55}button.xhid{display:none!important}dialog>.dxw{position:sticky;top:0;height:0;z-index:5}dialog[data-xtop]>.dxw+*{padding-inline-end:124px;min-height:50px;box-sizing:border-box}dialog[data-xtop="2"]>.dxw+*{padding-inline-end:236px}.dxw>.dxbar{position:absolute;left:0;top:0;display:flex;direction:ltr;gap:8px;align-items:flex-start}.dxbar>.hlpd{position:static;min-height:44px;direction:rtl}@media(max-width:520px){dialog[data-xtop="2"]>.dxw+*{padding-inline-end:0;padding-top:52px}}.dxbar>.dxtop{min-height:44px;padding:6px 14px;border-radius:10px;font:inherit;font-weight:700;font-size:15px;cursor:pointer;border:2px solid}';
  function start() { var st = document.createElement('style'); st.textContent = CSS; document.head.appendChild(st); scan(); new MutationObserver(soon).observe(document.body, { childList: true, subtree: true, characterData: true, attributes: true, attributeFilter: ['open', 'disabled'] }); }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start); else start();
})();
