// «❓ مساعدة»: يفتح دليل الاستخدام (help/index.html) على المرحلة التي يعمل فيها المستخدم الآن (طلب المستخدم 12 ديسمبر)
(() => {
  const $ = id => document.getElementById(id);
  const vis = el => !!(el && !el.hidden && el.getClientRects().length);
  function stage() {
    const d = [...document.querySelectorAll('dialog[open]')].filter(x => x.id !== 'hlpDlg').pop();
    if (d) { if (d.id === 'xpDlg' || d.id === 'wpDlg') return 'tr'; if (d.id === 'prDlg') return 'ref'; if (d.id === 'flDlg') return 'flog'; if (d.id === 'sdDlg' || d.id === 'dupDlg') return 'dup'; }
    if (vis($('ipd'))) return $('ipm-fix') && $('ipm-fix').checked ? 'fix' : 'rev';
    const nv = document.querySelector('#topNav [data-nv][aria-current=page]');
    if (nv && nv.dataset.nv === 'dec') return 'decl';
    if (vis($('trSec'))) return 'dup';
    const n = document.querySelectorAll('#list > :not(.empty)').length;
    return n ? 'rev' : 'add';
  }
  function open(k) {
    const dl = $('hlpDlg'), fr = $('hlpFr'); if (!dl || !fr) return;
    const src = 'help/index.html?v=' + (window.APP_VERSION || '') + '#' + (k || stage());
    if (fr.getAttribute('src') !== src) fr.setAttribute('src', src);
    try { dl.showModal(); } catch { dl.setAttribute('open', ''); }
    $('hlpX').focus();
  }
  document.addEventListener('click', e => {
    const b = e.target.closest && e.target.closest('[data-hlp]'); if (!b) return;
    e.preventDefault(); e.stopPropagation(); open(b.dataset.hlp || '');
  }, true);
  const x = $('hlpX'); if (x) x.onclick = () => $('hlpDlg').close();
  window.helpOpen = open;
})();
