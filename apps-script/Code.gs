/**
 * قارئ الفواتير ⇄ Google Sheet (مجاني: Google Apps Script)
 *
 * يُلصق هذا الملف في الشيت: Extensions (الإضافات) ← Apps Script.
 * - يستقبل الفواتير المعتمدة من التطبيق ويضيفها إلى InvoiceT و VatReport (بدون تكرار).
 * - يعطي التطبيق البيانات المرجعية (الموردين والمشاريع والمنتجات) ليقرأها مباشرة من الشيت.
 * - يحفظ «قوالب الموردين» (أماكن الخانات) في ورقة VendorTemplates حتى تظهر على كل الأجهزة.
 * - الفاتورة المعتمدة في الواجهة المبسطة تُكتب مباشرة في InvoiceT، وتفاصيلها الأخرى في «تفاصيل الفواتير» (الرابط InvID).
 *   ورقة «فواتير التطبيق» القديمة لم تعد تُكتب وتبقى أرشيفًا.
 * - «رفع جديد»: يقرأ الفواتير من مجلد في Drive، وعند التدقيق ينسخها لمجلد الوجهة باسم «الرقم الضريبي-التسلسلي» (التسلسلي = أكبر InvID في InvoiceT + 1).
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
// قاعدة التكرار الموحدة (نفسها في التطبيق): المورد = الرقم الضريبي المختصر (أول 10 خانات) وإلا الاسم بعد التوحيد، ورقم الفاتورة بعد التوحيد
const normD_ = v => String(v == null ? '' : v).replace(/[٠-٩]/g, d => String(d.charCodeAt(0) - 1632)).replace(/[۰-۹]/g, d => String(d.charCodeAt(0) - 1776));
const nameKey_ = s => normD_(str_(s)).toLowerCase().replace(/[إأآا]/g, 'ا').replace(/ة/g, 'ه').replace(/ى/g, 'ي').replace(/[^\p{L}\p{N}]+/gu, '');
const vendKey_ = (vat, name) => { const n = vatShort_(normD_(vat)); return n !== null ? 'v' + n : 'n' + nameKey_(name); };
// عمود «الرقم الضريبي المختصر» = أول 10 خانات من اليسار من الرقم الضريبي. يُضاف في نهاية الترويسة إن لم يوجد، ويُعبّأ لكل الصفوف
const APP_SHORT_COL = 'الرقم الضريبي المختصر';
// الرقم المختصر يُكتب رقمًا صحيحًا (integer) لا نصًا
// توحيد الرقم الضريبي: أي صيغة (رقم، نص، مسافات، .0، صيغة علمية) ← أرقام فقط
const vatDigits_ = v => typeof v === 'number' && isFinite(v) ? v.toFixed(0) : String(v == null ? '' : v).trim().replace(/\.0+$/, '').replace(/\D/g, '');
// الرقم المختصر = أول 10 خانات كرقم صحيح (integer). الرقم الضريبي السعودي يبدأ بـ 3، فغير ذلك يُعد غير صالح ويرجع null
// أرقام لا تُقبل أبدًا كرقم للمورد (رقمنا كمشترٍ المطبوع على الفواتير)
const BLOCKED_VAT_ = [3112734016];
const vatShort_ = v => { const d = vatDigits_(v).slice(0, 10); return /^3\d{9}$/.test(d) && BLOCKED_VAT_.indexOf(Number(d)) < 0 ? Number(d) : null; };
// rows: أرقام الصفوف التي تغيّرت فقط (أسرع عند اعتماد فاتورة واحدة)؛ بدونها يُعبّأ العمود كله
function fillAppShort_(sh, rows) {
  if (rows && rows.length && rows.length <= 5) {
    const lc = sh.getLastColumn(), h = sh.getRange(1, 1, 1, lc).getValues()[0].map(str_); let c = h.indexOf(APP_SHORT_COL);
    if (c < 0) { c = lc; sh.getRange(1, c + 1).setValue(APP_SHORT_COL); }
    rows.forEach(rn => { const raw = sh.getRange(rn, 7).getValue(), n = vatShort_(raw), d = vatDigits_(raw);
      const rg = sh.getRange(rn, c + 1); rg.setNumberFormat('0'); rg.setValue(n !== null ? n : d ? 'غير صالح: ' + d : ''); });
    return;
  }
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
// (أُلغيت appInvoices_: الكتابة في «فواتير التطبيق» توقفت، والحفظ صار مباشرة عبر commit_)

function onOpen() {
  SpreadsheetApp.getUi().createMenu('قارئ الفواتير')
    .addItem('إضافة مستخدم مسموح له', 'addUser')
    .addItem('عرض المستخدمين المسموح لهم', 'listUsers')
    .addItem('إيقاف مستخدم', 'removeUser')
    .addSeparator()
    .addItem('تعبئة الرقم الضريبي (VATID) في InvoiceT', 'fillVatIds')
    .addItem('توحيد VATID في SuppliersT (رقم صحيح)', 'normSupplierVat')
    .addItem('🔄 تحديث نسخة الموردين (بعد تعديل SuppliersT يدويًا)', 'refreshSuppliers')
    .addItem('⬇ تحديث SuppliersT و ProductsT و SupplierProductT من ExpensesT', 'refSyncMenu')
    .addSeparator()
    .addItem('القراءة السحابية: وضع مفتاح Gemini المجاني', 'setAiKey')
    .addItem('القراءة السحابية: اختبار المفتاح', 'testAiKey')
    .addItem('القراءة السحابية: إيقاف', 'removeAiKey')
    .addSeparator()
    .addItem('رفع جديد: عرض المجلدات والرقم التالي', 'showFolders')
    .addItem('ترتيب مجلد الوجهة حسب الأرباع (QN-YYYY)', 'organizeFolders')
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
// ---------- الحفظ المباشر: الفاتورة المعتمدة تُكتب في InvoiceT، وباقي تفاصيلها في «تفاصيل الفواتير» (الرابط بينهما InvID) ----------
// «فواتير التطبيق» لم تعد تُكتب: تبقى أرشيفًا فقط.
const DET_SHEET = 'تفاصيل الفواتير';
const DET_HEAD = ['InvID', 'معرّف التطبيق', 'الملف', 'التسلسلي', 'ملف الوجهة', 'مشابهة للفاتورة', 'الحالة', 'بواسطة', 'آخر تحديث'];
const DC = { inv: 0, id: 1, file: 2, ser: 3, url: 4, dup: 5, st: 6, who: 7, at: 8 };
function detSheet_(ss) {
  let sh = sheet_(ss, DET_SHEET);
  if (!sh) { sh = ss.insertSheet(DET_SHEET); sh.getRange(1, 1, 1, DET_HEAD.length).setValues([DET_HEAD]).setFontWeight('bold'); sh.setFrozenRows(1); if (sh.setRightToLeft) sh.setRightToLeft(true); }
  return sh;
}
function detRow_(det, id, v) { v = v || values_(det); for (let i = 1; i < v.length; i++) if (str_(v[i][DC.id]) === id) return { row: i + 1, r: v[i] }; return null; }
function detByInv_(ss, invId) { const det = sheet_(ss, DET_SHEET); if (!det) return null; const v = values_(det); for (let i = v.length - 1; i >= 1; i--) if (Number(str_(v[i][DC.inv])) === invId) return { row: i + 1, r: v[i] }; return null; }
// list: فواتير التطبيق [{id, InvoiceNo, Date, Total, Vat, Vendor, VATID, Payment, Project, Product, Note, File, Verified, Deleted, DeleteReason, Serial, Url, Dup, Sent}]
// Sent: آخر قيم أرسلها التطبيق لهذه الفاتورة (طريقة الدفع، المشروع، المنتج، الملاحظات): ما لم يتغير منها في التطبيق لا يستبدل تعديلًا تم في الإقرار
// opt.serialOk: d.Serial رقم حسبه الخادم (fiApprove) فيُستخدم للصف الجديد. الفاتورة المكررة (نفس المورد ونفس الرقم) لا تُقبل أبدًا
const HELD_TXT_ = 'قيد المراجعة'; // حالة الفاتورة في InvoiceT بعد التراجع عن اعتمادها في التطبيق
// الفواتير التي اعتُمدت قبل الحفظ المباشر: رقمها في InvoiceT مكتوب في «فواتير التطبيق» (عمود «InvID في InvoiceT»)
function archLinks_(ss) {
  const a = values_(sheet_(ss, APP_SHEET)); if (!a.length) return {};
  const c = a[0].map(str_).indexOf(APP_COPY_COL); if (c < 0) return {};
  const o = {}; a.slice(1).forEach(r => { const id = str_(r[0]), n = Number(str_(r[c])); if (id && n > 0) o[id] = n; });
  return o;
}
// البيانات الأساسية التي لا تُعتمد فاتورة بدونها (قاعدة المستخدم): رقم الفاتورة، التاريخ، المبلغ، الضريبة (لا فاتورة بلا ضريبة)، اسم المورد ورقمه الضريبي.
// يمكن الاعتماد بدون: طريقة الدفع، المشروع، المنتج، الملاحظات
function reqMiss_(d) {
  const m = [], n = v => { const x = Number(String(v == null ? '' : v).replace(/,/g, '')); return v === '' || v == null || !isFinite(x) ? null : x; };
  const t = n(d.Total), v = n(d.Vat), vat = vatDigits_(d.VATID);
  if (!str_(d.InvoiceNo)) m.push('رقم الفاتورة');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(str_(d.Date)) || isNaN(new Date(str_(d.Date) + 'T00:00:00').getTime())) m.push('تاريخ الفاتورة');
  if (!(t > 0)) m.push('مبلغ الفاتورة');
  if (!(v > 0)) m.push('مبلغ الضريبة'); else if (t > 0 && v >= t) m.push('مبلغ الضريبة (أكبر من مبلغ الفاتورة أو يساويه)');
  if (!str_(d.Vendor)) m.push('اسم المورد');
  if (vat && BLOCKED_VAT_.indexOf(Number(vat.slice(0, 10))) >= 0) m.push('الرقم الضريبي للمورد (' + vat + ' رقمنا كمشترٍ وليس رقم المورد)');
  else if (!/^3\d{13}3$/.test(vat) || vatShort_(vat) === null) m.push('الرقم الضريبي للمورد');
  return m;
}
function commit_(ss, list, who, opt) {
  opt = opt || {};
  const invSh = sheet_(ss, 'InvoiceT'), supSh = sheet_(ss, 'SuppliersT');
  if (!invSh || !supSh) throw new Error('لم أجد ورقة InvoiceT أو SuppliersT');
  const det = detSheet_(ss), dv = opt.dv || values_(det), now = new Date(); // opt.dv/iv/sv/arch: جداول قرأها المستدعي (تفادي قراءتها مرة أخرى)
  // الموردون: المطابقة بالرقم الضريبي المختصر، والجديد برقم Max(SupID)+1
  const sv = opt.sv && opt.sv.length ? opt.sv : values_(supSh), sh = sv[0].map(str_);
  ['SupID', 'SupfName', 'VATID', 'Active', 'EnteredBy'].forEach(n => { if (hIdx_(sh, n) < 0) ensureCol_(supSh, sh, n); });
  const S = n => hIdx_(sh, n), supByVat = {}; let maxSup = 0;
  sv.slice(1).forEach(r => { const id = Number(r[S('SupID')]); if (id > maxSup) maxSup = id; const n = vatShort_(r[S('VATID')]); if (n !== null && supByVat[n] === undefined) supByVat[n] = r[S('SupID')]; });
  // InvoiceT
  const iv = opt.iv && opt.iv.length ? opt.iv : values_(invSh), ih = iv[0].map(str_);
  ['InvID', 'InvoiceNo', 'SupID', 'InvDate', 'Invamount', 'InvVat', 'Paymethod', 'EnteredBy', 'InvNote', 'RevDate', 'VATID', 'ProjectID', INV_VER_COL, INV_FILE_COL, INV_URL_COL, INV_UP_COL].forEach(n => { if (hIdx_(ih, n) < 0) ensureCol_(invSh, ih, n); });
  const I = n => hIdx_(ih, n), PD = hIdx_(ih, 'Product') >= 0 ? hIdx_(ih, 'Product') : hIdx_(ih, 'ProductID');
  const rowById = {}, existing = {}, used = {}; let maxInv = 0;
  iv.slice(1).forEach((r, k) => { const id = Number(r[I('InvID')]); if (id > maxInv) maxInv = id; if (id > 0) { used[id] = 1; rowById[id] = k + 2; } if (str_(r[I('InvoiceNo')])) existing[str_(r[I('SupID')]) + '|' + invKey_(r[I('InvoiceNo')])] = id; });
  // InvID = أكبر InvID في InvoiceT (نموذج الفواتير) + 1 فقط (قاعدة المستخدم 7 ديسمبر): لا أرقام محجوزة للمحذوفة
  const nextId = () => { do { ++maxInv; } while (used[maxInv]); return maxInv; };
  const fromApp = r => /^application/.test(str_(r[I('EnteredBy')]));
  // صف الفاتورة نفسها (لا صف فاتورة أخرى): ملاحظاته تحمل معرّف التطبيق (هكذا كتبها النسخ من الأرشيف)، أو نفس المورد ونفس الرقم
  const mine = (n, id, key) => { const r = n && rowById[n] ? iv[rowById[n] - 1] : null; return !!r && (str_(r[I('InvNote')]).split(' | ').indexOf(id) >= 0 || existing[key] === n); };
  let arch = null;
  const out = [], lines = [], supLines = [];
  const delRow = ir => { invSh.deleteRow(ir); iv.splice(ir - 1, 1); Object.keys(rowById).forEach(k => { if (rowById[k] === ir) delete rowById[k]; else if (rowById[k] > ir) rowById[k]--; }); };
  (list || []).forEach(d => {
    const id = str_(d.id); if (!id) return;
    const dr = detRow_(det, id, dv); let invId = dr ? Number(str_(dr.r[DC.inv])) : 0, ir = invId ? rowById[invId] || 0 : 0;
    const vat = vatDigits_(d.VATID), sk = vatShort_(vat), no = str_(d.InvoiceNo);
    let sup = sk !== null ? supByVat[sk] : undefined; const key0 = sup !== undefined && sup !== '' ? str_(sup) + '|' + invKey_(no) : '';
    // اعتُمدت قبل الحفظ المباشر (لا صف لها في «تفاصيل الفواتير»): نبحث عن صفها عبر الأرشيف، ثم برقمها التسلسلي
    if (opt.own && rowById[opt.own] && invId !== opt.own) { invId = opt.own; ir = rowById[opt.own]; } // تعديل: صفها نفسه (تحقق منه fiApprove_)
    else if (!dr) {
      if (arch === null) arch = opt.arch || archLinks_(ss);
      const a = arch[id], sr = Number(d.Serial) || 0;
      if (a && mine(a, id, key0)) { invId = a; ir = rowById[a]; }
      else if (sr && mine(sr, id, key0)) { invId = sr; ir = rowById[sr]; }
    }
    const detPut = (st, row) => { // صف «تفاصيل الفواتير»
      const keep = (k, v) => v !== undefined && v !== null ? v : dr ? dr.r[k] : '';
      const drow = row || [invId, id, keep(DC.file, d.File === undefined ? undefined : safe_(d.File)), keep(DC.ser, d.Serial), keep(DC.url, d.Url), keep(DC.dup, d.Dup), st, who, now];
      if (dr) { det.getRange(dr.row, 1, 1, DET_HEAD.length).setValues([drow]); dv[dr.row - 1] = drow; return dr.row; }
      const n = Math.max(det.getLastRow(), 1) + 1; det.getRange(n, 1, 1, DET_HEAD.length).setValues([drow]); dv.push(drow); return n;
    };
    const why = d.DeleteReason ? ': ' + safe_(String(d.DeleteReason).slice(0, 300)) : '';
    if (d.Deleted) { // حذف فاتورة نُقلت سابقًا: يُحذف صفها من InvoiceT، ويبقى رقمها محجوزًا في التفاصيل
      if (!invId) { if (dr) det.getRange(dr.row, DC.st + 1, 1, 3).setValues([['محذوفة' + why, who, now]]); out.push({ id, gone: true }); return; }
      if (ir && !fromApp(iv[ir - 1])) { // صف لم يُدخله التطبيق: لا نحذفه، ونخبر المستخدم
        const row = detPut('محذوفة في التطبيق، وصفها باقٍ في InvoiceT' + why);
        out.push({ id, invId, kept: true, row, note: 'InvID ' + invId + ' لم يُدخلها التطبيق فلم تُحذف من InvoiceT: احذفها يدويًا إن أردت' });
        lines.push(['فاتورة محذوفة', 'InvID ' + invId + ' حُذفت في التطبيق وبقي صفها في InvoiceT (لم يُدخله التطبيق)']); return;
      }
      if (ir) delRow(ir);
      const row = detPut('محذوفة' + why, dr ? null : [invId, id, safe_(d.File), d.Serial || '', '', '', 'محذوفة' + why, who, now]);
      out.push({ id, invId, deleted: !!ir, removed: true, row }); lines.push(['فاتورة محذوفة', 'InvID ' + invId + (ir ? ' حُذفت من InvoiceT' : ' لم تكن في InvoiceT') + (d.DeleteReason ? ' (' + d.DeleteReason + ')' : '')]); return;
    }
    if (!d.Verified) { // أُلغي اعتمادها في التطبيق: تبقى في InvoiceT بحالة «قيد المراجعة» حتى تُعتمد من جديد
      if (ir) { invSh.getRange(ir, I(INV_VER_COL) + 1).setValue(HELD_TXT_); iv[ir - 1][I(INV_VER_COL)] = HELD_TXT_; out.push({ id, invId, held: true }); }
      else out.push({ id, wait: true, skipped: 'غير معتمدة: تُنقل عند اعتمادها' });
      return;
    }
    const miss = reqMiss_(d); if (miss.length) { out.push({ id, skipped: 'بيانات أساسية ناقصة: ' + miss.join('، ') }); return; }
    if (sk === null) { const bl = vat && BLOCKED_VAT_.indexOf(Number(vat.slice(0, 10))) >= 0; out.push({ id, skipped: bl ? 'الرقم الضريبي ' + vat + ' ليس رقم المورد (رقمنا كمشترٍ)' : 'رقم ضريبي غير صالح «' + (vat || 'فارغ') + '»' }); return; }
    if (sup === undefined || sup === '') {
      sup = ++maxSup; const row = sh.map(() => '');
      row[S('SupID')] = sup; row[S('SupfName')] = str_(d.Vendor) || 'مورد بدون اسم'; row[S('VATID')] = sk; row[S('Active')] = true; row[S('EnteredBy')] = 'by application >> ' + who;
      const r0 = supSh.getLastRow() + 1; supSh.getRange(r0, S('VATID') + 1).setNumberFormat('0'); supSh.getRange(r0, 1, 1, sh.length).setValues([row]);
      supByVat[sk] = sup; supLines.push(['مورد جديد', 'SupID ' + sup + ': ' + row[S('SupfName')] + ' | ' + sk]);
    }
    const key = str_(sup) + '|' + invKey_(no);
    // التكرار: فاتورة أخرى بنفس المورد ونفس الرقم (عند الإضافة وعند التحديث أيضًا)
    const oldKey = ir ? str_(iv[ir - 1][I('SupID')]) + '|' + invKey_(iv[ir - 1][I('InvoiceNo')]) : ''; // تحديث لم يغيّر المورد ولا الرقم: لا فحص
    if (existing[key] && existing[key] !== invId && key !== oldKey) { out.push({ id, dup: true, invId: existing[key], skipped: 'موجودة مسبقًا في الإقرار (InvID ' + existing[key] + ')' }); return; }
    const date = d.Date && /^\d{4}-\d{2}-\d{2}$/.test(d.Date) ? new Date(d.Date + 'T00:00:00') : safe_(d.Date), pj = str_(d.Project);
    const sent = d.Sent && typeof d.Sent === 'object' ? d.Sent : null, same = k => !!sent && String(sent[k] == null ? '' : sent[k]) === String(d[k] == null ? '' : d[k]);
    // الحقول التي يمكن تعديلها في الإقرار: عند التحديث لا نكتبها إن لم تتغير في التطبيق منذ آخر نقل
    const put = (row, upd) => {
      row[I('InvoiceNo')] = no; row[I('SupID')] = sup; row[I('InvDate')] = date; row[I('Invamount')] = num_(d.Total); row[I('InvVat')] = num_(d.Vat);
      if (!upd || !same('Payment')) row[I('Paymethod')] = safe_(d.Payment);
      if (!upd || !same('Note')) row[I('InvNote')] = safe_(d.Note);
      if (!upd || !same('Project')) row[I('ProjectID')] = /^\d+$/.test(pj) ? Number(pj) : safe_(pj);
      row[I('RevDate')] = now; row[I('VATID')] = vat; row[I(INV_VER_COL)] = 'مدقق';
      if (d.Url !== undefined) { row[I(INV_FILE_COL)] = d.File ? safe_((d.Folder ? d.Folder + '/' : '') + d.File) : ''; row[I(INV_URL_COL)] = /^https:\/\//.test(str_(d.Url)) ? str_(d.Url) : ''; } // مكان ملف الفاتورة ورابطه
      if (PD >= 0 && d.Product !== undefined && d.Product !== '' && (!upd || !same('Product'))) row[PD] = Number(d.Product) || d.Product;
    };
    const fmt = rowNo => { invSh.getRange(rowNo, I('InvoiceNo') + 1).setNumberFormat('@'); invSh.getRange(rowNo, I('VATID') + 1).setNumberFormat('@');
      ['Invamount', 'InvVat'].forEach(n => { if (I(n) >= 0) invSh.getRange(rowNo, I(n) + 1).setNumberFormat('#,##0.00'); }); }; // فاصلة الآلاف ورقمان عشريان
    let nid, rowNo;
    if (ir) { // تحديث: تُكتب الخانات التي تغيّرت فقط (لا تُمس المعادلات ولا الأعمدة الأخرى)
      nid = invId; rowNo = ir; const old = iv[ir - 1], row = old.slice(); while (row.length < ih.length) row.push(''); put(row, true);
      const nf = {}; nf[I('InvoiceNo')] = '@'; nf[I('VATID')] = '@'; ['Invamount', 'InvVat'].forEach(n => { if (I(n) >= 0) nf[I(n)] = '#,##0.00'; });
      row.forEach((v, c) => { const o = old[c] === undefined ? '' : old[c]; const ch = v instanceof Date && o instanceof Date ? v.getTime() !== o.getTime() : v !== o;
        if (ch) { const rg = invSh.getRange(rowNo, c + 1); if (nf[c]) rg.setNumberFormat(nf[c]); rg.setValue(v); } });
      iv[ir - 1] = row; Object.keys(existing).forEach(k => { if (existing[k] === nid) delete existing[k]; }); existing[key] = nid;
    } else {
      const ser = opt.serialOk ? Number(d.Serial) || 0 : 0; nid = ser > 0 && !used[ser] ? ser : nextId(); // الرقم الذي حسبه الخادم فقط، لا رقم من التطبيق
      if (nid > maxInv) maxInv = nid; used[nid] = 1;
      const row = ih.map(() => ''); row[I('InvID')] = nid; row[I('EnteredBy')] = 'application >> ' + who; put(row, false);
      if (I(INV_UP_COL) >= 0) row[I(INV_UP_COL)] = now; // وقت الرفع إلى الإقرار: يُكتب مرة واحدة عند إنشاء السجل
      rowNo = invSh.getLastRow() + 1; fmt(rowNo); if (I(INV_UP_COL) >= 0) invSh.getRange(rowNo, I(INV_UP_COL) + 1).setNumberFormat('yyyy-mm-dd hh:mm'); invSh.getRange(rowNo, 1, 1, ih.length).setValues([row]); iv.push(row); rowById[nid] = rowNo; existing[key] = nid;
    }
    invId = nid; const detNo = detPut('نشطة');
    out.push({ id, invId: nid, row: detNo, invRow: rowNo, updated: !!ir });
    lines.push([ir ? 'فاتورة حُدّثت' : 'فاتورة جديدة', 'InvID ' + nid + ': فاتورة ' + no + ' | ' + (d.Vendor || '') + ' | SupID ' + sup]);
  });
  const nNew = out.filter(o => o.invId && !o.updated && !o.removed && !o.kept && !o.held && !o.dup).length;
  if (lines.length || supLines.length) log_(ss, supLines.concat(lines), nNew, supLines.length);
  return out;
}
// ملخص للتطبيق
function commitMsg_(out) {
  const n = f => out.filter(f).length, a = n(o => o.invId && !o.updated && !o.removed && !o.kept && !o.held && !o.dup && !o.gone), u = n(o => o.updated), del = n(o => o.deleted), w = n(o => o.wait), h = n(o => o.held);
  const sk = out.filter(o => o.skipped && !o.wait), kept = out.filter(o => o.kept);
  return ['نُقلت إلى InvoiceT: ' + a + ' جديدة' + (u ? '، وحُدّثت ' + u : '') + (del ? '، وحُذفت ' + del : '') + '.',
    h ? 'أُلغي اعتمادها فصارت «' + HELD_TXT_ + '» في InvoiceT: ' + h : '',
    w ? 'بانتظار الاعتماد (لم تُنقل): ' + w : '', sk.length ? 'لم تُنقل: ' + sk.length + ' (السبب ظاهر على كل فاتورة)' : '',
    kept.map(o => o.note).join('\n')].filter(Boolean).join('\n');
}

// (أرشيف) ينسخ ما تبقّى في ورقة «فواتير التطبيق» إلى InvoiceT. كل فاتورة تُنسخ مرة واحدة فقط:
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
  let maxInv = 0; const existing = {}, usedId = {};
  iv.slice(1).forEach((r, k) => { const id = Number(r[I('InvID')]); if (id > maxInv) maxInv = id; if (id > 0) usedId[id] = 1; if (str_(r[I('InvID')])) invRowById[str_(r[I('InvID')])] = k + 2; if (str_(r[I('InvoiceNo')])) existing[str_(r[I('SupID')]) + '|' + invKey_(r[I('InvoiceNo')])] = r[I('InvID')]; });
  // فواتير «رفع جديد»: InvID = رقمها التسلسلي (نفس الرقم في اسم ملفها). نحجز هذه الأرقام حتى لا تأخذها فاتورة أخرى
  const scol = ah.indexOf(FI_COLS.ser), reserved = {};
  if (scol >= 0) av.slice(1).forEach(r => { const n = Number(str_(r[scol])); if (n > 0 && !str_(r[ac]) && !/^محذوفة/.test(str_(r[11]))) reserved[n] = 1; });
  const nextId_ = () => { do { ++maxInv; } while (usedId[maxInv] || reserved[maxInv]); return maxInv; };
  const newSup = [], newInv = [], marks = [], verUpd = [], now = new Date(), ids = [];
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
    const ser = scol >= 0 ? Number(str_(r[scol])) : 0;
    let id;
    if (ser > 0 && !usedId[ser]) { id = ser; if (id > maxInv) maxInv = id; }
    else { id = nextId_(); if (ser > 0) warn.push('صف ' + rowNo + ' (' + name + ' ' + no + '): الرقم التسلسلي ' + ser + ' مستخدم مسبقًا كـ InvID في InvoiceT، فأُعطيت الفاتورة InvID ' + id + '.'); }
    usedId[id] = 1; ids.push(id);
    const row = ih.map(() => '');
    row[I('InvID')] = id; row[I('InvoiceNo')] = no; row[I('SupID')] = sup; row[I('InvDate')] = r[2]; row[I('Invamount')] = r[3]; row[I('InvVat')] = r[4];
    row[I('Paymethod')] = r[7]; row[I('EnteredBy')] = 'application'; row[I('InvNote')] = [str_(r[10]), str_(r[0])].filter(Boolean).join(' | ');
    row[I('RevDate')] = r[13] || now; row[I('VATID')] = vat; row[I(INV_VER_COL)] = verTxt_(avc >= 0 ? str_(r[avc]) : '');
    const pj = str_(r[8]); row[I('ProjectID')] = /^\d+$/.test(pj) ? Number(pj) : pj;
    newInv.push(row); existing[key] = id; marks.push([rowNo, id]); copied++;
    invLines.push('InvID ' + id + ': فاتورة ' + no + ' | ' + name + ' | SupID ' + sup);
  });
  if (newSup.length) { const r0 = supSh.getLastRow() + 1; supSh.getRange(r0, S('VATID') + 1, newSup.length, 1).setNumberFormat('0'); supSh.getRange(r0, 1, newSup.length, sh.length).setValues(newSup); }
  if (newInv.length) { const r0 = invSh.getLastRow() + 1; invSh.getRange(r0, I('InvoiceNo') + 1, newInv.length, 1).setNumberFormat('@'); invSh.getRange(r0, I('VATID') + 1, newInv.length, 1).setNumberFormat('@'); invSh.getRange(r0, 1, newInv.length, ih.length).setValues(newInv); }
  if (marks.length) { // عمود «InvID في InvoiceT» يُكتب مرة واحدة بدل خلية خلية
    const col = av.slice(1).map(r => [ac < r.length ? r[ac] : '']); marks.forEach(([rn, id]) => { col[rn - 2][0] = id; });
    app.getRange(2, ac + 1, col.length, 1).setValues(col);
  }
  verUpd.forEach(([ir, v]) => invSh.getRange(ir, I(INV_VER_COL) + 1).setValue(v));
  const lim = (a, n) => a.length > n ? a.slice(0, n).concat(['... و' + (a.length - n) + ' أخرى (التفاصيل كاملة في ورقة «سجل النسخ»)']) : a;
  const msg = 'نُسخت ' + copied + ' فاتورة إلى InvoiceT' + (copied ? ' (InvID من ' + Math.min.apply(null, ids) + ' إلى ' + Math.max.apply(null, ids) + ')' : '') + '.' +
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
    '6) (اختياري) للقراءة السحابية الأسرع والأدق: «القراءة السحابية: وضع مفتاح Gemini المجاني».\n' +
    '7) «رفع جديد»: اضغط الزر في التطبيق والصق رابط مجلد الفواتير الجديدة ومجلد الفواتير المقروءة وملف أرقام الفواتير (الذي فيه InvoiceT). عند أول نشر بعد هذه الإضافة وافق على صلاحية Google Drive.\n' +
    '8) الفاتورة المعتمدة في التطبيق تُكتب مباشرة في InvoiceT، وتفاصيلها الأخرى (الملف، التسلسلي، ملف الوجهة، الحالة) في ورقة «تفاصيل الفواتير» والرابط بينهما InvID. ورقة «فواتير التطبيق» القديمة أرشيف فقط.\n' +
    'وللحماية الكاملة: شارك الشيت نفسه (زر Share) مع نفس الأشخاص فقط.',
    SpreadsheetApp.getUi().ButtonSet.OK);
}

function json_(o) {
  return ContentService.createTextOutput(JSON.stringify(o)).setMimeType(ContentService.MimeType.JSON);
}
function sheet_(ss, name) {
  return ss.getSheets().filter(s => s.getName().trim().toLowerCase() === name.toLowerCase())[0] || null;
}
// SuppliersT يُقرأ مرة واحدة ويُحفظ (حتى 6 ساعات، الحد الأقصى في Google). يُعاد قراءته: عند تغيّر عدد الصفوف أو الأعمدة، أو عند فاتورة لمورد غير موجود في النسخة، أو من القائمة بعد تعديل يدوي
function supCached_(book) {
  const sh = sheet_(book, 'SuppliersT'); if (!sh) return [];
  let C = null; try { C = CacheService.getScriptCache(); } catch (e) { return values_(sh); }
  const sig = book.getId() + ':' + sh.getLastRow() + 'x' + sh.getLastColumn(), key = 'supv:' + book.getId();
  try { const m = C.get(key); if (m) { const o = JSON.parse(m); if (o.sig === sig) { const parts = C.getAll(Array.from({ length: o.n }, (_, i) => key + ':' + i)); const txt = Array.from({ length: o.n }, (_, i) => parts[key + ':' + i]);
    if (txt.every(t => typeof t === 'string')) return JSON.parse(txt.join('')); } } } catch (e) { }
  const v = values_(sh);
  try { const t = JSON.stringify(v), n = Math.ceil(t.length / 90000), o = {}; if (n <= 50) { for (let i = 0; i < n; i++) o[key + ':' + i] = t.slice(i * 90000, (i + 1) * 90000); o[key] = JSON.stringify({ sig, n }); C.putAll(o, 21600); } } catch (e) { }
  return v;
}
function supUncache_(book) { try { CacheService.getScriptCache().remove('supv:' + book.getId()); } catch (e) { } }
// النسخة المحفوظة لا تعرف هذا الرقم الضريبي: نقرأ الجدول من جديد (ربما أُضيف المورد يدويًا) قبل إضافة مورد جديد
function supFor_(book, vats) {
  let v = supCached_(book); const want = (vats || []).map(x => vatShort_(vatDigits_(x))).filter(x => x !== null); if (!want.length || !v.length) return v;
  const h = v[0].map(str_), cv = hIdx_(h, 'VATID'); if (cv < 0) return v; const have = {}; v.slice(1).forEach(r => { const k = vatShort_(r[cv]); if (k !== null) have[k] = 1; });
  if (want.some(k => !have[k])) { supUncache_(book); v = supCached_(book); }
  return v;
}
function refreshSuppliers() { // من قائمة الإقرار: بعد تعديل اسم مورد أو رقمه الضريبي يدويًا
  const ss = SpreadsheetApp.getActiveSpreadsheet(), bk = ss;
  supUncache_(bk); const n = Math.max(supCached_(bk).length - 1, 0);
  SpreadsheetApp.getUi().alert('تحديث نسخة الموردين', 'قُرئ جدول SuppliersT من جديد (' + n + ' مورد).', SpreadsheetApp.getUi().ButtonSet.OK); }
function values_(sh) {
  if (!sh || sh.getLastRow() < 1 || sh.getLastColumn() < 1) return [];
  return sh.getRange(1, 1, sh.getLastRow(), sh.getLastColumn()).getValues();
}
const str_ = v => String(v == null ? '' : v).trim().replace(/\.0+$/, '');
const invKey_ = s => normD_(str_(s)).toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '').replace(/^0+(?=.)/, '');
const dKey_ = v => v instanceof Date ? Utilities.formatDate(v, (typeof Session !== 'undefined' && Session.getScriptTimeZone()) || 'GMT', 'yyyy-MM-dd') : str_(v).slice(0, 10);
// مفتاح التكرار: المورّد + رقم الفاتورة. للمورد غير المسجل (SupID فارغ) نضيف التاريخ حتى لا تتصادم فواتير موردين مختلفين
const dupKey_ = (sup, no, date) => str_(sup) === '' ? '|' + invKey_(no) + '|' + dKey_(date) : str_(sup) + '|' + invKey_(no);

// التطبيق يطلب البيانات المرجعية: GET ?email=...&token=...&action=ref
function doGet(e) {
  const p = (e && e.parameter) || {};
  if (!auth_(p.email, p.token)) return json_({ ok: false, error: 'هذا البريد غير مسموح له أو الرمز غير صحيح' });
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  if (p.action === 'hashes') return json_({ ok: true, hashes: hashes_(ss) });
  if (p.action === 'sup') return json_(supVats_(ss));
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

// تبويبات التطبيق (قراءة فقط): kind = 'decl' (InvoiceT، الأحدث أولًا، حتى 500 صف) أو 'sup' (SuppliersT)
function tabData_(ss, kind) {
  const tz = Session.getScriptTimeZone(), fmt = v => v instanceof Date ? Utilities.formatDate(v, tz, Utilities.formatDate(v, tz, 'HH:mm') === '00:00' ? 'yyyy-MM-dd' : 'yyyy-MM-dd HH:mm') : v; // وقت الرفع يظهر بالساعة
  const nonEmpty = r => r.some(v => v !== '' && v != null);
  const s = values_(sheet_(ss, 'SuppliersT'));
  if (kind === 'sup') return { ok: true, tab: 1, title: ss.getName(), head: s.length ? s[0].map(str_) : [], rows: s.slice(1).filter(nonEmpty).map(r => r.map(fmt)), lists: declLists_(ss) };
  const t = values_(sheet_(ss, 'InvoiceT')); if (!t.length) return { ok: true, tab: 1, title: ss.getName(), head: [], rows: [], total: 0 };
  const h = t[0].map(str_), si = h.indexOf('SupID'), ii = h.indexOf('InvID'), names = {};
  if (s.length) { const sh = s[0].map(str_), a = sh.indexOf('SupID'), n = sh.indexOf('SupfName'); if (a >= 0 && n >= 0) s.slice(1).forEach(r => { names[str_(r[a])] = r[n]; }); }
  let rows = t.slice(1).filter(nonEmpty); const total = rows.length;
  if (ii >= 0) rows.sort((x, y) => (Number(y[ii]) || 0) - (Number(x[ii]) || 0));
  rows = rows.slice(0, 500).map(r => { const o = r.map(fmt); if (si >= 0) o.push(names[str_(r[si])] || ''); return o; });
  return { ok: true, tab: 1, title: ss.getName(), head: si >= 0 ? h.concat(['اسم المورد']) : h, rows, total, lists: declLists_(ss) };
}
// قوائم المشاريع والمنتجات ومنتجات كل مورد (لتعديل المشروع والمنتج من تبويب «الإقرار»)
function declLists_(ss) {
  const rd = n => { const t = values_(sheet_(ss, n)); if (!t.length) return []; const h = t[0].map(str_); return t.slice(1).map(r => { const o = {}; h.forEach((k, i) => { if (k) o[k.toLowerCase()] = r[i]; }); return o; }); };
  const yes = v => v === true || /^(true|1|نعم)$/i.test(str_(v)), no = v => v === false || /^(false|0|لا)$/i.test(str_(v)), int = v => /^\d+$/.test(str_(v)) ? Number(str_(v)) : null;
  const projects = rd('ProjectsT').map(r => ({ id: int(r.projectid), name: str_(r.projectname), active: yes(r.projectstatus) })).filter(p => p.id != null);
  const all = rd('ProductsT').map(r => ({ id: int(r.productid), name: str_(r.productname), merge: int(r.mergtargetproductid) })).filter(p => p.id != null);
  const byId = {}; all.forEach(p => { byId[p.id] = p; });
  const tgt = id => { const p = byId[id]; return p && p.merge && p.merge !== id ? p.merge : id; };
  const sup = {}; rd('SupplierProductT').forEach(r => { if (no(r.active)) return; const s = int(r.supid), p = int(r.productid); if (s == null || p == null) return; const t = tgt(p); (sup[s] = sup[s] || []); if (sup[s].indexOf(t) < 0) sup[s].push(t); });
  return { projects, products: all.filter(p => !p.merge || p.merge === p.id).map(p => ({ id: p.id, name: p.name })), sup };
}
// ---------- المنتجات وربطها بالموردين (ProductsT و SupplierProductT) ----------
// توحيد اسم المنتج للمقارنة: المسافات (وبعد «و»)، حالة الأحرف، الهمزات، التاء المربوطة، الألف المقصورة، التشكيل والتطويل
const prodKey_ = s => normD_(str_(s)).toLowerCase().replace(/[ً-ْـ]/g, '').replace(/[أإآ]/g, 'ا').replace(/ة/g, 'ه').replace(/ى/g, 'ي').replace(/\s+/g, ' ').replace(/(^| )و /g, '$1و').trim();
const tf_ = v => v === true || /^(true|1|نعم)$/i.test(str_(v));
// قراءة الجداول الثلاثة: المنتجات (بلا المدمجة)، الموردون، والربط
function prodData_(ss) {
  const tab = n => { const sh = sheet_(ss, n), t = values_(sh); return { sh, t, h: t.length ? t[0].map(str_) : [] }; };
  const int = v => /^\d+$/.test(str_(v)) ? Number(str_(v)) : null;
  const P = tab('ProductsT'), S = tab('SuppliersT'), L = tab('SupplierProductT');
  const pi = hIdx_(P.h, 'ProductID'), pn = hIdx_(P.h, 'ProductName'), pa = hIdx_(P.h, 'Active'), pm = hIdx_(P.h, 'MergTargetProductID');
  const products = pi < 0 ? [] : P.t.slice(1).map((r, i) => ({ id: int(r[pi]), name: pn >= 0 ? str_(r[pn]) : '', active: pa >= 0 ? tf_(r[pa]) : null, merge: pm >= 0 ? int(r[pm]) : null, row: i + 2 })).filter(p => p.id != null);
  const si = hIdx_(S.h, 'SupID'), sn = hIdx_(S.h, 'SupfName'), sv = hIdx_(S.h, 'VATID');
  const sups = si < 0 ? [] : S.t.slice(1).map(r => ({ id: int(r[si]), name: sn >= 0 ? str_(r[sn]) : '', vat: sv >= 0 ? vatShort_(r[sv]) : null })).filter(x => x.id != null);
  const ls = hIdx_(L.h, 'SupID'), lp = hIdx_(L.h, 'ProductID'), la = hIdx_(L.h, 'Active');
  const links = ls < 0 || lp < 0 ? [] : L.t.slice(1).map((r, i) => ({ s: int(r[ls]), p: int(r[lp]), a: la >= 0 ? !(r[la] === false || /^(false|0|لا)$/i.test(str_(r[la]))) : true, row: i + 2 })).filter(x => x.s != null && x.p != null);
  return { P, S, L, products, sups, links };
}
function prodLists_(ss) {
  const d = prodData_(ss);
  return { ok: true, prod: 1, products: d.products.filter(p => !p.merge || p.merge === p.id).map(p => ({ id: p.id, name: p.name, active: p.active })),
    sups: d.sups.map(x => ({ id: x.id, name: x.name, vat: x.vat == null ? null : String(x.vat) })), links: d.links.map(x => ({ s: x.s, p: x.p, a: x.a })), lists: declLists_(ss) };
}
// op: add {name, linkSup?} | edit {id, name, active} | link {sup, pid, active}  — داخل القفل
function prodOp_(ss, b, who) {
  const d = prodData_(ss), by = 'by application >> ' + who, msgs = [];
  if (!d.P.sh) return { ok: false, error: 'لا توجد ورقة ProductsT في الإقرار' };
  const dup = (name, except) => d.products.find(p => p.id !== except && prodKey_(p.name) === prodKey_(name));
  const cleanName = v => String(v == null ? '' : v).trim().replace(/\s+/g, ' ');
  const link = (s, p, a) => {
    if (!d.sups.some(x => x.id === s)) throw new Error('المورد غير موجود في SuppliersT');
    if (!d.products.some(x => x.id === p)) throw new Error('المنتج غير موجود في ProductsT');
    if (!d.L.sh) throw new Error('لا توجد ورقة SupplierProductT في الإقرار');
    const L = d.L; ['SupID', 'ProductID', 'Active', 'EnteredBy'].forEach(n => { if (hIdx_(L.h, n) < 0) ensureCol_(L.sh, L.h, n); });
    const c = n => hIdx_(L.h, n) + 1, ex = d.links.find(x => x.s === s && x.p === p);
    if (ex) { if (ex.a === a) return a ? 'مربوط مسبقًا، لم يتغيّر شيء' : 'لم يتغيّر شيء';
      L.sh.getRange(ex.row, c('Active')).setValue(a); L.sh.getRange(ex.row, c('EnteredBy')).setValue(by); ex.a = a; return a ? 'أُعيد تفعيل الربط' : 'أُوقف الربط'; }
    if (!a) return 'لم يتغيّر شيء';
    const row = L.h.map(() => ''); row[c('SupID') - 1] = s; row[c('ProductID') - 1] = p; row[c('Active') - 1] = true; row[c('EnteredBy') - 1] = by;
    L.sh.getRange(L.sh.getLastRow() + 1, 1, 1, row.length).setValues([row]); d.links.push({ s, p, a: true, row: L.sh.getLastRow() }); return 'رُبط المنتج بالمورد';
  };
  const P = d.P; ['ProductID', 'ProductName', 'Active', 'EnteredBy'].forEach(n => { if (hIdx_(P.h, n) < 0) ensureCol_(P.sh, P.h, n); });
  const pc = n => hIdx_(P.h, n) + 1;
  try {
    if (b.op === 'add') {
      const name = cleanName(b.name); if (!name || name.length > 120) return { ok: false, error: 'اكتب اسم المنتج' };
      const h = dup(name); if (h) return { ok: false, code: 'dup', dupId: h.id, error: 'الاسم مستخدم سابقًا: «' + h.name + '» (رقم ' + h.id + ')' };
      const id = d.products.reduce((m, p) => Math.max(m, p.id), 0) + 1, row = P.h.map(() => '');
      row[pc('ProductID') - 1] = id; row[pc('ProductName') - 1] = name; row[pc('Active') - 1] = false; row[pc('EnteredBy') - 1] = by;
      P.sh.getRange(P.sh.getLastRow() + 1, 1, 1, row.length).setValues([row]); d.products.push({ id, name, active: false });
      msgs.push('أُضيف المنتج «' + name + '» برقم ' + id);
      if (b.linkSup != null && b.linkSup !== '') msgs.push(link(Number(b.linkSup), id, true));
      SpreadsheetApp.flush(); return Object.assign(prodLists_(ss), { id, msg: msgs.join('. ') });
    }
    if (b.op === 'edit') {
      const id = Number(b.id), p = d.products.find(x => x.id === id); if (!p) return { ok: false, error: 'المنتج غير موجود في ProductsT' };
      const name = cleanName(b.name); if (!name || name.length > 120) return { ok: false, error: 'اكتب اسم المنتج' };
      const h = dup(name, id); if (h) return { ok: false, code: 'dup', dupId: h.id, error: 'الاسم مستخدم لمنتج آخر: «' + h.name + '» (رقم ' + h.id + ')' };
      P.sh.getRange(p.row, pc('ProductName')).setValue(name); P.sh.getRange(p.row, pc('Active')).setValue(!!b.active); P.sh.getRange(p.row, pc('EnteredBy')).setValue(by);
      SpreadsheetApp.flush(); return Object.assign(prodLists_(ss), { id, msg: 'حُفظ تعديل المنتج (رقمه لم يتغيّر)' });
    }
    if (b.op === 'link') {
      const m = link(Number(b.sup), Number(b.pid), b.active !== false);
      SpreadsheetApp.flush(); return Object.assign(prodLists_(ss), { id: Number(b.pid), msg: m });
    }
  } catch (er) { return { ok: false, error: String(er && er.message || er) }; }
  return { ok: false, error: 'طلب غير معروف' };
}
// تعديل مشروع أو منتج فاتورة في InvoiceT (ونفس الفاتورة في VatReport إن وُجدت) — داخل القفل
function invSet_(ss, body, who) {
  const id = Number(body.invId); if (!id) return { ok: false, error: 'رقم الفاتورة غير صحيح' };
  const L = declLists_(ss), set = {};
  if ('projectId' in body) { const v = body.projectId === '' || body.projectId == null ? '' : Number(body.projectId); if (v !== '' && !L.projects.some(p => p.id === v)) return { ok: false, error: 'المشروع غير موجود في ProjectsT' }; set.project = v; }
  if ('productId' in body) { const v = body.productId === '' || body.productId == null ? '' : Number(body.productId); if (v !== '' && !L.products.some(p => p.id === v)) return { ok: false, error: 'المنتج غير موجود في ProductsT' }; set.product = v; }
  if ('paymethod' in body) { const v = String(body.paymethod == null ? '' : body.paymethod).trim(); if (v.length > 40) return { ok: false, error: 'طريقة الدفع غير صحيحة' }; set.pay = v; }
  const pjName = 'project' in set ? ((L.projects.find(p => p.id === set.project) || {}).name || '') : null;
  const pdName = 'product' in set ? ((L.products.find(p => p.id === set.product) || {}).name || '') : null;
  const upd = (sh, vat) => {
    const t = values_(sh); if (!t.length) return 0; const h = t[0].map(str_), ci = hIdx_(h, 'InvID'); if (ci < 0) return 0;
    const ri = t.findIndex((r, i) => i > 0 && Number(r[ci]) === id); if (ri < 0) return 0;
    const put = (c, v) => { if (c >= 0) sh.getRange(ri + 1, c + 1).setValue(v); };
    const pji = hIdx_(h, 'ProjectID');
    if ('project' in set) { put(pji, set.project); if (vat) { if (/^productname$/i.test(h[pji + 1] || '')) put(pji + 1, pjName); else put(hIdx_(h, 'ProjectName'), pjName); } }
    if ('pay' in set) put(hIdx_(h, 'Paymethod'), safe_(set.pay));
    if ('product' in set) {
      put(hIdx_(h, 'Product'), set.product); put(hIdx_(h, 'ProductID'), set.product);
      if (vat) h.forEach((k, i) => { if (/^productname$/i.test(k) && i !== pji + 1) put(i, pdName); });
    }
    return 1;
  };
  const inv = sheet_(ss, 'InvoiceT'); if (!inv || !upd(inv, false)) return { ok: false, error: 'لم أجد الفاتورة ' + id + ' في InvoiceT' };
  const vr = sheet_(ss, 'VatReport'); const v = vr ? upd(vr, true) : 0;
  const dr = detByInv_(ss, id), appId = dr ? str_(dr.r[DC.id]) : ''; // لتحديث الفاتورة نفسها داخل التطبيق
  return { ok: true, invId: id, vat: !!v, app: !!appId, appId, pay: 'pay' in set };
}

// أرقام الموردين المختصرة في SuppliersT فقط (لتنبيه «مورد غير مسجل») بدل كل الجداول المرجعية
function supVats_(ss) {
  const t = values_(sheet_(ss, 'SuppliersT')); if (!t.length) return { ok: true, vats: [] };
  const c = hIdx_(t[0].map(str_), 'VATID'); if (c < 0) return { ok: true, vats: [] };
  const out = {}; t.slice(1).forEach(r => { const n = vatShort_(r[c]); if (n !== null) out[n] = 1; });
  return { ok: true, vats: Object.keys(out) };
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
  // قراءة فقط (بدون قفل): القوالب وأرقام الموردين. تُرسل بطلب POST حتى لا يظهر الرمز في الرابط
  if (body.action === 'zonesGet') { const ss1 = SpreadsheetApp.getActiveSpreadsheet(), z = zonesRead_(ss1); return json_({ ok: true, title: ss1.getName(), zones: z.zones, deleted: z.deleted, ai: !!aiKey_() }); }
  if (body.action === 'sup') return json_(supVats_(SpreadsheetApp.getActiveSpreadsheet()));
  if (body.action === 'projects') { try { return json_({ ok: true, projects: declLists_(SpreadsheetApp.getActiveSpreadsheet()).projects }); } catch (er) { return json_({ ok: false, error: String(er && er.message || er) }); } } // قائمة المشاريع (ProjectsT) لبطاقات الفواتير
  if (body.action === 'tabData') { try { return json_(tabData_(SpreadsheetApp.getActiveSpreadsheet(), body.kind)); } catch (er) { return json_({ ok: false, tab: 1, error: String(er && er.message || er) }); } }
  if (body.action === 'prodLists') { try { return json_(prodLists_(SpreadsheetApp.getActiveSpreadsheet())); } catch (er) { return json_({ ok: false, error: String(er && er.message || er) }); } } // المنتجات والموردون والربط (قراءة فقط)
  if (body.action === 'invCheck') { try { return json_(invCheck_(SpreadsheetApp.getActiveSpreadsheet(), body)); } catch (er) { return json_({ ok: false, error: String(er && er.message || er) }); } } // قراءة فقط
  if (/^fi(State|List|File)$/.test(body.action || '')) { // «رفع جديد»: قراءة فقط، بلا قفل
    const ss0 = SpreadsheetApp.getActiveSpreadsheet();
    try { return json_(body.action === 'fiState' ? { ok: true, fi: 1, state: fiState_(ss0).st } : body.action === 'fiList' ? fiList_(ss0) : fiFile_(ss0, body)); }
    catch (er) { return json_({ ok: false, fi: 1, error: String(er && er.message || er) }); }
  }
  // الإقرار مشغول بطلب آخر أكثر من 30 ثانية: رسالة واضحة بدل صفحة خطأ (والتطبيق يعيد المحاولة تلقائيًا)
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(30000)) return json_({ ok: false, busy: true, fi: /^fi/.test(body.action || '') ? 1 : undefined, error: 'الإقرار مشغول بطلب آخر الآن. أعد المحاولة بعد لحظات' });
  try {
    const ss = SpreadsheetApp.getActiveSpreadsheet();
    if (/^fi(Set|Approve|Reject|Done|Undo|Organize)$/.test(body.action || '')) {
      try { const f = { fiSet: fiSet_, fiApprove: fiApprove_, fiReject: fiReject_, fiDone: fiDone_, fiUndo: fiUndo_, fiOrganize: fiOrganize_ }[body.action]; return json_(f(ss, body, who)); }
      catch (er) { return json_({ ok: false, fi: 1, error: String(er && er.message || er) }); }
    }
    if (body.action === 'invSet') return json_(invSet_(ss, body, who));
    if (body.action === 'refSync') { try { return json_(refSync_(ss)); } catch (er) { return json_({ ok: false, error: String(er && er.message || er) }); } } // تحديث الموردين والمنتجات من ExpensesT
    if (body.action === 'prod') return json_(prodOp_(ss, body, who)); // إضافة منتج أو تعديله أو ربطه بمورد
    if (body.action === 'appInvoices') { // الحفظ المباشر في InvoiceT + «تفاصيل الفواتير»
      try { const results = commit_(ss, body.invoices, who); return json_({ ok: true, direct: true, results, copy: { msg: commitMsg_(results) }, ver: true }); }
      catch (er) { return json_({ ok: false, error: String(er && er.message || er) }); }
    }
    if (body.action === 'copyToInvoiceT') return json_({ ok: true, direct: true, results: [], copy: { msg: 'لا توجد فواتير معتمدة بانتظار النقل.' } });
    if (body.action === 'zones') { zonesWrite_(ss, body.put, who); const z = zonesRead_(ss); return json_({ ok: true, zones: z.zones, deleted: z.deleted }); }
    // الطريقة القديمة (إرسال بلا نوع طلب) أُوقفت: كل الحفظ يمر عبر appInvoices و«رفع جديد»
    return json_({ ok: false, error: 'طلب غير معروف. حدّث التطبيق (أعد تحميل الصفحة)' });
  } finally { lock.releaseLock(); }
}


// ---------- القراءة السحابية (Gemini، المستوى المجاني) ----------
// المفتاح يُحفظ في خصائص السكربت (لا يظهر في الإقرار ولا في التطبيق). التطبيق يرسل صور الفاتورة إلى هنا، وهنا تُرسل إلى Gemini.
// لكل نموذج حصة مجانية مستقلة؛ نماذج Gemma في آخر القائمة حصتها اليومية أكبر بكثير (لكنها أقل دقة قليلًا)
const AI_MODELS_ = ['gemini-flash-latest', 'gemini-2.5-flash', 'gemini-flash-lite-latest', 'gemini-2.5-flash-lite', 'gemma-3-27b-it', 'gemma-3-12b-it'];
function aiKey_() { return PropertiesService.getScriptProperties().getProperty('GEMINI_KEY') || ''; }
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

// ---------- «رفع جديد»: فواتير من مجلد في Google Drive ----------
// المجلدات وملف أرقام الفواتير تُحفظ في ورقة «إعدادات التطبيق» في الإقرار، وتُعدّل من التطبيق.
// عند «مدقق والتالية»: الرقم التسلسلي = أكبر InvID في ورقة InvoiceT من ملف الأرقام + 1 (ولا يتكرر: يُحفظ آخر رقم أُعطي)،
// وتُنسخ الفاتورة إلى مجلد الوجهة باسم «الرقم الضريبي للمورد-التسلسلي» (أو «بدون-التسلسلي»)، وتُكتب مباشرة في InvoiceT و«تفاصيل الفواتير».
// الفاتورة المشابهة (نفس المورد ونفس رقم الفاتورة) تُعتمد وتُنسخ مع ملاحظة، ويُلوَّن صفها بالأحمر.
// المرفوضة تُنقل إلى مجلد فرعي «مرفوضة» داخل مجلد المصدر، والملف المصدر يُنقل لسلة Drive بعد نسخ كل فواتيره.
const CFG_SHEET = 'إعدادات التطبيق', CFG_HEAD = ['الإعداد', 'المعرّف', 'الاسم', 'الرابط', 'آخر تحديث', 'بواسطة'];
const CFG_SRC = 'مجلد الفواتير الجديدة', CFG_DST = 'مجلد الفواتير المقروءة', CFG_EXP = 'ملف أرقام الفواتير (InvoiceT)';
const REJ_FOLDER = 'مرفوضة', FI_LAST = 'FI_SERIAL_LAST', FI_RED = '#f4cccc';
const FI_COLS = { ser: 'التسلسلي', url: 'ملف الوجهة', dup: 'مشابهة للفاتورة' };
function cfgSheet_(ss) {
  let sh = sheet_(ss, CFG_SHEET);
  if (!sh) { sh = ss.insertSheet(CFG_SHEET); sh.getRange(1, 1, 1, CFG_HEAD.length).setValues([CFG_HEAD]).setFontWeight('bold'); sh.setFrozenRows(1); if (sh.setRightToLeft) sh.setRightToLeft(true); }
  return sh;
}
function cfgRead_(ss) {
  const o = {}; values_(sheet_(ss, CFG_SHEET)).slice(1).forEach(r => { if (str_(r[0])) o[str_(r[0])] = { id: str_(r[1]), name: str_(r[2]) }; });
  return o;
}
function cfgWrite_(ss, key, id, name, url, who) {
  const sh = cfgSheet_(ss), v = values_(sh); let row = v.findIndex((r, i) => i > 0 && str_(r[0]) === key) + 1;
  if (!row) row = Math.max(sh.getLastRow(), 1) + 1;
  sh.getRange(row, 1, 1, CFG_HEAD.length).setValues([[key, id, name, url, new Date(), who]]);
}
const driveId_ = t => { t = str_(t); const m = t.match(/\/folders\/([A-Za-z0-9_-]{15,})/) || t.match(/\/d\/([A-Za-z0-9_-]{15,})/) || t.match(/[?&]id=([A-Za-z0-9_-]{15,})/); const id = m ? m[1] : t; return /^[A-Za-z0-9_-]{15,}$/.test(id) ? id : ''; };
function folderOk_(id) { if (!id) return null; try { const f = DriveApp.getFolderById(id); return f.isTrashed() ? null : f; } catch (e) { return null; } }
function bookOk_(id) { if (!id) return null; try { return SpreadsheetApp.openById(id); } catch (e) { return null; } }
function fiState_(ss, lite) { // lite: مجلد المصدر فقط (أسرع، لجلب الملفات ونقلها)
  const c = cfgRead_(ss), s = c[CFG_SRC] || {}, d = c[CFG_DST] || {}, x = c[CFG_EXP] || {};
  const sf = folderOk_(s.id), df = lite ? null : folderOk_(d.id), bk = lite ? null : ss; // InvoiceT ورقمه من «نموذج الفواتير» فقط (أُلغي الارتباط بـ InvoiceT في ExpensesT)
  const st = {
    src: { set: !!s.id, ok: !!sf, name: sf ? sf.getName() : s.name || '', url: sf ? sf.getUrl() : '' },
    dst: { set: !!d.id, ok: !!df, name: df ? df.getName() : d.name || '', url: df ? df.getUrl() : '' },
    exp: { set: true, ok: true, name: ss.getName(), url: ss.getUrl() },
    master: (() => { const m = lite || !x.id ? null : bookOk_(x.id); return { set: !!x.id, ok: !!m, name: m ? m.getName() : x.name || '', url: m ? m.getUrl() : '' }; })() // ExpensesT: مصدر تحديث SuppliersT و ProductsT و SupplierProductT فقط
  };
  st.same = !!(s.id && s.id === d.id);
  if (lite) st.lite = true;
  // جاهز للاعتماد: مجلد الوجهة وملف الأرقام (لكل الفواتير مهما كان مصدرها). مجلد المصدر يلزم فقط لجلب «رفع جديد» من Drive
  st.ready = st.dst.ok && !st.same; st.srcReady = st.ready && st.src.ok;
  return { st, sf, df, bk };
}
function fiSet_(ss, b, who) {
  // local/expOnly: مجلد المصدر على كمبيوتر المستخدم، فنحفظ مجلد الوجهة (Drive) وملف الأرقام فقط. بلا مصدر: الرفع العادي فقط
  const local = !!(b.local || b.expOnly);
  const err = {}, src = local ? '' : driveId_(b.src), dst = driveId_(b.dst), exp = driveId_(b.exp);
  const sf = src ? folderOk_(src) : null, df = folderOk_(dst), bk = exp ? bookOk_(exp) : null;
  if (src && !sf) err.src = 'لم أستطع فتح هذا المجلد (تأكد من الرابط وأن حساب الإقرار يستطيع الوصول إليه)';
  if (!df) err.dst = dst ? 'لم أستطع فتح هذا المجلد (تأكد من الرابط وأن حساب الإقرار يستطيع الوصول إليه)' : 'الصق رابط مجلد الوجهة';
  if (sf && df && src === dst) err.dst = 'مجلد الوجهة يجب أن يختلف عن مجلد المصدر';
  if (exp && !bk) err.master = 'لم أستطع فتح هذا الملف (تأكد من الرابط وأن حساب الإقرار يستطيع فتحه)';
  else if (bk && bk.getId() === ss.getId()) err.master = 'هذا هو «نموذج الفواتير» نفسه: الصق رابط ExpensesT';
  if (Object.keys(err).length) return { ok: false, fi: 1, err, error: 'راجع الخانات المعلَّمة' };
  if (!local) cfgWrite_(ss, CFG_SRC, src, sf ? sf.getName() : '', sf ? sf.getUrl() : '', who);
  cfgWrite_(ss, CFG_DST, dst, df.getName(), df.getUrl(), who);
  if (bk) cfgWrite_(ss, CFG_EXP, exp, bk.getName(), bk.getUrl(), who);
  return { ok: true, fi: 1, state: fiState_(ss).st };
}
const FI_TYPES_ = /^(application\/pdf|image\/(jpeg|png|webp|gif|bmp|heic|heif))$/i;
function fiList_(ss) {
  const S = fiState_(ss); if (!S.st.srcReady) return { ok: true, fi: 1, state: S.st, files: null };
  const out = [], it = S.sf.getFiles();
  while (it.hasNext() && out.length < 300) {
    const f = it.next(); if (f.isTrashed() || !FI_TYPES_.test(f.getMimeType())) continue;
    out.push({ id: f.getId(), name: f.getName(), mime: f.getMimeType(), size: f.getSize(), at: f.getLastUpdated().toISOString() });
  }
  out.sort((a, b) => a.at < b.at ? -1 : 1);
  return { ok: true, fi: 1, state: S.st, files: out };
}
// الملف لا يُعطى ولا يُغيَّر إلا إن كان داخل مجلد المصدر
function inFolder_(f, folder) { const p = f.getParents(), id = folder.getId(); while (p.hasNext()) if (p.next().getId() === id) return true; return false; }
function srcFile_(id, sf) {
  let f; try { f = DriveApp.getFileById(String(id || '')); } catch (e) { return null; }
  return inFolder_(f, sf) ? f : null;
}
function fiFile_(ss, b) {
  const S = fiState_(ss, true); if (!S.st.src.ok) return { ok: false, fi: 1, code: 'folders', state: S.st, error: 'مجلد المصدر غير موجود' };
  const f = srcFile_(b.id, S.sf); if (!f || f.isTrashed()) return { ok: false, fi: 1, error: 'الملف لم يعد في مجلد المصدر' };
  if (f.getSize() > 25e6) return { ok: false, fi: 1, error: 'الملف أكبر من 25 ميجابايت: ارفعه من «اختيار ملفات»' };
  return { ok: true, fi: 1, name: f.getName(), mime: f.getMimeType(), b64: Utilities.base64Encode(f.getBlob().getBytes()) };
}
function serialMax_(book, v) {
  if (!v) { const sh = sheet_(book, 'InvoiceT'); if (!sh) throw new Error('لم أجد ورقة InvoiceT في الملف «' + book.getName() + '»'); v = values_(sh); }
  if (!v.length) return 0;
  const c = v[0].map(x => str_(x).toLowerCase()).indexOf('invid'); if (c < 0) throw new Error('لم أجد عمود InvID في ورقة InvoiceT');
  let max = 0; v.slice(1).forEach(r => { const n = Number(str_(r[c])); if (isFinite(n) && n > max) max = n; });
  return max;
}
// أكبر InvID في InvoiceT في ExpensesT (قراءة فقط، عمود InvID وحده). يُحفظ دقيقتين في الذاكرة المؤقتة فلا يُفتح الملف مع كل فاتورة في دفعة الرفع.
// إن تعذّرت القراءة يتوقف الرفع (قاعدة المستخدم 8 ديسمبر): الرقم يُستخدم في اسم الملف في مجلد الوجهة فيجب ألا يتكرر
function expMax_(ss, fresh) {
  const C = CacheService.getScriptCache(), K = 'EXP_INV_MAX';
  if (!fresh) { const v = C.get(K); if (v !== null && v !== '' && isFinite(Number(v))) return Number(v); }
  const x = (cfgRead_(ss)[CFG_EXP] || {}).id;
  if (!x) throw Object.assign(new Error('لم يُحدَّد ملف ExpensesT في ⚙ إعدادات «رفع جديد»، وهو لازم لحساب رقم InvID (أكبر رقم في الملفين). توقف الرفع'), { code: 'exp' });
  const bk = bookOk_(x); if (!bk) throw Object.assign(new Error('تعذّر فتح ملف ExpensesT لقراءة أكبر رقم InvID. توقف الرفع'), { code: 'exp' });
  const sh = sheet_(bk, 'InvoiceT'); if (!sh) throw Object.assign(new Error('لم أجد ورقة InvoiceT في ملف ExpensesT. توقف الرفع'), { code: 'exp' });
  const lc = sh.getLastColumn(), lr = sh.getLastRow(); if (lc < 1) throw Object.assign(new Error('ورقة InvoiceT في ExpensesT فارغة. توقف الرفع'), { code: 'exp' });
  const c = sh.getRange(1, 1, 1, lc).getValues()[0].map(v => str_(v).toLowerCase()).indexOf('invid');
  if (c < 0) throw Object.assign(new Error('لم أجد عمود InvID في ورقة InvoiceT في ExpensesT. توقف الرفع'), { code: 'exp' });
  let max = 0; if (lr > 1) sh.getRange(2, c + 1, lr - 1, 1).getValues().forEach(r => { const n = Number(str_(r[0])); if (isFinite(n) && n > max) max = n; });
  C.put(K, String(max), 120); return max;
}
// الفواتير المشابهة: نفس المورد (الرقم الضريبي المختصر) ونفس رقم الفاتورة في InvoiceT (skip: رقم الفاتورة نفسها)
function fiDups_(book, vat, no, invV, skip, supV) {
  const out = [], k = invKey_(no), short = vatShort_(vat); if (!k || short === null) return out;
  const sup = supV ? true : sheet_(book, 'SuppliersT'), inv = invV ? true : sheet_(book, 'InvoiceT'); if (!sup || !inv) return out;
  const sv = supV || values_(sup); if (!sv.length) return out; const sh = sv[0].map(str_), cs = hIdx_(sh, 'SupID'), cv = hIdx_(sh, 'VATID'), ids = {};
  if (cs >= 0 && cv >= 0) sv.slice(1).forEach(r => { if (vatShort_(r[cv]) === short) ids[str_(r[cs])] = 1; });
  const iv = invV || values_(inv); if (!iv.length) return out; const ih = iv[0].map(str_), ci = hIdx_(ih, 'InvID'), cn = hIdx_(ih, 'InvoiceNo'), cp = hIdx_(ih, 'SupID');
  if (ci >= 0 && cn >= 0 && cp >= 0) iv.slice(1).forEach(r => { if (ids[str_(r[cp])] && invKey_(r[cn]) === k && Number(str_(r[ci])) !== skip) out.push(str_(r[ci])); });
  return out.filter((v, i, a) => v && a.indexOf(v) === i);
}
// التحقق من وجود الفواتير المعتمدة في InvoiceT: بالرقم الضريبي (عبر SuppliersT) ورقم الفاتورة معًا. قراءة فقط
function invCheck_(ss, b) {
  const items = Array.isArray(b.items) ? b.items.slice(0, 5000) : [];
  const bk = ss; // InvoiceT في «نموذج الفواتير»
  const sv = supFor_(bk, items.map(it => it.vat)), iv = values_(sheet_(bk, 'InvoiceT'));
  if (!iv.length) return { ok: false, error: 'لم أجد ورقة InvoiceT' };
  const sup = {}; if (sv.length) { const sh = sv[0].map(str_), cs = hIdx_(sh, 'SupID'), cv = hIdx_(sh, 'VATID'); if (cs >= 0 && cv >= 0) sv.slice(1).forEach(r => { const v = vatShort_(r[cv]); if (v !== null) sup[str_(r[cs])] = v; }); }
  const ih = iv[0].map(str_), ci = hIdx_(ih, 'InvID'), cn = hIdx_(ih, 'InvoiceNo'), cp = hIdx_(ih, 'SupID'), cu = hIdx_(ih, INV_URL_COL), cu2 = hIdx_(ih, 'InvFileUrl'), have = {}, url = {};
  iv.slice(1).forEach(r => { const v = sup[str_(r[cp])], k = invKey_(r[cn]), n = str_(r[ci]); if (v != null && k) (have[v + '|' + k] = have[v + '|' + k] || []).push(n); [cu, cu2].forEach(c => { if (c >= 0 && !url[n] && /^https?:/.test(str_(r[c]))) url[n] = str_(r[c]); }); });
  const found = {}, missing = [], files = {};
  items.forEach(it => { const v = vatShort_(vatDigits_(it.vat)), k = invKey_(it.no), hit = v !== null && k ? have[v + '|' + k] : null;
    if (hit) { found[str_(it.id)] = hit; const u = hit.map(n => url[n]).find(Boolean); if (u) files[str_(it.id)] = u; } else missing.push(str_(it.id)); });
  return { ok: true, checked: items.length, missing, found, files, at: new Date().toISOString() }; // files: رابط ملف الفاتورة في مجلد الوجهة (InvFileUrl)
}
// صف InvoiceT برقم n هو صف هذه الفاتورة نفسها: ملاحظاته تحمل معرّف التطبيق، أو نفس المورد ونفس رقم الفاتورة
function ownRow_(invV, n, id, vat, no, book, supV) {
  if (!invV.length || !(n > 0)) return false; const h = invV[0].map(str_), ci = hIdx_(h, 'InvID'), cn = hIdx_(h, 'InvNote'); if (ci < 0) return false;
  const r = invV.find((x, i) => i > 0 && Number(str_(x[ci])) === n); if (!r) return false;
  if (cn >= 0 && str_(r[cn]).split(' | ').indexOf(id) >= 0) return true;
  return fiDups_(book, vat, no, invV, -1, supV).indexOf(String(n)) >= 0;
}
// تفاصيل الفاتورة الأصلية لعرضها عند رفض المكررة: من InvoiceT واسم المورد من SuppliersT وملفها من «تفاصيل الفواتير»
function origInfo_(ss, book, invV, n, supV) {
  const h = invV[0].map(str_), c = k => hIdx_(h, k), r = invV.find((x, i) => i > 0 && Number(str_(x[c('InvID')])) === n) || [];
  const g = k => c(k) >= 0 ? r[c(k)] : '', day = v => v instanceof Date ? Utilities.formatDate(v, Session.getScriptTimeZone(), 'yyyy-MM-dd') : str_(v);
  let vendor = ''; const sup = supV ? true : sheet_(book, 'SuppliersT');
  if (sup) { const sv = supV || values_(sup); if (sv.length) { const sh = sv[0].map(str_), cs = hIdx_(sh, 'SupID'), cf = hIdx_(sh, 'SupfName'); if (cs >= 0 && cf >= 0) { const s = sv.find((x, i) => i > 0 && str_(x[cs]) === str_(g('SupID'))); if (s) vendor = str_(s[cf]); } } }
  const dr = detByInv_(ss, n), url = dr ? str_(dr.r[DC.url]) : '';
  return { invId: n, no: str_(g('InvoiceNo')), date: day(g('InvDate')), total: g('Invamount'), vat: g('InvVat'), vendor, project: str_(g('ProjectID')), pay: str_(g('Paymethod')),
    note: str_(g('InvNote')), status: str_(g(INV_VER_COL)), by: /^application/.test(str_(g('EnteredBy'))) ? 'التطبيق' : str_(g('EnteredBy')) ? 'يدويًا' : '', file: dr ? str_(dr.r[DC.file]) : '', url: /^https:\/\//.test(url) ? url : '' };
}
// اعتماد أي فاتورة (مهما كان مصدرها: ملفات، كاميرا، لصق، مجلد Drive، مجلد الكمبيوتر) في خطوة واحدة داخل القفل:
// الرقم ← ملف في مجلد الوجهة باسم «الرقم الضريبي-InvID» ← السجل في InvoiceT. إن فشل السجل تُحذف النسخة الجديدة ولا يُستهلك الرقم.
// b.b64: الملف من التطبيق؛ وإلا b.srcId: ملف في مجلد المصدر في Drive. b.nofile: لا ملف محفوظ لهذه الفاتورة (تُعتمد بلا نسخة)
function fiApprove_(ss, b, who) {
  const S = fiState_(ss);
  if (!S.st.ready) return { ok: false, fi: 1, code: 'folders', state: S.st, error: 'حدّد مجلد الوجهة في Drive من ⚙ إعدادات «رفع جديد»' };
  const id = str_(b.id), inv = b.inv || {}; if (!id) return { ok: false, fi: 1, error: 'فاتورة بلا معرّف' };
  const vat = vatDigits_(inv.VATID);
  { const miss = reqMiss_(inv); if (miss.length) return { ok: false, fi: 1, code: 'missing', missing: miss, error: 'لا تُعتمد الفاتورة قبل استكمال: ' + miss.join('، ') }; }
  if (vat && BLOCKED_VAT_.indexOf(Number(vat.slice(0, 10))) >= 0) return { ok: false, fi: 1, error: 'الرقم الضريبي ' + vat + ' ليس رقم المورد (رقمنا كمشترٍ). صحّحه ثم اعتمد الفاتورة' };
  // كل جدول يُقرأ مرة واحدة فقط في هذا الاعتماد
  const det = detSheet_(ss), dv = values_(det), old = detRow_(det, id, dv), oldInv = old ? Number(str_(old.r[DC.inv])) : 0;
  const one = S.bk.getId() === ss.getId(), supV = supFor_(S.bk, [inv.VATID]), arch = one ? archLinks_(ss) : {}; // كل جدول يُقرأ مرة واحدة ويُمرَّر
  const invSh = sheet_(S.bk, 'InvoiceT'); if (!invSh) return { ok: false, fi: 1, error: 'لم أجد ورقة InvoiceT في الملف «' + S.bk.getName() + '»' };
  const invV = values_(invSh);
  // اعتُمدت سابقًا: نفس رقمها. وإلا الرقم التالي بعد أكبر رقم في InvoiceT وفي الأرقام المحجوزة في «تفاصيل الفواتير»
  let serial = old && str_(old.r[DC.ser]) ? Number(str_(old.r[DC.ser])) : oldInv, isNew = false;
  const P = PropertiesService.getScriptProperties();
  // InvID لا يُدخل يدويًا أبدًا: الرقم الذي يرسله التطبيق يُقبل فقط إن كان صف هذه الفاتورة نفسها في InvoiceT (اعتُمدت قبل ورقة «تفاصيل الفواتير»)
  if (!serial && Number(b.serial) > 0 && ownRow_(invV, Number(b.serial), id, vat, inv.InvoiceNo, S.bk, supV)) serial = Number(b.serial);
  if (!serial && one) { const a = arch[id]; if (a && ownRow_(invV, a, id, vat, inv.InvoiceNo, S.bk, supV)) serial = a; }
  // تعديل فاتورة معتمدة: InvID لا يتغير أبدًا ولا يُنشأ سجل جديد. صفها يُعرف من «تفاصيل الفواتير» أو من رقمها الذي يرسله التطبيق
  // بشرط أن يكون صفها فعلًا (معرّف التطبيق في ملاحظاته، أو الأرشيف، أو المورد ورقم الفاتورة قبل التعديل)
  let edit = null;
  if (b.edit && typeof b.edit === 'object') {
    const e = b.edit, en = Number(e.invId) || 0, ci = invV.length ? hIdx_(invV[0].map(str_), 'InvID') : -1;
    const has = n => n > 0 && ci >= 0 && invV.some((x, i) => i > 0 && Number(str_(x[ci])) === n);
    let n = oldInv && has(oldInv) ? oldInv : 0;
    if (!n && has(en) && (ownRow_(invV, en, id, vatDigits_(e.vat), e.no, S.bk, supV) || (one && arch[id] === en))) n = en;
    if (!n) return { ok: false, fi: 1, code: 'edit', error: 'لم أجد سجل هذه الفاتورة في InvoiceT' + (en ? ' (InvID ' + en + ')' : '') + '، فلم يُحفظ التعديل ولم يُنشأ سجل جديد. تأكد أن صفها موجود في الإقرار' };
    serial = n; edit = { n, changed: vatDigits_(e.vat) !== vat || invKey_(e.no) !== invKey_(inv.InvoiceNo) };
  }
  // ليست تعديلًا ورقمها السابق لم يعد في InvoiceT (حُذف صفها): تُضاف كفاتورة جديدة برقم جديد بعد أكبر رقم
  if (!edit && serial) { const ci = invV.length ? hIdx_(invV[0].map(str_), 'InvID') : -1; if (ci >= 0 && !invV.some((x, i) => i > 0 && Number(str_(x[ci])) === serial)) serial = 0; }
  const own = edit ? edit.n : oldInv || (serial && !isNew ? serial : 0);
  // بعد الرفع إلى الإقرار: لا يتغير رقم الفاتورة ولا المورد ولا التاريخ (قاعدة المستخدم 7 ديسمبر)
  { const ln = edit ? edit.n : serial && !isNew ? serial : 0, ch = ln ? lockedCh_(invV, ln, inv, vat, supV) : [];
    if (ch.length) return { ok: false, fi: 1, code: 'locked', locked: ch, error: 'الفاتورة مرفوعة في الإقرار (InvID ' + ln + '): لا يُسمح بتغيير ' + ch.join(' ولا ') + '. أعد القيمة السابقة، أو احذف الفاتورة من الإقرار ثم ارفعها من جديد' }; }
  if (!serial) {
    let em; try { em = expMax_(ss); } catch (e) { return { ok: false, fi: 1, code: e.code || 'exp', error: e.message || String(e) }; }
    serial = Math.max(serialMax_(S.bk, invV), em) + 1; isNew = true; } // أكبر InvID في الملفين (نموذج الفواتير و ExpensesT) + 1، حتى لا يتكرر اسم الملف في مجلد الوجهة
  let dups = edit && !edit.changed ? [] : fiDups_(S.bk, vat, inv.InvoiceNo, invV, own, supV); // التعديل يُفحص تكراره فقط إن تغيّر رقم الفاتورة أو الرقم الضريبي
  if (!one && !(edit && !edit.changed)) dups = dups.concat(fiDups_(ss, vat, inv.InvoiceNo, null, own)).filter((v, i, a) => a.indexOf(v) === i);
  // مكررة (نفس المورد ونفس رقم الفاتورة): لا تُعتمد في كل الأحوال، ولا يُحجز لها رقم ولا يُنشأ لها ملف. نُرجع تفاصيل الأصلية وملفها
  if (dups.length) return { ok: false, fi: 1, code: 'dup', dupOf: dups, orig: dups.slice(0, 3).map(n => origInfo_(ss, S.bk, invV, Number(n), supV)), error: 'مكررة: نفس المورد ونفس رقم الفاتورة موجودة في الإقرار برقم ' + dups.join('، ') };
  const ext = (String(b.ext || '').match(/^\.[a-z0-9]{2,5}$/i) || ['.pdf'])[0].toLowerCase();
  const nameOf = n => (vat.length === 15 && vatShort_(vat) !== null ? String(vatShort_(vat)) : 'بدون') + '-' + n + ext; // الرقم الضريبي المختصر (10 أرقام) - InvID
  let name = b.nofile ? '' : nameOf(serial);
  // الملف في مجلد ربع تاريخ الفاتورة داخل مجلد الوجهة: نُعيد تسمية النسخة السابقة (وننقلها إن تغيّر الربع)، وإلا ننشئ نسخة جديدة
  let file = null, created = false, oldName = '', oldParent = null, qd = null;
  const qDir = () => (qd || (qd = subFolder_(S.df, qName_(inv.Date)))).f;
  const oldId = old ? driveId_(old.r[DC.url]) : driveId_(b.url || '');
  if (oldId) { try { file = DriveApp.getFileById(oldId); if (file.isTrashed()) file.setTrashed(false); oldName = file.getName(); name = oldName; // الملفات الموجودة لا يُعاد تسميتها (قاعدة 8 ديسمبر)
    const p = parentOf_(file), q = qDir(); if (!p || p.getId() !== q.getId()) { oldParent = p; file.moveTo(q); } } catch (e) { file = null; } }
  if (!file && !b.nofile) {
    if (b.b64) file = qDir().createFile(Utilities.newBlob(Utilities.base64Decode(String(b.b64)), b.mime || 'application/pdf', name));
    else {
      if (!S.sf) return { ok: false, fi: 1, code: 'folders', state: S.st, error: 'مجلد المصدر في Drive غير موجود' };
      const src = srcFile_(b.srcId, S.sf); if (!src || src.isTrashed()) return { ok: false, fi: 1, error: 'ملف الفاتورة لم يعد في مجلد المصدر' };
      file = src.makeCopy(name, qDir());
    }
    created = true;
  }
  if (!file && !edit) return { ok: false, fi: 1, code: 'nofile', error: 'لا يوجد ملف لهذه الفاتورة، والفاتورة لا تُعتمد بلا ملف. أعد رفع ملفها ثم اعتمدها' }; // لا اعتماد بلا ملف (تعديل سجل قديم بلا ملف مسموح حتى لا تتعطل بياناته)
  const undoFile = () => { try { if (created) file.setTrashed(true); else if (file) { if (oldName && file.getName() !== oldName) file.setName(oldName); if (oldParent) file.moveTo(oldParent); } } catch (e) { }
    try { if (qd && qd.made && !qd.f.getFiles().hasNext()) qd.f.setTrashed(true); } catch (e) { } }; // مجلد ربع أُنشئ لهذه الفاتورة فقط
  const note = dups.length ? 'مشابهة للفاتورة رقم ' + dups.join('، ') : '';
  const d = Object.assign({}, inv, { id, File: name || inv.File || '', Verified: true, Deleted: false, Serial: serial, Url: file ? file.getUrl() : undefined, Folder: file && qd ? qd.f.getName() : '', Dup: dups.join('، '), Sent: b.sent || null });
  if (note && String(d.Note || '').indexOf(note) < 0) d.Note = [d.Note, note].filter(Boolean).join(' | ');
  let res;
  try { res = commit_(ss, [d], who, one ? { serialOk: true, iv: invV, sv: supV, dv, arch, own: edit ? edit.n : 0 } : { serialOk: true, own: edit ? edit.n : 0 })[0] || {}; } catch (e) { undoFile(); throw e; }
  if (!res.invId) { undoFile(); return { ok: false, fi: 1, error: res.skipped || 'تعذّر تسجيل الفاتورة في الإقرار' }; }
  if (edit && res.invId !== edit.n) { undoFile(); return { ok: false, fi: 1, error: 'لم يُحفظ التعديل: InvID لا يتغير (' + edit.n + ')' }; }
  // الرقم النهائي = InvID في InvoiceT (قد يختلف إن كان للفاتورة صف سابق برقم آخر): اسم الملف يتبعه دائمًا
  if (res.invId !== serial) {
    serial = res.invId; isNew = false;
    if (file && name && created) { name = nameOf(serial); try { file.setName(name); } catch (e) { } invFileSet_(ss, res.invRow, (qd ? qd.f.getName() + '/' : '') + name, file.getUrl()); }
    det.getRange(res.row, DC.file + 1, 1, 2).setValues([[name, serial]]);
  }
  det.getRange(res.row, 1, 1, DET_HEAD.length).setBackground(dups.length ? FI_RED : null);
  if (isNew) P.setProperty(FI_LAST, String(serial));
  return { ok: true, fi: 1, serial, name, url: file ? file.getUrl() : '', dupOf: dups, note, row: res.row, invId: res.invId };
}
// ما تغيّر من الخانات المقفلة بعد الرفع: رقم الفاتورة، المورد (الرقم الضريبي)، التاريخ. صف InvoiceT برقم n مقارنةً بقيم الفاتورة الآن
function lockedCh_(invV, n, inv, vat, supV) {
  if (!invV.length) return []; const h = invV[0].map(str_), c = k => hIdx_(h, k), ci = c('InvID'); if (ci < 0) return [];
  const r = invV.find((x, i) => i > 0 && Number(str_(x[ci])) === n); if (!r) return [];
  const out = [], day = v => v instanceof Date ? Utilities.formatDate(v, Session.getScriptTimeZone(), 'yyyy-MM-dd') : str_(v).replace(/\//g, '-').replace(/^(\d{4})-(\d{1,2})-(\d{1,2})$/, (m, y, mo, d) => y + '-' + ('0' + mo).slice(-2) + '-' + ('0' + d).slice(-2));
  if (c('InvoiceNo') >= 0 && invKey_(r[c('InvoiceNo')]) !== invKey_(inv.InvoiceNo)) out.push('رقم الفاتورة');
  let rv = c('VATID') >= 0 ? vatShort_(vatDigits_(r[c('VATID')])) : null;
  if (rv === null && c('SupID') >= 0 && supV && supV.length) { const sh = supV[0].map(str_), cs = hIdx_(sh, 'SupID'), cv = hIdx_(sh, 'VATID'); const s = cs >= 0 && cv >= 0 ? supV.find((x, i) => i > 0 && str_(x[cs]) === str_(r[c('SupID')])) : null; if (s) rv = vatShort_(s[cv]); }
  if (rv !== null && rv !== vatShort_(vat)) out.push('المورد');
  if (c('InvDate') >= 0 && day(r[c('InvDate')]) && day(r[c('InvDate')]) !== str_(inv.Date)) out.push('تاريخ الفاتورة');
  return out;
}
// ---------- تحديث SuppliersT و ProductsT و SupplierProductT من ExpensesT (قاعدة البيانات الرئيسية) ----------
// تُستبدل الأوراق الثلاث في «نموذج الفواتير» بنسخة ExpensesT. الصفوف الموجودة هنا فقط (أضافها التطبيق ولم تصل للأم بعد) تبقى في آخر الورقة ونُخبر بها
const REF_SYNC_ = [['SuppliersT', ['SupID']], ['ProductsT', ['ProductID']], ['SupplierProductT', ['SupID', 'ProductID']]];
function refSync_(ss) {
  const x = (cfgRead_(ss)[CFG_EXP] || {}).id, bk = x ? bookOk_(x) : null;
  if (!bk) return { ok: false, error: 'لم يُحدد ملف ExpensesT أو لا يمكن فتحه. الصق رابطه في ⚙ إعدادات «رفع جديد»' };
  if (bk.getId() === ss.getId()) return { ok: false, error: 'ملف ExpensesT المحدد هو «نموذج الفواتير» نفسه' };
  const out = [];
  REF_SYNC_.forEach(([name, keys]) => {
    const mv = values_(sheet_(bk, name)); if (!mv.length) { out.push({ name, error: 'غير موجودة في ExpensesT' }); return; }
    const dst = sheet_(ss, name) || ss.insertSheet(name), cv = values_(dst);
    const mh = mv[0].map(str_), ch = cv.length ? cv[0].map(str_) : [], extra = ch.filter(n => n && hIdx_(mh, n) < 0), heads = mh.concat(extra);
    const full = r => r.some(v => v !== '' && v != null), key = (r, h) => keys.map(k => { const i = hIdx_(h, k); return i < 0 ? '' : str_(r[i]); }).join('|');
    const mine = {}; cv.slice(1).forEach(r => { const k = key(r, ch); if (k.replace(/\|/g, '')) mine[k] = r; });
    const pick = (r, h, n) => { const i = hIdx_(h, n); return i < 0 ? '' : r[i]; };
    const same = (r, o) => { const a = hIdx_(mh, 'VATID'), b = hIdx_(ch, 'VATID'); return a < 0 || b < 0 || vatShort_(r[a]) === vatShort_(o[b]); }; // صف بنفس الرقم لمورد آخر: لا تُنقل إليه أعمدته من هنا
    const mk = {}, rows = mv.slice(1).filter(full).map(r => { const k = key(r, mh); mk[k] = 1; const o = mine[k] && same(r, mine[k]) ? mine[k] : null; return heads.map((n, i) => i < mh.length ? r[i] : o ? pick(o, ch, n) : ''); });
    const kept = cv.slice(1).filter(r => full(r) && !mk[key(r, ch)] && key(r, ch).replace(/\|/g, ''));
    let clash = [];
    if (name === 'SuppliersT') { const cvat = hIdx_(ch, 'VATID'), mvat = hIdx_(mh, 'VATID'), cs = hIdx_(ch, 'SupID'), ms = hIdx_(mh, 'SupID');
      if (cvat >= 0 && mvat >= 0 && cs >= 0 && ms >= 0) { const mByS = {}; mv.slice(1).forEach(r => { mByS[str_(r[ms])] = vatShort_(r[mvat]); });
        clash = cv.slice(1).filter(r => { const a = mByS[str_(r[cs])], b = vatShort_(r[cvat]); return a !== undefined && a !== null && b !== null && a !== b; }).map(r => 'SupID ' + str_(r[cs])); } }
    const all = [heads].concat(rows, kept.map(r => heads.map(n => pick(r, ch, n))));
    dst.clearContents(); dst.getRange(1, 1, all.length, heads.length).setValues(all);
    const vc = hIdx_(heads, 'VATID'); if (vc >= 0 && all.length > 1) dst.getRange(2, vc + 1, all.length - 1, 1).setNumberFormat('0');
    out.push({ name, rows: rows.length, kept: kept.length, keptIds: kept.slice(0, 10).map(r => key(r, ch)), clash });
  });
  supUncache_(ss);
  const msg = out.map(o => o.error ? o.name + ': ' + o.error : o.name + ': ' + o.rows + ' صفًا من ExpensesT' + (o.kept ? '، وبقي ' + o.kept + ' صفًا موجودًا هنا فقط (' + o.keptIds.join('، ') + (o.kept > 10 ? '…' : '') + ')' : '') + (o.clash.length ? '. ⚠ نفس الرقم لمورد آخر في ExpensesT: ' + o.clash.join('، ') : '')).join('\n');
  return { ok: out.every(o => !o.error), sync: out, msg, at: new Date().toISOString(), from: bk.getName() };
}
function refSyncMenu() {
  const ss = SpreadsheetApp.getActiveSpreadsheet(), ui = SpreadsheetApp.getUi(), lock = LockService.getScriptLock();
  if (!lock.tryLock(30000)) { ui.alert('الإقرار مشغول الآن، أعد المحاولة بعد لحظات'); return; }
  try { const r = refSync_(ss); ui.alert('تحديث الموردين والمنتجات من ExpensesT', r.msg || r.error, ui.ButtonSet.OK); } finally { lock.releaseLock(); }
}
// مجلد الربع داخل مجلد الوجهة حسب تاريخ الفاتورة: Q1-2026 … Q4-2026 (يُنشأ عند الحاجة)
const NODATE_FOLDER = 'NoDates';
// عمودا InvoiceT لملف الفاتورة: «المجلد/اسم الملف» ورابط الملف في Drive
const INV_UP_COL = 'UploadedAt'; // وقت الرفع إلى الإقرار (طلب المستخدم 8 ديسمبر)
const INV_FILE_COL = 'InvFile', INV_URL_COL = 'InvFileDoc'; // رابط الملف في InvFileDoc (قاعدة المستخدم 7 ديسمبر)؛ InvFileUrl القديم يُقرأ فقط
function invFileSet_(ss, invRow, path, url, cache) { // cache: يُعاد استخدامه لعدة صفوف (يقرأ صف العناوين مرة واحدة فقط)
  if (!invRow) return; const c = cache || {};
  if (!c.sh) { c.sh = sheet_(ss, 'InvoiceT'); if (!c.sh) return; const h = c.sh.getRange(1, 1, 1, Math.max(c.sh.getLastColumn(), 1)).getValues()[0].map(str_);
    [INV_FILE_COL, INV_URL_COL].forEach(n => { if (hIdx_(h, n) < 0) ensureCol_(c.sh, h, n); }); c.cf = hIdx_(h, INV_FILE_COL) + 1; c.cu = hIdx_(h, INV_URL_COL) + 1; }
  c.sh.getRange(invRow, Math.min(c.cf, c.cu), 1, 2).setValues([c.cf < c.cu ? [safe_(path), url || ''] : [url || '', safe_(path)]]);
}
function qName_(date) { const m = /^(\d{4})-(\d{2})-\d{2}$/.exec(str_(date)); return m && +m[2] >= 1 && +m[2] <= 12 ? 'Q' + Math.ceil(+m[2] / 3) + '-' + m[1] : ''; }
function subFolder_(parent, name) { const it = parent.getFoldersByName(name); if (it.hasNext()) return { f: it.next(), made: false }; return { f: parent.createFolder(name), made: true }; }
const parentOf_ = f => { try { const it = f.getParents(); return it.hasNext() ? it.next() : null; } catch (e) { return null; } };
// ترتيب الملفات الموجودة مباشرة في مجلد الوجهة (قبل مجلدات الأرباع): كل ملف يُنقل إلى مجلد ربع تاريخ فاتورته (من InvoiceT عبر «تفاصيل الفواتير»)،
// وفاتورة بلا تاريخ يُنقل ملفها إلى مجلد NoDates داخل مجلد المصدر (أو الوجهة إن لم يُحدد مصدر). الملف الذي لا تُعرف فاتورته لا يُنقل أبدًا. مجلدات الأرباع لا تُمس
const ORG_MS = 25000; // كل دفعة ترتيب لا تتجاوز 25 ثانية، فلا يُحجز الإقرار طويلًا (التطبيق يكرر الدفعات حتى تنتهي)
function fiOrganize_(ss, ms) {
  ms = ms || ORG_MS; const fc = {};
  const S = fiState_(ss); if (!S.df) return { ok: false, fi: 1, code: 'folders', state: S.st, error: 'حدّد مجلد الوجهة في Drive من ⚙ إعدادات «رفع جديد»' };
  const t0 = Date.now(), byFile = {}, dates = {};
  values_(detSheet_(ss)).slice(1).forEach(r => { const id = driveId_(r[DC.url]), n = Number(str_(r[DC.inv])); if (id && n) byFile[id] = n; });
  const rows = {}, iv = values_(sheet_(ss, 'InvoiceT')); if (iv.length) { const h = iv[0].map(str_), ci = hIdx_(h, 'InvID'), cd = hIdx_(h, 'InvDate'), cu = hIdx_(h, INV_URL_COL), cu2 = hIdx_(h, 'InvFileUrl');
    iv.slice(1).forEach((r, k) => { const n = Number(str_(r[ci])), d = r[cd]; if (n) rows[n] = k + 2; if (n) dates[n] = d instanceof Date ? Utilities.formatDate(d, Session.getScriptTimeZone(), 'yyyy-MM-dd') : str_(d);
      [cu, cu2].forEach(c => { const u = c >= 0 ? driveId_(r[c]) : ''; if (n && u && !byFile[u]) byFile[u] = n; }); }); }
  // ربط الملف بفاتورته: «تفاصيل الفواتير» ثم رابط InvFileUrl ثم اسم الملف «الرقم الضريبي-InvID» (ملفات اعتُمدت قبل «تفاصيل الفواتير»)
  const invOf = f => { const a = byFile[f.getId()]; if (a) return a; const m = /^(?:\d{15}|بدون)-(\d+)(?:\.[^.]+)?$/.exec(str_(f.getName()).trim()); const n = m ? Number(m[1]) : 0; return n && rows[n] ? n : 0; };
  const done = {}, qs = {}, out = { ok: true, fi: 1, moved: 0, noDates: 0, unknown: 0, back: 0, left: 0, folders: [] }; let nd = null;
  // ما نُقل سابقًا إلى NoDates يُعاد إلى مجلد الوجهة ليُصنَّف من جديد (بعض الملفات نُقلت خطأً لأن فاتورتها لم تُعرف)
  [S.sf, S.df].forEach(par => { if (!par) return; const fi = par.getFoldersByName(NODATE_FOLDER); while (fi.hasNext()) { const d = fi.next(), xs = [], it2 = d.getFiles(); while (it2.hasNext()) xs.push(it2.next());
    xs.forEach(f => { if (Date.now() - t0 > ms) { out.left++; return; } const n = invOf(f); if (n && !qName_(dates[n] || '')) return; f.moveTo(S.df); out.back++; }); } }); // فاتورة بلا تاريخ تبقى فيه
  const all = [], it = S.df.getFiles(); while (it.hasNext()) all.push(it.next()); // نجمعها أولًا: النقل أثناء التصفح قد يتخطى ملفات
  for (const f of all) {
    if (Date.now() - t0 > ms) { out.left++; continue; } // حد وقت الدفعة: الباقي في الدفعة التالية
    const n = invOf(f);
    if (!n) { out.unknown++; continue; } // ملف لا تُعرف فاتورته: يبقى مكانه في مجلد الوجهة ولا يُنقل أبدًا
    const q = qName_(dates[n] || '');
    if (q) { if (!qs[q]) { qs[q] = subFolder_(S.df, q).f; out.folders.push(q); } f.moveTo(qs[q]); out.moved++; invFileSet_(ss, rows[n], q + '/' + f.getName(), f.getUrl(), fc); done[n] = 1; }
    else { if (!nd) nd = subFolder_(S.sf || S.df, NODATE_FOLDER).f; f.moveTo(nd); out.noDates++; invFileSet_(ss, rows[n], NODATE_FOLDER + '/' + f.getName(), f.getUrl(), fc); done[n] = 1; } // فاتورة بلا تاريخ
  }
  // تعبئة عمودي الملف في InvoiceT للفواتير التي ملفها في مجلد ربع ولم يُكتب مكانه بعد
  out.filled = 0; const ih = iv.length ? iv[0].map(str_) : [], cf = hIdx_(ih, INV_FILE_COL), ci2 = hIdx_(ih, 'InvID');
  const empty = {}; if (iv.length) iv.slice(1).forEach(r => { const n = Number(str_(r[ci2])); if (n && (cf < 0 || !str_(r[cf]))) empty[n] = 1; });
  Object.keys(byFile).forEach(fid => { const n = byFile[fid]; if (!empty[n] || done[n] || !rows[n]) return; if (Date.now() - t0 > ms) { out.left++; return; }
    let f = null; try { f = DriveApp.getFileById(fid); if (f.isTrashed()) f = null; } catch (e) { f = null; }
    if (!f) { invFileSet_(ss, rows[n], 'لا يوجد ملف', '', fc); return; } // يُكتب مرة واحدة فلا يُعاد فحصه في كل ترتيب
    const p = parentOf_(f), pn = p && p.getId() !== S.df.getId() ? p.getName() + '/' : ''; invFileSet_(ss, rows[n], pn + f.getName(), f.getUrl(), fc); out.filled++; });
  out.where = S.sf ? 'مجلد المصدر' : 'مجلد الوجهة';
  out.msg = (out.back ? 'أُعيد ' + out.back + ' ملف من مجلد ' + NODATE_FOLDER + ' إلى مجلد الوجهة. ' : '') + (out.moved || out.noDates ? 'نُقل ' + out.moved + ' ملف إلى مجلدات الأرباع' + (out.folders.length ? ' (' + out.folders.sort().join('، ') + ')' : '') + (out.noDates ? '، و' + out.noDates + ' ملف بلا تاريخ إلى مجلد ' + NODATE_FOLDER + ' داخل ' + out.where : '') : 'لا توجد ملفات خارج مجلدات الأرباع في مجلد الوجهة') + (out.filled ? '. وكُتب مكان ' + out.filled + ' ملف ورابطه في InvoiceT' : '') + (out.unknown ? '. و' + out.unknown + ' ملف لم تُعرف فاتورته فبقي مكانه في مجلد الوجهة' : '') + (out.left ? '. بقي ' + out.left + ' للدفعة التالية' : '');
  return out;
}
function organizeFolders() { // دفعات قصيرة، ويُفك القفل بينها حتى لا يتوقف الاعتماد عند المستخدمين الآخرين
  const ui = SpreadsheetApp.getUi(), lock = LockService.getScriptLock(), t0 = Date.now(), tot = { moved: 0, noDates: 0, filled: 0, back: 0 }; let r = null;
  do { if (!lock.tryLock(30000)) { ui.alert('الإقرار مشغول الآن، أعد المحاولة بعد لحظات'); return; }
    try { r = fiOrganize_(SpreadsheetApp.getActiveSpreadsheet()); } finally { lock.releaseLock(); }
    if (!r.ok) { ui.alert('ترتيب مجلد الوجهة', r.error, ui.ButtonSet.OK); return; } ['moved', 'noDates', 'filled', 'back'].forEach(k => { tot[k] += r[k] || 0; }); Utilities.sleep(300);
  } while (r.left && Date.now() - t0 < 280000);
  ui.alert('ترتيب مجلد الوجهة', (tot.back ? 'أُعيد ' + tot.back + ' ملف من ' + NODATE_FOLDER + ' إلى مجلد الوجهة. ' : '') + 'نُقل ' + tot.moved + ' ملف إلى مجلدات الأرباع، و' + tot.noDates + ' ملف بلا تاريخ إلى ' + NODATE_FOLDER + '، وكُتب مكان ' + tot.filled + ' ملف في InvoiceT' + (r.unknown ? '. و' + r.unknown + ' ملف لم تُعرف فاتورته فبقي مكانه' : '') + (r.left ? '. بقي ' + r.left + ': شغّل الترتيب مرة أخرى' : ''), ui.ButtonSet.OK); }
function rejFolder_(sf) { const it = sf.getFoldersByName(REJ_FOLDER); return it.hasNext() ? it.next() : sf.createFolder(REJ_FOLDER); }
function fiReject_(ss, b) {
  const S = fiState_(ss, true); if (!S.st.src.ok) return { ok: false, fi: 1, code: 'folders', state: S.st, error: 'مجلد المصدر غير موجود' };
  const rf = rejFolder_(S.sf), parts = Number(b.parts) || 1;
  if (parts > 1) {
    if (!b.b64) return { ok: false, fi: 1, error: 'ملف الفاتورة غير محفوظ في المتصفح' };
    const base = String(b.name || 'فاتورة').replace(/\.[a-z0-9]{2,5}$/i, '');
    rf.createFile(Utilities.newBlob(Utilities.base64Decode(String(b.b64)), 'application/pdf', base + ' - فاتورة ' + (Number(b.part) || 1) + ' من ' + parts + '.pdf'));
    return { ok: true, fi: 1 };
  }
  const f = srcFile_(b.srcId, S.sf); if (!f) return { ok: true, fi: 1, gone: true };
  if (f.isTrashed()) f.setTrashed(false);
  f.moveTo(rf); return { ok: true, fi: 1 };
}
function fiDone_(ss, b) {
  const S = fiState_(ss, true); if (!S.st.src.ok) return { ok: false, fi: 1, code: 'folders', state: S.st, error: 'مجلد المصدر غير موجود' };
  const f = srcFile_(b.srcId, S.sf); if (f && !f.isTrashed()) f.setTrashed(true);
  return { ok: true, fi: 1 };
}
// تراجع عن اعتماد فاتورة: تُحذف النسخة، ويُعاد الملف المصدر، ويُعاد الرقم إن كان آخر رقم أُعطي
function fiUndo_(ss, b, who) {
  const det = detSheet_(ss), o = detRow_(det, str_(b.id)), P = PropertiesService.getScriptProperties();
  if (!o && b.keep) { // اعتُمدت قبل «تفاصيل الفواتير»: نجد صفها في InvoiceT عبر الأرشيف أو رقمها التسلسلي ونحذفه
    const fid = driveId_(b.url || ''); if (fid) { try { DriveApp.getFileById(fid).setTrashed(true); } catch (e) { } }
    const r = commit_(ss, [Object.assign({}, b.inv || {}, { id: str_(b.id), Serial: Number(b.serial) || '', Deleted: true, DeleteReason: b.why || '' })], who || '')[0] || {};
    if (b.restore) srcBack_(ss, b);
    return { ok: true, fi: 1, invId: r.invId || '', kept: !!r.kept, note: r.note || '' };
  }
  if (o) {
    const fid = driveId_(o.r[DC.url]); if (fid) { try { DriveApp.getFileById(fid).setTrashed(true); } catch (e) { } }
    if (b.keep) { // حذف فاتورة اعتُمدت سابقًا: تُحذف من InvoiceT ومن مجلد الوجهة، ويبقى رقمها محجوزًا في «تفاصيل الفواتير»
      const r = commit_(ss, [{ id: str_(b.id), Deleted: true, DeleteReason: b.why || '' }], who || '')[0] || {};
      det.getRange(o.row, DC.url + 1).setValue(''); det.getRange(o.row, 1, 1, DET_HEAD.length).setBackground(null);
      if (b.restore) srcBack_(ss, b);
      return { ok: true, fi: 1, invId: r.invId || '', kept: !!r.kept, note: r.note || '' };
    }
    // تراجع فوري بعد الاعتماد: يُحذف صفها من InvoiceT ومن التفاصيل، ويُعاد الرقم إن كان آخر رقم أُعطي
    const inv = Number(str_(o.r[DC.inv])), invSh = sheet_(ss, 'InvoiceT');
    if (inv && invSh) { const v = values_(invSh), h = v[0].map(str_), ci = hIdx_(h, 'InvID'), ce = hIdx_(h, 'EnteredBy');
      for (let i = v.length - 1; i > 0; i--) if (Number(str_(v[i][ci])) === inv && /^application/.test(str_(v[i][ce]))) { invSh.deleteRow(i + 1); break; } }
    const s = Number(str_(o.r[DC.ser])); if (s && Number(P.getProperty(FI_LAST) || 0) === s) P.setProperty(FI_LAST, String(s - 1));
    det.deleteRow(o.row);
  }
  if (b.keep && !b.restore) return { ok: true, fi: 1 };
  srcBack_(ss, b);
  return { ok: true, fi: 1 };
}
// سحب فاتورة من الإقرار لإعادة رفعها، أو تراجع فوري: يُعاد ملفها المصدر من سلة Drive
function srcBack_(ss, b) { if (!b.srcId) return; try { const sf = fiState_(ss, true).sf, f = sf ? srcFile_(b.srcId, sf) : null; if (f && f.isTrashed()) f.setTrashed(false); } catch (e) { } }
// تشغيل مرة واحدة من المحرر بعد لصق الكود: يطلب صلاحية Google Drive التي يحتاجها «رفع جديد»
function authorizeDrive() { DriveApp.getRootFolder().getName(); Logger.log('تمت الموافقة على صلاحية Drive ✓'); }
function showFolders() {
  const ui = SpreadsheetApp.getUi(), S = fiState_(SpreadsheetApp.getActiveSpreadsheet()).st;
  const line = (t, x) => t + ': ' + (x.set ? (x.ok ? x.name + ' ✓' : (x.name || '') + ' ✗ غير موجود أو لا يمكن الوصول إليه') : 'لم يُحدد بعد');
  let next = '';
  try { const bk = fiState_(SpreadsheetApp.getActiveSpreadsheet()).bk; if (bk) next = '\nالرقم التالي (InvID): ' + (Math.max(serialMax_(bk), expMax_(bk, true)) + 1); } catch (e) { next = '\n' + (e && e.message || e); }
  ui.alert('رفع جديد', [line(CFG_SRC, S.src), line(CFG_DST, S.dst), line(CFG_EXP, S.exp)].join('\n') + next + '\n\nتعديل المجلدات يكون من زر «⚙️» بجانب «رفع جديد» في التطبيق.', ui.ButtonSet.OK);
}
