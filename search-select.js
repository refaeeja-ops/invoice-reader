// اختيار بالبحث في كل القوائم المنسدلة (طلب المستخدم 9 ديسمبر)
// كل <select> في التطبيق يظهر كزر، وعند الضغط تفتح قائمة فيها خانة بحث. القائمة الأصلية تبقى مخفية في الصفحة
// فيبقى كل الكود الذي يقرأ قيمتها أو يستمع لتغييرها يعمل كما هو. للاستثناء: data-nosearch على القائمة أو على أحد آبائها
(function () {
  'use strict';
  const W = new WeakMap();
  const key = s => String(s == null ? '' : s).replace(/[٠-٩]/g, d => d.charCodeAt(0) - 1632).toLowerCase()
    .replace(/[ً-ْـ]/g, '').replace(/[أإآ]/g, 'ا').replace(/ة/g, 'ه').replace(/ى/g, 'ي').replace(/\s+/g, ' ').trim();
  const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const skip = sel => sel.multiple || sel.size > 1 || sel.closest('[data-nosearch]') || sel.hasAttribute('data-nosearch');

  function sync(sel) {
    const w = W.get(sel); if (!w) return;
    const o = sel.selectedOptions && sel.selectedOptions[0];
    w.t.textContent = o ? o.textContent.trim() : '';
    w.b.disabled = sel.disabled; w.b.title = sel.title || '';
    w.b.classList.toggle('ssempty', !sel.value);
    if (sel.hidden !== w.b.hidden) w.b.hidden = sel.hidden;
  }
  function enhance(sel) {
    if (W.has(sel) || skip(sel)) return;
    const b = document.createElement('button');
    b.type = 'button'; b.className = 'ssb';
    b.setAttribute('aria-haspopup', 'listbox');
    const lab = sel.getAttribute('aria-label') || (sel.id && document.querySelector(`label[for="${CSS.escape(sel.id)}"]`) || sel.closest('label') || {}).textContent || '';
    if (lab) b.setAttribute('aria-label', lab.trim().slice(0, 60));
    b.innerHTML = '<span class="sst"></span><span class="ssa" aria-hidden="true">▾</span>';
    sel.insertAdjacentElement('afterend', b);
    sel.classList.add('ssn'); sel.tabIndex = -1;
    W.set(sel, { b, t: b.firstChild });
    b.addEventListener('click', e => { e.preventDefault(); e.stopPropagation(); open(sel); });
    new MutationObserver(() => sync(sel)).observe(sel, { childList: true, subtree: true, attributes: true, attributeFilter: ['disabled', 'hidden', 'title'] });
    sel.addEventListener('change', () => sync(sel));
    sync(sel);
  }
  // القيمة تتغير من الكود أحيانًا بدون حدث: نحدّث الزر عندها
  for (const p of ['value', 'selectedIndex']) {
    const d = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, p);
    if (d && d.set) Object.defineProperty(HTMLSelectElement.prototype, p, { configurable: true, enumerable: d.enumerable, get() { return d.get.call(this); }, set(v) { d.set.call(this, v); if (W.has(this)) sync(this); } });
  }
  { const f0 = HTMLSelectElement.prototype.focus; HTMLSelectElement.prototype.focus = function (o) { const w = W.get(this); if (w && !w.b.hidden) w.b.focus(o); else f0.call(this, o); }; }

  // اللوحة: واحدة، تُوضع داخل النافذة المفتوحة (dialog) إن كانت القائمة فيها حتى تظهر فوقها
  let P = null, cur = null, hi = 0, shown = [];
  function panel() {
    if (P) return P;
    P = document.createElement('div'); P.className = 'ssp'; P.hidden = true;
    P.innerHTML = '<input type="search" class="ssq" placeholder="ابحث…" autocomplete="off" aria-label="بحث في القائمة"><div class="ssl" role="listbox"></div>';
    const q = P.firstChild;
    q.addEventListener('input', () => { hi = 0; draw(); });
    q.addEventListener('keydown', e => {
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); move(e.key === 'ArrowDown' ? 1 : -1); }
      else if (e.key === 'Enter') { e.preventDefault(); const o = shown[hi]; if (o && !o.disabled) pick(o); }
      else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close(true); }
      else if (e.key === 'Tab') close(false);
    });
    P.addEventListener('mousedown', e => { if (e.target !== q) e.preventDefault(); });
    P.addEventListener('click', e => { const it = e.target.closest('[data-ssi]'); if (!it) return; const o = shown[+it.dataset.ssi]; if (o && !o.disabled) pick(o); });
    document.addEventListener('pointerdown', e => { if (!P.hidden && !P.contains(e.target) && !(cur && W.get(cur).b.contains(e.target))) close(false); }, true);
    addEventListener('resize', () => { if (!P.hidden) place(); });
    document.addEventListener('scroll', e => { if (!P.hidden && !P.contains(e.target)) place(); }, true);
    return P;
  }
  function draw() {
    const q = key(P.firstChild.value), opts = [...cur.options].filter(o => !o.hidden);
    shown = q ? opts.filter(o => key(o.textContent).includes(q) || key(o.value) === q) : opts;
    hi = Math.max(0, Math.min(hi, shown.length - 1));
    const L = P.lastChild;
    L.innerHTML = shown.length ? shown.map((o, i) => `<button type="button" role="option" data-ssi="${i}" class="${i === hi ? 'on' : ''}${o.selected ? ' sel' : ''}"${o.disabled ? ' disabled' : ''} aria-selected="${o.selected}">${esc(o.textContent.trim() || '—')}</button>`).join('') : '<p>لا نتائج</p>';
    const h = L.querySelector('.on'); if (h) h.scrollIntoView({ block: 'nearest' });
  }
  function move(d) { let i = hi; do { i += d; } while (shown[i] && shown[i].disabled); if (shown[i]) { hi = i; draw(); } }
  function place() {
    const b = W.get(cur).b, r = b.getBoundingClientRect(), vw = innerWidth, vh = innerHeight;
    const w = Math.min(Math.max(r.width, 260), vw - 16), below = vh - r.bottom, up = below < 260 && r.top > below;
    P.style.width = w + 'px';
    P.style.left = Math.max(8, Math.min(vw - w - 8, (document.dir === 'rtl' || document.documentElement.dir === 'rtl') ? r.right - w : r.left)) + 'px';
    P.style.maxHeight = Math.max(180, Math.min(420, (up ? r.top : below) - 12)) + 'px';
    if (up) { P.style.top = ''; P.style.bottom = (vh - r.top + 4) + 'px'; } else { P.style.bottom = ''; P.style.top = (r.bottom + 4) + 'px'; }
  }
  function open(sel) {
    if (sel.disabled) return; panel();
    if (cur === sel && !P.hidden) { close(true); return; }
    cur = sel; const host = sel.closest('dialog') || document.body; if (P.parentNode !== host) host.appendChild(P);
    P.firstChild.value = ''; hi = Math.max(0, sel.selectedIndex); P.hidden = false; draw(); place();
    W.get(sel).b.setAttribute('aria-expanded', 'true');
    const force = sel.hasAttribute('data-ssq'), many = force || sel.options.length > 7, touch = !force && matchMedia('(pointer:coarse)').matches; // data-ssq: خانة البحث دائمًا وتأخذ المؤشر
    P.firstChild.hidden = !many; // القوائم القصيرة بلا خانة بحث
    if (many && !touch) P.firstChild.focus(); else (P.querySelector('.ssl .on') || P.querySelector('.ssl button') || P.firstChild).focus({ preventScroll: true });
  }
  function close(refocus) {
    if (!P || P.hidden) return; P.hidden = true;
    const s = cur; if (s && W.get(s)) { W.get(s).b.setAttribute('aria-expanded', 'false'); if (refocus) W.get(s).b.focus({ preventScroll: true }); }
  }
  function pick(o) {
    const s = cur; close(true); if (!s || s.value === o.value && o.selected) return;
    o.selected = true; sync(s);
    s.dispatchEvent(new Event('input', { bubbles: true })); s.dispatchEvent(new Event('change', { bubbles: true }));
  }
  // مفاتيح الأسهم داخل القائمة بدون خانة البحث
  document.addEventListener('keydown', e => {
    if (!P || P.hidden || !P.contains(document.activeElement) || document.activeElement === P.firstChild) return;
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); move(e.key === 'ArrowDown' ? 1 : -1); }
    else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close(true); }
    else if (e.key === 'Enter' || e.key === ' ') { const o = shown[hi]; if (o && !o.disabled && document.activeElement.classList.contains('on')) { e.preventDefault(); pick(o); } }
    else if (e.key.length === 1 && !e.ctrlKey && !e.metaKey) { e.preventDefault(); const q = P.firstChild; q.hidden = false; q.value += e.key; q.focus(); hi = 0; draw(); }
  }, true);
  // زر القائمة: الأسهم تفتحها كما في القائمة الأصلية
  document.addEventListener('keydown', e => { const b = e.target.closest && e.target.closest('.ssb'); if (!b || (e.key !== 'ArrowDown' && e.key !== 'ArrowUp')) return; const s = b.previousElementSibling; if (s && W.has(s)) { e.preventDefault(); open(s); } });

  const scan = root => { if (root.tagName === 'SELECT') enhance(root); else if (root.querySelectorAll) root.querySelectorAll('select').forEach(enhance); };
  scan(document.body);
  new MutationObserver(ms => { for (const m of ms) for (const n of m.addedNodes) if (n.nodeType === 1) scan(n); }).observe(document.body, { childList: true, subtree: true });
})();
