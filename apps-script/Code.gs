/**
 * قارئ الفواتير ⇄ Google Sheet (مجاني: Google Apps Script)
 *
 * يُلصق هذا الملف في الشيت: Extensions (الإضافات) ← Apps Script.
 * - يستقبل الفواتير المعتمدة من التطبيق ويضيفها إلى InvoiceT و VatReport (بدون تكرار).
 * - يعطي التطبيق البيانات المرجعية (الموردين والمشاريع والمنتجات) ليقرأها مباشرة من الشيت.
 * - يحفظ «قوالب الموردين» (أماكن الخانات) في ورقة VendorTemplates حتى تظهر على كل الأجهزة.
 * - يستقبل فواتير الواجهة المبسطة في ورقة «فواتير التطبيق» (صف لكل فاتورة، يُحدَّث إن أُرسلت مرة أخرى).
 * - يعطي التطبيق رقمًا تسلسليًا لاسم ملف الفاتورة عند تدقيقها = أكبر InvID في ورقة IncomeT (أو InvoiceT) من ملف تختاره + 1.
 * - التحديث مسموح فقط لبريد إلكتروني أضافه المالك من قائمة «قارئ الفواتير» (لكل بريد رمز خاص)، ويُسجَّل البريد في EnteredBy.
 */

const REF_SHEETS = ['SuppliersT', 'ProjectsT', 'ProductsT', 'SupplierProductT'];
// ورقة بصمات الملفات (تُنشأ تلقائيًا): تمنع إرسال نفس ملف الفاتورة مرتين من أي جهاز أو مستخدم
const HASH_SHEET = 'FileHashes', HASH_HEAD = ['FileHash', 'InvID', 'FilePath', 'EnteredBy', 'EnteredAt'];
function hashSheet_(ss) {
  let sh = sheet_(ss, HASH_SHEET);
  if (!sh) { sh = ss.insertSheet(HASH_SHEET); sh.getRange(1, 1, 1, HASH_HEAD.length).setValues([HASH_HEAD]); }
  return sh;
}
function hashes_(ss) { // {hash: InvID}
  const out = {}; values_(sheet_(ss, HASH_SHEET)).slice(1).forEach(r => { const h = str_(r[0]).toLowerCase(); if (h) out[h] = r[1]; }); return out;
}

// ورقة قوالب الموردين (تُنشأ تلقائيًا ولا تمس أي ورقة أخرى): صف لكل خانة في قالب كل مورد
const TPL_SHEET = 'VendorTemplates', TPL_HEAD = ['Key', 'VendorName', 'VATID', 'NameKey', 'Field', 'Page', 'X', 'Y', 'W', 'H', 'UpdatedAt', 'UpdatedBy', 'Deleted', 'Anchor', 'Source'];
function tplSheet_(ss) {
  let sh = sheet_(ss, TPL_SHEET);
  if (!sh) { sh = ss.insertSheet(TPL_SHEET); sh.getRange(1, 1, 1, TPL_HEAD.length).setValues([TPL_HEAD]); sh.setFrozenRows(1); }
  else if (str_(sh.getRange(1, TPL_HEAD.length).getValue()) !== TPL_HEAD[TPL_HEAD.length - 1]) sh.getRange(1, 1, 1, TPL_HEAD.length).setValues([TPL_HEAD]);
  return sh;
}
const iso_ = v => v instanceof Date ? v.toISOString() : str_(v);
function zonesRead_(ss) { // {zones: {key: {name, vat, nameKey, at, fields}}, deleted: {key: at}}
  const zones = {}, deleted = {};
  values_(sheet_(ss, TPL_SHEET)).slice(1).forEach(r => {
    const key = str_(r[0]); if (!key) return;
    if (r[12] === true || str_(r[12]).toUpperCase() === 'TRUE') { deleted[key] = iso_(r[10]); return; }
    const t = zones[key] = zones[key] || { name: str_(r[1]), vat: str_(r[2]).replace(/\D/g, ''), nameKey: str_(r[3]), at: iso_(r[10]), fields: {} };
    const f = str_(r[4]); if (!f) return;
    const pg = str_(r[5]);
    t.fields[f] = { pg: pg === 'last' ? 'last' : Number(pg) || 0, x: Number(r[6]), y: Number(r[7]), w: Number(r[8]), h: Number(r[9]) };
    if (r[13]) try { const a = JSON.parse(str_(r[13])); if (a && a.t && a.off) t.fields[f].a = a; } catch (e) { }
    if (str_(r[14]) === 'ai') t.fields[f].ai = 1; // مكان حدده الذكاء السحابي (يُصحَّح تلقائيًا عند الحاجة)
  });
  return { zones, deleted };
}
// put: {key: قالب أو null للحذف}. يستبدل صفوف المورد فقط
function zonesWrite_(ss, put, who) {
  const sh = tplSheet_(ss), rows = values_(sh), keys = Object.keys(put || {});
  if (!keys.length) return;
  const keep = rows.slice(1).filter(r => keys.indexOf(str_(r[0])) < 0).map(r => { r = r.slice(0, TPL_HEAD.length); while (r.length < TPL_HEAD.length) r.push(''); return r; });
  const now = new Date();
  keys.forEach(k => {
    const t = put[k];
    if (!t) { keep.push([k, '', '', '', '', '', '', '', '', '', now, who, true, '', '']); return; }
    const at = t.at ? new Date(t.at) : now;
    Object.keys(t.fields || {}).forEach(f => { const z = t.fields[f];
      keep.push([k, t.name || '', str_(t.vat).replace(/\D/g, ''), t.nameKey || '', f, String(z.pg), z.x, z.y, z.w, z.h, at, who, false, z.a ? JSON.stringify(z.a) : '', z.ai ? 'ai' : '']); });
  });
  if (rows.length > 1) sh.getRange(2, 1, rows.length - 1, TPL_HEAD.length).clearContent();
  if (keep.length) { sh.getRange(2, 3, keep.length, 1).setNumberFormat('@'); sh.getRange(2, 6, keep.length, 1).setNumberFormat('@'); sh.getRange(2, 1, keep.length, TPL_HEAD.length).setValues(keep); }
}

// ورقة فواتير الواجهة المبسطة (تُنشأ تلقائيًا ولا تمس InvoiceT أو VatReport)
const APP_SHEET = 'فواتير التطبيق';
const APP_HEAD = ['معرّف التطبيق', 'رقم الفاتورة', 'تاريخ الفاتورة', 'المبلغ الإجمالي', 'مبلغ الضريبة', 'اسم المورد', 'الرقم الضريبي', 'طريقة الدفع', 'المشروع', 'ملاحظات', 'الملف', 'الحالة', 'أُرسلت بواسطة', 'آخر تحديث'];
function appSheet_(ss) {
  let sh = sheet_(ss, APP_SHEET);
  if (!sh) { sh = ss.insertSheet(APP_SHEET); sh.getRange(1, 1, 1, APP_HEAD.length).setValues([APP_HEAD]).setFontWeight('bold'); sh.setFrozenRows(1); sh.setRightToLeft(true); }
  return sh;
}
// نص يبدأ بـ = أو + أو - أو @ قد يُفسَّر معادلة: نضيف قبله علامة '
const safe_ = v => { const t = String(v == null ? '' : v); return /^[=+\-@]/.test(t) && !/^-?\d+(\.\d+)?$/.test(t) ? "'" + t : t; };
const num_ = v => v === '' || v == null || isNaN(Number(v)) ? safe_(v) : Number(v);
const vendKey_ = (vat, name) => { const d = str_(vat).replace(/\D/g, ''); return d.length === 15 ? 'v' + d : 'n' + str_(name).toLowerCase().replace(/[^0-9a-z\u0600-\u06ff]/g, ''); };
// عمود «الرقم الضريبي المختصر» = أول 10 خانات من اليسار من الرقم الضريبي. يُضاف في نهاية الترويسة إن لم يوجد، ويُعبّأ لكل الصفوف
const APP_SHORT_COL = 'الرقم الضريبي المختصر';
// الرقم المختصر يُكتب رقمًا صحيحًا (integer) لا نصًا
// توحيد الرقم الضريبي: أي صيغة (رقم، نص، مسافات، .0، صيغة علمية) ← أرقام فقط
const vatDigits_ = v => typeof v === 'number' && isFinite(v) ? v.toFixed(0) : String(v == null ? '' : v).trim().replace(/\.0+$/, '').replace(/\D/g, '');
// الرقم المختصر = أول 10 خانات كرقم صحيح (integer). الرقم الضريبي السعودي يبدأ بـ 3، فغير ذلك يُعد غير صالح ويرجع null
// أرقام لا تُقبل أبدًا كرقم للمورد (رقمنا كمشترٍ المطبوع على الفواتير)
const BLOCKED_VAT_ = [3112734016];
const vatShort_ = v => { const d = vatDigits_(v).slice(0, 10); return /^3\d{9}$/.test(d) && BLOCKED_VAT_.indexOf(Number(d)) < 0 ? Number(d) : null; };
function fillAppShort_(sh) {
  const v = values_(sh); if (!v.length) return;
  const h = v[0].map(str_); let c = h.indexOf(APP_SHORT_COL);
  if (c < 0) { c = h.length; sh.getRange(1, c + 1).setValue(APP_SHORT_COL); }
  if (v.length < 2) return;
  const col = v.slice(1).map(r => { const n = vatShort_(r[6]), d = vatDigits_(r[6]); return [n !== null ? n : d ? 'غير صالح: ' + d : '']; });
  const rg = sh.getRange(2, c + 1, col.length, 1); rg.setNumberFormat('0'); rg.setValues(col);
}
// عمود «التدقيق»: مدقق / غير مدقق. يُضاف في نهاية الترويسة إن لم يوجد
const VER_COL = 'التدقيق', INV_VER_COL = 'Verified';
const verTxt_ = v => v === true || v === 'مدقق' ? 'مدقق' : 'غير مدقق';
function colOf_(sh, name) {
  const h = sh.getRange(1, 1, 1, Math.max(sh.getLastColumn(), 1)).getValues()[0].map(str_);
  let c = h.indexOf(name); if (c < 0) { c = h.filter(Boolean).length ? sh.getLastColumn() : 0; sh.getRange(1, c + 1).setValue(name); }
  return c;
}
function appInvoices_(ss, list, who) {
  const sh = appSheet_(ss), rows = values_(sh), now = new Date();
  const byId = {}, byKey = {};
  rows.slice(1).forEach((r, i) => { const id = str_(r[0]); if (id) byId[id] = i + 2;
    if (str_(r[1]) && !/^محذوفة/.test(str_(r[11]))) byKey[vendKey_(r[6], r[5]) + '|' + invKey_(r[1])] = id; });
  const out = [], add = [];
  (list || []).forEach(d => {
    const id = str_(d.id); if (!id) return;
    const key = vendKey_(d.VATID, d.Vendor) + '|' + invKey_(d.InvoiceNo);
    if (!d.Deleted && str_(d.InvoiceNo) && byKey[key] && byKey[key] !== id) { out.push({ id, skipped: 'نفس رقم الفاتورة ونفس المورد موجودة في الإقرار' }); return; }
    const date = d.Date && /^\d{4}-\d{2}-\d{2}$/.test(d.Date) ? new Date(d.Date + 'T00:00:00') : safe_(d.Date);
    const row = [id, safe_(d.InvoiceNo), date, num_(d.Total), num_(d.Vat), safe_(d.Vendor), str_(d.VATID).replace(/\D/g, ''), safe_(d.Payment), safe_(d.Project), safe_(d.Note), safe_(d.File),
      d.Deleted ? 'محذوفة' + (d.DeleteReason ? ': ' + safe_(d.DeleteReason) : '') : 'نشطة', who, now];
    if (byId[id]) { sh.getRange(byId[id], 2, 1, 1).setNumberFormat('@'); sh.getRange(byId[id], 7, 1, 1).setNumberFormat('@'); sh.getRange(byId[id], 1, 1, row.length).setValues([row]); out.push({ id, row: byId[id], updated: true }); }
    else { add.push(row); out.push({ id, add: add.length - 1 }); }
    if (!d.Deleted && str_(d.InvoiceNo)) byKey[key] = id;
  });
  if (add.length) {
    const r0 = Math.max(sh.getLastRow(), 1) + 1;
    sh.getRange(r0, 2, add.length, 1).setNumberFormat('@'); sh.getRange(r0, 7, add.length, 1).setNumberFormat('@');
    sh.getRange(r0, 1, add.length, APP_HEAD.length).setValues(add);
    out.forEach(o => { if (o.add !== undefined) { o.row = r0 + o.add; delete o.add; } });
  }
  fillAppShort_(sh);
  // حالة التدقيق لكل فاتورة أُرسلت
  const vc = colOf_(sh, VER_COL), vById = {};
  (list || []).forEach(d => { if (str_(d.id)) vById[str_(d.id)] = verTxt_(d.Verified); });
  out.forEach(o => { if (o.row && vById[o.id]) sh.getRange(o.row, vc + 1).setValue(vById[o.id]); });
  return out;
}

function onOpen() {
  SpreadsheetApp.getUi().createMenu('قارئ الفواتير')
    .addItem('إضافة مستخدم مسموح له', 'addUser')
    .addItem('عرض المستخدمين المسموح لهم', 'listUsers')
    .addItem('إيقاف مستخدم', 'removeUser')
    .addSeparator()
    .addItem('نسخ «فواتير التطبيق» إلى InvoiceT', 'copyAppToInvoiceT')
    .addItem('تعبئة الرقم الضريبي (VATID) في InvoiceT', 'fillVatIds')
    .addItem('توحيد VATID في SuppliersT (رقم صحيح)', 'normSupplierVat')
    .addSeparator()
    .addItem('القراءة السحابية: وضع مفتاح Gemini المجاني', 'setAiKey')
    .addItem('القراءة السحابية: اختبار المفتاح', 'testAiKey')
    .addItem('القراءة السحابية: إيقاف', 'removeAiKey')
    .addSeparator()
    .addItem('ترقيم الملفات: ربط ملف أرقام الفواتير (IncomeT)', 'setSerialSheet')
    .addItem('ترقيم الملفات: عرض الرقم التالي', 'showSerial')
    .addSeparator()
    .addItem('طريقة الإعداد', 'showHelp')
    .addToUi();
}

// المستخدمون المسموح لهم بالتحديث: {email: {token, added}} محفوظة في خصائص السكربت (لا تظهر في الشيت)
function users_() { try { return JSON.parse(PropertiesService.getScriptProperties().getProperty('USERS') || '{}'); } catch (e) { return {}; } }
function saveUsers_(u) { PropertiesService.getScriptProperties().setProperty('USERS', JSON.stringify(u)); }
const normEmail_ = e => String(e || '').trim().toLowerCase();
function auth_(email, token) {
  const u = users_()[normEmail_(email)];
  return !!(u && token && u.token === String(token).trim());
}
function addUser() {
  const ui = SpreadsheetApp.getUi();
  const r = ui.prompt('إضافة مستخدم', 'اكتب البريد الإلكتروني للشخص المسموح له بتحديث الشيت:', ui.ButtonSet.OK_CANCEL);
  if (r.getSelectedButton() !== ui.Button.OK) return;
  const email = normEmail_(r.getResponseText());
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) { ui.alert('البريد غير صحيح'); return; }
  const u = users_(); const token = Utilities.getUuid().replace(/-/g, '').slice(0, 16);
  u[email] = { token, added: new Date().toISOString() }; saveUsers_(u);
  ui.alert('تمت الإضافة',
    'أرسل هذه البيانات إلى ' + email + ' ليضعها في التطبيق (ربط Google Sheet):\n\n' +
    'البريد: ' + email + '\nرمز الدخول: ' + token + '\nالرابط: ' + (ScriptApp.getService().getUrl() || '(رابط Web app بعد النشر)') +
    '\n\nالرمز خاص بهذا الشخص. إن أضفته مرة أخرى يتغير رمزه ويتوقف القديم.', ui.ButtonSet.OK);
}
function listUsers() {
  const u = users_(), list = Object.keys(u);
  SpreadsheetApp.getUi().alert('المستخدمون المسموح لهم (' + list.length + ')',
    list.length ? list.map(e => '• ' + e + '  —  الرمز: ' + u[e].token).join('\n') : 'لا يوجد أحد بعد. أضف المستخدمين من «إضافة مستخدم مسموح له».',
    SpreadsheetApp.getUi().ButtonSet.OK);
}
function removeUser() {
  const ui = SpreadsheetApp.getUi();
  const r = ui.prompt('إيقاف مستخدم', 'اكتب البريد الإلكتروني الذي تريد إيقافه:', ui.ButtonSet.OK_CANCEL);
  if (r.getSelectedButton() !== ui.Button.OK) return;
  const u = users_(), email = normEmail_(r.getResponseText());
  if (!u[email]) { ui.alert('هذا البريد غير موجود في القائمة'); return; }
  delete u[email]; saveUsers_(u); ui.alert('أُوقف ' + email + '. لن يستطيع التحديث بعد الآن.');
}
// يملأ خانات VATID الفارغة في InvoiceT من SuppliersT حسب SupID. لا يضيف صفوفًا ولا يغيّر قيمة موجودة.
function fillVatIds() {
  const ui = SpreadsheetApp.getUi(), ss = SpreadsheetApp.getActiveSpreadsheet();
  const invSh = sheet_(ss, 'InvoiceT'), supSh = sheet_(ss, 'SuppliersT');
  if (!invSh || !supSh) { ui.alert('لم أجد ورقة InvoiceT أو SuppliersT'); return; }
  const sup = values_(supSh), sh = sup[0].map(str_), si = sh.indexOf('SupID'), sv = sh.findIndex(h => h.toLowerCase() === 'vatid');
  if (si < 0 || sv < 0) { ui.alert('ورقة SuppliersT يجب أن تحتوي العمودين SupID و VATID'); return; }
  const vat = {}; sup.slice(1).forEach(r => { const id = str_(r[si]), v = str_(r[sv]).replace(/\D/g, ''); if (id && v) vat[id] = v; });
  const inv = values_(invSh); if (inv.length < 2) { ui.alert('لا توجد فواتير في InvoiceT'); return; }
  const ih = inv[0].map(str_); ensureCol_(invSh, ih, 'VATID');
  const ii = ih.indexOf('SupID'), iv = ih.indexOf('VATID');
  if (ii < 0) { ui.alert('ورقة InvoiceT لا تحتوي العمود SupID'); return; }
  const col = inv.slice(1).map(r => [iv < r.length ? r[iv] : '']);
  let filled = 0, missing = 0, kept = 0;
  inv.slice(1).forEach((r, k) => {
    if (str_(col[k][0])) { kept++; return; }
    const v = vat[str_(r[ii])]; if (v) { col[k][0] = v; filled++; } else if (str_(r[ii])) missing++;
  });
  const rg = invSh.getRange(2, iv + 1, col.length, 1); rg.setNumberFormat('@'); rg.setValues(col);
  ui.alert('تعبئة الرقم الضريبي', 'عُبّئت ' + filled + ' فاتورة.\nبقيت كما هي (فيها رقم مسبقًا): ' + kept + '.\nموردها بلا رقم ضريبي في SuppliersT: ' + missing + '.', ui.ButtonSet.OK);
}
// ينسخ فواتير ورقة «فواتير التطبيق» إلى InvoiceT. كل فاتورة تُنسخ مرة واحدة فقط:
// يُكتب رقمها في InvoiceT في عمود «InvID في InvoiceT» بورقة التطبيق. المورد يُطابق برقمه الضريبي المختصر في SuppliersT،
// وإن لم يوجد يُضاف مورد جديد برقم Max(SupID)+1.
const APP_COPY_COL = 'InvID في InvoiceT';
const hIdx_ = (head, name) => head.findIndex(h => h.toLowerCase().replace(/\s/g, '') === name.toLowerCase().replace(/\s/g, ''));
function copyAppToInvoiceT() {
  const ui = SpreadsheetApp.getUi(), lock = LockService.getScriptLock(); lock.waitLock(20000);
  try { const r = copyApp_(SpreadsheetApp.getActiveSpreadsheet()); ui.alert('نسخ فواتير التطبيق إلى InvoiceT', r.msg, ui.ButtonSet.OK); }
  catch (e) { ui.alert('تعذّر النسخ: ' + (e && e.message || e)); }
  finally { lock.releaseLock(); }
}
function copyApp_(ss) {
  const app = sheet_(ss, APP_SHEET), invSh = sheet_(ss, 'InvoiceT'), supSh = sheet_(ss, 'SuppliersT');
  if (!app) return { msg: 'لا توجد ورقة «' + APP_SHEET + '» بعد. أرسل الفواتير من التطبيق أولًا.' };
  if (!invSh || !supSh) throw new Error('لم أجد ورقة InvoiceT أو SuppliersT');
  fillAppShort_(app);
  // ورقة التطبيق: عمود لتسجيل InvID بعد النسخ
  const av = values_(app), ah = av[0].map(str_);
  const shc = ah.indexOf(APP_SHORT_COL); // عمود الرقم الضريبي المختصر: هو المستخدم للمطابقة
  let ac = ah.indexOf(APP_COPY_COL); if (ac < 0) { ac = ah.length; app.getRange(1, ac + 1).setValue(APP_COPY_COL); }
  // الموردون
  const sv = values_(supSh), sh = sv[0].map(str_);
  ['SupID', 'SupfName', 'VATID', 'Active', 'EnteredBy'].forEach(n => { if (hIdx_(sh, n) < 0) ensureCol_(supSh, sh, n); });
  const S = n => hIdx_(sh, n);
  // المقارنة دائمًا بين رقمين صحيحين: يُحوَّل VATID في SuppliersT (نصًا كان أو رقمًا) ورقم الفاتورة بنفس الدالة vatShort_
  const supByVat = {}, warn = [], badSup = [], dupSup = {}; let maxSup = 0, asText = 0;
  sv.slice(1).forEach((r, k) => {
    const id = Number(r[S('SupID')]); if (id > maxSup) maxSup = id;
    const raw = r[S('VATID')]; if (raw === '' || raw == null) return;
    const n = vatShort_(raw);
    if (n === null) { badSup.push('SupID ' + str_(r[S('SupID')]) + ' (' + str_(r[S('SupfName')]) + '): «' + str_(raw) + '»'); return; }
    if (typeof raw !== 'number') asText++;
    if (supByVat[n] !== undefined) { (dupSup[n] = dupSup[n] || [supByVat[n]]).push(r[S('SupID')]); return; }
    supByVat[n] = r[S('SupID')];
  });
  if (asText) warn.push('في SuppliersT ' + asText + ' رقمًا ضريبيًا مخزنًا كنص، حُوّل إلى رقم صحيح للمقارنة فقط (لتوحيدها في الشيت: القائمة ← «توحيد VATID في SuppliersT»).');
  if (badSup.length) warn.push('أرقام ضريبية غير صالحة في SuppliersT (ليست 10 خانات تبدأ بـ 3) فلا تُطابق: ' + badSup.join('، '));
  Object.keys(dupSup).forEach(n => warn.push('نفس الرقم المختصر ' + n + ' مسجل لأكثر من مورد في SuppliersT: SupID ' + dupSup[n].join('، ') + ' (استُخدم الأول).'));
  // الفواتير
  const iv = values_(invSh), ih = iv[0].map(str_);
  ['InvID', 'InvoiceNo', 'SupID', 'InvDate', 'Invamount', 'InvVat', 'Paymethod', 'EnteredBy', 'InvNote', 'RevDate', 'VATID', 'ProjectID'].forEach(n => { if (hIdx_(ih, n) < 0) ensureCol_(invSh, ih, n); });
  if (hIdx_(ih, INV_VER_COL) < 0) ensureCol_(invSh, ih, INV_VER_COL);
  const I = n => hIdx_(ih, n);
  const avc = ah.indexOf(VER_COL), invRowById = {};
  let maxInv = 0; const existing = {};
  iv.slice(1).forEach((r, k) => { const id = Number(r[I('InvID')]); if (id > maxInv) maxInv = id; if (str_(r[I('InvID')])) invRowById[str_(r[I('InvID')])] = k + 2; if (str_(r[I('InvoiceNo')])) existing[str_(r[I('SupID')]) + '|' + invKey_(r[I('InvoiceNo')])] = r[I('InvID')]; });
  const newSup = [], newInv = [], marks = [], verUpd = [], now = new Date();
  let copied = 0, dup = 0, skippedDel = 0, skippedNo = 0, skippedVat = 0, already = 0;
  const supLines = [], invLines = [], skipLines = [];
  av.slice(1).forEach((r, k) => {
    const rowNo = k + 2;
    if (str_(r[ac])) { already++; // نُسخت سابقًا: نحدّث حالة التدقيق فقط في InvoiceT
      const ir = invRowById[str_(r[ac])]; if (avc >= 0 && ir && str_(r[avc])) { const v = verTxt_(str_(r[avc])); if (str_(iv[ir - 1][I(INV_VER_COL)]) !== v) { verUpd.push([ir, v]); } } return; }
    if (/^محذوفة/.test(str_(r[11]))) { skippedDel++; skipLines.push('صف ' + rowNo + ' (' + str_(r[5]) + ' ' + str_(r[1]) + '): محذوفة في التطبيق'); return; }
    const no = str_(r[1]); if (!no) { skippedNo++; skipLines.push('صف ' + rowNo + ' (' + str_(r[5]) + '): بلا رقم فاتورة'); return; }
    const vat = vatDigits_(r[6]), name = str_(r[5]) || 'مورد بدون اسم', who = str_(r[12]);
    const fromCol = shc >= 0 ? vatShort_(r[shc]) : null, fromVat = vatShort_(vat), sk = fromCol !== null ? fromCol : fromVat;
    if (fromCol !== null && fromVat !== null && fromCol !== fromVat) warn.push('صف ' + rowNo + ': الرقم المختصر في العمود (' + fromCol + ') لا يطابق أول 10 خانات من الرقم الضريبي (' + fromVat + '). استُخدم العمود.');
    if (sk === null) { skippedVat++; const bl = BLOCKED_VAT_.indexOf(Number(vat.slice(0, 10))) >= 0;
      skipLines.push('صف ' + rowNo + ' (' + name + ' ' + no + '): ' + (bl ? 'الرقم الضريبي «' + vat + '» مرفوض لأنه ليس رقم المورد (رقمنا كمشترٍ)' : 'رقم ضريبي غير صالح «' + (vat || 'فارغ') + '»') + '. صحّحه في التطبيق وأعد الإرسال (لم يُنشأ مورد).'); return; }
    let sup = supByVat[sk];
    if (sup === undefined || sup === '') {
      sup = ++maxSup;
      const row = sh.map(() => '');
      row[S('SupID')] = sup; row[S('SupfName')] = name; row[S('VATID')] = sk; row[S('Active')] = true; row[S('EnteredBy')] = 'by application >> ' + who;
      newSup.push(row); supByVat[sk] = sup;
      supLines.push('SupID ' + sup + ': ' + name + ' | الرقم المختصر ' + sk + ' (لم يوجد مطابق في SuppliersT) | ' + row[S('EnteredBy')]);
    }
    const key = str_(sup) + '|' + invKey_(no);
    if (existing[key]) { dup++; marks.push([rowNo, existing[key]]); skipLines.push('صف ' + rowNo + ' (' + name + ' ' + no + '): موجودة مسبقًا في InvoiceT برقم InvID ' + existing[key]); return; }
    const id = ++maxInv, row = ih.map(() => '');
    row[I('InvID')] = id; row[I('InvoiceNo')] = no; row[I('SupID')] = sup; row[I('InvDate')] = r[2]; row[I('Invamount')] = r[3]; row[I('InvVat')] = r[4];
    row[I('Paymethod')] = r[7]; row[I('EnteredBy')] = 'application'; row[I('InvNote')] = [str_(r[10]), str_(r[0])].filter(Boolean).join(' | ');
    row[I('RevDate')] = r[13] || now; row[I('VATID')] = vat; row[I(INV_VER_COL)] = verTxt_(avc >= 0 ? str_(r[avc]) : '');
    const pj = str_(r[8]); row[I('ProjectID')] = /^\d+$/.test(pj) ? Number(pj) : pj;
    newInv.push(row); existing[key] = id; marks.push([rowNo, id]); copied++;
    invLines.push('InvID ' + id + ': فاتورة ' + no + ' | ' + name + ' | SupID ' + sup);
  });
  if (newSup.length) { const r0 = supSh.getLastRow() + 1; supSh.getRange(r0, S('VATID') + 1, newSup.length, 1).setNumberFormat('0'); supSh.getRange(r0, 1, newSup.length, sh.length).setValues(newSup); }
  if (newInv.length) { const r0 = invSh.getLastRow() + 1; invSh.getRange(r0, I('InvoiceNo') + 1, newInv.length, 1).setNumberFormat('@'); invSh.getRange(r0, I('VATID') + 1, newInv.length, 1).setNumberFormat('@'); invSh.getRange(r0, 1, newInv.length, ih.length).setValues(newInv); }
  marks.forEach(([rn, id]) => app.getRange(rn, ac + 1).setValue(id));
  verUpd.forEach(([ir, v]) => invSh.getRange(ir, I(INV_VER_COL) + 1).setValue(v));
  const lim = (a, n) => a.length > n ? a.slice(0, n).concat(['... و' + (a.length - n) + ' أخرى (التفاصيل كاملة في ورقة «سجل النسخ»)']) : a;
  const msg = 'نُسخت ' + copied + ' فاتورة إلى InvoiceT' + (copied ? ' (InvID من ' + (maxInv - copied + 1) + ' إلى ' + maxInv + ')' : '') + '.' +
    '\n\nموردون جدد أُضيفوا إلى SuppliersT: ' + newSup.length + (supLines.length ? '\n' + lim(supLines, 15).join('\n') : ' (كل الموردين موجودون مسبقًا)') +
    (invLines.length ? '\n\nالفواتير المنسوخة:\n' + lim(invLines, 15).join('\n') : '') +
    (already ? '\n\nنُسخت في مرة سابقة فلم تُكرر: ' + already : '') +
    (verUpd.length ? '\n\nحُدّثت حالة التدقيق في الإقرار لـ ' + verUpd.length + ' فاتورة.' : '') +
    (skipLines.length ? '\n\nلم تُنسخ:\n' + lim(skipLines, 15).join('\n') : '') +
    (warn.length ? '\n\n⚠ تحذيرات:\n' + lim(warn, 10).join('\n') : '');
  log_(ss, [supLines.map(l => ['مورد جديد', l]), invLines.map(l => ['فاتورة منسوخة', l]), skipLines.map(l => ['لم تُنسخ', l]), warn.map(l => ['تحذير', l])].flat(), copied, newSup.length);
  return { copied, dup, newSup: newSup.length, msg };
}
// سجل دائم لكل عملية نسخ في ورقة «سجل النسخ»
function log_(ss, lines, copied, nSup) {
  let sh = sheet_(ss, 'سجل النسخ');
  if (!sh) { sh = ss.insertSheet('سجل النسخ'); sh.getRange(1, 1, 1, 3).setValues([['الوقت', 'النوع', 'التفاصيل']]); if (sh.setRightToLeft) sh.setRightToLeft(true); }
  const now = new Date(), rows = [[now, 'تشغيل', 'نُسخت ' + copied + ' فاتورة، وأُضيف ' + nSup + ' مورد']].concat(lines.map(l => [now, l[0], l[1]]));
  sh.getRange(sh.getLastRow() + 1, 1, rows.length, 3).setValues(rows);
}
// يحوّل VATID في SuppliersT إلى رقم صحيح من 10 خانات. لا يغيّر غير الصالح، بل يعرضه للمراجعة
function normSupplierVat() {
  const ui = SpreadsheetApp.getUi(), sh = sheet_(SpreadsheetApp.getActiveSpreadsheet(), 'SuppliersT');
  if (!sh) { ui.alert('لم أجد ورقة SuppliersT'); return; }
  const v = values_(sh), h = v[0].map(str_), c = hIdx_(h, 'VATID'), ic = hIdx_(h, 'SupID'), nc = hIdx_(h, 'SupfName');
  if (c < 0 || v.length < 2) { ui.alert('لا يوجد عمود VATID أو بيانات'); return; }
  let conv = 0; const bad = [];
  const col = v.slice(1).map(r => { const raw = r[c]; if (raw === '' || raw == null) return [raw];
    const n = vatShort_(raw); if (n === null) { bad.push('SupID ' + str_(r[ic]) + ' ' + str_(r[nc]) + ': «' + str_(raw) + '»'); return [raw]; }
    if (raw !== n) conv++; return [n]; });
  const rg = sh.getRange(2, c + 1, col.length, 1); rg.setNumberFormat('0'); rg.setValues(col);
  ui.alert('توحيد VATID في SuppliersT', 'حُوّل ' + conv + ' رقمًا إلى رقم صحيح من 10 خانات.' + (bad.length ? '\n\n⚠ لم تُغيَّر لأنها غير صالحة (راجعها يدويًا):\n' + bad.join('\n') : ''), ui.ButtonSet.OK);
}
function showHelp() {
  SpreadsheetApp.getUi().alert('طريقة الإعداد (مرة واحدة)',
    '1) من محرر Apps Script: Deploy (نشر) ← New deployment (عملية نشر جديدة).\n' +
    '2) النوع: Web app. Execute as: Me. Who has access: Anyone.\n' +
    '3) اضغط Deploy ووافق على الصلاحيات، ثم انسخ رابط Web app.\n' +
    '4) من قائمة «قارئ الفواتير» ← «إضافة مستخدم مسموح له» لكل بريد (ابدأ ببريدك).\n' +
    '5) كل شخص يضع في التطبيق: الرابط + بريده + رمزه.\n' +
    '6) لترقيم ملفات الفواتير عند التدقيق: «ترقيم الملفات: ربط ملف أرقام الفواتير» والصق رابط الملف الذي فيه IncomeT.\n' +
    '7) (اختياري) للقراءة السحابية الأسرع والأدق: «القراءة السحابية: وضع مفتاح Gemini المجاني».\n' +
    'وللحماية الكاملة: شارك الشيت نفسه (زر Share) مع نفس الأشخاص فقط.',
    SpreadsheetApp.getUi().ButtonSet.OK);
}

function json_(o) {
  return ContentService.createTextOutput(JSON.stringify(o)).setMimeType(ContentService.MimeType.JSON);
}
function sheet_(ss, name) {
  return ss.getSheets().filter(s => s.getName().trim().toLowerCase() === name.toLowerCase())[0] || null;
}
function values_(sh) {
  if (!sh || sh.getLastRow() < 1 || sh.getLastColumn() < 1) return [];
  return sh.getRange(1, 1, sh.getLastRow(), sh.getLastColumn()).getValues();
}
const str_ = v => String(v == null ? '' : v).trim().replace(/\.0+$/, '');
const invKey_ = s => str_(s).toLowerCase().replace(/[^0-9a-zء-ي]/g, '').replace(/^0+(?=.)/, '');
const dKey_ = v => v instanceof Date ? Utilities.formatDate(v, (typeof Session !== 'undefined' && Session.getScriptTimeZone()) || 'GMT', 'yyyy-MM-dd') : str_(v).slice(0, 10);
// مفتاح التكرار: المورّد + رقم الفاتورة. للمورد غير المسجل (SupID فارغ) نضيف التاريخ حتى لا تتصادم فواتير موردين مختلفين
const dupKey_ = (sup, no, date) => str_(sup) === '' ? '|' + invKey_(no) + '|' + dKey_(date) : str_(sup) + '|' + invKey_(no);

// التطبيق يطلب البيانات المرجعية: GET ?email=...&token=...&action=ref
function doGet(e) {
  const p = (e && e.parameter) || {};
  if (!auth_(p.email, p.token)) return json_({ ok: false, error: 'هذا البريد غير مسموح له أو الرمز غير صحيح' });
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  if (p.action === 'hashes') return json_({ ok: true, hashes: hashes_(ss) });
  if (p.action === 'zones') { const z = zonesRead_(ss); return json_({ ok: true, title: ss.getName(), zones: z.zones, deleted: z.deleted, ai: !!aiKey_() }); }
  const out = { ok: true, title: ss.getName(), sheets: {}, hashes: hashes_(ss) };
  REF_SHEETS.forEach(n => { out.sheets[n] = values_(sheet_(ss, n)).map(r => r.map(v => v instanceof Date ? Utilities.formatDate(v, 'GMT', 'yyyy-MM-dd') : v)); });
  const inv = values_(sheet_(ss, 'InvoiceT'));
  if (inv.length) {
    const h = inv[0].map(str_), iId = h.indexOf('InvID'), iNo = h.indexOf('InvoiceNo'), iSup = h.indexOf('SupID');
    out.sheets.InvoiceT = [['InvID', 'InvoiceNo', 'SupID']].concat(inv.slice(1).filter(r => r[iNo] !== '').map(r => [r[iId], r[iNo], r[iSup]]));
  }
  const vr = values_(sheet_(ss, 'VatReport'));
  out.sheets.VatReport = vr.length ? [vr[0]] : [];
  return json_(out);
}

// التطبيق يرسل الفواتير المعتمدة: POST {email, token, invoices:[...]}
// يضيف عمودًا في نهاية الترويسة إن لم يكن موجودًا (مثل VATID)
function ensureCol_(sh, head, name) {
  if (head.some(h => h.toLowerCase() === name.toLowerCase())) { const i = head.findIndex(h => h.toLowerCase() === name.toLowerCase()); head[i] = name; return; }
  head.push(name); sh.getRange(1, head.length).setValue(name);
}

function doPost(e) {
  let body;
  try { body = JSON.parse(e.postData.contents); } catch (err) { return json_({ ok: false, error: 'بيانات غير صالحة' }); }
  if (!auth_(body.email, body.token)) return json_({ ok: false, error: 'هذا البريد غير مسموح له أو الرمز غير صحيح' });
  const who = normEmail_(body.email);
  if (body.action === 'ai') return json_(aiRead_(body)); // القراءة السحابية لا تحتاج قفل الإقرار
  if (body.action === 'setAiKey') { // وضع المفتاح من التطبيق (بديل عن نافذة القائمة التي قد لا تظهر على الآيباد والجوال)
    const k = String(body.key || '').trim();
    if (!/^[A-Za-z0-9._\-]{20,200}$/.test(k)) return json_({ ok: false, error: 'المفتاح غير صحيح' });
    const P = PropertiesService.getScriptProperties(), old = P.getProperty('GEMINI_KEY');
    P.setProperty('GEMINI_KEY', k);
    const t = aiPing_();
    if (!t.ok && t.code === 'badkey') { if (old) P.setProperty('GEMINI_KEY', old); else P.deleteProperty('GEMINI_KEY'); }
    return json_(t.ok ? { ok: true, model: t.model } : { ok: false, code: t.code, error: t.error });
  }
  const lock = LockService.getScriptLock(); lock.waitLock(20000);
  try {
    if (body.action === 'serial') return json_(serialTake_(body.n));
    if (body.action === 'serialFree') return json_(serialFree_(body.nums));
    const ss = SpreadsheetApp.getActiveSpreadsheet();
    if (body.action === 'appInvoices') {
      const results = appInvoices_(ss, body.invoices, who);
      if (!body.copy) return json_({ ok: true, results });
      let copy; try { copy = copyApp_(ss); } catch (er) { copy = { error: String(er && er.message || er) }; }
      return json_({ ok: true, results, copy, ver: true });
    }
    if (body.action === 'copyToInvoiceT') { try { return json_({ ok: true, results: [], copy: copyApp_(ss) }); } catch (er) { return json_({ ok: false, error: String(er && er.message || er) }); } }
    if (body.action === 'zones') { zonesWrite_(ss, body.put, who); const z = zonesRead_(ss); return json_({ ok: true, zones: z.zones, deleted: z.deleted }); }
    const invSh = sheet_(ss, 'InvoiceT'), vatSh = sheet_(ss, 'VatReport');
    if (!invSh || !vatSh) return json_({ ok: false, error: 'لم أجد ورقة InvoiceT أو VatReport' });
    const inv = values_(invSh), ih = inv[0].map(str_);
    ensureCol_(invSh, ih, 'VATID');
    const col = n => ih.indexOf(n);
    const existing = {}; let maxId = 0;
    inv.slice(1).forEach(r => {
      const id = Number(r[col('InvID')]); if (id > maxId) maxId = id;
      if (r[col('InvoiceNo')] !== '') existing[dupKey_(r[col('SupID')], r[col('InvoiceNo')], r[col('InvDate')] || r[col('Date')])] = r[col('InvID')];
    });
    const vh = values_(vatSh)[0].map(str_);
    ensureCol_(vatSh, vh, 'VATID');
    const today = new Date();
    const known = hashes_(ss), hashRows = [];
    const added = [], skipped = [], invRows = [], vatRows = [];
    (body.invoices || []).forEach(d => {
      const key = dupKey_(d.SupID, d.InvoiceNo, d.Date);
      if (!d.InvoiceNo) { skipped.push({ id: d.id, reason: 'بدون رقم فاتورة' }); return; }
      const fh = str_(d.FileHash).toLowerCase();
      if (fh && known[fh]) { skipped.push({ id: d.id, reason: 'نفس ملف الفاتورة أُرسل سابقًا (InvID ' + known[fh] + ')', invId: known[fh], byFile: true }); return; }
      if (existing[key]) { skipped.push({ id: d.id, reason: 'موجودة مسبقًا (InvID ' + existing[key] + ')', invId: existing[key] }); return; }
      const date = d.Date && /^\d{4}-\d{2}-\d{2}$/.test(d.Date) ? new Date(d.Date + 'T00:00:00') : (d.Date || '');
      const vals = {
        InvID: ++maxId, InvoiceNo: d.InvoiceNo, SupID: d.SupID === '' ? '' : d.SupID, ProjectID: d.ProjectID, InvDate: date, Date: date,
        Invamount: d.Invamount, invVat: d.invVat, Product: d.ProductID, VATID: str_(d.VATID).replace(/\D/g, ''), ProductID: d.ProductID, ProductName: d.ProductName,
        SupfName: d.SupfName, ProjectName: d.ProjectName, InvEnteryDate: today, EnteredBy: who, FilePath: d.FilePath || '', FileName: d.FilePath || '',
        InvNote: [d.Note || '', ih.indexOf('FilePath') < 0 && ih.indexOf('FileName') < 0 && d.FilePath ? 'الملف: ' + d.FilePath : ''].filter(Boolean).join(' | ')
      };
      invRows.push(ih.map(h => vals[h] !== undefined && vals[h] !== null ? vals[h] : ''));
      // VatReport: «ProductName» المكرر بعد ProjectID = اسم المشروع
      vatRows.push(vh.map((h, i) => (h === 'ProductName' && vh[i - 1] === 'ProjectID') ? (d.ProjectName || '') : (vals[h] !== undefined && vals[h] !== null ? vals[h] : '')));
      existing[key] = maxId;
      if (fh) { known[fh] = maxId; hashRows.push([fh, maxId, d.FilePath || '', who, today]); }
      added.push({ id: d.id, invId: maxId });
    });
    // رقم الفاتورة نص (حتى لا تضيع الأصفار في أوله مثل 03337)
    if (invRows.length) { const r0 = invSh.getLastRow() + 1; if (col('InvoiceNo') >= 0) invSh.getRange(r0, col('InvoiceNo') + 1, invRows.length, 1).setNumberFormat('@'); invSh.getRange(r0, 1, invRows.length, ih.length).setValues(invRows); }
    if (vatRows.length) { const r0 = vatSh.getLastRow() + 1; const vi = vh.indexOf('InvoiceNo'); if (vi >= 0) vatSh.getRange(r0, vi + 1, vatRows.length, 1).setNumberFormat('@'); vatSh.getRange(r0, 1, vatRows.length, vh.length).setValues(vatRows); }
    if (hashRows.length) { const hs = hashSheet_(ss); hs.getRange(hs.getLastRow() + 1, 1, hashRows.length, HASH_HEAD.length).setValues(hashRows); }
    return json_({ ok: true, added, skipped });
  } finally { lock.releaseLock(); }
}


// ---------- القراءة السحابية (Gemini، المستوى المجاني) ----------
// المفتاح يُحفظ في خصائص السكربت (لا يظهر في الإقرار ولا في التطبيق). التطبيق يرسل صور الفاتورة إلى هنا، وهنا تُرسل إلى Gemini.
// لكل نموذج حصة مجانية مستقلة؛ نماذج Gemma في آخر القائمة حصتها اليومية أكبر بكثير (لكنها أقل دقة قليلًا)
const AI_MODELS_ = ['gemini-flash-latest', 'gemini-2.5-flash', 'gemini-flash-lite-latest', 'gemini-2.5-flash-lite', 'gemma-3-27b-it', 'gemma-3-12b-it'];
function aiKey_() { return PropertiesService.getScriptProperties().getProperty('GEMINI_KEY') || ''; }
// ---------- ترقيم ملفات الفواتير عند التدقيق ----------
// الرقم = أكبر InvID في ورقة IncomeT (وإن لم توجد: InvoiceT) من الملف المربوط + 1.
// السكربت يتذكر آخر رقم أعطاه (SERIAL_LAST) حتى لا يتكرر الرقم لفاتورتين تُدققان قبل أن تُضافا للملف، ولو من جهازين.
const SERIAL_SHEETS = ['IncomeT', 'InvoiceT'];
function serialBook_() {
  const id = PropertiesService.getScriptProperties().getProperty('SERIAL_SS');
  if (!id) throw new Error('لم يُربط ملف أرقام الفواتير بعد: من قائمة «قارئ الفواتير» اختر «ترقيم الملفات: ربط ملف أرقام الفواتير»');
  return SpreadsheetApp.openById(id);
}
function serialMax_(book) {
  let sh = null; for (const n of SERIAL_SHEETS) { sh = sheet_(book, n); if (sh) break; }
  if (!sh) throw new Error('لم أجد ورقة IncomeT ولا InvoiceT في ملف الأرقام «' + book.getName() + '»');
  const v = values_(sh); if (!v.length) return { max: 0, sheet: sh.getName() };
  const c = v[0].map(x => str_(x).toLowerCase()).indexOf('invid');
  if (c < 0) throw new Error('لم أجد عمود InvID في ورقة ' + sh.getName());
  let max = 0; v.slice(1).forEach(r => { const n = Number(str_(r[c])); if (isFinite(n) && n > max) max = n; });
  return { max, sheet: sh.getName() };
}
function serialTake_(n) {
  n = Math.max(1, Math.min(500, Math.floor(Number(n) || 1)));
  try {
    const m = serialMax_(serialBook_()), P = PropertiesService.getScriptProperties();
    const last = Number(P.getProperty('SERIAL_LAST') || 0), from = Math.max(m.max, last) + 1;
    P.setProperty('SERIAL_LAST', String(from + n - 1));
    return { ok: true, from, n, max: m.max, sheet: m.sheet };
  } catch (er) { return { ok: false, error: String(er && er.message || er) }; }
}
// تراجع عن تدقيق: يُعاد الرقم إن كان آخر رقم أُعطي (حتى لا تبقى فجوة)
function serialFree_(nums) {
  const P = PropertiesService.getScriptProperties(), set = {};
  (nums || []).forEach(x => { set[Number(x)] = 1; });
  let last = Number(P.getProperty('SERIAL_LAST') || 0); const was = last;
  while (last > 0 && set[last]) last--;
  if (last !== was) P.setProperty('SERIAL_LAST', String(last));
  return { ok: true, last };
}
function setSerialSheet() {
  const ui = SpreadsheetApp.getUi();
  const r = ui.prompt('ربط ملف أرقام الفواتير', 'الصق رابط ملف Google Sheets الذي فيه ورقة IncomeT (عمود InvID).\nاسم ملف الفاتورة عند التدقيق = أكبر InvID + 1.', ui.ButtonSet.OK_CANCEL);
  if (r.getSelectedButton() !== ui.Button.OK) return;
  const t = r.getResponseText().trim(), m = t.match(/\/d\/([A-Za-z0-9_-]{20,})/), id = m ? m[1] : t;
  if (!/^[A-Za-z0-9_-]{20,}$/.test(id)) { ui.alert('الرابط غير صحيح'); return; }
  try {
    const book = SpreadsheetApp.openById(id), x = serialMax_(book);
    const P = PropertiesService.getScriptProperties();
    if (P.getProperty('SERIAL_SS') !== id) P.deleteProperty('SERIAL_LAST');
    P.setProperty('SERIAL_SS', id);
    ui.alert('تم الربط ✓', 'الملف: ' + book.getName() + '\nالورقة: ' + x.sheet + '\nأكبر InvID الآن: ' + x.max + '\nأول ملف يُدقق سيأخذ الرقم: ' + (x.max + 1), ui.ButtonSet.OK);
  } catch (er) { ui.alert('تعذّر فتح الملف', String(er && er.message || er) + '\nتأكد أن حسابك يستطيع فتح الملف.', ui.ButtonSet.OK); }
}
function showSerial() {
  const ui = SpreadsheetApp.getUi();
  try {
    const book = serialBook_(), x = serialMax_(book), last = Number(PropertiesService.getScriptProperties().getProperty('SERIAL_LAST') || 0);
    ui.alert('ترقيم الملفات', 'الملف: ' + book.getName() + ' (' + x.sheet + ')\nأكبر InvID: ' + x.max + '\nآخر رقم أعطاه التطبيق: ' + (last || '—') + '\nالرقم التالي: ' + (Math.max(x.max, last) + 1), ui.ButtonSet.OK);
  } catch (er) { ui.alert(String(er && er.message || er)); }
}

function setAiKey() {
  const ui = SpreadsheetApp.getUi();
  const r = ui.prompt('مفتاح Gemini المجاني',
    'افتح aistudio.google.com/apikey بحساب Google، اضغط Create API key، ثم الصق المفتاح هنا.\n' +
    'المستوى المجاني بدون بطاقة دفع. لا تفعّل الفوترة (Billing) في المشروع حتى يبقى مجانيًا.', ui.ButtonSet.OK_CANCEL);
  if (r.getSelectedButton() !== ui.Button.OK) return;
  const k = r.getResponseText().trim();
  if (!/^[A-Za-z0-9._\-]{20,200}$/.test(k)) { ui.alert('المفتاح غير صحيح'); return; }
  PropertiesService.getScriptProperties().setProperty('GEMINI_KEY', k);
  // رسالة صغيرة أسفل الشاشة بدل نافذة تنتظر الضغط (النوافذ قد لا تظهر على الآيباد فيبقى «Running script»)
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  ss.toast('حُفظ المفتاح، جارٍ اختباره…', 'القراءة السحابية', 10);
  const t = aiPing_();
  ss.toast(t.ok ? 'المفتاح يعمل ✓ (' + t.model + ')' : 'حُفظ المفتاح لكن الاختبار فشل: ' + t.error, 'القراءة السحابية', 30);
}
// شغّلها مرة من محرر Apps Script (زر Run) إن طُلبت الموافقة على «الاتصال بخدمة خارجية»
function authorizeAi() { UrlFetchApp.fetch('https://generativelanguage.googleapis.com/', { muteHttpExceptions: true }); Logger.log(aiKey_() ? JSON.stringify(aiPing_()) : 'لا يوجد مفتاح بعد'); }
function testAiKey() {
  const ui = SpreadsheetApp.getUi();
  if (!aiKey_()) { ui.alert('لا يوجد مفتاح. اختر «وضع مفتاح Gemini المجاني» أولًا.'); return; }
  const t = aiPing_(); ui.alert(t.ok ? 'المفتاح يعمل ✓ (' + t.model + ')' : 'فشل الاختبار:\n' + t.error);
}
function removeAiKey() {
  PropertiesService.getScriptProperties().deleteProperty('GEMINI_KEY');
  SpreadsheetApp.getUi().alert('أُوقفت القراءة السحابية. التطبيق سيقرأ الفواتير داخل المتصفح فقط.');
}
function aiPing_() {
  const r = aiCall_([{ text: 'Reply with {"ok":true}' }], null);
  return r.ok ? { ok: true, model: r.model } : r;
}
// يجرب النماذج بالترتيب: إن لم يوجد النموذج أو انتهت حصته المجانية ننتقل للتالي
// light: للمورد الذي له قالب، نبدأ بالنماذج الأخف (حصتها أكبر) ونستعين بأماكن القالب
const AI_LIGHT_ = ['gemma-3-27b-it', 'gemini-flash-lite-latest', 'gemini-2.5-flash-lite', 'gemma-3-12b-it', 'gemini-flash-latest', 'gemini-2.5-flash'];
function aiCall_(parts, schema, tier) {
  const key = aiKey_(); if (!key) return { ok: false, code: 'nokey', error: 'القراءة السحابية غير مفعلة في الإقرار' };
  const prop = PropertiesService.getScriptProperties().getProperty('GEMINI_MODEL');
  const base = tier === 'light' ? AI_LIGHT_ : AI_MODELS_;
  const models = prop && tier !== 'light' ? [prop].concat(base.filter(m => m !== prop)) : base;
  let last = { ok: false, error: 'تعذّر الاتصال بـ Gemini' }, limited = false;
  const cache = CacheService.getScriptCache();
  for (let i = 0; i < models.length; i++) {
    if (cache.get('ailim:' + models[i])) { limited = true; continue; } // انتهت حصته قبل قليل: لا نضيع الوقت عليه
    const gemma = /^gemma/.test(models[i]);
    for (let think = gemma ? 0 : 1; think >= 0; think--) {
      const gc = { temperature: 0 };
      if (!gemma) { gc.responseMimeType = 'application/json'; if (schema) gc.responseSchema = schema; } // Gemma لا يدعم وضع JSON: نطلبه في النص
      if (think) gc.thinkingConfig = { thinkingBudget: 0 }; // أسرع: بدون «تفكير» طويل
      const pp = gemma && schema ? parts.concat([{ text: 'Answer with ONE JSON object only, no markdown, with keys: ' + Object.keys(schema.properties).join(', ') + '. items = [{description, quantity, unit_price, total}], boxes = [{field, page, box_2d}].' }]) : parts;
      const res = UrlFetchApp.fetch('https://generativelanguage.googleapis.com/v1beta/models/' + models[i] + ':generateContent', {
        method: 'post', contentType: 'application/json', muteHttpExceptions: true, headers: { 'x-goog-api-key': key },
        payload: JSON.stringify({ contents: [{ role: 'user', parts: pp }], generationConfig: gc })
      });
      const code = res.getResponseCode(), txt = res.getContentText();
      if (code === 200) {
        try {
          const j = JSON.parse(txt), c = j.candidates && j.candidates[0], out = c && c.content && c.content.parts && c.content.parts.map(p => p.text || '').join('');
          const m = String(out).match(/\{[\s\S]*\}/);
          return { ok: true, model: models[i], data: JSON.parse(m ? m[0] : out) };
        } catch (e) { last = { ok: false, error: 'رد غير مفهوم من Gemini' }; break; }
      }
      let msg = ''; try { msg = JSON.parse(txt).error.message; } catch (e) { msg = txt.slice(0, 200); }
      if (code === 400 && think && /think/i.test(msg)) continue; // النموذج لا يقبل إعداد التفكير: نعيد بدونه
      if (code === 400 && /api key/i.test(msg)) return { ok: false, code: 'badkey', error: 'مفتاح Gemini غير صحيح' };
      if (code === 403) return { ok: false, code: 'badkey', error: 'مفتاح Gemini مرفوض: ' + msg };
      if (code === 429) { limited = true; cache.put('ailim:' + models[i], '1', /per\s*day|daily|PerDay/i.test(msg) ? 3600 : 60); }
      last = { ok: false, code: code === 429 ? 'limit' : 'err', error: code === 429 ? 'انتهت الحصة المجانية مؤقتًا' : 'Gemini: ' + msg };
      break; // ننتقل للنموذج التالي
    }
  }
  if (limited) last.code = 'limit';
  return last;
}
const AI_PROMPT_ = 'You read a purchase invoice (usually Saudi, Arabic and/or English; the images are its pages in order). ' +
  'Return ONLY what is printed on it. Rules: vendor = the SELLER who issued the invoice (not the buyer/customer). ' +
  'vendor_tax_number = the seller\'s VAT number (15 digits, usually starts and ends with 3); never the buyer\'s. ' +
  'invoice_date as YYYY-MM-DD in the Gregorian calendar (if only a Hijri date is printed, leave it empty). ' +
  'total = grand total INCLUDING VAT; tax_amount = VAT amount; subtotal = before VAT. Numbers use Western digits, dot decimal, no thousands separators. ' +
  'Convert Arabic-Indic digits (٠-٩) to 0-9. payment_method as printed (cash, mada, card, Apple Pay, bank transfer, credit/on account...). ' +
  'items: every line item with description as printed. Leave a field empty ("" or null) when it is not on the invoice; do not guess. ' +
  'boxes: for each of invoice_number, invoice_date, total, tax_amount, vendor_name, vendor_tax_number found, give the 0-based page index and box_2d [ymin, xmin, ymax, xmax] scaled 0-1000 around the VALUE (not its label).';
const AI_SCHEMA_ = {
  type: 'OBJECT',
  properties: {
    vendor_name: { type: 'STRING' }, vendor_tax_number: { type: 'STRING' }, invoice_number: { type: 'STRING' }, invoice_date: { type: 'STRING' },
    customer_name: { type: 'STRING' }, currency: { type: 'STRING' }, payment_method: { type: 'STRING' },
    subtotal: { type: 'NUMBER', nullable: true }, tax_amount: { type: 'NUMBER', nullable: true }, total: { type: 'NUMBER', nullable: true },
    items: { type: 'ARRAY', items: { type: 'OBJECT', properties: { description: { type: 'STRING' }, quantity: { type: 'NUMBER', nullable: true }, unit_price: { type: 'NUMBER', nullable: true }, total: { type: 'NUMBER', nullable: true } } } },
    boxes: { type: 'ARRAY', items: { type: 'OBJECT', properties: { field: { type: 'STRING' }, page: { type: 'INTEGER' }, box_2d: { type: 'ARRAY', items: { type: 'INTEGER' } } }, required: ['field', 'page', 'box_2d'] } }
  },
  required: ['vendor_name', 'vendor_tax_number', 'invoice_number', 'invoice_date', 'total', 'tax_amount']
};
function aiRead_(body) {
  const pages = (body.pages || []).slice(0, 5).filter(p => p && /^image\/(jpeg|png|webp)$/.test(p.mime) && typeof p.data === 'string');
  if (!pages.length && !body.text) return { ok: false, error: 'لا توجد صفحات' };
  const parts = [{ text: AI_PROMPT_ }].concat(pages.map(p => ({ inline_data: { mime_type: p.mime, data: p.data } })));
  if (body.text) parts.push({ text: 'Text layer of the PDF (may help):\n' + String(body.text).slice(0, 20000) });
  if (body.hint) parts.push({ text: 'Known layout of this vendor\'s invoices (where each value usually is; page "last" = last page): ' + String(body.hint).slice(0, 2000) + '. Read the values at those places, but trust what is printed.' });
  return aiCall_(parts, AI_SCHEMA_, body.tier === 'light' ? 'light' : 'best');
}
