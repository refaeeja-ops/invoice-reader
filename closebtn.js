/* أزرار الإغلاق حمراء في كل التطبيق (طلب المستخدم 18 ديسمبر): يُعلَّم كل زر نصه «إغلاق» أو «✕ إغلاق» أو «✕ خروج»،
   أو زر ✕ وحده وصفه «إغلاق…»، بالصنف xcl (أحمر). يعمل أيضًا على الأزرار التي تُرسم لاحقًا. */
(function () {
  'use strict';
  var TXT = /^[✕×]?\s*(إغلاق|خروج)(\s*[✕×])?$/, ICON = /^[✕×]$/, LBL = /^(إغلاق|خروج)/;
  function isClose(b) { var t = (b.textContent || '').replace(/\s+/g, ' ').trim();
    if (b.id === 'appClose' || TXT.test(t)) return true;
    return ICON.test(t) && LBL.test(b.getAttribute('aria-label') || b.title || ''); }
  function scan() { pend = false; var a = document.getElementsByTagName('button');
    for (var i = 0; i < a.length; i++) { var on = isClose(a[i]); if (on !== a[i].classList.contains('xcl')) a[i].classList.toggle('xcl', on); } }
  var pend = false; function soon() { if (!pend) { pend = true; requestAnimationFrame(scan); } }
  var CSS = 'button.xcl,button.xcl:hover,button.xcl:focus,button.xcl:active{background:#c62828!important;color:#fff!important;border-color:#c62828!important;box-shadow:0 0 0 1px rgba(255,255,255,.6)}button.xcl:disabled{opacity:.55}';
  function start() { var st = document.createElement('style'); st.textContent = CSS; document.head.appendChild(st); scan(); new MutationObserver(soon).observe(document.body, { childList: true, subtree: true, characterData: true }); }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start); else start();
})();
