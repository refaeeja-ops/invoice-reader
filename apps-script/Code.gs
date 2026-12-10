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

// رقم نسخة هذا الكود: التطبيق يقارنه بما يحتاجه، فإن كان أقدم يوقف الرفع والدمج ويطلب لصق Code.gs الجديد ونشر New version
const CODE_VER = 20261227;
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
    .addItem('✔ تصحيح صفوف التطبيق في InvoiceT (المراجعة TRUE و EnteredBy)', 'fixAppRows')
    .addItem('⬇ تحديث SuppliersT و ProductsT و SupplierProductT من ExpensesT', 'refSync2Menu')
    .addSeparator()
    .addItem('القراءة السحابية: وضع مفتاح Gemini المجاني', 'setAiKey')
    .addItem('القراءة السحابية: اختبار المفتاح', 'testAiKey')
    .addItem('القراءة السحابية: إيقاف', 'removeAiKey')
    .addSeparator()
    .addItem('رفع جديد: عرض المجلدات والرقم التالي', 'showFolders')
    .addItem('🧹 حذف فواتير «نموذج الفواتير» القديمة (بعد نسخة احتياطية)', 'clearOldInvoices')
    .addItem('ترتيب مجلد الوجهة حسب الأرباع (QN-YYYY)', 'organizeFolders')
    .addItem('إغلاق الدورة: عرض آخر دمج ونسخة احتياطية', 'cyShowMenu')
    .addItem('🔒 كلمة مرور إعدادات التطبيق', 'setSettingsPw')
    .addItem('⏱ تفعيل الرفع في الخلفية (مرة واحدة)', 'enableBgUpload')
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
const DET_HEAD = ['InvID', 'معرّف التطبيق', 'الملف', 'التسلسلي', 'ملف الوجهة', 'مشابهة للفاتورة', 'الحالة', 'بواسطة', 'آخر تحديث', 'الاسم في الفاتورة'];
const DC = { inv: 0, id: 1, file: 2, ser: 3, url: 4, dup: 5, st: 6, who: 7, at: 8, nm: 9 }; // nm: اسم المورد كما كُتب في الفاتورة إذا اختلف عن اسمه المسجل في SuppliersT
function detSheet_(ss) {
  let sh = sheet_(ss, DET_SHEET);
  if (!sh) { sh = ss.insertSheet(DET_SHEET); sh.getRange(1, 1, 1, DET_HEAD.length).setValues([DET_HEAD]).setFontWeight('bold'); sh.setFrozenRows(1); if (sh.setRightToLeft) sh.setRightToLeft(true); }
  else if (sh.getMaxColumns() < DET_HEAD.length || !str_(sh.getRange(1, DET_HEAD.length).getValue())) { if (sh.getMaxColumns() < DET_HEAD.length) sh.insertColumnsAfter(sh.getMaxColumns(), DET_HEAD.length - sh.getMaxColumns()); sh.getRange(1, DET_HEAD.length).setValue(DET_HEAD[DET_HEAD.length - 1]).setFontWeight('bold'); } // عمود «الاسم في الفاتورة» في ورقة قديمة
  return sh;
}
function detRow_(det, id, v, tag) { v = v || values_(det); for (let i = v.length - 1; i >= 1; i--) if (str_(v[i][DC.id]) === id) { if (tag && !str_(v[i][DC.st]).endsWith(tag)) return null; return { row: i + 1, r: v[i] }; } return null; }
// صفوف «تفاصيل الفواتير» التي تخص الملف النهائي الحالي فقط: حالتها تنتهي بعلامة الملف (تغيير الرابط في الإعدادات لا يخلط أرقام ملفين)
const tagOf_ = B => B ? '@' + B.getId().slice(-6) : '';
function detByInv_(ss, invId) { const det = sheet_(ss, DET_SHEET); if (!det) return null; const v = values_(det); for (let i = v.length - 1; i >= 1; i--) if (idEq_(v[i][DC.inv], invId)) return { row: i + 1, r: v[i] }; return null; }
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
function reqMiss_(d, loose) {
  const m = [], n = v => { const x = Number(String(v == null ? '' : v).replace(/,/g, '')); return v === '' || v == null || !isFinite(x) ? null : x; };
  const t = n(d.Total), v = n(d.Vat), vat = vatDigits_(d.VATID);
  if (!str_(d.InvoiceNo)) m.push('رقم الفاتورة');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(str_(d.Date)) || isNaN(new Date(str_(d.Date) + 'T00:00:00').getTime())) m.push('تاريخ الفاتورة');
  if (!(t > 0)) m.push('مبلغ الفاتورة');
  if (!(v > 0)) m.push('مبلغ الضريبة'); else if (t > 0 && v >= t) m.push('مبلغ الضريبة (أكبر من مبلغ الفاتورة أو يساويه)');
  if (!str_(d.Vendor)) m.push('اسم المورد');
  if (vat && BLOCKED_VAT_.indexOf(Number(vat.slice(0, 10))) >= 0) m.push('الرقم الضريبي للمورد (' + vat + ' رقمنا كمشترٍ وليس رقم المورد)');
  else if (!(loose ? /^3\d{9}$/.test(vat) || /^3\d{13}3$/.test(vat) : /^3\d{13}3$/.test(vat)) || vatShort_(vat) === null) m.push('الرقم الضريبي للمورد');
  return m;
}
// قفزة الأرقام الجديدة لـ SupID و ProductID = 100 بدل 1، حتى لا يتعارض رقم يضيفه التطبيق مع رقم يضيفه AppSheet في نفس الوقت (قرار المستخدم 10 ديسمبر)
const ID_JUMP_ = 100;
// أكبر رقم في عمود (يُقرأ من الورقة لحظة الكتابة داخل القفل، لا من نسخة محفوظة)
function maxIdLive_(sh, c0) { const n = sh.getLastRow() - 1; if (n < 1 || c0 < 0) return 0; return sh.getRange(2, c0 + 1, n, 1).getValues().reduce((m, r) => Math.max(m, Number(str_(r[0])) || 0), 0); }
// AppSheet يكتب في InvoiceT بلا قفل السكربت: قبل تعديل صف أو حذفه نتأكد أن رقم InvID ما زال في الصف نفسه، وإلا نتوقف دون كتابة (يُعاد المحاولة لاحقًا)
function rowGuard_(sh, col0, id, row) {
  if (!row || col0 < 0) return;
  if (!idEq_(sh.getRange(row, col0 + 1).getValue(), id)) throw Object.assign(new Error('تغيّرت ورقة InvoiceT أثناء الحفظ (تعديل من AppSheet؟)، فلم يُكتب شيء. أعد المحاولة بعد لحظات'), { code: 'moved' });
}
function commit_(ss, list, who, opt) {
  opt = opt || {};
  // opt.book: الملف النهائي (ExpensesT أو نسخته) الذي يكتب فيه التطبيق مباشرة (قرار المستخدم 9 ديسمبر). لا تُضاف فيه أعمدة جديدة أبدًا
  const B = opt.book && opt.book.getId() !== ss.getId() ? opt.book : null, tag = tagOf_(B), bk = B || ss;
  const invSh = sheet_(bk, 'InvoiceT'), supSh = sheet_(bk, 'SuppliersT');
  if (!invSh || !supSh) throw new Error('لم أجد ورقة InvoiceT أو SuppliersT في «' + bk.getName() + '»');
  const det = detSheet_(ss), dv = opt.dv || values_(det), now = new Date(); // opt.dv/iv/sv/arch: جداول قرأها المستدعي (تفادي قراءتها مرة أخرى)
  // الموردون: المطابقة بالرقم الضريبي المختصر، والجديد برقم Max(SupID)+100 (يُقرأ الأكبر من الورقة لحظة الإضافة)
  const sv = opt.sv && opt.sv.length ? opt.sv : values_(supSh), sh = sv[0].map(str_);
  if (B) { const m = ['SupID', 'SupfName', 'VATID'].filter(n => hIdx_(sh, n) < 0); if (m.length) throw new Error('أعمدة ناقصة في SuppliersT بالملف النهائي: ' + m.join('، ')); }
  else ['SupID', 'SupfName', 'VATID', 'Active', 'EnteredBy'].forEach(n => { if (hIdx_(sh, n) < 0) ensureCol_(supSh, sh, n); });
  const S = n => hIdx_(sh, n), supByVat = {}; let maxSup = 0, maxSupLive = 0;
  sv.slice(1).forEach(r => { const id = Number(r[S('SupID')]); if (id > maxSup) maxSup = id; const n = vatShort_(r[S('VATID')]); if (n !== null && supByVat[n] === undefined) supByVat[n] = r[S('SupID')]; });
  // InvoiceT
  const iv = opt.iv && opt.iv.length ? opt.iv : values_(invSh), ih = iv[0].map(str_);
  if (B) { const m = ['InvID', 'InvoiceNo', 'SupID', 'InvDate', 'Invamount', 'InvVat'].filter(n => hIdx_(ih, n) < 0); if (m.length) throw new Error('أعمدة ناقصة في InvoiceT بالملف النهائي: ' + m.join('، ')); }
  else ['InvID', 'InvoiceNo', 'SupID', 'InvDate', 'Invamount', 'InvVat', 'Paymethod', 'EnteredBy', 'InvNote', 'RevDate', 'VATID', 'ProjectID', INV_VER_COL, INV_FILE_COL, INV_URL_COL, INV_UP_COL].forEach(n => { if (hIdx_(ih, n) < 0) ensureCol_(invSh, ih, n); });
  const I = n => hIdx_(ih, n), PD = hIdx_(ih, 'Product') >= 0 ? hIdx_(ih, 'Product') : hIdx_(ih, 'ProductID');
  const PT = I('Paymethod'); // طريقة الدفع: عمود Paymethod (قرار المستخدم 9 ديسمبر، بدل PayType)
  // الأرقام نصوص (صيغة AppSheet مثل 3095-A7): المفتاح بالأحرف الكبيرة
  const rowById = {}, existing = {}, K = v => idS_(v).toUpperCase();
  iv.slice(1).forEach((r, k) => { const id = idS_(r[I('InvID')]); if (idOk_(id)) rowById[K(id)] = k + 2; if (str_(r[I('InvoiceNo')])) existing[str_(r[I('SupID')]) + '|' + invKey_(r[I('InvoiceNo')])] = id; });
  const rowOf = n => idOk_(n) ? rowById[K(n)] || 0 : 0;
  const fromApp = r => /^application/i.test(str_(r[I('EnteredBy')]));
  // صف الفاتورة نفسها (لا صف فاتورة أخرى): ملاحظاته تحمل معرّف التطبيق (هكذا كتبها النسخ من الأرشيف)، أو نفس المورد ونفس الرقم
  const mine = (n, id, key) => { const r = rowOf(n) ? iv[rowOf(n) - 1] : null; return !!r && (str_(r[I('InvNote')]).split(' | ').indexOf(id) >= 0 || idEq_(existing[key], n)); };
  let arch = null;
  const out = [], lines = [], supLines = [];
  const delRow = ir => { rowGuard_(invSh, I('InvID'), iv[ir - 1][I('InvID')], ir); invSh.deleteRow(ir); iv.splice(ir - 1, 1); Object.keys(rowById).forEach(k => { if (rowById[k] === ir) delete rowById[k]; else if (rowById[k] > ir) rowById[k]--; }); };
  (list || []).forEach(d => {
    const id = str_(d.id); if (!id) return;
    const dr = detRow_(det, id, dv, tag); let invId = dr ? idS_(dr.r[DC.inv]) : '', ir = rowOf(invId);
    const vat = vatDigits_(d.VATID), sk = vatShort_(vat), no = str_(d.InvoiceNo);
    let sup = sk !== null ? supByVat[sk] : undefined; const key0 = sup !== undefined && sup !== '' ? str_(sup) + '|' + invKey_(no) : '';
    // اعتُمدت قبل الحفظ المباشر (لا صف لها في «تفاصيل الفواتير»): نبحث عن صفها عبر الأرشيف، ثم برقمها التسلسلي
    if (idOk_(opt.own) && rowOf(opt.own) && !idEq_(invId, opt.own)) { invId = idS_(opt.own); ir = rowOf(opt.own); } // تعديل: صفها نفسه (تحقق منه fiApprove_)
    else if (!dr && !B) {
      if (arch === null) arch = opt.arch || archLinks_(ss);
      const a = arch[id], sr = idS_(d.Serial);
      if (a && mine(a, id, key0)) { invId = idS_(a); ir = rowOf(a); }
      else if (idOk_(sr) && mine(sr, id, key0)) { invId = sr; ir = rowOf(sr); }
    }
    const detPut = (st, row) => { // صف «تفاصيل الفواتير»
      const keep = (k, v) => v !== undefined && v !== null ? v : dr ? dr.r[k] : '';
      if (row) row[DC.st] = str_(row[DC.st]) + tag; st = st + tag;
      const drow = row || [invId, id, keep(DC.file, d.File === undefined ? undefined : safe_(d.File)), keep(DC.ser, d.Serial), keep(DC.url, d.Url), keep(DC.dup, d.Dup), st, who, now, keep(DC.nm, d.InvName === undefined ? undefined : safe_(str_(d.InvName)))];
      const txt = n => { det.getRange(n, DC.inv + 1).setNumberFormat('@'); det.getRange(n, DC.ser + 1).setNumberFormat('@'); }; // InvID نص (مثل 3095-12 لا يُقرأ تاريخًا)
      if (dr) { txt(dr.row); det.getRange(dr.row, 1, 1, DET_HEAD.length).setValues([drow]); dv[dr.row - 1] = drow; return dr.row; }
      const n = Math.max(det.getLastRow(), 1) + 1; txt(n); det.getRange(n, 1, 1, DET_HEAD.length).setValues([drow]); dv.push(drow); return n;
    };
    const why = d.DeleteReason ? ': ' + safe_(String(d.DeleteReason).slice(0, 300)) : '';
    if (d.Deleted) { // حذف فاتورة نُقلت سابقًا: يُحذف صفها من InvoiceT، ويبقى رقمها محجوزًا في التفاصيل
      if (!invId) { if (dr) det.getRange(dr.row, DC.st + 1, 1, 3).setValues([['محذوفة' + why + tag, who, now]]); out.push({ id, gone: true }); return; }
      if (ir && !(B ? !!dr : fromApp(iv[ir - 1]))) { // صف لم يُدخله التطبيق: لا نحذفه، ونخبر المستخدم
        const row = detPut('محذوفة في التطبيق، وصفها باقٍ في InvoiceT' + why);
        out.push({ id, invId, kept: true, row, note: 'InvID ' + idTxt_(invId) + ' لم يُدخلها التطبيق فلم تُحذف من InvoiceT: احذفها يدويًا إن أردت' });
        lines.push(['فاتورة محذوفة', 'InvID ' + invId + ' حُذفت في التطبيق وبقي صفها في InvoiceT (لم يُدخله التطبيق)']); return;
      }
      if (ir) delRow(ir);
      const row = detPut('محذوفة' + why, dr ? null : [invId, id, safe_(d.File), d.Serial || '', '', '', 'محذوفة' + why, who, now, '']);
      out.push({ id, invId, deleted: !!ir, removed: true, row }); lines.push(['فاتورة محذوفة', 'InvID ' + invId + (ir ? ' حُذفت من InvoiceT' : ' لم تكن في InvoiceT') + (d.DeleteReason ? ' (' + d.DeleteReason + ')' : '')]); return;
    }
    if (!d.Verified) { // أُلغي اعتمادها في التطبيق: تبقى في InvoiceT بحالة «قيد المراجعة» حتى تُعتمد من جديد
      if (ir && I(INV_VER_COL) >= 0) { invSh.getRange(ir, I(INV_VER_COL) + 1).setValue(HELD_TXT_); iv[ir - 1][I(INV_VER_COL)] = HELD_TXT_; out.push({ id, invId, held: true }); }
      else out.push({ id, wait: true, skipped: 'غير معتمدة: تُنقل عند اعتمادها' });
      return;
    }
    const miss = reqMiss_(d, opt.loose); if (miss.length) { out.push({ id, skipped: 'بيانات أساسية ناقصة: ' + miss.join('، ') }); return; }
    if (sk === null) { const bl = vat && BLOCKED_VAT_.indexOf(Number(vat.slice(0, 10))) >= 0; out.push({ id, skipped: bl ? 'الرقم الضريبي ' + vat + ' ليس رقم المورد (رقمنا كمشترٍ)' : 'رقم ضريبي غير صالح «' + (vat || 'فارغ') + '»' }); return; }
    if (sup === undefined || sup === '') {
      if (!maxSupLive) { maxSup = Math.max(maxSup, maxIdLive_(supSh, S('SupID'))); maxSupLive = 1; } sup = (maxSup += ID_JUMP_); const row = sh.map(() => '');
      const sp = (n, v) => { if (S(n) >= 0) row[S(n)] = v; };
      sp('SupID', sup); sp('SupfName', str_(d.Vendor) || 'مورد بدون اسم'); sp('VATID', sk); sp('Active', true); sp('EnteredBy', B ? who : 'by application >> ' + who); if (B) sp('RegDate', now);
      const r0 = supSh.getLastRow() + 1; supSh.getRange(r0, S('VATID') + 1).setNumberFormat('0'); supSh.getRange(r0, 1, 1, sh.length).setValues([row]);
      supByVat[sk] = sup; supLines.push(['مورد جديد', 'SupID ' + sup + ': ' + row[S('SupfName')] + ' | ' + sk]);
    }
    const key = str_(sup) + '|' + invKey_(no);
    // التكرار: فاتورة أخرى بنفس المورد ونفس الرقم (عند الإضافة وعند التحديث أيضًا)
    const oldKey = ir ? str_(iv[ir - 1][I('SupID')]) + '|' + invKey_(iv[ir - 1][I('InvoiceNo')]) : ''; // تحديث لم يغيّر المورد ولا الرقم: لا فحص
    if (idOk_(existing[key]) && !idEq_(existing[key], invId) && key !== oldKey) { out.push({ id, dup: true, invId: existing[key], skipped: 'موجودة مسبقًا في الإقرار (InvID ' + idTxt_(existing[key]) + ')' }); return; }
    const date = d.Date && /^\d{4}-\d{2}-\d{2}$/.test(d.Date) ? new Date(d.Date + 'T00:00:00') : safe_(d.Date), pj = str_(d.Project);
    const sent = d.Sent && typeof d.Sent === 'object' ? d.Sent : null, same = k => !!sent && String(sent[k] == null ? '' : sent[k]) === String(d[k] == null ? '' : d[k]);
    // الحقول التي يمكن تعديلها في الإقرار: عند التحديث لا نكتبها إن لم تتغير في التطبيق منذ آخر نقل
    const put = (row, upd) => {
      const w = (n, v) => { const c = I(n); if (c >= 0) row[c] = v; }; // يُكتب العمود الموجود فقط
      w('InvoiceNo', no); w('SupID', sup); w('InvDate', date); w('Invamount', num_(d.Total)); w('InvVat', num_(d.Vat));
      if ((!upd || !same('Payment')) && PT >= 0) row[PT] = safe_(d.Payment);
      if (!upd || !same('Note')) w('InvNote', safe_(d.Note));
      if (!upd || !same('Project')) w('ProjectID', /^\d+$/.test(pj) ? Number(pj) : safe_(pj));
      w('RevDate', now); if (!B) { w('VATID', vat); w(INV_VER_COL, 'مدقق'); }
      { // مثل صفوف AppSheet (في «نموذج الفواتير» أيضًا، قرار المستخدم 10 ديسمبر): الحالة والمراجعة TRUE، وتاريخ الإدخال، و«سداد فوري» يُكتب مبلغه وتاريخه في الدفع
        w('InvStatus', true); w('InvRevstatus', true); if (!upd || !str_(row[I('InvEnteryDate')])) w('InvEnteryDate', now);
        if (str_(d.Payment) === 'سداد فوري' && (!upd || !same('Payment'))) { w('PAyAmount', num_(d.Total)); w('PayDate', date); } }
      if (d.Url !== undefined) { w(INV_FILE_COL, d.File ? safe_((d.Folder ? d.Folder + '/' : '') + d.File) : ''); w(INV_URL_COL, /^https:\/\//.test(str_(d.Url)) ? str_(d.Url) : ''); } // مكان ملف الفاتورة ورابطه
      if (PD >= 0 && d.Product !== undefined && d.Product !== '' && (!upd || !same('Product'))) row[PD] = Number(d.Product) || d.Product;
    };
    const fmt = rowNo => { invSh.getRange(rowNo, I('InvoiceNo') + 1).setNumberFormat('@'); if (I('VATID') >= 0) invSh.getRange(rowNo, I('VATID') + 1).setNumberFormat('@');
      ['Invamount', 'InvVat'].forEach(n => { if (I(n) >= 0) invSh.getRange(rowNo, I(n) + 1).setNumberFormat('#,##0.00'); }); }; // فاصلة الآلاف ورقمان عشريان
    let nid, rowNo;
    if (ir) { // تحديث: تُكتب الخانات التي تغيّرت فقط (لا تُمس المعادلات ولا الأعمدة الأخرى)
      nid = invId; rowNo = ir; rowGuard_(invSh, I('InvID'), nid, ir); const old = iv[ir - 1], row = old.slice(); while (row.length < ih.length) row.push(''); put(row, true);
      const nf = {}; nf[I('InvoiceNo')] = '@'; if (I('VATID') >= 0) nf[I('VATID')] = '@'; ['Invamount', 'InvVat'].forEach(n => { if (I(n) >= 0) nf[I(n)] = '#,##0.00'; });
      row.forEach((v, c) => { const o = old[c] === undefined ? '' : old[c]; const ch = v instanceof Date && o instanceof Date ? v.getTime() !== o.getTime() : v !== o;
        if (ch) { const rg = invSh.getRange(rowNo, c + 1); if (nf[c]) rg.setNumberFormat(nf[c]); rg.setValue(v); } });
      iv[ir - 1] = row; Object.keys(existing).forEach(k => { if (idEq_(existing[k], nid)) delete existing[k]; }); existing[key] = nid;
    } else {
      // InvID بصيغة AppSheet، من عمود InvID كما هو الآن في الورقة (AppSheet يكتب فيها أيضًا). رقم حسبه الخادم قبل قليل (opt.serialOk) يُقبل إن بقي صالحًا
      nid = asNewId_(invIdCol_(invSh), opt.serialOk ? d.Serial : '');
      const row = ih.map(() => ''); row[I('InvID')] = nid; if (I('EnteredBy') >= 0) row[I('EnteredBy')] = appBy_(who); put(row, false); // «Application - البريد» (قرار المستخدم 10 ديسمبر)
      if (I(INV_UP_COL) >= 0) row[I(INV_UP_COL)] = now; // وقت الرفع إلى الإقرار: يُكتب مرة واحدة عند إنشاء السجل
      rowNo = invSh.getLastRow() + 1; fmt(rowNo); invSh.getRange(rowNo, I('InvID') + 1).setNumberFormat('@'); if (I(INV_UP_COL) >= 0) invSh.getRange(rowNo, I(INV_UP_COL) + 1).setNumberFormat('yyyy-mm-dd hh:mm'); invSh.getRange(rowNo, 1, 1, ih.length).setValues([row]); SpreadsheetApp.flush(); rowGuard_(invSh, I('InvID'), nid, rowNo); iv.push(row); rowById[K(nid)] = rowNo; existing[key] = nid; // تحقق أن صفنا لم يكتب فوقه AppSheet في اللحظة نفسها
    }
    invId = nid; const detNo = detPut('نشطة');
    out.push({ id, invId: nid, row: detNo, invRow: rowNo, updated: !!ir });
    lines.push([ir ? 'فاتورة حُدّثت' : 'فاتورة جديدة', 'InvID ' + nid + ': فاتورة ' + no + ' | ' + (d.Vendor || '') + ' | SupID ' + sup]);
  });
  const nNew = out.filter(o => o.invId && !o.updated && !o.removed && !o.kept && !o.held && !o.dup).length;
  if (lines.length || supLines.length) log_(ss, supLines.concat(lines), nNew, supLines.length);
  if (B && supLines.length) supUncache_(B);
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
// وإن لم يوجد يُضاف مورد جديد برقم Max(SupID)+100.
const APP_COPY_COL = 'InvID في InvoiceT';
const hIdx_ = (head, name) => head.findIndex(h => h.toLowerCase().replace(/\s/g, '') === name.toLowerCase().replace(/\s/g, ''));
function copyAppToInvoiceT() {
  const ui = SpreadsheetApp.getUi(), lock = LockService.getScriptLock(); lock.waitLock(20000);
  try { const r = copyApp_(SpreadsheetApp.getActiveSpreadsheet()); ui.alert('نسخ فواتير التطبيق إلى InvoiceT', r.msg, ui.ButtonSet.OK); }
  catch (e) { ui.alert('تعذّر النسخ: ' + (e && e.message || e)); }
  finally { lock.releaseLock(); }
}
function copyApp_(ss) {
  if (tgtSelf_(ss)) return { ok: false, msg: SELF_MSG_, error: SELF_MSG_ };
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
      sup = (maxSup += ID_JUMP_);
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
const appBy_ = who => 'Application - ' + (str_(who) || 'unknown');
// من القائمة، مرة واحدة: صفوف InvoiceT التي أدخلها التطبيق سابقًا: InvRevstatus و InvStatus = TRUE، وتاريخ الإدخال إن كان فارغًا، و EnteredBy = «Application - البريد»
// البريد من EnteredBy القديم («application >> البريد»)، وإلا من عمود «بواسطة» في «تفاصيل الفواتير». لا يُمس أي صف لم يُدخله التطبيق
function fixAppRows() {
  const ss = SpreadsheetApp.getActiveSpreadsheet(), ui = SpreadsheetApp.getUi(), sh = sheet_(ss, 'InvoiceT'), v = values_(sh); if (v.length < 2) { ui.alert('لا توجد صفوف في InvoiceT'); return; }
  const h = v[0].map(str_), c = n => hIdx_(h, n), cb = c('EnteredBy'), ci = c('InvID'); if (cb < 0 || ci < 0) { ui.alert('ينقص InvoiceT عمود EnteredBy أو InvID'); return; }
  const whoOf = {}; { const det = sheet_(ss, DET_SHEET), dv = det ? values_(det) : []; dv.slice(1).forEach(r => { const k = idS_(r[DC.inv]), w = str_(r[DC.who]); if (k && /@/.test(w)) whoOf[k] = w; }); }
  let n = 0; const set = (r, i, col, val) => { if (col >= 0 && String(r[col]) !== String(val)) { sh.getRange(i + 1, col + 1).setValue(val); return 1; } return 0; };
  v.forEach((r, i) => { if (i === 0) return; const by = str_(r[cb]); if (!/^application/i.test(by)) return; let ch = 0;
    const m = by.match(/^application\s*(?:>>|-)\s*(.*)$/i), who = (m && /@/.test(m[1]) ? m[1].trim() : '') || whoOf[idS_(r[ci])] || '';
    ch += set(r, i, cb, appBy_(who)); ch += set(r, i, c('InvRevstatus'), true); ch += set(r, i, c('InvStatus'), true);
    if (c('InvEnteryDate') >= 0 && !str_(r[c('InvEnteryDate')])) { const d = r[c('RevDate')] || r[c('Revdate')] || (c('UploadedAt') >= 0 ? r[c('UploadedAt')] : '') || new Date(); ch += set(r, i, c('InvEnteryDate'), d instanceof Date ? d : new Date()); }
    if (ch) n++; });
  ui.alert('تصحيح صفوف التطبيق', 'صُحّح ' + n + ' صف في InvoiceT (InvRevstatus و InvStatus = TRUE، و EnteredBy = «Application - البريد»، وتاريخ الإدخال الفارغ).', ui.ButtonSet.OK);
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
// ---------- InvID بنفس صيغة AppSheet (قاعدة المستخدم 10 ديسمبر): AppSheet يضيف فواتير في نفس InvoiceT بالمعادلة
// CONCATENATE(NUMBER(LEFT(INDEX(SORT(SELECT(InvoiceT[InvID], LEN([InvID]) >= 4), TRUE), 1), 4)) + 1, "-", UPPER(LEFT(UNIQUEID(), 2)))
// أي: من الأرقام التي طولها 4 خانات أو أكثر نأخذ الأكبر بترتيب النص تنازليًا، ثم أول 4 خانات كرقم + 1، ثم «-» وحرفان عشوائيان كبيران (مثل 3095-A7).
// InvID صار نصًا: المقارنة دائمًا بالنص (idEq_)، والترتيب بالرقم الذي في أوله (idNum_)
const idS_ = v => str_(v);
const idOk_ = v => { const s = idS_(v); return s !== '' && s !== '0'; };
const idEq_ = (a, b) => idOk_(a) && idS_(a).toUpperCase() === idS_(b).toUpperCase();
const idNum_ = v => { const m = /^\s*(\d+)/.exec(idS_(v)); return m ? Number(m[1]) : 0; };
// vals: كل قيم عمود InvID. يُرجع {n: الرقم التالي, top: الرقم الذي اختارته المعادلة, taken: كل الأرقام بالأحرف الكبيرة}
function asNext_(vals) {
  let top = ''; const taken = {};
  (vals || []).forEach(v => { const s = idS_(v); if (!s) return; taken[s.toUpperCase()] = 1; if (s.length >= 4 && (!top || s.toUpperCase() > top.toUpperCase())) top = s; });
  const h = top.slice(0, 4), base = /^\d+$/.test(h) ? Number(h) : 0; // NUMBER() لنص غير رقمي = فارغ (0)
  // الصيغة دائمًا XXXX-YY (قاعدة المستخدم): إن أعطت المعادلة أقل من 4 خانات (لا توجد أرقام طويلة بعد) نأخذ أكبر رقم في أول أي InvID + 1، ونكمل بالأصفار إلى 4 خانات
  let n = base + 1; if (n < 1000) { let m = 0; (vals || []).forEach(v => { const k = idNum_(v); if (k > m) m = k; }); n = Math.max(n, m + 1); }
  return { n, p: String(n).padStart(4, '0'), top, taken };
}
// الرقم الجديد كاملًا. UNIQUEID() في AppSheet حروف ست عشرية (0-9 و a-f)، فالجزء الثاني منها بأحرف كبيرة. لا يتكرر الرقم كاملًا أبدًا
function asNewId_(vals, want) {
  const x = asNext_(vals), H = '0123456789ABCDEF';
  const w = idS_(want).toUpperCase(); if (w && w.split('-')[0] === x.p && /^\d+-[0-9A-F]{2}$/.test(w) && !x.taken[w]) return w; // الرقم الذي حُسب قبل قليل ما زال صالحًا (فلا يُعاد تسمية الملف)
  for (let i = 0; i < 400; i++) { const id = x.p + '-' + H[Math.floor(Math.random() * 16)] + H[Math.floor(Math.random() * 16)]; if (!x.taken[id]) return id; }
  throw new Error('تعذّر إيجاد رقم InvID غير مستخدم للرقم ' + x.n);
}
// عمود InvID من الورقة الآن (AppSheet يكتب في نفس الورقة): يُقرأ داخل القفل لحظة الكتابة
function invIdCol_(invSh) { const h = invSh.getRange(1, 1, 1, Math.max(invSh.getLastColumn(), 1)).getValues()[0].map(str_), c = hIdx_(h, 'InvID'), lr = invSh.getLastRow();
  if (c < 0) throw new Error('لم أجد عمود InvID في ورقة InvoiceT'); return lr > 1 ? invSh.getRange(2, c + 1, lr - 1, 1).getValues().map(r => r[0]) : []; }
const invKey_ = s => normD_(str_(s)).toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '').replace(/^0+(?=.)/, '');
const dKey_ = v => v instanceof Date ? Utilities.formatDate(v, (typeof Session !== 'undefined' && Session.getScriptTimeZone()) || 'GMT', 'yyyy-MM-dd') : str_(v).slice(0, 10);
// مفتاح التكرار: المورّد + رقم الفاتورة. للمورد غير المسجل (SupID فارغ) نضيف التاريخ حتى لا تتصادم فواتير موردين مختلفين
const dupKey_ = (sup, no, date) => str_(sup) === '' ? '|' + invKey_(no) + '|' + dKey_(date) : str_(sup) + '|' + invKey_(no);

// التطبيق يطلب البيانات المرجعية: GET ?email=...&token=...&action=ref
function doGet(e) {
  const p = (e && e.parameter) || {};
  if (!auth_(p.email, p.token)) return json_({ ok: false, error: 'هذا البريد غير مسموح له أو الرمز غير صحيح' });
  const ss = SpreadsheetApp.getActiveSpreadsheet(), T = tgtTry_(ss) || ss; // البيانات المرجعية من الملف النهائي
  if (p.action === 'hashes') return json_({ ok: true, hashes: hashes_(ss) });
  if (p.action === 'sup') return json_(supVats_(T));
  if (p.action === 'zones') { const z = zonesRead_(ss); return json_({ ok: true, title: ss.getName(), zones: z.zones, deleted: z.deleted, ai: !!aiKey_() }); }
  const out = { ok: true, title: ss.getName(), sheets: {}, hashes: hashes_(ss) };
  REF_SHEETS.forEach(n => { out.sheets[n] = values_(sheet_(T, n)).map(r => r.map(v => v instanceof Date ? Utilities.formatDate(v, 'GMT', 'yyyy-MM-dd') : v)); });
  const inv = values_(sheet_(T, 'InvoiceT'));
  if (inv.length) {
    const h = inv[0].map(str_), iId = h.indexOf('InvID'), iNo = h.indexOf('InvoiceNo'), iSup = h.indexOf('SupID');
    out.sheets.InvoiceT = [['InvID', 'InvoiceNo', 'SupID']].concat(inv.slice(1).filter(r => r[iNo] !== '').map(r => [r[iId], r[iNo], r[iSup]]));
  }
  const vr = values_(sheet_(T, 'VatReport'));
  out.sheets.VatReport = vr.length ? [vr[0]] : [];
  return json_(out);
}

// تبويبات التطبيق (قراءة فقط): kind = 'decl' (InvoiceT، الأحدث أولًا، حتى 500 صف) أو 'sup' (SuppliersT)
function tabData_(ss, kind, since, stamp) {
  // النسخة المحلية في التطبيق: إن لم يتغير الملف النهائي منذ آخر تحميل (وقت آخر تعديل في Drive، ويشمل تعديلات AppSheet) لا نُرسل شيئًا
  let st = ''; try { st = DriveApp.getFileById(ss.getId()).getLastUpdated().getTime() + '|' + (kind || '') + '|' + (since || ''); } catch (e) { }
  if (stamp && st && stamp === st) return { ok: true, tab: 1, same: 1, stamp: st };
  const r = tabData0_(ss, kind, since); if (r && r.ok) r.stamp = st; return r;
}
function tabData0_(ss, kind, since) {
  const tz = Session.getScriptTimeZone(), fmt = v => v instanceof Date ? Utilities.formatDate(v, tz, Utilities.formatDate(v, tz, 'HH:mm') === '00:00' ? 'yyyy-MM-dd' : 'yyyy-MM-dd HH:mm') : v; // وقت الرفع يظهر بالساعة
  const nonEmpty = r => r.some(v => v !== '' && v != null);
  const s = values_(sheet_(ss, 'SuppliersT'));
  if (kind === 'sup') return { ok: true, tab: 1, title: ss.getName(), head: s.length ? s[0].map(str_) : [], rows: s.slice(1).filter(nonEmpty).map(r => r.map(fmt)), lists: declLists_(ss) };
  const t = values_(sheet_(ss, 'InvoiceT')); if (!t.length) return { ok: true, tab: 1, title: ss.getName(), head: [], rows: [], total: 0 };
  const h = t[0].map(str_), si = h.indexOf('SupID'), ii = h.indexOf('InvID'), names = {};
  if (s.length) { const sh = s[0].map(str_), a = sh.indexOf('SupID'), n = sh.indexOf('SupfName'); if (a >= 0 && n >= 0) s.slice(1).forEach(r => { names[str_(r[a])] = r[n]; }); }
  let rows = t.slice(1).filter(nonEmpty); const total = rows.length; let older = 0;
  // آخر 6 أشهر فقط عند الفتح (since = yyyy-MM-dd من التطبيق)، والأقدم عند الطلب. الفاتورة بلا تاريخ تُعرض دائمًا
  const di = h.indexOf('InvDate') >= 0 ? h.indexOf('InvDate') : h.indexOf('Date');
  if (since && di >= 0 && /^\d{4}-\d{2}-\d{2}$/.test(since)) rows = rows.filter(r => { const v = r[di], d = v instanceof Date ? Utilities.formatDate(v, tz, 'yyyy-MM-dd') : str_(v).slice(0, 10); if (/^\d{4}-\d{2}-\d{2}$/.test(d) && d < since) { older++; return false; } return true; });
  if (ii >= 0) rows.sort((x, y) => idNum_(y[ii]) - idNum_(x[ii]) || (idS_(y[ii]) > idS_(x[ii]) ? 1 : idS_(y[ii]) < idS_(x[ii]) ? -1 : 0)); // الأحدث أولًا (الرقم في أول InvID)
  const invNm = {}; { const det = sheet_(ss, DET_SHEET), dv = det ? values_(det) : []; dv.slice(1).forEach(r => { const k = idS_(r[DC.inv]); if (k && r.length > DC.nm && !/^محذوفة/.test(str_(r[DC.st]))) invNm[k] = str_(r[DC.nm]); }); } // آخر صف لكل InvID
  rows = rows.slice(0, 8000).map(r => { const o = r.map(fmt); if (si >= 0) { const nm = str_(names[str_(r[si])]), w = ii >= 0 ? invNm[idS_(r[ii])] || '' : ''; o.push(nm, w && nameKey_(w) !== nameKey_(nm) ? w : ''); } return o; });
  return { ok: true, tab: 1, title: ss.getName(), head: si >= 0 ? h.concat(['اسم المورد', 'الاسم في الفاتورة']) : h, rows, total, older, since: older ? since : '', lists: declLists_(ss) };
}
// قوائم المشاريع والمنتجات ومنتجات كل مورد (لتعديل المشروع والمنتج من تبويب «الإقرار»)
function declLists_(ss) {
  const rd = n => { const t = values_(sheet_(ss, n)); if (!t.length) return []; const h = t[0].map(str_); return t.slice(1).map(r => { const o = {}; h.forEach((k, i) => { if (k) o[k.toLowerCase()] = r[i]; }); return o; }); };
  const yes = v => v === true || /^(true|1|نعم)$/i.test(str_(v)), no = v => v === false || /^(false|0|لا)$/i.test(str_(v)), int = v => /^\d+$/.test(str_(v)) ? Number(str_(v)) : null;
  const projects = rd('ProjectsT').map(r => ({ id: int(r.projectid), name: str_(r.projectname), active: !('projectstatus' in r) || yes(r.projectstatus) })) // لا عمود ProjectStatus (ورقة «نموذج الفواتير»): كل المشاريع تظهر.filter(p => p.id != null);
  const all = rd('ProductsT').map(r => ({ id: int(r.productid), name: str_(r.productname), merge: int(r.mergtargetproductid) })).filter(p => p.id != null);
  const byId = {}; all.forEach(p => { byId[p.id] = p; });
  const tgt = id => { const p = byId[id]; return p && p.merge && p.merge !== id ? p.merge : id; };
  const sup = {}; rd('SupplierProductT').forEach(r => { if (no(r.active)) return; const s = int(r.supid), p = int(r.productid); if (s == null || p == null) return; const t = tgt(p); (sup[s] = sup[s] || []); if (sup[s].indexOf(t) < 0) sup[s].push(t); });
  // طرق الدفع = القيم الموجودة في عمود Paymethod في الملف النهائي، الأكثر استخدامًا أولًا، ومعها «مدين» (قرار المستخدم 9 ديسمبر)
  const cnt = {}; { const t = values_(sheet_(ss, 'InvoiceT')); if (t.length) { const c = hIdx_(t[0].map(str_), 'Paymethod'); if (c >= 0) t.slice(1).forEach(r => { const v = str_(r[c]); if (v && !/^غير محدد$/.test(v)) cnt[v] = (cnt[v] || 0) + 1; }); } }
  const pays = Object.keys(cnt).sort((a, b) => cnt[b] - cnt[a]); if (pays.indexOf('مدين') < 0) pays.push('مدين');
  return { projects, products: all.filter(p => !p.merge || p.merge === p.id).map(p => ({ id: p.id, name: p.name })), sup, pays };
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
  const d = prodData_(ss), by = who, msgs = [];
  if (!d.P.sh) return { ok: false, error: 'لا توجد ورقة ProductsT في الإقرار' };
  const dup = (name, except) => d.products.find(p => p.id !== except && prodKey_(p.name) === prodKey_(name));
  const cleanName = v => String(v == null ? '' : v).trim().replace(/\s+/g, ' ');
  const link = (s, p, a) => {
    if (!d.sups.some(x => x.id === s)) throw new Error('المورد غير موجود في SuppliersT');
    if (!d.products.some(x => x.id === p)) throw new Error('المنتج غير موجود في ProductsT');
    if (!d.L.sh) throw new Error('لا توجد ورقة SupplierProductT في الإقرار');
    const L = d.L, c = n => hIdx_(L.h, n) + 1, ex = d.links.find(x => x.s === s && x.p === p); // لا تُضاف أعمدة في الملف النهائي
    const setC = (r, n, v) => { if (c(n) > 0) L.sh.getRange(r, c(n)).setValue(v); };
    if (ex) { if (ex.a === a) throw Object.assign(new Error(a ? 'المنتج مربوط بهذا المورد مسبقًا' : 'لم يتغيّر شيء'), { dupLink: true });
      if (c('Active') < 1) throw new Error('لا يوجد عمود Active في SupplierProductT لإيقاف الربط');
      setC(ex.row, 'Active', a); setC(ex.row, 'EnteredBy', by); ex.a = a; return a ? 'أُعيد تفعيل الربط' : 'أُوقف الربط'; }
    if (!a) return 'لم يتغيّر شيء';
    const row = L.h.map(() => ''), put = (n, v) => { if (c(n) > 0) row[c(n) - 1] = v; };
    put('SupID', s); put('ProductID', p); put('Active', true); put('EnteredBy', by);
    let lid = 0; if (c('ID') > 0) { lid = L.t.slice(1).reduce((m, r) => Math.max(m, Number(str_(r[c('ID') - 1])) || 0), 0) + 1; put('ID', lid); } // رقم الربط = أكبر رقم + 1
    const at = L.sh.getLastRow() + 1; L.sh.getRange(at, 1, 1, row.length).setValues([row]); L.t.push(row); d.links.push({ s, p, a: true, row: at }); return 'رُبط المنتج بالمورد' + (lid ? ' (رقم الربط ' + lid + ')' : '');
  };
  const P = d.P, pc = n => hIdx_(P.h, n) + 1;
  if (pc('ProductID') < 1 || pc('ProductName') < 1) return { ok: false, error: 'ينقص ProductsT عمود ProductID أو ProductName' };
  try {
    if (b.op === 'add') {
      const name = cleanName(b.name); if (!name || name.length > 120) return { ok: false, error: 'اكتب اسم المنتج' };
      const h = dup(name); if (h) return { ok: false, code: 'dup', dupId: h.id, error: 'الاسم مستخدم سابقًا: «' + h.name + '» (رقم ' + h.id + ')' };
      const id = Math.max(d.products.reduce((m, p) => Math.max(m, p.id), 0), maxIdLive_(P.sh, pc('ProductID') - 1)) + ID_JUMP_, row = P.h.map(() => ''); // أكبر رقم + 100
      row[pc('ProductID') - 1] = id; row[pc('ProductName') - 1] = name; if (pc('Active') > 0) row[pc('Active') - 1] = false; if (pc('EnteredBy') > 0) row[pc('EnteredBy') - 1] = by;
      P.sh.getRange(P.sh.getLastRow() + 1, 1, 1, row.length).setValues([row]); d.products.push({ id, name, active: false });
      msgs.push('أُضيف المنتج «' + name + '» برقم ' + id);
      if (b.linkSup != null && b.linkSup !== '') msgs.push(link(Number(b.linkSup), id, true));
      SpreadsheetApp.flush(); return Object.assign(prodLists_(ss), { id, msg: msgs.join('. ') });
    }
    if (b.op === 'edit') {
      const id = Number(b.id), p = d.products.find(x => x.id === id); if (!p) return { ok: false, error: 'المنتج غير موجود في ProductsT' };
      const name = cleanName(b.name); if (!name || name.length > 120) return { ok: false, error: 'اكتب اسم المنتج' };
      const h = dup(name, id); if (h) return { ok: false, code: 'dup', dupId: h.id, error: 'الاسم مستخدم لمنتج آخر: «' + h.name + '» (رقم ' + h.id + ')' };
      P.sh.getRange(p.row, pc('ProductName')).setValue(name); if (pc('Active') > 0) P.sh.getRange(p.row, pc('Active')).setValue(!!b.active); if (pc('EnteredBy') > 0) P.sh.getRange(p.row, pc('EnteredBy')).setValue(by);
      SpreadsheetApp.flush(); return Object.assign(prodLists_(ss), { id, msg: 'حُفظ تعديل المنتج (رقمه لم يتغيّر)' });
    }
    if (b.op === 'link') {
      if (!Number(b.sup) || !Number(b.pid)) return { ok: false, error: 'اختر المورد والمنتج قبل الربط' };
      const m = link(Number(b.sup), Number(b.pid), b.active !== false);
      SpreadsheetApp.flush(); return Object.assign(prodLists_(ss), { id: Number(b.pid), msg: m });
    }
  } catch (er) { return { ok: false, code: er && er.dupLink ? 'dupLink' : '', error: String(er && er.message || er) }; }
  return { ok: false, error: 'طلب غير معروف' };
}
// تعديل مشروع أو منتج فاتورة في InvoiceT (ونفس الفاتورة في VatReport إن وُجدت) — داخل القفل
function invSet_(ss0, body, who) {
  const id = idS_(body.invId); if (!idOk_(id)) return { ok: false, error: 'رقم الفاتورة غير صحيح' };
  let ss; try { ss = tgt_(ss0); } catch (e) { return { ok: false, code: 'tgt', error: e.message }; } // التعديل في الملف النهائي (ومنه صفوف AppSheet: قرار المستخدم)
  const L = declLists_(ss), set = {};
  if ('projectId' in body) { const v = body.projectId === '' || body.projectId == null ? '' : Number(body.projectId); if (v !== '' && !L.projects.some(p => p.id === v)) return { ok: false, error: 'المشروع غير موجود في ProjectsT' }; set.project = v; }
  if ('productId' in body) { const v = body.productId === '' || body.productId == null ? '' : Number(body.productId); if (v !== '' && !L.products.some(p => p.id === v)) return { ok: false, error: 'المنتج غير موجود في ProductsT' }; set.product = v; }
  if ('paymethod' in body) { const v = String(body.paymethod == null ? '' : body.paymethod).trim(); if (v.length > 40) return { ok: false, error: 'طريقة الدفع غير صحيحة' }; set.pay = v; }
  const pjName = 'project' in set ? ((L.projects.find(p => p.id === set.project) || {}).name || '') : null;
  const pdName = 'product' in set ? ((L.products.find(p => p.id === set.product) || {}).name || '') : null;
  const upd = (sh, vat) => {
    const t = values_(sh); if (!t.length) return 0; const h = t[0].map(str_), ci = hIdx_(h, 'InvID'); if (ci < 0) return 0;
    const ri = t.findIndex((r, i) => i > 0 && idEq_(r[ci], id)); if (ri < 0) return 0;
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
  const inv = sheet_(ss, 'InvoiceT'), u0 = inv ? upd(inv, false) : 0; if (!u0) return { ok: false, error: 'لم أجد الفاتورة ' + id + ' في InvoiceT بالملف النهائي' };
  const v = 0; // VatReport في الملف النهائي معادلات يديرها AppSheet: لا نكتب فيها
  const appId = '';
  return { ok: true, invId: id, vat: !!v, app: !!appId, appId, pay: 'pay' in set };
}

// أرقام الموردين المختصرة في SuppliersT فقط (لتنبيه «مورد غير مسجل») بدل كل الجداول المرجعية
function supVats_(ss) {
  const t = values_(sheet_(ss, 'SuppliersT')); if (!t.length) return { ok: true, vats: [] };
  const h = t[0].map(str_), c = hIdx_(h, 'VATID'), cn = hIdx_(h, 'SupfName'), ci = hIdx_(h, 'SupID'); if (c < 0) return { ok: true, vats: [] };
  const out = {}, names = {}, ids = {}; t.slice(1).forEach(r => { const n = vatShort_(r[c]); if (n !== null) { out[n] = 1; if (cn >= 0 && names[n] === undefined) names[n] = str_(r[cn]); if (ci >= 0 && ids[n] === undefined) ids[n] = str_(r[ci]); } });
  return { ok: true, vats: Object.keys(out), names, ids };
}
// التطبيق يرسل الفواتير المعتمدة: POST {email, token, invoices:[...]}
// يضيف عمودًا في نهاية الترويسة إن لم يكن موجودًا (مثل VATID)
function ensureCol_(sh, head, name) {
  if (head.some(h => h.toLowerCase() === name.toLowerCase())) { const i = head.findIndex(h => h.toLowerCase() === name.toLowerCase()); head[i] = name; return; }
  head.push(name); sh.getRange(1, head.length).setValue(name);
}

function doPost(e) { FI_ST_MEMO_ = null;
  let body;
  try { body = JSON.parse(e.postData.contents); } catch (err) { return json_({ ok: false, error: 'بيانات غير صالحة' }); }
  if (!auth_(body.email, body.token)) return json_({ ok: false, error: 'هذا البريد غير مسموح له أو الرمز غير صحيح' });
  const who = normEmail_(body.email);
  if (body.action === 'ai') return json_(aiRead_(body)); // القراءة السحابية لا تحتاج قفل الإقرار
  if (/^(setAiKey|refApply|refExpSet)$/.test(body.action || '') && !setTokOk_(body)) return json_({ ok: false, ref: 1, code: 'pw', error: 'افتح ⚙️ الإعدادات بكلمة المرور أولًا، ثم أعد المحاولة' });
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
  if (body.action === 'zonesGet') return json_(zonesGet_(SpreadsheetApp.getActiveSpreadsheet())); // cycle: رقم الدورة الحالية (بعد «بدء دورة جديدة» تنظف الأجهزة الأخرى سجلاتها)
  if (body.action === 'boot') { // طلب واحد عند فتح التطبيق بدل عدة طلبات: القوالب + المشاريع + أرقام الموردين (قراءة فقط)
    const ss1 = SpreadsheetApp.getActiveSpreadsheet(), parts = {}, one = (k, f) => { try { parts[k] = f(); } catch (er) { parts[k] = null; } };
    let T1 = null, te = ''; try { T1 = tgt_(ss1); } catch (er) { te = er.message; }
    one('zonesGet', () => zonesGet_(ss1));
    if (T1) { one('projects', () => { const L = declLists_(T1); return { ok: true, projects: L.projects, pays: L.pays }; }); one('sup', () => supVats_(T1)); }
    return json_({ ok: true, boot: 1, ver: CODE_VER, parts, tgt: { ok: !!T1, name: T1 ? T1.getName() : '', url: '', error: te } }); }
  if (body.action === 'dev') { try { return json_(devSync_(body, who)); } catch (er) { return json_({ ok: false, dev: 1, error: String(er && er.message || er) }); } } // الأجهزة: فواتير لم تُرفع في كل جهاز
  if (body.action === 'setPw') { try { return json_(setPw_(body, who)); } catch (er) { return json_({ ok: false, setpw: 1, error: String(er && er.message || er) }); } } // كلمة مرور إعدادات التطبيق
  // القراءة من الملف النهائي (الرابط في الإعدادات). بلا رابط: رسالة واضحة code 'tgt'
  const tgtRd = f => { try { return json_(f(tgt_(SpreadsheetApp.getActiveSpreadsheet()))); } catch (er) { return json_({ ok: false, tab: 1, code: er && er.code || '', error: String(er && er.message || er) }); } };
  if (body.action === 'sup') return tgtRd(T => supVats_(T));
  if (body.action === 'projects') return tgtRd(T => { const L = declLists_(T); return { ok: true, projects: L.projects, pays: L.pays }; }); // قائمة المشاريع (ProjectsT) وطرق الدفع (PayType)
  if (body.action === 'tabData') return tgtRd(T => tabData_(T, body.kind, body.since, body.stamp));
  if (body.action === 'prodLists') return tgtRd(T => prodLists_(T)); // المنتجات والموردون والربط (قراءة فقط)
  if (body.action === 'refInfo') { try { return json_(refInfo_(SpreadsheetApp.getActiveSpreadsheet())); } catch (er) { return json_({ ok: false, ref: 1, error: String(er && er.message || er) }); } } // «⋯ المزيد»: ملف ExpensesT المحدد (قراءة فقط)
  if (body.action === 'refPlan') { try { return json_(refPlan_(SpreadsheetApp.getActiveSpreadsheet())); } catch (er) { return json_({ ok: false, ref: 1, code: er && er.code || '', error: String(er && er.message || er) }); } } // معاينة التحديث من ExpensesT (قراءة فقط من الملفين)
  if (body.action === 'declXls') return tgtRd(T => declXls_(T, body.headOnly)); // تصدير الإقرار إلى Excel (قراءة فقط)
  if (body.action === 'setupCheck') { try { return json_(setupCheck_(SpreadsheetApp.getActiveSpreadsheet())); } catch (er) { return json_({ ok: false, error: String(er && er.message || er) }); } } // فحص الإعداد (قراءة فقط)
  if (body.action === 'fiQueueGet') { try { return json_(fiQueueGet_(SpreadsheetApp.getActiveSpreadsheet(), body)); } catch (er) { return json_({ ok: false, fi: 1, error: String(er && er.message || er) }); } } // طابور الرفع: قراءة فقط
  if (body.action === 'cyInfo' || body.action === 'cyMine') { try { const ss2 = SpreadsheetApp.getActiveSpreadsheet(); return json_(body.action === 'cyInfo' ? cyInfo_(ss2) : cyMine_(ss2, body)); } catch (er) { return json_({ ok: false, cy: 1, error: String(er && er.message || er) }); } } // إغلاق الدورة: قراءة فقط
  if (body.action === 'invCheck') { try { return json_(invCheck_(SpreadsheetApp.getActiveSpreadsheet(), body)); } catch (er) { return json_({ ok: false, error: String(er && er.message || er) }); } } // قراءة فقط
  if (/^fi(State|List|File)$/.test(body.action || '')) { // «رفع جديد»: قراءة فقط، بلا قفل
    const ss0 = SpreadsheetApp.getActiveSpreadsheet();
    try { return json_(body.action === 'fiState' ? { ok: true, fi: 1, state: fiState_(ss0).st } : body.action === 'fiList' ? fiList_(ss0) : fiFile_(ss0, body)); }
    catch (er) { return json_({ ok: false, fi: 1, error: String(er && er.message || er) }); }
  }
  // 🔒 الإعدادات والدمج والتفريغ تحتاج كلمة مرور الإعدادات (رمز مؤقت 30 دقيقة من setPw) متى عُيّنت كلمة مرور
  if (/^(refExpSet|refApply)$/.test(body.action || '') && !setTokOk_(body)) return json_({ ok: false, ref: 1, code: 'pw', error: 'افتح الإعدادات بكلمة المرور أولًا، ثم أعد المحاولة' });
  if (/^(fiSet|cyBackup|cyMerge|cyUndo|cyClear)$/.test(body.action || '') && !setTokOk_(body)) return json_({ ok: false, fi: body.action === 'fiSet' ? 1 : undefined, cy: body.action !== 'fiSet' ? 1 : undefined, code: 'pw', error: 'افتح الإعدادات بكلمة المرور أولًا (⚙ في الصفحة الرئيسية)، ثم أعد المحاولة' });
  if (body.action === 'cyClear' && !bdOk_(body.code)) return json_({ ok: false, cy: 1, code: 'code', error: 'رمز التأكيد غير صحيح' });
  // النسخ الاحتياطية (نسخ الملفين في Drive) تُؤخذ قبل القفل، فلا يتوقف الرفع في الأجهزة الأخرى أثناءها
  if (body.action === 'cyBackup') { try { const ss3 = SpreadsheetApp.getActiveSpreadsheet(); return json_({ ok: true, cy: 1, backup: cyBackup_(ss3, body, who) }); } catch (er) { return json_({ ok: false, cy: 1, error: String(er && er.message || er) }); } }
  if (body.action === 'cyClear') { try { const ss3 = SpreadsheetApp.getActiveSpreadsheet(), st = cyState_(), L = st.last;
    if (body.confirm === 'CLEAR' && L && !L.undone && !L.cleared && L.verified) body._bk = cyBackup_(ss3, { quarters: L.quarters, app: body.app }, who, 'قبل بدء دورة جديدة'); }
    catch (er) { return json_({ ok: false, cy: 1, error: 'تعذّرت النسخة الاحتياطية، فلم يُفرَّغ شيء: ' + String(er && er.message || er) }); } }
  // الإقرار مشغول بطلب آخر أكثر من 30 ثانية: رسالة واضحة بدل صفحة خطأ (والتطبيق يعيد المحاولة تلقائيًا)
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(30000)) { let cyb = null; try { cyb = CacheService.getScriptCache().get('CY_BUSY'); } catch (e) { }
    return json_({ ok: false, busy: true, fi: /^fi/.test(body.action || '') ? 1 : undefined, cy: /^cy/.test(body.action || '') ? 1 : undefined, error: cyb ? 'الإقرار يدمج الآن (إغلاق الدورة). أعد المحاولة بعد دقيقة' : 'الإقرار مشغول بطلب آخر الآن. أعد المحاولة بعد لحظات' }); }
  try {
    const ss = SpreadsheetApp.getActiveSpreadsheet();
    if (/^fi(Set|Approve|Reject|Done|Undo|Organize|Queue)$/.test(body.action || '')) {
      try { const f = { fiSet: fiSet_, fiApprove: fiApprove_, fiReject: fiReject_, fiDone: fiDone_, fiUndo: fiUndo_, fiOrganize: fiOrganize_, fiQueue: fiQueue_ }[body.action]; return json_(f(ss, body, who)); }
      catch (er) { return json_({ ok: false, fi: 1, error: String(er && er.message || er) }); }
    }
    if (body.action === 'cyRen') { try { return json_(cyRen_(ss)); } catch (er) { return json_({ ok: false, cy: 1, error: String(er && er.message || er) }); } } // إعادة تسمية ملفات الوجهة بعد الدمج/التراجع (لا تحتاج كلمة المرور: تنفّذ ما سُجّل فقط)
    if (/^cy(Diff|Merge|Undo|Clear)$/.test(body.action || '')) { // إغلاق الدورة (داخل القفل)
      const C = CacheService.getScriptCache(); if (body.action !== 'cyDiff') C.put('CY_BUSY', body.action, 360);
      try { const f = { cyDiff: cyDiff_, cyMerge: cyMerge_, cyUndo: cyUndo_, cyClear: cyClear_ }[body.action]; return json_(f(ss, body, who)); }
      catch (er) { return json_({ ok: false, cy: 1, code: er && er.code || '', error: String(er && er.message || er) }); }
      finally { if (body.action !== 'cyDiff') C.remove('CY_BUSY'); }
    }
    if (body.action === 'fiApproveMany') { // رفع عدة فواتير في طلب واحد (نفس قواعد fiApprove لكل فاتورة). يتوقف قبل حد الوقت، والتطبيق يرسل الباقي
      const t0 = Date.now(), items = Array.isArray(body.items) ? body.items.slice(0, 10) : [], results = [];
      for (const it of items) { if (results.length && Date.now() - t0 > 90000) break;
        let r; try { r = fiApprove_(ss, it, who); } catch (er) { r = { ok: false, fi: 1, error: String(er && er.message || er) }; }
        results.push(r); if (!r.ok && (r.code === 'folders' || r.code === 'exp')) break; }
      return json_({ ok: true, fi: 1, many: 1, results });
    }
    if (body.action === 'fiQueueCancel') { try { return json_(fiQueueCancel_(ss, body)); } catch (er) { return json_({ ok: false, fi: 1, error: String(er && er.message || er) }); } } // سحب فاتورة من طابور الرفع قبل أن يبدأ رفعها
    if (body.action === 'invSet') return json_(invSet_(ss, body, who));
    if (body.action === 'invEdit') { try { return json_(invEdit_(ss, body, who)); } catch (er) { return json_({ ok: false, code: er && er.code || '', error: String(er && er.message || er) }); } } // تعديل بيانات فاتورة من صفحة الملف النهائي
    if (body.action === 'supAdd') { try { return json_(supAdd_(ss, body, who)); } catch (er) { return json_({ ok: false, code: er && er.code || '', error: String(er && er.message || er) }); } } // مورد جديد يدويًا
    if (body.action === 'invAddMany') { // عدة فواتير يدوية في طلب واحد (أسرع: اتصال وقفل وفتح ملف مرة واحدة)
      const t0 = Date.now(), items = Array.isArray(body.items) ? body.items.slice(0, 8) : [], results = [];
      for (const it of items) { if (results.length && Date.now() - t0 > 90000) break;
        let r; try { r = invAdd_(ss, it, who); } catch (er) { r = { ok: false, manual: 1, code: er && er.code || '', error: String(er && er.message || er) }; }
        results.push(r); if (!r.ok && (r.code === 'tgt' || r.code === 'folders')) break; }
      return json_({ ok: true, manual: 1, many: 1, results });
    }
    if (body.action === 'invAdd') { try { return json_(invAdd_(ss, body, who)); } catch (er) { return json_({ ok: false, code: er && er.code || '', error: String(er && er.message || er) }); } } // فاتورة يدوية
    if (body.action === 'refExpSet') { try { return json_(refExpSet_(ss, body, who)); } catch (er) { return json_({ ok: false, ref: 1, error: String(er && er.message || er) }); } } // رابط ExpensesT (للقراءة منه فقط)
    if (body.action === 'refApply') { try { return json_(refApply_(ss, body, who)); } catch (er) { return json_({ ok: false, ref: 1, code: er && er.code || '', error: String(er && er.message || er) }); } } // تطبيق التحديث في «نموذج الفواتير» فقط
    if (body.action === 'refSync') { try { return json_(refSync_(ss)); } catch (er) { return json_({ ok: false, error: String(er && er.message || er) }); } } // تحديث الموردين والمنتجات من ExpensesT
    if (body.action === 'prod') { let T; try { T = tgt_(ss); } catch (er) { return json_({ ok: false, code: 'tgt', error: er.message }); } return json_(prodOp_(T, body, who)); } // إضافة منتج أو تعديله أو ربطه بمورد (في الملف النهائي)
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


function zonesGet_(ss1) { const z = zonesRead_(ss1); let cycle = ''; try { cycle = (cfgRead_(ss1)[CY_CFG_CYCLE] || {}).id || ''; } catch (e) { }
  let mb = ''; try { const L = cyState_().last; if (L && L.batch) mb = L.batch + (L.undone ? '-U' : ''); } catch (e) { } // آخر دمج: تستبدل الأجهزة الأرقام المؤقتة بالنهائية (أو تعيدها بعد التراجع)
  return { ok: true, ver: CODE_VER, title: ss1.getName(), zones: z.zones, deleted: z.deleted, ai: !!aiKey_(), cycle, mb }; }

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
// الملف النهائي الذي يكتب فيه التطبيق مباشرة (ExpensesT الأصلي أو نسخة منه للتجربة): يحدده المستخدم برابط في الإعدادات (قرار 9 ديسمبر)
const CFG_TGT = 'الملف النهائي (يكتب فيه التطبيق)';
const TGT_NEED_ = { InvoiceT: ['InvID', 'InvoiceNo', 'SupID', 'InvDate', 'Invamount', 'InvVat'], SuppliersT: ['SupID', 'SupfName', 'VATID'], ProductsT: ['ProductID', 'ProductName'], SupplierProductT: ['SupID', 'ProductID'], ProjectsT: ['ProjectID', 'ProjectName'] };
let TGT_MEMO_ = null;
function tgtErr_(m) { return Object.assign(new Error(m), { code: 'tgt' }); }
// يفتح الملف النهائي أو يرمي خطأ واضحًا (code: 'tgt'): لا كتابة ولا قراءة قبل تحديده
function tgt_(ss) { // قرار المستخدم 10 ديسمبر: لا حاجة لـ ExpensesT. كل البيانات تُحفظ في أوراق «نموذج الفواتير» نفسه (InvoiceT و SuppliersT و ProductsT و SupplierProductT و ProjectsT)
  return (TGT_MEMO_ = ss);
}
// الملف النهائي هو «نموذج الفواتير» نفسه؟ عندها تُمنع العمليات التي كانت تعامل أوراقه كنسخة مرجعية أو كفواتير قديمة (الدمج، التحديث من ExpensesT، حذف الفواتير القديمة، النسخ القديم)
const tgtSelf_ = ss => true; // الإقرار هو «نموذج الفواتير» دائمًا
const SELF_MSG_ = 'هذه العملية متوقفة: لم يعد التطبيق يستخدم ExpensesT، وكل البيانات في «نموذج الفواتير» (الإقرار). تنفيذها كان سيغيّر فواتيره أو موردينه أو منتجاته';
function tgtTry_(ss) { try { return tgt_(ss); } catch (e) { return null; } }
// فحص الملف النهائي: الأوراق والأعمدة المطلوبة
function tgtCheck_(b) {
  const miss = [], info = {};
  Object.keys(TGT_NEED_).forEach(n => { const sh = sheet_(b, n); if (!sh) { miss.push('ورقة ' + n); return; }
    const h = sh.getRange(1, 1, 1, Math.max(sh.getLastColumn(), 1)).getValues()[0].map(str_); TGT_NEED_[n].forEach(c => { if (hIdx_(h, c) < 0) miss.push(n + '.' + c); });
    if (n === 'InvoiceT') { info.payType = hIdx_(h, 'PayType') >= 0; info.fileCol = hIdx_(h, INV_URL_COL) >= 0; } });
  if (!miss.length) { const v = values_(sheet_(b, 'InvoiceT')); info.rows = Math.max(v.length - 1, 0); const x = asNext_(v.slice(1).map(r => r[hIdx_(v[0].map(str_), 'InvID')])); info.maxInv = x.top || '—'; info.next = x.p + '-??'; }
  return { ok: !miss.length, miss, info, name: b.getName(), url: '' }; // لا يُرسل رابط ملف الإقرار للتطبيق
}
const REJ_FOLDER = 'مرفوضة', FI_LAST = 'FI_SERIAL_LAST', FI_RED = '#f4cccc';
// الرقم المؤقت (قرار المستخدم 9 ديسمبر، «الحل الوسط»): عند الرفع تأخذ الفاتورة رقمًا مؤقتًا يُحفظ في عمود InvID نفسه = 9000000 + N
// ويظهر «م-N» (واسم الملف «الرقم الضريبي المختصر-مN»). رقم InvID النهائي يُعطى عند الدمج فقط: أكبر رقم في ExpensesT + 1، فلا يتكرر أبدًا.
// العدّاد في خصائص السكربت لا يرجع أبدًا (لا يُعاد رقم فاتورة محذوفة أو مسحوبة)، ويستمر بعد «بدء دورة جديدة»
const TMP_BASE = 9000000, TMP_LAST = 'TMP_INV_LAST';
const isTmp_ = n => Number(n) >= TMP_BASE;
const idLbl_ = n => isTmp_(n) ? 'م' + (Number(n) - TMP_BASE) : String(n); // في اسم الملف
const idTxt_ = n => isTmp_(n) ? 'م-' + (Number(n) - TMP_BASE) : /-/.test(String(n)) ? '\u2066' + String(n) + '\u2069' : String(n); // للعرض في الرسائل (0017-FA لا ينقلب داخل النص العربي)
function tmpNext_(invV) {
  let t = Number(PropertiesService.getScriptProperties().getProperty(TMP_LAST) || 0) || 0; const c = invV && invV.length ? hIdx_(invV[0].map(str_), 'InvID') : -1;
  if (c >= 0) invV.slice(1).forEach(r => { const n = Number(str_(r[c])); if (isTmp_(n) && n - TMP_BASE > t) t = n - TMP_BASE; });
  return TMP_BASE + t + 1;
}
const FI_COLS = { ser: 'التسلسلي', url: 'ملف الوجهة', dup: 'مشابهة للفاتورة' };
function cfgSheet_(ss) {
  let sh = sheet_(ss, CFG_SHEET);
  if (!sh) { sh = ss.insertSheet(CFG_SHEET); sh.getRange(1, 1, 1, CFG_HEAD.length).setValues([CFG_HEAD]).setFontWeight('bold'); sh.setFrozenRows(1); if (sh.setRightToLeft) sh.setRightToLeft(true); }
  else if (sh.getMaxColumns() < DET_HEAD.length || !str_(sh.getRange(1, DET_HEAD.length).getValue())) { if (sh.getMaxColumns() < DET_HEAD.length) sh.insertColumnsAfter(sh.getMaxColumns(), DET_HEAD.length - sh.getMaxColumns()); sh.getRange(1, DET_HEAD.length).setValue(DET_HEAD[DET_HEAD.length - 1]).setFontWeight('bold'); } // عمود «الاسم في الفاتورة» في ورقة قديمة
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
let FI_ST_MEMO_ = null;
function fiState_(ss, lite, noMaster) {
  if (!lite && noMaster && FI_ST_MEMO_) return FI_ST_MEMO_; // نفس الطلب (عدة فواتير): المجلدات والملف النهائي لا تتغير، فلا نفتحها لكل فاتورة
  const r = fiState0_(ss, lite, noMaster); if (!lite && noMaster && r.st.ready) FI_ST_MEMO_ = r; return r;
}
function fiState0_(ss, lite, noMaster) { // lite: مجلد المصدر فقط (أسرع، لجلب الملفات ونقلها). noMaster: لا يُفتح ملف ExpensesT (الرفع: الرقم الأكبر يُقرأ من الذاكرة المؤقتة)
  const c = cfgRead_(ss), s = c[CFG_SRC] || {}, d = c[CFG_DST] || {}, x = c[CFG_EXP] || {}, t = c[CFG_TGT] || {};
  const sf = folderOk_(s.id), df = lite ? null : folderOk_(d.id), bk = lite ? null : tgtTry_(ss); // InvoiceT في الملف النهائي (يُحدد برابط في الإعدادات)
  const st = {
    src: { set: !!s.id, ok: !!sf, name: sf ? sf.getName() : s.name || '', url: sf ? sf.getUrl() : '' },
    dst: { set: !!d.id, ok: !!df, name: df ? df.getName() : d.name || '', url: df ? df.getUrl() : '' },
    exp: { set: true, ok: lite ? true : !!bk, name: bk ? bk.getName() : t.name || '', url: '' },
    tgt: { set: true, ok: lite ? true : !!bk, name: bk ? bk.getName() : t.name || '', url: '' },
    master: (() => { const m = null; /* ExpensesT لا يُفتح أبدًا (قرار المستخدم 10 ديسمبر) */ return { set: !!x.id, ok: !!m, name: m ? m.getName() : x.name || '', url: '' }; })() // ExpensesT: مصدر تحديث SuppliersT و ProductsT و SupplierProductT فقط
  };
  st.same = !!(s.id && s.id === d.id);
  if (lite) st.lite = true;
  // جاهز للاعتماد: مجلد الوجهة وملف الأرقام (لكل الفواتير مهما كان مصدرها). مجلد المصدر يلزم فقط لجلب «رفع جديد» من Drive
  st.ready = st.dst.ok && !st.same && (lite || !!bk); st.srcReady = st.dst.ok && !st.same && st.src.ok;
  return { st, sf, df, bk };
}
function fiSet_(ss, b, who) {
  // local/expOnly: مجلد المصدر على كمبيوتر المستخدم، فنحفظ مجلد الوجهة (Drive) وملف الأرقام فقط. بلا مصدر: الرفع العادي فقط
  const local = !!(b.local || b.expOnly);
  const err = {}, src = local ? '' : driveId_(b.src), dst = driveId_(b.dst), exp = driveId_(b.exp), tg = driveId_(b.tgt);
  let tb = null, tc = null;
  tb = ss; tc = tgtCheck_(ss); if (!tc.ok) err.tgt = 'ينقص «نموذج الفواتير»: ' + tc.miss.join('، '); // الإقرار هو «نموذج الفواتير» دائمًا (لا رابط)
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
  if (tb) { const old = (cfgRead_(ss)[CFG_TGT] || {}).id; cfgWrite_(ss, CFG_TGT, ss.getId(), ss.getName(), ss.getUrl(), who); TGT_MEMO_ = null; FI_ST_MEMO_ = null;
    if (old !== ss.getId()) log_(ss, [['تغيير الملف النهائي', 'من ' + (old || '—') + ' إلى ' + tb.getName() + ' (' + tg + ')']], 0, 0); }
  expUncache_(ss);
  return { ok: true, fi: 1, state: fiState_(ss).st, tgt: tc };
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
function expUncache_(ss) { try { const x = (cfgRead_(ss)[CFG_EXP] || {}).id; CacheService.getScriptCache().removeAll(['EXP_INV_MAX', 'EXP_INV_MAX:' + (x || '')]); } catch (e) { } }
function expMax_(ss, fresh) {
  const x = (cfgRead_(ss)[CFG_EXP] || {}).id, C = CacheService.getScriptCache(), K = 'EXP_INV_MAX:' + (x || ''); // الذاكرة لكل ملف ExpensesT على حدة
  if (!fresh && x) { const v = C.get(K); if (v !== null && v !== '' && isFinite(Number(v))) return Number(v); }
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
  if (ci >= 0 && cn >= 0 && cp >= 0) iv.slice(1).forEach(r => { if (ids[str_(r[cp])] && invKey_(r[cn]) === k && !idEq_(r[ci], skip)) out.push(str_(r[ci])); });
  return out.filter((v, i, a) => v && a.indexOf(v) === i);
}
// التحقق من وجود الفواتير المعتمدة في InvoiceT: بالرقم الضريبي (عبر SuppliersT) ورقم الفاتورة معًا. قراءة فقط
function invCheck_(ss, b) {
  const items = Array.isArray(b.items) ? b.items.slice(0, 5000) : [];
  let bk; try { bk = tgt_(ss); } catch (e) { return { ok: false, code: 'tgt', error: e.message }; } // InvoiceT في الملف النهائي
  const sv = supFor_(bk, items.map(it => it.vat)), iv = values_(sheet_(bk, 'InvoiceT'));
  if (!iv.length) return { ok: false, error: 'لم أجد ورقة InvoiceT' };
  const sup = {}; if (sv.length) { const sh = sv[0].map(str_), cs = hIdx_(sh, 'SupID'), cv = hIdx_(sh, 'VATID'); if (cs >= 0 && cv >= 0) sv.slice(1).forEach(r => { const v = vatShort_(r[cv]); if (v !== null) sup[str_(r[cs])] = v; }); }
  const ih = iv[0].map(str_), ci = hIdx_(ih, 'InvID'), cn = hIdx_(ih, 'InvoiceNo'), cp = hIdx_(ih, 'SupID'), cu = hIdx_(ih, INV_URL_COL), cu2 = hIdx_(ih, 'InvFileUrl'), have = {}, url = {};
  iv.slice(1).forEach(r => { const v = sup[str_(r[cp])], k = invKey_(r[cn]), n = str_(r[ci]); if (v != null && k) (have[v + '|' + k] = have[v + '|' + k] || []).push(n); [cu, cu2].forEach(c => { if (c >= 0 && !url[n] && /^https?:/.test(str_(r[c]))) url[n] = str_(r[c]); }); });
  // الفواتير التي دُمجت في ExpensesT ثم حُذفت من الإقرار عند «بدء دورة جديدة»: من «سجل الدمج» (مع الأرقام التي تغيّرت بسبب تعارض)
  const gone = {}, ren = {}, gk = {}; // قرار المستخدم 10 ديسمبر: ExpensesT وسجل الدمج القديم لا يُستعملان في التحقق؛ المقارنة مع InvoiceT في «نموذج الفواتير» فقط
  const found = {}, missing = [], files = {}, merged = {}, mergedKey = {};
  items.forEach(it => { const v = vatShort_(vatDigits_(it.vat)), k = invKey_(it.no), hit = v !== null && k ? have[v + '|' + k] : null, n = str_(it.inv);
    if (hit) { found[str_(it.id)] = hit; const u = hit.map(n => url[n]).find(Boolean); if (u) files[str_(it.id)] = u; }
    else if (n && (gone[n] || (ren[n] && gone[ren[n]]))) merged[str_(it.id)] = ren[n] && gone[ren[n]] ? ren[n] : n; // ليست مفقودة: دُمجت في ExpensesT
    else { missing.push(str_(it.id)); if (v !== null && k && gk[v + '|' + k]) mergedKey[str_(it.id)] = gk[v + '|' + k]; } }); // mergedKey: نفس المورد والرقم دُمج سابقًا في ExpensesT (تنبيه فقط)
  // b.orig: تفاصيل الفاتورة الأصلية لكل مكررة محتملة (للمقارنة جنبًا إلى جنب في التطبيق): من InvoiceT واسم المورد من SuppliersT ورابط ملفها
  let origs = null;
  if (b.orig) { origs = {}; const cd = hIdx_(ih, 'InvDate'), ca = hIdx_(ih, 'Invamount'), cv = hIdx_(ih, 'InvVat'), cf = hIdx_(ih, INV_FILE_COL), cb = hIdx_(ih, 'EnteredBy'), cnt = hIdx_(ih, 'InvNote');
    const sn = {}; if (sv.length) { const sh = sv[0].map(str_), cs = hIdx_(sh, 'SupID'), cnm = hIdx_(sh, 'SupfName'); if (cs >= 0 && cnm >= 0) sv.slice(1).forEach(r => { sn[str_(r[cs])] = str_(r[cnm]); }); }
    const g = (r, c) => c >= 0 ? r[c] : '', day = v => v instanceof Date ? Utilities.formatDate(v, Session.getScriptTimeZone(), 'yyyy-MM-dd') : str_(v), num = v => v === '' || v == null ? '' : v;
    const want = {}; Object.keys(found).forEach(k => found[k].forEach(n => { want[n] = 1; }));
    iv.slice(1).forEach(r => { const n = str_(r[ci]); if (!want[n] || origs[n]) return;
      origs[n] = { invId: n, no: str_(g(r, cn)), date: day(g(r, cd)), total: num(g(r, ca)), vat: num(g(r, cv)), vendor: sn[str_(g(r, cp))] || '', vatNo: sup[str_(g(r, cp))] != null ? String(sup[str_(g(r, cp))]) : '',
        file: str_(g(r, cf)), url: url[n] || '', note: str_(g(r, cnt)), by: /^application/i.test(str_(g(r, cb))) ? 'التطبيق' : str_(g(r, cb)) ? 'يدويًا' : '' }; }); }
  return { ok: true, ver: CODE_VER, checked: items.length, missing, found, files, merged, mergedKey, origs, at: new Date().toISOString() }; // found: أرقام InvID لكل فاتورة (يقارنها التطبيق برقمه). files: رابط ملفها في مجلد الوجهة
}
// صف InvoiceT برقم n هو صف هذه الفاتورة نفسها: ملاحظاته تحمل معرّف التطبيق، أو نفس المورد ونفس رقم الفاتورة
function ownRow_(invV, n, id, vat, no, book, supV) {
  if (!invV.length || !idOk_(n)) return false; const h = invV[0].map(str_), ci = hIdx_(h, 'InvID'), cn = hIdx_(h, 'InvNote'); if (ci < 0) return false;
  const r = invV.find((x, i) => i > 0 && idEq_(x[ci], n)); if (!r) return false;
  if (cn >= 0 && str_(r[cn]).split(' | ').indexOf(id) >= 0) return true;
  return fiDups_(book, vat, no, invV, '', supV).some(x => idEq_(x, n));
}
// تفاصيل الفاتورة الأصلية لعرضها عند رفض المكررة: من InvoiceT واسم المورد من SuppliersT وملفها من «تفاصيل الفواتير»
function origInfo_(ss, book, invV, n, supV) {
  const h = invV[0].map(str_), c = k => hIdx_(h, k), r = invV.find((x, i) => i > 0 && idEq_(x[c('InvID')], n)) || [];
  const g = k => c(k) >= 0 ? r[c(k)] : '', day = v => v instanceof Date ? Utilities.formatDate(v, Session.getScriptTimeZone(), 'yyyy-MM-dd') : str_(v);
  let vendor = ''; const sup = supV ? true : sheet_(book, 'SuppliersT');
  if (sup) { const sv = supV || values_(sup); if (sv.length) { const sh = sv[0].map(str_), cs = hIdx_(sh, 'SupID'), cf = hIdx_(sh, 'SupfName'); if (cs >= 0 && cf >= 0) { const s = sv.find((x, i) => i > 0 && str_(x[cs]) === str_(g('SupID'))); if (s) vendor = str_(s[cf]); } } }
  const dr = detByInv_(ss, n), url = dr ? str_(dr.r[DC.url]) : '';
  return { invId: n, no: str_(g('InvoiceNo')), date: day(g('InvDate')), total: g('Invamount'), vat: g('InvVat'), vendor, project: str_(g('ProjectID')), pay: str_(g('Paymethod')),
    note: str_(g('InvNote')), status: str_(g(INV_VER_COL)), by: /^application/i.test(str_(g('EnteredBy'))) ? 'التطبيق' : str_(g('EnteredBy')) ? 'يدويًا' : '', file: dr ? str_(dr.r[DC.file]) : '', url: /^https:\/\//.test(url) ? url : '' };
}
// اعتماد أي فاتورة (مهما كان مصدرها: ملفات، كاميرا، لصق، مجلد Drive، مجلد الكمبيوتر) في خطوة واحدة داخل القفل:
// الرقم ← ملف في مجلد الوجهة باسم «الرقم الضريبي-InvID» ← السجل في InvoiceT. إن فشل السجل تُحذف النسخة الجديدة ولا يُستهلك الرقم.
// b.b64: الملف من التطبيق؛ وإلا b.srcId: ملف في مجلد المصدر في Drive. b.nofile: لا ملف محفوظ لهذه الفاتورة (تُعتمد بلا نسخة)
function fiApprove_(ss, b, who) {
  const S = fiState_(ss, false, true);
  if (!S.bk) { try { tgt_(ss); } catch (e) { return { ok: false, fi: 1, code: 'tgt', state: S.st, error: e.message }; } }
  if (!S.st.ready) return { ok: false, fi: 1, code: 'folders', state: S.st, error: 'حدّد مجلد الوجهة في Drive من ⚙️ الإعدادات' };
  const id = str_(b.id), inv = b.inv || {}; if (!id) return { ok: false, fi: 1, error: 'فاتورة بلا معرّف' };
  const tag = tagOf_(S.bk);
  const vat = vatDigits_(inv.VATID);
  { const miss = reqMiss_(inv, !!b.manual); if (miss.length) return { ok: false, fi: 1, code: 'missing', missing: miss, error: 'لا تُعتمد الفاتورة قبل استكمال: ' + miss.join('، ') }; }
  if (vat && BLOCKED_VAT_.indexOf(Number(vat.slice(0, 10))) >= 0) return { ok: false, fi: 1, error: 'الرقم الضريبي ' + vat + ' ليس رقم المورد (رقمنا كمشترٍ). صحّحه ثم اعتمد الفاتورة' };
  // كل جدول يُقرأ مرة واحدة فقط في هذا الاعتماد
  const det = detSheet_(ss), dv = values_(det), old = detRow_(det, id, dv, tag); let oldInv = old ? idS_(old.r[DC.inv]) : '';
  const one = S.bk.getId() === ss.getId(), supV = supFor_(S.bk, [inv.VATID]);
  let archC = null; const arch = () => archC || (archC = one ? archLinks_(ss) : {}); // الأرشيف «فواتير التطبيق» يُقرأ فقط عند الحاجة (فواتير قديمة بلا صف في «تفاصيل الفواتير»)
  const invSh = sheet_(S.bk, 'InvoiceT'); if (!invSh) return { ok: false, fi: 1, error: 'لم أجد ورقة InvoiceT في الملف «' + S.bk.getName() + '»' };
  const invV = values_(invSh);
  if (oldInv && !ownRow_(invV, oldInv, id, vat, inv.InvoiceNo, S.bk, supV) && !(b.edit && ownRow_(invV, oldInv, id, vatDigits_(b.edit.vat), b.edit.no, S.bk, supV))) oldInv = ''; // الصف بهذا الرقم ليس صف هذه الفاتورة
  // اعتُمدت سابقًا: نفس رقمها. وإلا الرقم التالي بعد أكبر رقم في InvoiceT وفي الأرقام المحجوزة في «تفاصيل الفواتير»
  let serial = oldInv, isNew = false;
  const P = PropertiesService.getScriptProperties();
  // InvID لا يُدخل يدويًا أبدًا: الرقم الذي يرسله التطبيق يُقبل فقط إن كان صف هذه الفاتورة نفسها في InvoiceT (اعتُمدت قبل ورقة «تفاصيل الفواتير»)
  if (!idOk_(serial) && idOk_(b.serial) && ownRow_(invV, idS_(b.serial), id, vat, inv.InvoiceNo, S.bk, supV)) serial = idS_(b.serial);
  if (!idOk_(serial) && one && !old) { const a = arch()[id]; if (a && ownRow_(invV, a, id, vat, inv.InvoiceNo, S.bk, supV)) serial = idS_(a); }
  // تعديل فاتورة معتمدة: InvID لا يتغير أبدًا ولا يُنشأ سجل جديد. صفها يُعرف من «تفاصيل الفواتير» أو من رقمها الذي يرسله التطبيق
  // بشرط أن يكون صفها فعلًا (معرّف التطبيق في ملاحظاته، أو الأرشيف، أو المورد ورقم الفاتورة قبل التعديل)
  let edit = null;
  if (b.edit && typeof b.edit === 'object') {
    const e = b.edit, en = idS_(e.invId), ci = invV.length ? hIdx_(invV[0].map(str_), 'InvID') : -1;
    const has = n => idOk_(n) && ci >= 0 && invV.some((x, i) => i > 0 && idEq_(x[ci], n));
    let n = oldInv && has(oldInv) ? oldInv : '';
    if (!n && has(en) && (ownRow_(invV, en, id, vatDigits_(e.vat), e.no, S.bk, supV) || (one && idEq_(arch()[id], en)))) n = en;
    if (!n) return { ok: false, fi: 1, code: 'edit', error: 'لم أجد سجل هذه الفاتورة في InvoiceT' + (idOk_(en) ? ' (InvID ' + idTxt_(en) + ')' : '') + '، فلم يُحفظ التعديل ولم يُنشأ سجل جديد. تأكد أن صفها موجود في الإقرار' };
    serial = n; edit = { n, changed: vatDigits_(e.vat) !== vat || invKey_(e.no) !== invKey_(inv.InvoiceNo) };
  }
  // ليست تعديلًا ورقمها السابق لم يعد في InvoiceT (حُذف صفها): تُضاف كفاتورة جديدة برقم جديد بعد أكبر رقم
  if (!edit && idOk_(serial)) { const ci = invV.length ? hIdx_(invV[0].map(str_), 'InvID') : -1; if (ci >= 0 && !invV.some((x, i) => i > 0 && idEq_(x[ci], serial))) serial = ''; }
  const own = edit ? edit.n : oldInv || (idOk_(serial) && !isNew ? serial : '');
  // بعد الرفع إلى الإقرار: لا يتغير رقم الفاتورة ولا المورد ولا التاريخ (قاعدة المستخدم 7 ديسمبر)
  { const ln = edit ? edit.n : idOk_(serial) && !isNew ? serial : '', ch = idOk_(ln) ? lockedCh_(invV, ln, inv, vat, supV) : [];
    if (ch.length) return { ok: false, fi: 1, code: 'locked', locked: ch, error: 'الفاتورة مرفوعة في الإقرار (InvID ' + idTxt_(ln) + '): لا يُسمح بتغيير ' + ch.join(' ولا ') + '. أعد القيمة السابقة، أو احذف الفاتورة من الإقرار ثم ارفعها من جديد' }; }
  if (!idOk_(serial)) { serial = asNewId_(invIdCol_(invSh)); isNew = true; } // InvID بصيغة AppSheet (يُتحقق منه مرة أخرى لحظة الكتابة داخل القفل)
  let dups = edit && !edit.changed ? [] : fiDups_(S.bk, vat, inv.InvoiceNo, invV, own, supV); // التعديل يُفحص تكراره فقط إن تغيّر رقم الفاتورة أو الرقم الضريبي
  // مكررة (نفس المورد ونفس رقم الفاتورة): لا تُعتمد في كل الأحوال، ولا يُحجز لها رقم ولا يُنشأ لها ملف. نُرجع تفاصيل الأصلية وملفها
  if (dups.length) return { ok: false, fi: 1, code: 'dup', dupOf: dups, orig: dups.slice(0, 3).map(n => origInfo_(ss, S.bk, invV, n, supV)), error: 'مكررة: نفس المورد ونفس رقم الفاتورة موجودة في الملف النهائي برقم ' + dups.map(idTxt_).join('، ') };
  const ext = (String(b.ext || '').match(/^\.[a-z0-9]{2,5}$/i) || ['.pdf'])[0].toLowerCase();
  const nameOf = n => (vatShort_(vat) !== null ? String(vatShort_(vat)) : 'بدون') + '-' + idLbl_(n) + ext; // الرقم الضريبي المختصر (10 أرقام) - InvID (أو مN للرقم المؤقت)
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
  if (!file && !edit && !b.manual) return { ok: false, fi: 1, code: 'nofile', error: 'لا يوجد ملف لهذه الفاتورة، والفاتورة لا تُعتمد بلا ملف. أعد رفع ملفها ثم اعتمدها' }; // لا اعتماد بلا ملف (تعديل سجل قديم بلا ملف مسموح حتى لا تتعطل بياناته)
  const undoFile = () => { try { if (created) file.setTrashed(true); else if (file) { if (oldName && file.getName() !== oldName) file.setName(oldName); if (oldParent) file.moveTo(oldParent); } } catch (e) { }
    try { if (qd && qd.made && !qd.f.getFiles().hasNext()) qd.f.setTrashed(true); } catch (e) { } }; // مجلد ربع أُنشئ لهذه الفاتورة فقط
  const note = dups.length ? 'مشابهة للفاتورة رقم ' + dups.join('، ') : '';
  const d = Object.assign({}, inv, { id, File: name || inv.File || '', Verified: true, Deleted: false, Serial: serial, Url: file ? file.getUrl() : undefined, Folder: file && qd ? qd.f.getName() : '', Dup: dups.join('، '), Sent: b.sent || null });
  if (note && String(d.Note || '').indexOf(note) < 0) d.Note = [d.Note, note].filter(Boolean).join(' | ');
  let res;
  try { res = commit_(ss, [d], who, { book: S.bk, serialOk: true, iv: invV, sv: supV, dv, own: edit ? edit.n : 0, loose: !!b.manual })[0] || {}; } catch (e) { undoFile(); throw e; }
  if (!res.invId) { undoFile(); return { ok: false, fi: 1, error: res.skipped || 'تعذّر تسجيل الفاتورة في الإقرار' }; }
  if (edit && !idEq_(res.invId, edit.n)) { undoFile(); return { ok: false, fi: 1, error: 'لم يُحفظ التعديل: InvID لا يتغير (' + idTxt_(edit.n) + ')' }; }
  // الرقم النهائي = InvID في InvoiceT (قد يختلف إن كان للفاتورة صف سابق برقم آخر): اسم الملف يتبعه دائمًا
  if (!idEq_(res.invId, serial)) {
    serial = res.invId; isNew = false;
    if (file && name && created) { name = nameOf(serial); try { file.setName(name); } catch (e) { } invFileSet_(S.bk, res.invRow, (qd ? qd.f.getName() + '/' : '') + name, file.getUrl()); }
    det.getRange(res.row, DC.ser + 1).setNumberFormat('@'); det.getRange(res.row, DC.file + 1, 1, 2).setValues([[name, serial]]);
  }
  det.getRange(res.row, 1, 1, DET_HEAD.length).setBackground(dups.length ? FI_RED : null);
  if (isNew) P.setProperty(FI_LAST, String(serial));
  // اسم المورد في SuppliersT لا يتغير من الفاتورة أبدًا (updName يُتجاهل): يُعدَّل من SuppliersT يدويًا فقط (قرار المستخدم 10 ديسمبر)
  const nameUpd = '';
  return { ok: true, fi: 1, serial, name, url: file ? file.getUrl() : '', dupOf: dups, note, row: res.row, invId: res.invId, nameUpd };
}
// ما تغيّر من الخانات المقفلة بعد الرفع: رقم الفاتورة، المورد (الرقم الضريبي)، التاريخ. صف InvoiceT برقم n مقارنةً بقيم الفاتورة الآن
function lockedCh_(invV, n, inv, vat, supV) {
  if (!invV.length) return []; const h = invV[0].map(str_), c = k => hIdx_(h, k), ci = c('InvID'); if (ci < 0) return [];
  const r = invV.find((x, i) => i > 0 && idEq_(x[ci], n)); if (!r) return [];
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
  if (tgtSelf_(ss)) return { ok: false, msg: SELF_MSG_, error: SELF_MSG_ };
  const cf = cfgRead_(ss), t = (cf[CY_CFG_TARGET] || {}).id, x = (cf[CFG_EXP] || {}).id, bk = (t && bookOk_(t)) || (x ? bookOk_(x) : null); // نسخة الدمج إن وُجدت (فيها الموردون المدموجون)، وإلا الأصلي — قراءة فقط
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
// book: الملف الذي فيه InvoiceT. كل عمود يُكتب باسمه وحده (كان يكتب خانتين متجاورتين فيقع المسار في InvExpID). لا تُضاف أعمدة في الملف النهائي
function invFileSet_(book, invRow, path, url, cache) { // cache: يُعاد استخدامه لعدة صفوف (يقرأ صف العناوين مرة واحدة فقط)
  if (!invRow) return; const c = cache || {};
  if (!c.sh) { c.sh = sheet_(book, 'InvoiceT'); if (!c.sh) return; const h = c.sh.getRange(1, 1, 1, Math.max(c.sh.getLastColumn(), 1)).getValues()[0].map(str_);
    c.cf = hIdx_(h, INV_FILE_COL) + 1; c.cu = hIdx_(h, INV_URL_COL) + 1; }
  if (c.cf > 0) c.sh.getRange(invRow, c.cf).setValue(safe_(path));
  if (c.cu > 0) c.sh.getRange(invRow, c.cu).setValue(url || '');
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
  values_(detSheet_(ss)).slice(1).forEach(r => { const id = driveId_(r[DC.url]), n = idS_(r[DC.inv]); if (id && idOk_(n)) byFile[id] = n; });
  if (!S.bk) return { ok: false, fi: 1, code: 'tgt', state: S.st, error: 'حدّد الملف النهائي من ⚙️ الإعدادات' };
  const rows = {}, iv = values_(sheet_(S.bk, 'InvoiceT')); if (iv.length) { const h = iv[0].map(str_), ci = hIdx_(h, 'InvID'), cd = hIdx_(h, 'InvDate'), cu = hIdx_(h, INV_URL_COL), cu2 = hIdx_(h, 'InvFileUrl');
    iv.slice(1).forEach((r, k) => { const n0 = idS_(r[ci]), n = idOk_(n0) ? n0 : '', d = r[cd]; if (n) rows[n] = k + 2; if (n) dates[n] = d instanceof Date ? Utilities.formatDate(d, Session.getScriptTimeZone(), 'yyyy-MM-dd') : str_(d);
      [cu, cu2].forEach(c => { const u = c >= 0 ? driveId_(r[c]) : ''; if (n && u && !byFile[u]) byFile[u] = n; }); }); }
  // ربط الملف بفاتورته: «تفاصيل الفواتير» ثم رابط InvFileUrl ثم اسم الملف «الرقم الضريبي-InvID» (ملفات اعتُمدت قبل «تفاصيل الفواتير»)
  const invOf = f => { const a = byFile[f.getId()]; if (a) return a; const m = /^(?:\d{15}|\d{10}|بدون)-(\d+(?:-[0-9A-Fa-f]{2})?)(?:\.[^.]+)?$/.exec(str_(f.getName()).trim()); const n = m ? idS_(m[1]).toUpperCase() : ''; return n && rows[n] ? n : ''; };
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
    if (q) { if (!qs[q]) { qs[q] = subFolder_(S.df, q).f; out.folders.push(q); } f.moveTo(qs[q]); out.moved++; invFileSet_(S.bk, rows[n], q + '/' + f.getName(), f.getUrl(), fc); done[n] = 1; }
    else { if (!nd) nd = subFolder_(S.sf || S.df, NODATE_FOLDER).f; f.moveTo(nd); out.noDates++; invFileSet_(S.bk, rows[n], NODATE_FOLDER + '/' + f.getName(), f.getUrl(), fc); done[n] = 1; } // فاتورة بلا تاريخ
  }
  // تعبئة عمودي الملف في InvoiceT للفواتير التي ملفها في مجلد ربع ولم يُكتب مكانه بعد
  out.filled = 0; const ih = iv.length ? iv[0].map(str_) : [], cf = hIdx_(ih, INV_FILE_COL), ci2 = hIdx_(ih, 'InvID');
  const empty = {}; if (iv.length) iv.slice(1).forEach(r => { const n = idS_(r[ci2]); if (idOk_(n) && (cf < 0 || !str_(r[cf]))) empty[n] = 1; });
  Object.keys(byFile).forEach(fid => { const n = byFile[fid]; if (!empty[n] || done[n] || !rows[n]) return; if (Date.now() - t0 > ms) { out.left++; return; }
    let f = null; try { f = DriveApp.getFileById(fid); if (f.isTrashed()) f = null; } catch (e) { f = null; }
    if (!f) { invFileSet_(S.bk, rows[n], 'لا يوجد ملف', '', fc); return; } // يُكتب مرة واحدة فلا يُعاد فحصه في كل ترتيب
    const p = parentOf_(f), pn = p && p.getId() !== S.df.getId() ? p.getName() + '/' : ''; invFileSet_(S.bk, rows[n], pn + f.getName(), f.getUrl(), fc); out.filled++; });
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
  let T; try { T = tgt_(ss); } catch (e) { return { ok: false, fi: 1, code: 'tgt', error: e.message }; }
  const det = detSheet_(ss), o = detRow_(det, str_(b.id), null, tagOf_(T)), P = PropertiesService.getScriptProperties();
  if (!o && b.keep) { // اعتُمدت قبل «تفاصيل الفواتير»: نجد صفها في InvoiceT عبر الأرشيف أو رقمها التسلسلي ونحذفه
    const fid = driveId_(b.url || ''); if (fid) { try { DriveApp.getFileById(fid).setTrashed(true); } catch (e) { } }
    const r = commit_(ss, [Object.assign({}, b.inv || {}, { id: str_(b.id), Serial: idS_(b.serial), Deleted: true, DeleteReason: b.why || '' })], who || '', { book: T })[0] || {};
    if (b.restore) srcBack_(ss, b);
    return { ok: true, fi: 1, invId: r.invId || '', kept: !!r.kept, note: r.note || '' };
  }
  if (o) {
    const fid = driveId_(o.r[DC.url]); if (fid) { try { DriveApp.getFileById(fid).setTrashed(true); } catch (e) { } }
    if (b.keep) { // حذف فاتورة اعتُمدت سابقًا: تُحذف من InvoiceT ومن مجلد الوجهة، ويبقى رقمها محجوزًا في «تفاصيل الفواتير»
      const r = commit_(ss, [{ id: str_(b.id), Deleted: true, DeleteReason: b.why || '' }], who || '', { book: T })[0] || {};
      det.getRange(o.row, DC.url + 1).setValue(''); det.getRange(o.row, 1, 1, DET_HEAD.length).setBackground(null);
      if (b.restore) srcBack_(ss, b);
      return { ok: true, fi: 1, invId: r.invId || '', kept: !!r.kept, note: r.note || '' };
    }
    // تراجع فوري بعد الاعتماد: يُحذف صفها من InvoiceT ومن التفاصيل، ويُعاد الرقم إن كان آخر رقم أُعطي
    const inv = idS_(o.r[DC.inv]), invSh = sheet_(T, 'InvoiceT');
    if (idOk_(inv) && invSh) { const v = values_(invSh), h = v[0].map(str_), ci = hIdx_(h, 'InvID'); // صف هذه الفاتورة (يعرفه «تفاصيل الفواتير» بعلامة الملف النهائي)
      for (let i = v.length - 1; i > 0; i--) if (idEq_(v[i][ci], inv)) { invSh.deleteRow(i + 1); break; } }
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
  try { const bk = fiState_(SpreadsheetApp.getActiveSpreadsheet()).bk; if (bk) { next = '\nالرقم المؤقت التالي عند الرفع: ' + idTxt_(tmpNext_(values_(sheet_(bk, 'InvoiceT')))); try { next += '\nأكبر InvID في ExpensesT الآن (الأرقام النهائية تبدأ بعده عند الدمج): ' + expMax_(bk, true); } catch (e2) { } } } catch (e) { next = '\n' + (e && e.message || e); }
  ui.alert('رفع جديد', [line(CFG_SRC, S.src), line(CFG_DST, S.dst), line(CFG_EXP, S.exp)].join('\n') + next + '\n\nتعديل المجلدات يكون من زر «⚙️» بجانب «رفع جديد» في التطبيق.', ui.ButtonSet.OK);
}

// ======================================================================================
// ---------- إغلاق الدورة: دمج الإقرار في ExpensesT ثم بدء دورة جديدة (طلب المستخدم 8 ديسمبر) ----------
// المراحل: اختيار الأرباع → نسخة احتياطية من الملفين (يُتحقق منها) → تقرير الفروق (قراءة فقط) → الدمج (إضافة فقط في ExpensesT، وكل صف
// يحمل رقم الدفعة في MergeBatch) → التحقق → (تراجع ممكن قبل الإفراغ) → بدء دورة جديدة: حذف الفواتير المدموجة فقط من InvoiceT في الإقرار،
// وتحديث SuppliersT و ProductsT و SupplierProductT من ExpensesT. لا يُحذف أي صف من ExpensesT إلا صفوف الدفعة نفسها عند التراجع.
// إجابات المستخدم: يُضاف InvFileDoc فقط من أعمدة الإقرار. فواتير ExpensesT وحدها للمراجعة فقط. اختلاف المورد/المنتج: تبقى قيمة ExpensesT
// مع ملاحظة في «سجل الدمج». SupID/ProductID متعارض = أكبر رقم في ExpensesT + 100. المنتج الجديد يُنقل كما هو (Active). الأوراق الأخرى تبقى.
// ======================================================================================
const CY_CFG_FOLDER = 'مجلد النسخ الاحتياطية (إغلاق الدورة)', CY_CFG_CYCLE = 'دورة الإقرار';
const CY_LOG = 'سجل الدمج', CY_DIFF = 'فروق الدمج', CY_MERGED = 'MergedAt', CY_BATCH = 'MergeBatch', CY_NOTE = 'MergeNote';
const CY_LOG_HEAD = ['الدفعة', 'الوقت', 'بواسطة', 'الورقة', 'الإجراء', 'المفتاح', 'التفاصيل', 'القيم السابقة', 'الربع', 'InvID'];
const CY_TABS = ['InvoiceT', 'SuppliersT', 'ProductsT', 'SupplierProductT'];
const CY_SKIP_COLS = ['EnteredBy', CY_BATCH, CY_MERGED, CY_NOTE, 'RevDate', 'UploadedAt', 'Verified', 'VATID', 'InvFile', 'InvFileUrl'];
const CY_INV_FIELDS = ['InvoiceNo', 'SupID', 'InvDate', 'Invamount', 'InvVat', 'Paymethod', 'ProjectID', 'Product', 'ProductID', 'InvNote', INV_URL_COL];
const CY_BK_HOURS = 12; // النسخة الاحتياطية صالحة للدمج 12 ساعة

function cyState_() { try { return JSON.parse(PropertiesService.getScriptProperties().getProperty('CY_STATE') || '{}'); } catch (e) { return {}; } }
function cySave_(s) { PropertiesService.getScriptProperties().setProperty('CY_STATE', JSON.stringify(s)); }
// قاعدة المستخدم 9 ديسمبر: ملف ExpensesT الأصلي (المحدد في الإعدادات) لا يُكتب فيه شيء أبدًا، يُقرأ فقط.
// الدمج والتراجع والتفريغ وتحديث الموردين تتم على «نسخة الدمج»: نسخة واحدة ثابتة من الأصلي تُنشأ عند أول استخدام في مجلد النسخ الاحتياطية
const CY_CFG_TARGET = 'نسخة الدمج من ExpensesT';
function cyTarget_(ss, create, who) {
  const orig = cyExp_(ss), c = cfgRead_(ss)[CY_CFG_TARGET] || {}; let bk = c.id ? bookOk_(c.id) : null;
  if (!bk && c.id && !create) throw new Error('لم أستطع فتح «نسخة الدمج» من ExpensesT المسجلة في الإعدادات');
  if (!bk) { if (!create) throw new Error('لم تُنشأ «نسخة الدمج» من ExpensesT بعد');
    const f = DriveApp.getFileById(orig.getId()).makeCopy('ExpensesT - نسخة الدمج ' + cyStamp_(), cyFolder_(ss, orig, who)); SpreadsheetApp.flush();
    bk = SpreadsheetApp.openById(f.getId()); cfgWrite_(ss, CY_CFG_TARGET, f.getId(), f.getName(), f.getUrl(), who || ''); }
  if (bk.getId() === orig.getId() || bk.getId() === ss.getId()) throw new Error('حماية: «نسخة الدمج» هي الملف الأصلي نفسه، فلم يُكتب شيء. احذف إعداد «' + CY_CFG_TARGET + '» من ورقة الإعدادات');
  return bk;
}
function cyExp_(ss) {
  const x = (cfgRead_(ss)[CFG_EXP] || {}).id, bk = x ? bookOk_(x) : null;
  if (!bk) throw Object.assign(new Error('لم يُحدد ملف ExpensesT أو لا يمكن فتحه. الصق رابطه في ⚙ إعدادات «رفع جديد»'), { code: 'exp' });
  if (bk.getId() === ss.getId()) throw new Error('ملف ExpensesT المحدد هو «نموذج الفواتير» نفسه');
  return bk;
}
function cyTab_(bk, name) { const sh = sheet_(bk, name), v = values_(sh); return { sh, v, h: v.length ? v[0].map(str_) : [], name }; }
const cyC_ = (T, n) => hIdx_(T.h, n);
const cyG_ = (T, r, n) => { const i = cyC_(T, n); return i < 0 ? '' : r[i]; };
const cyNum_ = v => { if (v === '' || v == null) return null; const n = Number(String(v).replace(/,/g, '')); return isFinite(n) ? n : null; };
const cyInt_ = v => { const t = str_(v); return /^\d+$/.test(t) ? Number(t) : null; };
// مقارنة قيمتين بعد التوحيد (الأرقام لهللتين، التاريخ يومًا، النص بلا مسافات زائدة)
function cySame_(a, b) {
  if (a instanceof Date || b instanceof Date) return dKey_(a) === dKey_(b);
  const x = cyNum_(a), y = cyNum_(b);
  if (x !== null && y !== null) return Math.round(x * 100) === Math.round(y * 100);
  const t = v => normD_(str_(v)).replace(/\s+/g, ' ').toLowerCase();
  if (/^(true|false)$/i.test(str_(a)) || /^(true|false)$/i.test(str_(b)) || typeof a === 'boolean' || typeof b === 'boolean') return tf_(a) === tf_(b);
  return t(a) === t(b);
}
const cyShow_ = v => v instanceof Date ? dKey_(v) : str_(v);
const cyQ_ = v => qName_(dKey_(v));
const cyProdCol_ = T => cyC_(T, 'Product') >= 0 ? 'Product' : 'ProductID';

// الأرباع الموجودة في الإقرار (قراءة فقط)
function cyInfo_(ss) {
  const T = cyTab_(ss, 'InvoiceT'); const q = {}; let noDate = 0;
  if (T.v.length) {
    const ci = cyC_(T, 'InvID'), cd = cyC_(T, 'InvDate'), ca = cyC_(T, 'Invamount'), cv = cyC_(T, 'InvVat'), cm = cyC_(T, CY_MERGED), cr = cyC_(T, INV_VER_COL);
    T.v.slice(1).forEach(r => {
      if (!(cyInt_(r[ci]) > 0)) return; const k = cd < 0 ? '' : cyQ_(r[cd]); if (!k) { noDate++; return; }
      const o = q[k] = q[k] || { q: k, n: 0, total: 0, vat: 0, merged: 0, held: 0 };
      if (cm >= 0 && str_(r[cm])) { o.merged++; return; }
      o.n++; o.total += cyNum_(r[ca]) || 0; o.vat += cyNum_(r[cv]) || 0; if (cr >= 0 && str_(r[cr]) === HELD_TXT_) o.held++;
    });
  }
  const qs = Object.keys(q).map(k => q[k]).sort((a, b) => a.q.slice(3) + a.q[1] < b.q.slice(3) + b.q[1] ? 1 : -1);
  qs.forEach(o => { o.total = Math.round(o.total * 100) / 100; o.vat = Math.round(o.vat * 100) / 100; });
  const st = cyState_(), c = cfgRead_(ss), f = c[CY_CFG_FOLDER] || {}, cy = c[CY_CFG_CYCLE] || {};
  const last = st.last && !st.last.undone && !st.last.cleared ? st.last : null;
  let ren = 0; try { ren = cyRenLeft_(ss); } catch (e) { }
  const tg = c[CY_CFG_TARGET] || {}, target = tg.id ? { name: tg.name, url: tg.url || '' } : null; // ملف الدمج (الأصلي لا يُمس)
  return { ok: true, cy: 1, quarters: qs, noDate, backup: st.bk || null, last, ren, target, cycle: cy.id || '', cycleName: cy.name || '', folder: f.id ? { id: f.id, name: f.name } : null, exp: !!(c[CFG_EXP] || {}).id };
}

// المجلد المخصص للنسخ: من الإعدادات، وإلا يُنشأ «نسخ الإقرار الاحتياطية» بجانب ملف ExpensesT
function cyFolder_(ss, xb, who) {
  const c = cfgRead_(ss)[CY_CFG_FOLDER] || {}; let f = folderOk_(c.id);
  if (!f) {
    const par = parentOf_(DriveApp.getFileById(xb.getId())) || DriveApp.getRootFolder();
    f = subFolder_(par, 'نسخ الإقرار الاحتياطية').f; cfgWrite_(ss, CY_CFG_FOLDER, f.getId(), f.getName(), f.getUrl(), who);
  }
  return f;
}
const cyStamp_ = () => Utilities.formatDate(new Date(), Session.getScriptTimeZone(), 'yyyy-MM-dd HHmm');
// نسخة كاملة من الملف + التحقق: نفس عدد الأوراق ونفس عدد الصفوف في الأوراق الأربع
function cyCopy_(bk, name, folder) {
  const file = DriveApp.getFileById(bk.getId()).makeCopy(name, folder); SpreadsheetApp.flush();
  const cp = SpreadsheetApp.openById(file.getId()), bad = [];
  if (cp.getSheets().length !== bk.getSheets().length) bad.push('عدد الأوراق');
  const rows = {};
  CY_TABS.forEach(n => { const a = sheet_(bk, n), b = sheet_(cp, n); const ra = a ? a.getLastRow() : -1, rb = b ? b.getLastRow() : -1; rows[n] = ra; if (ra !== rb) bad.push(n + ' (' + ra + ' / ' + rb + ')'); });
  if (bad.length) { try { file.setTrashed(true); } catch (e) { } throw new Error('النسخة الاحتياطية من «' + bk.getName() + '» لا تطابق الأصل: ' + bad.join('، ') + '. لم يُنفذ شيء'); }
  return { id: file.getId(), name: file.getName(), url: file.getUrl(), rows };
}
function cyBackup_(ss, b, who, tag) {
  const xb = cyTarget_(ss, true, who), qs = (b.quarters || []).map(str_).filter(Boolean), stamp = cyStamp_();
  const root = cyFolder_(ss, xb, who), dir = root.createFolder(stamp + ' - ' + (tag || (qs.join('، ') || 'نسخة')));
  const exp = cyCopy_(xb, xb.getName() + ' - قبل الدمج - ' + stamp, dir), decl = cyCopy_(ss, ss.getName() + ' - قبل الدمج - ' + stamp, dir);
  let app = null;
  if (b.app && typeof b.app === 'string' && b.app.length < 40e6) { const f = dir.createFile('سجلات التطبيق - ' + stamp + '.json', b.app, 'application/json'); app = { id: f.getId(), name: f.getName() }; }
  const bk = { at: new Date().toISOString(), quarters: qs, folder: { id: dir.getId(), name: dir.getName(), url: dir.getUrl() }, root: { id: root.getId(), url: root.getUrl() }, exp, decl, app, by: who };
  if (!tag) { const st = cyState_(); st.bk = bk; cySave_(st); }
  return bk;
}

// ---------- خطة الدمج: الفروق بين الملفين للأرباع المختارة ----------
function cyPlan_(ss, xb, quarters) {
  const Q = {}; quarters.forEach(q => { Q[q] = 1; });
  const D = {}, E = {}; CY_TABS.forEach(n => { D[n] = cyTab_(ss, n); E[n] = cyTab_(xb, n); });
  CY_TABS.forEach(n => { if (!E[n].sh) throw new Error('لم أجد ورقة ' + n + ' في ExpensesT'); if (!D[n].sh) throw new Error('لم أجد ورقة ' + n + ' في الإقرار'); });
  const P = { quarters, sup: [], prod: [], link: [], inv: [], expOnly: [], supMap: {}, prodMap: {}, notes: [], held: [] };
  // ---- الموردون ----
  const ES = E.SuppliersT, DS = D.SuppliersT, eById = {}, eByVat = {}; let maxSup = 0;
  ES.v.slice(1).forEach(r => { const id = cyInt_(cyG_(ES, r, 'SupID')); if (id == null) return; eById[id] = r; if (id > maxSup) maxSup = id; const v = vatShort_(cyG_(ES, r, 'VATID')); if (v !== null && eByVat[v] == null) eByVat[v] = id; });
  const dVat = {}, dIds = {}, eByName = {}, newVat = {}, newName = {}; // قاعدة المستخدم 8 ديسمبر: لا يُدمج سجل مكرر (لا مورد ولا منتج ولا ربط ولا فاتورة)
  ES.v.slice(1).forEach(r => { const id = cyInt_(cyG_(ES, r, 'SupID')), k = nameKey_(cyG_(ES, r, 'SupfName')); if (id != null && k && eByName[k] == null) eByName[k] = id; });
  const cmpCols = (A, B, ra, rb) => A.h.filter(n => n && CY_SKIP_COLS.indexOf(n) < 0 && hIdx_(B.h, n) >= 0 && !/^supid$|^productid$/i.test(n.replace(/\s/g, '')))
    .filter(n => !cySame_(cyG_(A, ra, n), cyG_(B, rb, n))).map(n => ({ f: n, d: cyShow_(cyG_(A, ra, n)), e: cyShow_(cyG_(B, rb, n)) }));
  DS.v.slice(1).forEach(r => {
    const s = cyInt_(cyG_(DS, r, 'SupID')); if (s == null) return; dIds[s] = 1; const v = vatShort_(cyG_(DS, r, 'VATID')); if (v !== null) dVat[s] = v;
    const nm = str_(cyG_(DS, r, 'SupfName')), base = { key: s, name: nm, vat: v };
    let t = v !== null ? eByVat[v] : undefined;
    if (t == null && v === null && nameKey_(nm) && eByName[nameKey_(nm)] != null) t = eByName[nameKey_(nm)]; // مورد بلا رقم ضريبي: المطابقة بالاسم
    const twin = v !== null ? newVat[v] : nameKey_(nm) ? newName[nameKey_(nm)] : undefined; // مكرر داخل الإقرار نفسه: يُضاف مرة واحدة
    if (t == null && twin != null) { P.supMap[s] = twin; P.sup.push(Object.assign(base, { kind: 'map', to: twin, note: 'مكرر في الإقرار: يُربط بـ SupID ' + twin + ' ولا يُضاف مرة ثانية' })); return; }
    if (t != null) {
      if (t !== s) { P.supMap[s] = t; P.sup.push(Object.assign(base, { kind: 'map', to: t, note: 'موجود في ExpensesT برقم SupID ' + t })); return; }
      const df = cmpCols(DS, ES, r, eById[t]); if (df.length) P.sup.push(Object.assign(base, { kind: 'differ', diffs: df, note: 'تبقى قيمة ExpensesT' }));
      return;
    }
    const to = eById[s] || Object.keys(newVat).some(k => newVat[k] === s) || Object.keys(newName).some(k => newName[k] === s) ? (maxSup += ID_JUMP_) : s;
    if (v !== null) newVat[v] = to; else if (nameKey_(nm)) newName[nameKey_(nm)] = to;
    if (to !== s) { P.supMap[s] = to; P.sup.push(Object.assign(base, { kind: 'new', to, note: 'SupID ' + s + ' مأخوذ في ExpensesT لمورد آخر: يُضاف برقم ' + to, r })); return; }
    P.sup.push(Object.assign(base, { kind: 'new', to: s, r }));
  });
  ES.v.slice(1).forEach(r => { const id = cyInt_(cyG_(ES, r, 'SupID')); if (id == null || dIds[id]) return; const v = vatShort_(cyG_(ES, r, 'VATID')); if (v !== null && Object.keys(dVat).some(k => dVat[k] === v)) return;
    P.sup.push({ kind: 'expOnly', key: id, name: str_(cyG_(ES, r, 'SupfName')), vat: v }); });
  const supOf = s => { s = cyInt_(s); return s == null ? s : P.supMap[s] != null ? P.supMap[s] : s; };
  // ---- المنتجات (المطابقة بالاسم بعد التوحيد) ----
  const EP = E.ProductsT, DP = D.ProductsT, pById = {}, pByName = {}; let maxProd = 0;
  EP.v.slice(1).forEach(r => { const id = cyInt_(cyG_(EP, r, 'ProductID')); if (id == null) return; pById[id] = r; if (id > maxProd) maxProd = id; const k = prodKey_(cyG_(EP, r, 'ProductName')); if (k && pByName[k] == null) pByName[k] = id; });
  const dPN = {}, dPI = {}, newP = {};
  DP.v.slice(1).forEach(r => {
    const p = cyInt_(cyG_(DP, r, 'ProductID')); if (p == null) return; dPI[p] = 1; const nm = str_(cyG_(DP, r, 'ProductName')), k = prodKey_(nm); if (k) dPN[k] = 1;
    const base = { key: p, name: nm }, t = k ? pByName[k] : undefined;
    if (t == null && k && newP[k] != null) { P.prodMap[p] = newP[k]; P.prod.push(Object.assign(base, { kind: 'map', to: newP[k], note: 'مكرر في الإقرار: يُربط بـ ProductID ' + newP[k] + ' ولا يُضاف مرة ثانية' })); return; }
    if (t != null) {
      if (t !== p) { P.prodMap[p] = t; P.prod.push(Object.assign(base, { kind: 'map', to: t, note: 'موجود في ExpensesT برقم ProductID ' + t })); return; }
      const df = cmpCols(DP, EP, r, pById[t]).filter(x => !/^mergtargetproductid$/i.test(x.f)); if (df.length) P.prod.push(Object.assign(base, { kind: 'differ', diffs: df, note: 'تبقى قيمة ExpensesT' }));
      return;
    }
    const to = pById[p] || Object.keys(newP).some(x => newP[x] === p) ? (maxProd += ID_JUMP_) : p; if (k) newP[k] = to;
    if (to !== p) { P.prodMap[p] = to; P.prod.push(Object.assign(base, { kind: 'new', to, note: 'ProductID ' + p + ' مأخوذ في ExpensesT لمنتج آخر: يُضاف برقم ' + to, r })); return; }
    P.prod.push(Object.assign(base, { kind: 'new', to: p, r }));
  });
  EP.v.slice(1).forEach(r => { const id = cyInt_(cyG_(EP, r, 'ProductID')); if (id == null || dPI[id]) return; const k = prodKey_(cyG_(EP, r, 'ProductName')); if (k && dPN[k]) return; P.prod.push({ kind: 'expOnly', key: id, name: str_(cyG_(EP, r, 'ProductName')) }); });
  const prodOf = p => { p = cyInt_(p); return p == null ? p : P.prodMap[p] != null ? P.prodMap[p] : p; };
  // ---- ربط المورد بالمنتج ----
  const EL = E.SupplierProductT, DL = D.SupplierProductT, eL = {}, dL = {};
  EL.v.slice(1).forEach(r => { const s = cyInt_(cyG_(EL, r, 'SupID')), p = cyInt_(cyG_(EL, r, 'ProductID')); if (s != null && p != null) eL[s + '|' + p] = r; });
  DL.v.slice(1).forEach(r => {
    const s0 = cyInt_(cyG_(DL, r, 'SupID')), p0 = cyInt_(cyG_(DL, r, 'ProductID')); if (s0 == null || p0 == null) return;
    const s = supOf(s0), p = prodOf(p0), k = s + '|' + p; if (dL[k]) return; dL[k] = 1;
    if (eL[k]) { const a = cyG_(DL, r, 'Active'), b = cyG_(EL, eL[k], 'Active'); if (cyC_(DL, 'Active') >= 0 && cyC_(EL, 'Active') >= 0 && !cySame_(a === '' ? true : a, b === '' ? true : b)) P.link.push({ kind: 'differ', key: k, diffs: [{ f: 'Active', d: cyShow_(a), e: cyShow_(b) }], note: 'تبقى قيمة ExpensesT' }); return; }
    P.link.push({ kind: 'new', key: k, s, p, r });
  });
  Object.keys(eL).forEach(k => { if (!dL[k]) P.link.push({ kind: 'expOnly', key: k }); });
  // ---- أسماء للعرض: المورد والمنتج والمشروع من كل ملف ----
  const nmap = (T, k, n) => { const o = {}; T.v.slice(1).forEach(r => { const id = cyInt_(cyG_(T, r, k)); if (id != null) o[id] = str_(cyG_(T, r, n)); }); return o; };
  const eSN = nmap(ES, 'SupID', 'SupfName'), dSN = nmap(DS, 'SupID', 'SupfName'), ePN = nmap(EP, 'ProductID', 'ProductName'), dPN2 = nmap(DP, 'ProductID', 'ProductName');
  P.link.forEach(o => { const [a, b] = String(o.key).split('|').map(Number); o.name = (eSN[a] || dSN[a] || ('SupID ' + a)) + ' ← ' + (ePN[b] || dPN2[b] || ('ProductID ' + b)); });
  const prj = bk => { const T = cyTab_(bk, 'ProjectsT'); return T.sh ? nmap(T, 'ProjectID', 'ProjectName') : {}; }, ePJ = prj(xb), dPJ = prj(ss);
  const info = (T, r, sn, pn, pj, pc, vatOf) => { const s = cyInt_(cyG_(T, r, 'SupID')), p = cyInt_(cyG_(T, r, pc)), j = cyInt_(cyG_(T, r, 'ProjectID'));
    return { supName: s == null ? '' : sn[s] || '', vatNo: vatOf(s), prod: p == null ? str_(cyG_(T, r, pc)) : (pn[p] ? pn[p] + ' (' + p + ')' : String(p)), proj: j == null ? str_(cyG_(T, r, 'ProjectID')) : (pj[j] ? pj[j] + ' (' + j + ')' : String(j)),
      pay: str_(cyG_(T, r, 'Paymethod')), tax: cyNum_(cyG_(T, r, 'InvVat')), note: str_(cyG_(T, r, 'InvNote')) }; };
  // ---- الفواتير ----
  const EI = E.InvoiceT, DI = D.InvoiceT, eSupVat = {}; ES.v.slice(1).forEach(r => { const id = cyInt_(cyG_(ES, r, 'SupID')), v = vatShort_(cyG_(ES, r, 'VATID')); if (id != null && v !== null) eSupVat[id] = v; });
  const ePC = cyProdCol_(EI), dPC = cyProdCol_(DI);
  const eInv = {}, eKey = {}; let maxInv = 0;
  EI.v.slice(1).forEach(r => { const n = cyInt_(cyG_(EI, r, 'InvID')); if (!(n > 0)) return; eInv[n] = r; if (n > maxInv) maxInv = n; const v = eSupVat[cyInt_(cyG_(EI, r, 'SupID'))], k = invKey_(cyG_(EI, r, 'InvoiceNo')); if (v != null && k) (eKey[v + '|' + k] = eKey[v + '|' + k] || []).push(n); });
  const dAll = {}, dKeys = {}; let maxD = 0;
  const cm = cyC_(DI, CY_MERGED), cr = cyC_(DI, INV_VER_COL), newInv = {};
  DI.v.slice(1).forEach((r, i) => {
    const n = cyInt_(cyG_(DI, r, 'InvID')); if (!(n > 0)) return; dAll[n] = 1; if (n > maxD && !isTmp_(n)) maxD = n; // الأرقام المؤقتة لا تدخل في حساب الرقم النهائي
    const s = cyInt_(cyG_(DI, r, 'SupID')), v = s != null ? (dVat[s] != null ? dVat[s] : eSupVat[supOf(s)]) : null, k = invKey_(cyG_(DI, r, 'InvoiceNo')), key = v != null && k ? v + '|' + k : '';
    if (key) dKeys[key] = 1;
    const q = cyQ_(cyG_(DI, r, 'InvDate')); if (!Q[q] || (cm >= 0 && str_(r[cm]))) return;
    const base = Object.assign(info(DI, r, Object.assign({}, eSN, dSN), Object.assign({}, ePN, dPN2), Object.assign({}, ePJ, dPJ), dPC, () => v), { key: n, row: i + 2, q, up: str_(cyG_(DI, r, INV_UP_COL)), no: str_(cyG_(DI, r, 'InvoiceNo')), date: dKey_(cyG_(DI, r, 'InvDate')), total: cyNum_(cyG_(DI, r, 'Invamount')), vat: cyNum_(cyG_(DI, r, 'InvVat')), sup: s, vatNo: v, ik: key });
    if (cr >= 0 && str_(r[cr]) === HELD_TXT_) { P.held.push(n); return; }
    const er = eInv[n], hit0 = key ? eKey[key] : null;
    const twin = key ? newInv[key] : null; // نفس الفاتورة مرتين في الإقرار: تُدمج الأولى فقط
    if (twin && !(er && hit0 && hit0.indexOf(n) >= 0)) { P.inv.push(Object.assign(base, { kind: 'dup', with: [twin.key], other: { no: twin.no, supName: twin.supName, date: twin.date, total: twin.total }, note: 'مكررة في الإقرار' })); return; }
    if (hit0 && hit0.length && hit0.indexOf(n) < 0) { const o = eInv[hit0[0]]; P.inv.push(Object.assign(base, { kind: 'dup', with: hit0, other: Object.assign(info(EI, o, eSN, ePN, ePJ, ePC, s => eSupVat[s] == null ? null : eSupVat[s]), { no: str_(cyG_(EI, o, 'InvoiceNo')), date: dKey_(cyG_(EI, o, 'InvDate')), total: cyNum_(cyG_(EI, o, 'Invamount')) }) })); return; }
    if (key) newInv[key] = base;
    if (er) {
      const ev = eSupVat[cyInt_(cyG_(EI, er, 'SupID'))], ek = invKey_(cyG_(EI, er, 'InvoiceNo'));
      if (key && ev != null && ev + '|' + ek === key) {
        const df = [];
        CY_INV_FIELDS.forEach(f => { if (f === 'Product' || f === 'ProductID') return; if (cyC_(EI, f) < 0 || cyC_(DI, f) < 0) return;
          let a = cyG_(DI, r, f); const b = cyG_(EI, er, f); if (f === 'SupID') a = supOf(a); if (f === INV_URL_COL && !str_(a)) return; if (!cySame_(a, b)) df.push({ f, d: cyShow_(a), e: cyShow_(b) }); });
        if (cyC_(EI, ePC) >= 0 && cyC_(DI, dPC) >= 0) { const a = prodOf(cyG_(DI, r, dPC)), b = cyG_(EI, er, ePC); if (!cySame_(a == null ? '' : a, b)) df.push({ f: ePC, d: cyShow_(a), e: cyShow_(b) }); }
        P.inv.push(Object.assign(base, df.length ? { kind: 'differ', diffs: df } : { kind: 'equal' })); return;
      }
      P.inv.push(Object.assign(base, { kind: 'clash', other: Object.assign(info(EI, er, eSN, ePN, ePJ, ePC, s => eSupVat[s] == null ? null : eSupVat[s]), { no: str_(cyG_(EI, er, 'InvoiceNo')), date: dKey_(cyG_(EI, er, 'InvDate')), total: cyNum_(cyG_(EI, er, 'Invamount')), sup: str_(cyG_(EI, er, 'SupID')) }) })); return;
    }
    const hit = key ? eKey[key] : null;
    if (hit && hit.length) { const o = eInv[hit[0]]; P.inv.push(Object.assign(base, { kind: 'dup', with: hit, other: Object.assign(info(EI, o, eSN, ePN, ePJ, ePC, s => eSupVat[s] == null ? null : eSupVat[s]), { no: str_(cyG_(EI, o, 'InvoiceNo')), date: dKey_(cyG_(EI, o, 'InvDate')), total: cyNum_(cyG_(EI, o, 'Invamount')) }) })); return; }
    P.inv.push(Object.assign(base, { kind: 'new' }));
  });
  EI.v.slice(1).forEach(r => { const n = cyInt_(cyG_(EI, r, 'InvID')); if (!(n > 0) || dAll[n]) return; const q = cyQ_(cyG_(EI, r, 'InvDate')); if (!Q[q]) return;
    const v = eSupVat[cyInt_(cyG_(EI, r, 'SupID'))], k = invKey_(cyG_(EI, r, 'InvoiceNo')); if (v != null && k && dKeys[v + '|' + k]) return;
    P.expOnly.push(Object.assign(info(EI, r, eSN, ePN, ePJ, ePC, s => eSupVat[s] == null ? null : eSupVat[s]), { key: n, q, no: str_(cyG_(EI, r, 'InvoiceNo')), date: dKey_(cyG_(EI, r, 'InvDate')), total: cyNum_(cyG_(EI, r, 'Invamount')), vat: cyNum_(cyG_(EI, r, 'InvVat')), sup: str_(cyG_(EI, r, 'SupID')) })); });
  P.maxInv = Math.max(maxInv, maxD); P.D = D; P.E = E;
  return P;
}
// ملخص الخطة للتطبيق (بلا الصفوف الخام)
function cyOut_(P) {
  const strip = a => a.map(o => { const c = Object.assign({}, o); delete c.r; delete c.row; return c; });
  const cnt = (a, k) => a.filter(o => o.kind === k).length;
  const need = P.inv.filter(o => o.kind === 'differ').map(o => o.key); // المكررة لا تُدمج أبدًا، والمتعارضة تأخذ رقمًا جديدًا تلقائيًا (بلا قرار)
  return { quarters: P.quarters, inv: strip(P.inv), expOnly: P.expOnly, sup: strip(P.sup), prod: strip(P.prod), link: strip(P.link).filter(o => o.kind !== 'expOnly'), linkExpOnly: cnt(P.link, 'expOnly'), held: P.held, need, maxInv: P.maxInv,
    count: { inv: { new: cnt(P.inv, 'new'), equal: cnt(P.inv, 'equal'), differ: cnt(P.inv, 'differ'), dup: cnt(P.inv, 'dup'), clash: cnt(P.inv, 'clash'), expOnly: P.expOnly.length },
      sup: { new: cnt(P.sup, 'new'), map: cnt(P.sup, 'map'), differ: cnt(P.sup, 'differ'), expOnly: cnt(P.sup, 'expOnly') },
      prod: { new: cnt(P.prod, 'new'), map: cnt(P.prod, 'map'), differ: cnt(P.prod, 'differ'), expOnly: cnt(P.prod, 'expOnly') },
      link: { new: cnt(P.link, 'new'), differ: cnt(P.link, 'differ'), expOnly: cnt(P.link, 'expOnly') } } };
}
const CY_KIND_ = { new: 'في الإقرار فقط (رقم نهائي عند الدمج إن كان مؤقتًا)', equal: 'في الملفين ومتطابقة', differ: 'في الملفين مع اختلاف', dup: 'مكررة (لا تُدمج)', clash: 'تعارض رقم', map: 'موجود برقم آخر', expOnly: 'في ExpensesT فقط' };
function cyDiffSheet_(ss, P) {
  let sh = sheet_(ss, CY_DIFF); if (!sh) { sh = ss.insertSheet(CY_DIFF); if (sh.setRightToLeft) sh.setRightToLeft(true); }
  const W = 15, rows = [['الأرباع: ' + P.quarters.join('، '), 'الوقت: ' + cyStamp_()], ['النوع', 'الورقة', 'المفتاح', 'الحقل', 'في الإقرار', 'في ExpensesT', 'ملاحظة / الإجراء', 'المورد', 'الرقم الضريبي', 'التاريخ', 'المبلغ', 'الضريبة', 'المنتج', 'المشروع', 'طريقة الدفع', 'ملاحظات']];
  const ex = o => o && o.no != null ? [o.supName || '', o.vatNo == null ? '' : String(o.vatNo), o.date || '', o.total == null ? '' : o.total, o.tax == null ? (o.vat == null ? '' : o.vat) : o.tax, o.prod || '', o.proj || '', o.pay || '', o.note || ''] : [];
  const put = (sheet, o) => { const k = CY_KIND_[o.kind] || o.kind;
    if (o.diffs && o.diffs.length) o.diffs.forEach(d => rows.push([k, sheet, sheet === 'InvoiceT' ? idTxt_(o.key) : String(o.key), d.f, d.d, d.e, o.note || ''].concat(ex(o))));
    else rows.push([k, sheet, sheet === 'InvoiceT' ? idTxt_(o.key) : String(o.key), '', o.name || (o.no ? 'فاتورة ' + o.no : ''), o.other ? 'فاتورة ' + o.other.no + ' · ' + (o.other.supName || '') + ' · ' + (o.other.date || '') + ' · ' + (o.other.total == null ? '' : o.other.total) : '', o.note || (o.to != null ? '→ ' + o.to : '')].concat(ex(o))); };
  P.inv.forEach(o => put('InvoiceT', o)); P.expOnly.forEach(o => put('InvoiceT', Object.assign({ kind: 'expOnly' }, o, { name: 'فاتورة ' + o.no })));
  P.sup.forEach(o => put('SuppliersT', o)); P.prod.forEach(o => put('ProductsT', o)); P.link.filter(o => o.kind !== 'expOnly').forEach(o => put('SupplierProductT', o));
  const full = rows.map(r => { r = r.slice(0, W); while (r.length < W) r.push(''); return r.map(v => safe_(v)); });
  sh.clearContents(); sh.getRange(1, 1, full.length, W).setNumberFormat('@').setValues(full); sh.getRange(2, 1, 1, W).setFontWeight('bold');
}
function cyDiff_(ss, b, who) {
  if (tgtSelf_(ss)) return { ok: false, cy: 1, error: SELF_MSG_ };
  const qs = (b.quarters || []).map(str_).filter(q => /^Q[1-4]-\d{4}$/.test(q)); if (!qs.length) return { ok: false, cy: 1, error: 'اختر ربعًا واحدًا على الأقل' };
  const xb = cyTarget_(ss, true, who), P = cyPlan_(ss, xb, qs); cyDiffSheet_(ss, P);
  return Object.assign({ ok: true, cy: 1, sheet: CY_DIFF }, cyOut_(P));
}

// ---------- الدمج ----------
// كتابة صفوف جديدة في ورقة ExpensesT حسب أسماء الأعمدة. الأعمدة التي فيها معادلات لا يُكتب فيها، وتُنسخ معادلة آخر صف إليها
function cyAppend_(T, objs, batch) {
  if (!objs.length) return 0;
  if (cyC_(T, CY_BATCH) < 0) ensureCol_(T.sh, T.h, CY_BATCH);
  // عمود المعادلات = عمود فيه معادلة في آخر صف (لا تكفي معادلة قديمة في خلية واحدة، وإلا تضيع قيم الإقرار في ذلك العمود)
  const lr = T.sh.getLastRow(), lc = T.h.length, fx = lr >= 2 ? T.sh.getRange(lr, 1, 1, lc).getFormulas()[0] : [];
  const fCols = {}; fx.forEach((f, i) => { if (f) fCols[i] = 1; });
  const rows = objs.map(o => T.h.map((n, i) => fCols[i] ? null : n === CY_BATCH ? batch : Object.prototype.hasOwnProperty.call(o, n.toLowerCase().replace(/\s/g, '')) ? o[n.toLowerCase().replace(/\s/g, '')] : ''));
  const r0 = lr + 1;
  // كتابة كل مجموعة أعمدة متتالية بلا معادلات
  let i = 0; while (i < lc) { if (fCols[i]) { i++; continue; } let j = i; while (j + 1 < lc && !fCols[j + 1]) j++;
    T.sh.getRange(r0, i + 1, rows.length, j - i + 1).setValues(rows.map(r => r.slice(i, j + 1))); i = j + 1; }
  if (lr >= 2) { T.sh.getRange(lr, 1, 1, lc).copyTo(T.sh.getRange(r0, 1, rows.length, lc), SpreadsheetApp.CopyPasteType.PASTE_FORMAT, false);
    Object.keys(fCols).forEach(c => { const src = T.sh.getRange(lr, +c + 1); if (src.getFormula()) src.copyTo(T.sh.getRange(r0, +c + 1, rows.length, 1), SpreadsheetApp.CopyPasteType.PASTE_FORMULA, false); }); }
  const vc = cyC_(T, 'VATID'); if (vc >= 0) T.sh.getRange(r0, vc + 1, rows.length, 1).setNumberFormat('0');
  return rows.length;
}
// صف المصدر (الإقرار) ككائن بأسماء الأعمدة الموحدة، بلا أعمدة الإقرار الخاصة
function cyObj_(T, r, skip) { const o = {}; T.h.forEach((n, i) => { if (!n) return; const k = n.toLowerCase().replace(/\s/g, ''); if ((skip || []).some(s => s.toLowerCase().replace(/\s/g, '') === k)) return; o[k] = r[i]; }); return o; }
function cyLogSheet_(ss) { let sh = sheet_(ss, CY_LOG); if (!sh) { sh = ss.insertSheet(CY_LOG); sh.getRange(1, 1, 1, CY_LOG_HEAD.length).setValues([CY_LOG_HEAD]).setFontWeight('bold'); sh.setFrozenRows(1); if (sh.setRightToLeft) sh.setRightToLeft(true); } return sh; }
function cyMerge_(ss, b, who) {
  if (tgtSelf_(ss)) return { ok: false, cy: 1, error: SELF_MSG_ };
  const st = cyState_(), qs = (b.quarters || []).map(str_).filter(q => /^Q[1-4]-\d{4}$/.test(q)), dec = b.dec || {};
  if (!qs.length) return { ok: false, cy: 1, error: 'اختر ربعًا واحدًا على الأقل' };
  const bk = st.bk; if (!bk || Date.now() - Date.parse(bk.at) > CY_BK_HOURS * 36e5 || qs.some(q => bk.quarters.indexOf(q) < 0))
    return { ok: false, cy: 1, code: 'backup', error: 'اعمل نسخة احتياطية جديدة لهذه الأرباع أولًا (النسخة صالحة ' + CY_BK_HOURS + ' ساعة)' };
  try { DriveApp.getFileById(bk.exp.id).getName(); DriveApp.getFileById(bk.decl.id).getName(); } catch (e) { return { ok: false, cy: 1, code: 'backup', error: 'لم أجد ملفات النسخة الاحتياطية. اعمل نسخة جديدة' }; }
  const xb = cyTarget_(ss, false), P = cyPlan_(ss, xb, qs);
  if (P.held.length) return { ok: false, cy: 1, error: 'في الأرباع المختارة فواتير «قيد المراجعة» في الإقرار (InvID ' + P.held.map(idTxt_).join('، ') + '): اعتمدها أو احذفها أولًا' };
  // كل فرق يحتاج قرارًا: إن ظهر فرق جديد لم يره المستخدم نتوقف ونطلب مراجعة التقرير من جديد
  const miss = P.inv.filter(o => o.kind === 'differ' && !/^(exp|decl)$/.test(dec[o.key] || ''));
  if (miss.length) return Object.assign({ ok: false, cy: 1, code: 'redo', error: 'تغيّرت الفروق أو ينقص قرار لـ ' + miss.length + ' فاتورة (InvID ' + miss.slice(0, 10).map(o => o.key).join('، ') + '). راجع التقرير من جديد' }, cyOut_(P));
  const batch = 'M-' + Utilities.formatDate(new Date(), Session.getScriptTimeZone(), 'yyyy-MM-dd-HHmmss'), now = new Date(), log = [], D = P.D, E = P.E;
  const L = (sheet, act, key, det, old, q, inv) => log.push([batch, now, who, sheet, act, String(key), det || '', old ? JSON.stringify(old) : '', q || '', inv || '']);
  // 1) الموردون الجدد
  const supRows = P.sup.filter(o => o.kind === 'new').map(o => { const x = cyObj_(D.SuppliersT, o.r, ['EnteredBy']); x.supid = o.to; if ('enteredby' in x || cyC_(E.SuppliersT, 'EnteredBy') >= 0) x.enteredby = 'merge ' + batch; L('SuppliersT', 'إضافة', o.to, o.name + (o.note ? ' · ' + o.note : '')); return x; });
  P.sup.filter(o => o.kind === 'map').forEach(o => L('SuppliersT', 'ربط برقم موجود', o.key, o.note));
  P.sup.filter(o => o.kind === 'differ').forEach(o => L('SuppliersT', 'بقيت قيمة ExpensesT', o.key, o.name + ': ' + o.diffs.map(d => d.f + ' الإقرار «' + d.d + '» / ExpensesT «' + d.e + '»').join(' · ')));
  cyAppend_(E.SuppliersT, supRows, batch);
  // 2) المنتجات
  const prodRows = P.prod.filter(o => o.kind === 'new').map(o => { const x = cyObj_(D.ProductsT, o.r, ['EnteredBy']); x.productid = o.to; const mt = cyInt_(x.mergtargetproductid); if (mt != null && P.prodMap[mt] != null) x.mergtargetproductid = P.prodMap[mt]; x.enteredby = 'merge ' + batch; L('ProductsT', 'إضافة', o.to, o.name + (o.note ? ' · ' + o.note : '')); return x; });
  P.prod.filter(o => o.kind === 'map').forEach(o => L('ProductsT', 'ربط برقم موجود', o.key, o.name + ' · ' + o.note));
  P.prod.filter(o => o.kind === 'differ').forEach(o => L('ProductsT', 'بقيت قيمة ExpensesT', o.key, o.name + ': ' + o.diffs.map(d => d.f + ' الإقرار «' + d.d + '» / ExpensesT «' + d.e + '»').join(' · ')));
  cyAppend_(E.ProductsT, prodRows, batch);
  // 3) الروابط
  const linkRows = P.link.filter(o => o.kind === 'new').map(o => { const x = cyObj_(D.SupplierProductT, o.r, ['EnteredBy']); x.supid = o.s; x.productid = o.p; x.enteredby = 'merge ' + batch; L('SupplierProductT', 'إضافة', o.key); return x; });
  P.link.filter(o => o.kind === 'differ').forEach(o => L('SupplierProductT', 'بقيت قيمة ExpensesT', o.key, o.diffs.map(d => d.f + ' الإقرار «' + d.d + '» / ExpensesT «' + d.e + '»').join(' · ')));
  cyAppend_(E.SupplierProductT, linkRows, batch);
  // 4) تصحيح الأرقام في الإقرار نفسه (SupID و ProductID) حتى يطابق ExpensesT
  const remap = (T, col, map, sheet) => { const c = cyC_(T, col); if (c < 0 || !Object.keys(map).length) return; let ch = 0;
    const colV = T.v.slice(1).map(r => { const n = cyInt_(r[c]); if (n != null && map[n] != null) { ch++; return [map[n]]; } return [r[c]]; });
    if (ch) { T.sh.getRange(2, c + 1, colV.length, 1).setValues(colV); colV.forEach((x, i) => { T.v[i + 1][c] = x[0]; }); L('الإقرار: ' + sheet, 'تصحيح ' + col, Object.keys(map).map(k => k + '→' + map[k]).join('، '), ch + ' خلية'); } };
  remap(D.InvoiceT, 'SupID', P.supMap, 'InvoiceT'); remap(D.SupplierProductT, 'SupID', P.supMap, 'SupplierProductT');
  remap(D.InvoiceT, cyProdCol_(D.InvoiceT), P.prodMap, 'InvoiceT'); remap(D.SupplierProductT, 'ProductID', P.prodMap, 'SupplierProductT');
  { const sm = {}, pm = {}; const dS = {}, dP = {}; D.SuppliersT.v.slice(1).forEach(r => { dS[cyInt_(cyG_(D.SuppliersT, r, 'SupID'))] = 1; }); D.ProductsT.v.slice(1).forEach(r => { dP[cyInt_(cyG_(D.ProductsT, r, 'ProductID'))] = 1; });
    Object.keys(P.supMap).forEach(k => { if (!dS[P.supMap[k]]) sm[k] = P.supMap[k]; }); Object.keys(P.prodMap).forEach(k => { if (!dP[P.prodMap[k]]) pm[k] = P.prodMap[k]; });
    remap(D.SuppliersT, 'SupID', sm, 'SuppliersT'); remap(D.ProductsT, 'ProductID', pm, 'ProductsT'); }
  // 5) الفواتير
  const DI = D.InvoiceT, EI = E.InvoiceT; [CY_MERGED, CY_BATCH, CY_NOTE].forEach(n => { if (cyC_(DI, n) < 0) ensureCol_(DI.sh, DI.h, n); });
  if (cyC_(EI, INV_URL_COL) < 0) ensureCol_(EI.sh, EI.h, INV_URL_COL);
  let next = P.maxInv; const renum = {}, mark = [], invRows = [], upd = [];
  // الأرقام النهائية: كل فاتورة برقم مؤقت + كل فاتورة رقمها مأخوذ في ExpensesT لفاتورة أخرى (تعارض)، مرتبة بتاريخ الفاتورة ثم وقت الرفع،
  // تأخذ أرقامًا متتالية بعد أكبر رقم في الملفين. يُكتب العمود كله مرة واحدة، وتُعاد تسمية الملفات بعد ذلك على دفعات (cyRen_)
  const fin = {}, ord = x => x || '9999';
  P.inv.filter(o => o.kind === 'clash' || (o.kind === 'new' && isTmp_(o.key)))
    .sort((a, b) => ord(a.date) < ord(b.date) ? -1 : ord(a.date) > ord(b.date) ? 1 : ord(a.up) < ord(b.up) ? -1 : ord(a.up) > ord(b.up) ? 1 : a.key - b.key)
    .forEach(o => { fin[o.key] = ++next; });
  const jobs = cyRenumAll_(ss, DI, P.inv.filter(o => fin[o.key]).map(o => ({ o, n: fin[o.key] })));
  const eRow = {}; EI.v.slice(1).forEach((r, i) => { const n = cyInt_(cyG_(EI, r, 'InvID')); if (n > 0) eRow[n] = i + 2; });
  const dPC = cyProdCol_(DI), ePC = cyProdCol_(EI);
  const toExp = (r, n) => { const x = cyObj_(DI, r, CY_SKIP_COLS.filter(c => c !== INV_URL_COL)); x.invid = n; x.supid = cyG_(DI, r, 'SupID');
    const pv = cyG_(DI, r, dPC); delete x.product; delete x.productid; x[ePC.toLowerCase()] = pv; if (cyC_(EI, 'EnteredBy') >= 0) x.enteredby = str_(cyG_(DI, r, 'EnteredBy')) || 'application'; return x; };
  P.inv.forEach(o => {
    const r = DI.v[o.row - 1], d = dec[o.key] || '';
    if (o.kind === 'equal') { mark.push([o, 'موجودة مسبقًا في ExpensesT']); L('InvoiceT', 'موجودة ومتطابقة', o.key, o.no, null, o.q, o.key); return; }
    if (o.kind === 'differ') {
      if (d === 'exp') { mark.push([o, 'بقيت قيم ExpensesT']); L('InvoiceT', 'بقيت قيمة ExpensesT', o.key, o.diffs.map(x => x.f + ' الإقرار «' + x.d + '» / ExpensesT «' + x.e + '»').join(' · '), null, o.q, o.key); return; }
      const old = {}; o.diffs.forEach(x => { const c = cyC_(EI, x.f); if (c < 0) return; const ov = EI.v[eRow[o.key] - 1][c]; old[x.f] = ov instanceof Date ? dKey_(ov) : ov; let v = x.f === ePC ? cyG_(DI, r, dPC) : cyG_(DI, r, x.f); if (x.f === 'InvDate' && !(v instanceof Date) && /^\d{4}-\d{2}-\d{2}$/.test(str_(v))) v = new Date(str_(v) + 'T00:00:00'); upd.push([eRow[o.key], c + 1, v]); });
      mark.push([o, 'حُدّثت في ExpensesT بقيم الإقرار']); L('InvoiceT', 'تحديث بقيم الإقرار', o.key, Object.keys(old).join('، '), old, o.q, o.key); return;
    }
    if (o.kind === 'dup') { mark.push([o, 'لم تُضف: مكررة للفاتورة InvID ' + o.with.join('، ') + (o.note === 'مكررة في الإقرار' ? ' في الإقرار (أُضيفت مرة واحدة)' : ' في ExpensesT')]); L('InvoiceT', 'تخطٍ (مكررة)', o.key, 'مكررة لـ InvID ' + o.with.join('، '), null, o.q, o.key); return; }
    let n = o.key;
    if (fin[o.key]) { n = fin[o.key]; renum[o.key] = n; L('InvoiceT', o.kind === 'clash' ? 'رقم جديد (تعارض)' : 'رقم نهائي', o.key, 'InvID ' + idTxt_(o.key) + ' → ' + n, null, o.q, n); }
    invRows.push(toExp(DI.v[o.row - 1], n)); mark.push([Object.assign({}, o, { key: n }), 'أُضيفت إلى ExpensesT']);
    L('InvoiceT', 'إضافة', n, o.no + ' · ' + o.date, null, o.q, n);
  });
  invRows.sort((a, b) => a.invid - b.invid);
  upd.forEach(u => EI.sh.getRange(u[0], u[1]).setValue(u[2]));
  cyAppend_(EI, invRows, batch);
  // 6) تعليم المدموجة في الإقرار، ثم السجل
  const cM = cyC_(DI, CY_MERGED) + 1, cB = cyC_(DI, CY_BATCH) + 1, cN = cyC_(DI, CY_NOTE) + 1;
  if (mark.length) { const nR = DI.v.length - 1, col = c => DI.v.slice(1).map(r => [r[c - 1] === undefined ? '' : r[c - 1]]), M0 = col(cM), B0 = col(cB), N0 = col(cN); // عمود كامل بكتابة واحدة (أسرع)
    mark.forEach(([o, note]) => { M0[o.row - 2] = [now]; B0[o.row - 2] = [batch]; N0[o.row - 2] = [note]; });
    [[cM, M0], [cB, B0], [cN, N0]].forEach(([c, v]) => DI.sh.getRange(2, c, nR, 1).setValues(v)); }
  jobs.forEach(j => L('ملفات الوجهة', CY_REN, j.fid, '-' + j.from + ' → -' + j.to, { from: j.from, to: j.to }, j.q, j.n));
  if (log.length) { const sh = cyLogSheet_(ss); sh.getRange(sh.getLastRow() + 1, 1, log.length, CY_LOG_HEAD.length).setValues(log.map(r => r.map((v, i) => i === 1 ? v : safe_(v)))); }
  SpreadsheetApp.flush(); expUncache_(ss); supUncache_(ss); supUncache_(xb);
  // 7) التحقق: كل فاتورة عُلّمت (عدا المتخطاة) موجودة في ExpensesT بنفس الفاتورة، والمجاميع
  const V = cyVerify_(ss, xb, batch);
  st.last = { batch, at: now.toISOString(), quarters: qs, by: who, added: { inv: invRows.length, sup: supRows.length, prod: prodRows.length, link: linkRows.length }, updated: upd.length ? P.inv.filter(o => o.kind === 'differ' && dec[o.key] === 'decl').length : 0,
    skipped: P.inv.filter(o => o.kind === 'dup').length, renum: Object.keys(renum).length, verified: V.ok, verify: V }; // جدول الأرقام في «سجل الدمج» (خصائص السكربت محدودة الحجم)
  cySave_(st);
  return { ok: true, cy: 1, last: st.last, renum, ren: jobs.length };
}
// أرقام جديدة لعدة فواتير في الإقرار دفعة واحدة (الرقم النهائي للمؤقتة، أو رقم جديد للمتعارضة، أو العكس عند التراجع):
// عمود InvID ومسار الملف InvFile في InvoiceT، و«تفاصيل الفواتير»، بكتابة واحدة لكل عمود. يُرجع قائمة الملفات التي يُعاد تسميتها لاحقًا
const CY_REN = 'إعادة تسمية ملف', CY_REN_OK = 'أُعيدت تسمية الملف', CY_REN_BAD = 'تعذّرت إعادة تسمية الملف', CY_REN_NO = 'أُلغيت إعادة التسمية';
const cyReLbl_ = (t, from, to) => String(t).replace(new RegExp('-' + idLbl_(from) + '(\\.[A-Za-z0-9]+)?$'), '-' + idLbl_(to) + '$1');
function cyRenumAll_(ss, DI, list) {
  if (!list.length) return [];
  const ci = cyC_(DI, 'InvID'), cf = cyC_(DI, INV_FILE_COL), cu = cyC_(DI, INV_URL_COL), map = {}, jobs = [];
  list.forEach(({ o, n }) => { const r = DI.v[o.row - 1]; map[o.key] = n; r[ci] = n;
    if (cf >= 0 && str_(r[cf])) r[cf] = cyReLbl_(str_(r[cf]), o.key, n);
    const fid = cu >= 0 ? driveId_(str_(r[cu])) : ''; if (fid) jobs.push({ fid, from: idLbl_(o.key), to: idLbl_(n), q: o.q, n }); });
  const col = c => DI.sh.getRange(2, c + 1, DI.v.length - 1, 1).setValues(DI.v.slice(1).map(r => [r[c] === undefined ? '' : r[c]]));
  col(ci); if (cf >= 0) col(cf);
  const det = sheet_(ss, DET_SHEET); if (det) { const v = values_(det); let ch = 0;
    const out = v.slice(1).map(r => { const k = Number(str_(r[DC.inv])), n = map[k], x = r.slice(0, 4); if (n == null) return x; ch++;
      x[DC.inv] = n; if (Number(str_(x[DC.ser])) === k) x[DC.ser] = n; if (str_(x[DC.file])) x[DC.file] = cyReLbl_(str_(x[DC.file]), k, n); return x; });
    if (ch) det.getRange(2, 1, out.length, 4).setValues(out); }
  return jobs;
}
// إعادة تسمية ملفات الوجهة بعد الدمج أو التراجع، على دفعات (حتى لا يتجاوز Apps Script حدّ الوقت). رابط الملف لا يتغير، فلا يضيع شيء إن توقفت
function cyRen_(ss) {
  if (tgtSelf_(ss)) return { ok: false, cy: 1, error: SELF_MSG_ };
  const sh = sheet_(ss, CY_LOG); if (!sh) return { ok: true, cy: 1, done: 0, left: 0, bad: 0 };
  const v = values_(sh), t0 = Date.now(), idx = []; let done = 0, bad = 0;
  v.forEach((r, i) => { if (i && str_(r[4]) === CY_REN) idx.push(i); });
  for (const i of idx) { if (Date.now() - t0 > 25000) break;
    const r = v[i]; let o = {}; try { o = JSON.parse(str_(r[7])); } catch (e) { } let st = CY_REN_OK;
    try { const f = DriveApp.getFileById(str_(r[5])), nm = f.getName(), to = nm.replace(new RegExp('-' + o.from + '(\\.[A-Za-z0-9]+)?$'), '-' + o.to + '$1');
      if (to !== nm) f.setName(to); else if (!new RegExp('-' + o.to + '(\\.[A-Za-z0-9]+)?$').test(nm)) st = CY_REN_BAD; } catch (e) { st = CY_REN_BAD; }
    sh.getRange(i + 1, 5).setValue(st); done++; if (st === CY_REN_BAD) bad++; }
  return { ok: true, cy: 1, done, bad, left: idx.length - done };
}
const cyRenLeft_ = ss => { const sh = sheet_(ss, CY_LOG); return sh ? values_(sh).filter((r, i) => i && str_(r[4]) === CY_REN).length : 0; };
function cyVerify_(ss, xb, batch) {
  const DI = cyTab_(ss, 'InvoiceT'), EI = cyTab_(xb, 'InvoiceT'), ES = cyTab_(xb, 'SuppliersT'), DS = cyTab_(ss, 'SuppliersT');
  const vatE = {}, vatD = {}; ES.v.slice(1).forEach(r => { vatE[cyInt_(cyG_(ES, r, 'SupID'))] = vatShort_(cyG_(ES, r, 'VATID')); }); DS.v.slice(1).forEach(r => { vatD[cyInt_(cyG_(DS, r, 'SupID'))] = vatShort_(cyG_(DS, r, 'VATID')); });
  const eBy = {}; EI.v.slice(1).forEach(r => { const n = cyInt_(cyG_(EI, r, 'InvID')); if (n > 0) eBy[n] = r; });
  const bad = [], q = {}; let n = 0;
  DI.v.slice(1).forEach(r => { if (str_(cyG_(DI, r, CY_BATCH)) !== batch || /^لم تُضف/.test(str_(cyG_(DI, r, CY_NOTE)))) return;
    const id = cyInt_(cyG_(DI, r, 'InvID')), e = eBy[id]; n++; const k = cyQ_(cyG_(DI, r, 'InvDate')), o = q[k] = q[k] || { q: k, n: 0, decl: 0, exp: 0, declVat: 0, expVat: 0 };
    const keep = /^بقيت قيم ExpensesT/.test(str_(cyG_(DI, r, CY_NOTE))); // اخترت إبقاء قيم ExpensesT: قد تختلف عمدًا فلا تدخل في مقارنة المجاميع
    o.n++; if (!keep) { o.decl += cyNum_(cyG_(DI, r, 'Invamount')) || 0; o.declVat += cyNum_(cyG_(DI, r, 'InvVat')) || 0; }
    if (!e) { bad.push(id + ': غير موجودة في ExpensesT'); return; }
    if (!keep) { o.exp += cyNum_(cyG_(EI, e, 'Invamount')) || 0; o.expVat += cyNum_(cyG_(EI, e, 'InvVat')) || 0; }
    if (cyNum_(cyG_(EI, e, 'Invamount')) === null && cyNum_(cyG_(DI, r, 'Invamount')) !== null) bad.push(id + ': خانة المبلغ فارغة في ExpensesT');
    if (!str_(cyG_(EI, e, 'InvDate')) && str_(cyG_(DI, r, 'InvDate'))) bad.push(id + ': خانة التاريخ فارغة في ExpensesT');
    if (invKey_(cyG_(EI, e, 'InvoiceNo')) !== invKey_(cyG_(DI, r, 'InvoiceNo')) || vatE[cyInt_(cyG_(EI, e, 'SupID'))] !== vatD[cyInt_(cyG_(DI, r, 'SupID'))]) bad.push(id + ': المورد أو رقم الفاتورة مختلف في ExpensesT');
  });
  const qs = Object.keys(q).map(k => { const o = q[k]; ['decl', 'exp', 'declVat', 'expVat'].forEach(f => { o[f] = Math.round(o[f] * 100) / 100; }); return o; });
  // المجاميع لكل ربع يجب أن تتطابق (ما بقيت فيه قيم ExpensesT لا يدخل في المقارنة)
  qs.forEach(o => { if (Math.abs(o.decl - o.exp) > 0.05) bad.push(o.q + ': مجموع المبالغ ' + o.decl + ' في الإقرار و ' + o.exp + ' في ExpensesT'); if (Math.abs(o.declVat - o.expVat) > 0.05) bad.push(o.q + ': مجموع الضريبة ' + o.declVat + ' في الإقرار و ' + o.expVat + ' في ExpensesT'); });
  return { ok: !bad.length, checked: n, bad: bad.slice(0, 30), quarters: qs };
}
// التراجع عن آخر دمج (قبل الإفراغ فقط): تُحذف من ExpensesT صفوف الدفعة نفسها، وتعود الحقول المحدّثة، ويُلغى تعليم الإقرار. تصحيحات الأرقام في الإقرار تبقى
function cyUndo_(ss, b, who) {
  if (tgtSelf_(ss)) return { ok: false, cy: 1, error: SELF_MSG_ };
  const st = cyState_(), last = st.last; if (!last || last.undone || last.cleared || last.batch !== str_(b.batch)) return { ok: false, cy: 1, error: 'لا يوجد دمج يمكن التراجع عنه' };
  const xb = cyTarget_(ss, false), batch = last.batch; let del = 0;
  CY_TABS.forEach(n => { const T = cyTab_(xb, n), c = cyC_(T, CY_BATCH); if (c < 0) return;
    for (let i = T.v.length - 1; i >= 1; i--) { if (str_(T.v[i][c]) !== batch) continue; let j = i; while (j - 1 >= 1 && str_(T.v[j - 1][c]) === batch) j--; T.sh.deleteRows(j + 1, i - j + 1); del += i - j + 1; i = j; } });
  const lg = values_(sheet_(ss, CY_LOG)), EI = cyTab_(xb, 'InvoiceT'), ci = cyC_(EI, 'InvID'); let rest = 0;
  lg.slice(1).forEach(r => { if (str_(r[0]) !== batch || str_(r[4]) !== 'تحديث بقيم الإقرار' || !str_(r[7])) return; let old; try { old = JSON.parse(str_(r[7])); } catch (e) { return; }
    const ri = EI.v.findIndex((x, i) => i > 0 && cyInt_(x[ci]) === cyInt_(r[5])); if (ri < 1) return;
    Object.keys(old).forEach(f => { const c = cyC_(EI, f); if (c >= 0) { let v = old[f]; if (f === 'InvDate' && /^\d{4}-\d{2}-\d{2}$/.test(v)) v = new Date(v + 'T00:00:00'); EI.sh.getRange(ri + 1, c + 1).setValue(v); rest++; } }); });
  const DI = cyTab_(ss, 'InvoiceT'), cB = cyC_(DI, CY_BATCH); let un = 0;
  if (cB >= 0 && DI.v.length > 1) { const hit = DI.v.map(r => str_(r[cB]) === batch); un = hit.filter(Boolean).length - (hit[0] ? 1 : 0);
    if (un) [CY_MERGED, CY_BATCH, CY_NOTE].forEach(n => { const c = cyC_(DI, n); if (c < 0) return; DI.sh.getRange(2, c + 1, DI.v.length - 1, 1).setValues(DI.v.slice(1).map((r, i) => [hit[i + 1] ? '' : r[c] === undefined ? '' : r[c]])); }); }
  const renum = lg.slice(1).filter(r => str_(r[0]) === batch && str_(r[4]) === 'رقم جديد (تعارض)').map(r => ({ from: str_(r[5]), to: str_(r[9]) })); // أرقام تغيّرت عند الدمج وتبقى كما هي بعد التراجع
  // الأرقام النهائية تعود مؤقتة (قرار المستخدم 9 ديسمبر)، وتعود أسماء ملفاتها؛ إعادة التسمية التي لم تتم بعد تُلغى
  const back = {}, fin = {}; lg.slice(1).forEach(r => { if (str_(r[0]) === batch && str_(r[4]) === 'رقم نهائي') { back[cyInt_(r[9])] = cyInt_(r[5]); fin[cyInt_(r[9])] = 1; } });
  let jobs = []; const lgSh = sheet_(ss, CY_LOG);
  if (Object.keys(back).length) { const ci2 = cyC_(DI, 'InvID'), L2 = [];
    DI.v.forEach((r, i) => { const n = i ? cyInt_(r[ci2]) : null; if (n != null && back[n] != null) L2.push({ o: { key: n, row: i + 1, q: cyQ_(cyG_(DI, r, 'InvDate')) }, n: back[n] }); });
    jobs = cyRenumAll_(ss, DI, L2);
    lg.forEach((r, i) => { if (i && str_(r[0]) === batch && str_(r[4]) === CY_REN && fin[cyInt_(r[9])]) lgSh.getRange(i + 1, 5).setValue(CY_REN_NO); }); }
  const back2 = {}; Object.keys(back).forEach(k => { back2[k] = back[k]; });
  const sh = cyLogSheet_(ss);
  if (jobs.length) sh.getRange(sh.getLastRow() + 1, 1, jobs.length, CY_LOG_HEAD.length).setValues(jobs.map(j => [batch, new Date(), who, 'ملفات الوجهة', CY_REN, j.fid, '-' + j.from + ' → -' + j.to, JSON.stringify({ from: j.from, to: j.to }), j.q, j.n]));
  sh.getRange(sh.getLastRow() + 1, 1, 1, CY_LOG_HEAD.length).setValues([[batch, new Date(), who, 'الكل', 'تراجع عن الدمج', batch, 'حُذف ' + del + ' صفًا من ExpensesT، وأُعيدت ' + rest + ' قيمة، وأُلغي تعليم ' + un + ' فاتورة', '', last.quarters.join('، '), '']]);
  last.undone = new Date().toISOString(); cySave_(st); SpreadsheetApp.flush(); expUncache_(ss); supUncache_(xb);
  return { ok: true, cy: 1, removed: del, restored: rest, unmarked: un, renum, back: back2, ren: jobs.length };
}
// بدء دورة جديدة: نسخة احتياطية ثانية، ثم تُحذف من InvoiceT في الإقرار الفواتير المدموجة فقط (بعد التأكد من وجودها في ExpensesT)،
// وتُحدَّث SuppliersT و ProductsT و SupplierProductT من ExpensesT. الأوراق الأخرى ومجلد الوجهة لا تُمس
function cyClear_(ss, b, who) {
  if (tgtSelf_(ss)) return { ok: false, cy: 1, error: SELF_MSG_ };
  if (b.confirm !== 'CLEAR') return { ok: false, cy: 1, error: 'التأكيد مطلوب' };
  const st = cyState_(), last = st.last; if (!last || last.undone || last.cleared) return { ok: false, cy: 1, error: 'لا يوجد دمج جديد. ادمج أولًا' };
  if (!last.verified) return { ok: false, cy: 1, error: 'لم ينجح التحقق بعد الدمج، فلا يُفرغ الإقرار. راجع «سجل الدمج»' };
  const xb = cyTarget_(ss, false), bk = b._bk || cyBackup_(ss, { quarters: last.quarters, app: b.app }, who, 'قبل بدء دورة جديدة'); // النسخة تُؤخذ قبل القفل (doPost)
  const DI = cyTab_(ss, 'InvoiceT'), EI = cyTab_(xb, 'InvoiceT'), cM = cyC_(DI, CY_MERGED), cN = cyC_(DI, CY_NOTE);
  if (cM < 0) return { ok: false, cy: 1, error: 'لا توجد فواتير مدموجة' };
  const ES = cyTab_(xb, 'SuppliersT'), DS = cyTab_(ss, 'SuppliersT'), vatE = {}, vatD = {};
  ES.v.slice(1).forEach(r => { vatE[cyInt_(cyG_(ES, r, 'SupID'))] = vatShort_(cyG_(ES, r, 'VATID')); }); DS.v.slice(1).forEach(r => { vatD[cyInt_(cyG_(DS, r, 'SupID'))] = vatShort_(cyG_(DS, r, 'VATID')); });
  const eBy = {}, eKey = {}; EI.v.slice(1).forEach(r => { const n = cyInt_(cyG_(EI, r, 'InvID')); if (n > 0) eBy[n] = r; const v = vatE[cyInt_(cyG_(EI, r, 'SupID'))], k = invKey_(cyG_(EI, r, 'InvoiceNo')); if (v != null && k) eKey[v + '|' + k] = 1; });
  const rows = [], ids = [], keys = [], kept = [];
  DI.v.slice(1).forEach((r, i) => { if (!str_(r[cM])) return; const n = cyInt_(cyG_(DI, r, 'InvID')), v = vatD[cyInt_(cyG_(DI, r, 'SupID'))], k = invKey_(cyG_(DI, r, 'InvoiceNo'));
    const skip = /^لم تُضف/.test(str_(r[cN])), e = eBy[n];
    const ok = skip ? !!(v != null && eKey[v + '|' + k]) : !!(e && invKey_(cyG_(EI, e, 'InvoiceNo')) === k && vatE[cyInt_(cyG_(EI, e, 'SupID'))] === v);
    if (ok) { rows.push(i + 2); ids.push(n); keys.push(v != null && k ? v + '|' + k : ''); } else kept.push(n); });
  for (let i = rows.length - 1; i >= 0; i--) { let j = i; while (j - 1 >= 0 && rows[j - 1] === rows[j] - 1) j--; DI.sh.deleteRows(rows[j], i - j + 1); i = j; }
  let ref = null; try { ref = refSync_(ss); } catch (e) { ref = { ok: false, error: String(e && e.message || e) }; }
  const cyc = 'C-' + Utilities.formatDate(new Date(), Session.getScriptTimeZone(), 'yyyy-MM-dd-HHmmss'); cfgWrite_(ss, CY_CFG_CYCLE, cyc, last.quarters.join('، '), '', who);
  const sh = cyLogSheet_(ss), lg = ids.map((n, i) => [last.batch, new Date(), who, 'الإقرار: InvoiceT', 'حُذفت (دورة جديدة)', String(n), cyc, keys[i], '', String(n)]); // القيم السابقة = المورد المختصر|رقم الفاتورة (لتنبيه التكرار لاحقًا)
  lg.push([last.batch, new Date(), who, 'الكل', 'بدء دورة جديدة', cyc, 'حُذفت ' + ids.length + ' فاتورة مدموجة من الإقرار' + (kept.length ? '، وبقيت ' + kept.length + ' لم أجدها في ExpensesT' : '') + ' · نسخة: ' + bk.folder.url, '', last.quarters.join('، '), '']);
  sh.getRange(sh.getLastRow() + 1, 1, lg.length, CY_LOG_HEAD.length).setValues(lg);
  last.cleared = new Date().toISOString(); last.cycle = cyc; cySave_(st); SpreadsheetApp.flush(); supUncache_(ss);
  return { ok: true, cy: 1, removed: ids, kept, ref: ref && (ref.msg || ref.error) || '', refOk: !!(ref && ref.ok), cycle: cyc, backup: bk };
}
// أي من هذه الأرقام حُذفت من الإقرار لأنها دُمجت في ExpensesT (للأجهزة الأخرى: تُزال من التطبيق بعد موافقة المستخدم). قراءة فقط
function cyMine_(ss, b) {
  const want = {}; (b.ids || []).slice(0, 5000).forEach(n => { const x = cyInt_(n); if (x) want[x] = 1; });
  const lg = values_(sheet_(ss, CY_LOG)).slice(1), gone = {}, ren = {};
  const undone = {}; lg.forEach(r => { if (str_(r[4]) === 'تراجع عن الدمج') undone[str_(r[5])] = 1; });
  lg.forEach(r => { const a = str_(r[4]); if (a === 'حُذفت (دورة جديدة)') gone[cyInt_(r[9])] = 1; else if (a === 'رقم جديد (تعارض)' || (a === 'رقم نهائي' && !undone[str_(r[0])])) ren[cyInt_(r[5])] = cyInt_(r[9]); });
  const out = Object.keys(want).map(Number).filter(n => gone[n] || (ren[n] && gone[ren[n]])); // رقم قديم أو مؤقت تغيّر عند الدمج يُعرف من السجل
  // الأرقام المؤقتة التي يحفظها الجهاز: رقمها النهائي الآن (0 = ما زالت مؤقتة، أو تراجعنا عن دمجها)
  const tmp = {}; (b.tmp || []).slice(0, 5000).forEach(t => { t = cyInt_(t); if (t && isTmp_(t)) tmp[t] = ren[t] || 0; });
  return { ok: true, cy: 1, merged: out, tmp };
}
// هل دُمجت هذه الفاتورة (InvID) في ExpensesT؟ من صفها في InvoiceT، أو من «سجل الدمج» بعد حذفها من الإقرار
function cyIsMerged_(ss, n, invV) {
  n = cyInt_(n); if (!n) return false;
  const v = invV || values_(sheet_(ss, 'InvoiceT'));
  if (v.length) { const h = v[0].map(str_), ci = hIdx_(h, 'InvID'), cm = hIdx_(h, CY_MERGED); if (ci >= 0) { const r = v.find((x, i) => i > 0 && cyInt_(x[ci]) === n); if (r) return cm >= 0 && !!str_(r[cm]); } }
  const lg = sheet_(ss, CY_LOG); if (!lg) return false;
  return values_(lg).slice(1).some(r => str_(r[4]) === 'حُذفت (دورة جديدة)' && cyInt_(r[9]) === n);
}
const CY_LOCKED_MSG = 'دُمجت هذه الفاتورة في ExpensesT ضمن «إغلاق الدورة»، فلا تُعدَّل ولا تُحذف من التطبيق. عدّلها في ExpensesT مباشرة';
function cyShowMenu() {
  const ss = SpreadsheetApp.getActiveSpreadsheet(), i = cyInfo_(ss), st = cyState_(), l = st.last;
  SpreadsheetApp.getUi().alert('إغلاق الدورة', [
    'الأرباع في الإقرار: ' + (i.quarters.map(q => q.q + ' (' + q.n + ' غير مدموجة' + (q.merged ? '، ' + q.merged + ' مدموجة' : '') + ')').join('، ') || 'لا شيء'),
    'آخر نسخة احتياطية: ' + (st.bk ? st.bk.at.slice(0, 16).replace('T', ' ') + ' · ' + st.bk.folder.url : 'لا توجد'),
    'آخر دمج: ' + (l ? l.batch + ' · ' + l.quarters.join('، ') + (l.undone ? ' (تُراجع عنه)' : l.cleared ? ' (بدأت بعده دورة جديدة)' : '') : 'لا يوجد'),
    'الدورة الحالية: ' + (i.cycle || 'الأولى'), '', 'الدمج والتراجع وبدء دورة جديدة من التطبيق: تبويب «المعتمدة» ← «🏁 إغلاق الدورة».'].join('\n'), SpreadsheetApp.getUi().ButtonSet.OK);
}


// ---------- الأجهزة: كل جهاز يرسل عدد فواتيره التي لم تُرفع (لكل ربع)، فيظهر التنبيه في الأجهزة الأخرى ----------
// يُحفظ كل جهاز في خاصية مستقلة DEV_<id> (لا تعارض بين الأجهزة). الجهاز الذي لم يتصل 30 يومًا يُحذف.
function devSync_(b, who) {
  const P = PropertiesService.getScriptProperties(), d = b.dev || {}, clean = v => String(v || '').replace(/[^A-Za-z0-9]/g, '').slice(0, 16), id = clean(d.id);
  const f = clean(b.forget); if (f && f !== id) P.deleteProperty('DEV_' + f);
  if (id) { const qs = {}; Object.keys(d.qs || {}).slice(0, 40).forEach(q => { if (/^(Q[1-4]-\d{4}|\?)$/.test(q)) qs[q] = Math.max(0, +d.qs[q] || 0); });
    P.setProperty('DEV_' + id, JSON.stringify({ id, name: String(d.name || 'جهاز').slice(0, 30), rev: Math.max(0, +d.rev || 0), pend: Math.max(0, +d.pend || 0), qs, by: who, at: new Date().toISOString() })); }
  const all = P.getProperties(), now = Date.now(), devs = [];
  Object.keys(all).forEach(k => { if (k.indexOf('DEV_') !== 0) return; let o; try { o = JSON.parse(all[k]); } catch (e) { return; }
    if (!o || now - Date.parse(o.at) > 30 * 864e5) { P.deleteProperty(k); return; } if (o.id !== id) devs.push(o); });
  const st = cyState_(), L = st.last && !st.last.undone && !st.last.cleared ? st.last : null;
  return { ok: true, dev: 1, ver: CODE_VER, devs, last: L ? { quarters: L.quarters || [], at: L.at, verified: !!L.verified, batch: L.batch } : null };
}

// ---------- 🔒 كلمة مرور إعدادات التطبيق ----------
// تُحفظ في خصائص السكربت فقط (لا في الكود ولا في التطبيق). بعد أكثر من 3 محاولات خاطئة تُرسل إلى بريد مالك الإقرار (MailApp المجاني)، مرة كل 10 دقائق على الأكثر
function setPw_(b, who) {
  const P = PropertiesService.getScriptProperties(), pw = P.getProperty('SET_PW');
  if (!pw) return { ok: true, setpw: 1, none: true };
  const dg = v => String(v || '').replace(/[٠-٩]/g, c => String(c.charCodeAt(0) - 0x660)).replace(/[۰-۹]/g, c => String(c.charCodeAt(0) - 0x6F0)).trim(); // الأرقام العربية = الإنجليزية
  const lockUntil = +P.getProperty('SET_PW_LOCK') || 0;
  if (lockUntil > Date.now()) return { ok: false, setpw: 1, locked: true, error: 'أُوقفت المحاولات بعد 5 محاولات خاطئة. أعد المحاولة بعد ' + Math.ceil((lockUntil - Date.now()) / 60000) + ' دقيقة' };
  if (dg(b.pw) === dg(pw)) { P.deleteProperty('SET_PW_FAIL'); const tok = Utilities.getUuid().replace(/-/g, ''); CacheService.getScriptCache().put('SETTOK:' + tok, who, 1800); return { ok: true, setpw: 1, tok, ttl: 1800 }; }
  const n = (+P.getProperty('SET_PW_FAIL') || 0) + 1; let mailed = false, mailErr = '';
  if (n > 3) {
    const last = +P.getProperty('SET_PW_MAIL') || 0;
    if (Date.now() - last > 10 * 60000) {
      try { const to = Session.getEffectiveUser().getEmail();
        MailApp.sendEmail(to, 'قارئ الفواتير: كلمة مرور الإعدادات', 'أُدخلت كلمة مرور خاطئة لإعدادات التطبيق أكثر من 3 مرات (آخرها من ' + who + ' في ' + new Date().toISOString().slice(0, 16).replace('T', ' ') + ' UTC).\n\nكلمة مرور الإعدادات: ' + pw + '\n\nلتغييرها: افتح الإقرار ← قائمة «قارئ الفواتير» ← «🔒 كلمة مرور إعدادات التطبيق».');
        P.setProperty('SET_PW_MAIL', String(Date.now())); mailed = true; } catch (e) { mailErr = String(e && e.message || e); }
    }
  }
  if (n >= 5) { P.setProperty('SET_PW_LOCK', String(Date.now() + 15 * 60000)); P.setProperty('SET_PW_FAIL', '0'); } // 5 محاولات خاطئة: إيقاف 15 دقيقة
  else P.setProperty('SET_PW_FAIL', String(n));
  return { ok: false, setpw: 1, error: 'كلمة المرور غير صحيحة' + (n >= 5 ? '. أُوقفت المحاولات 15 دقيقة' : ''), left: n > 3 ? 0 : 4 - n, mailed, mailErr, locked: n >= 5 };
}
// الرمز المؤقت بعد كلمة المرور الصحيحة (30 دقيقة). بلا كلمة مرور معيّنة: لا حماية
function setTokOk_(b) { if (!PropertiesService.getScriptProperties().getProperty('SET_PW')) return true;
  const t = String(b.stok || '').replace(/[^a-f0-9]/gi, ''); return !!t && !!CacheService.getScriptCache().get('SETTOK:' + t); }
// رمز تأكيد التفريغ يُتحقق منه هنا أيضًا (نفس بصمة رمز الحذف الجماعي في التطبيق)
const BD_HASH_ = 'c2e2e1777e050bd8f677922d6c438e59b0db3963c7502c36eb395485b842714c';
function bdOk_(code) { const t = String(code || '').replace(/[٠-٩]/g, c => String(c.charCodeAt(0) - 0x660)).replace(/[۰-۹]/g, c => String(c.charCodeAt(0) - 0x6F0)).replace(/\s/g, ''); if (!t) return false;
  return Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, 'invoice-bulkdel:' + t, Utilities.Charset.UTF_8).map(x => ((x + 256) % 256).toString(16).padStart(2, '0')).join('') === BD_HASH_; }
function setSettingsPw() {
  const ui = SpreadsheetApp.getUi(), P = PropertiesService.getScriptProperties();
  const r = ui.prompt('كلمة مرور إعدادات التطبيق', (P.getProperty('SET_PW') ? 'توجد كلمة مرور حالية. ' : '') + 'اكتب كلمة المرور الجديدة (4 إلى 20 حرفًا أو رقمًا). اتركها فارغة واضغط OK لإلغاء الحماية.', ui.ButtonSet.OK_CANCEL);
  if (r.getSelectedButton() !== ui.Button.OK) return;
  const v = r.getResponseText().replace(/[٠-٩]/g, c => String(c.charCodeAt(0) - 0x660)).replace(/[۰-۹]/g, c => String(c.charCodeAt(0) - 0x6F0)).trim();
  if (!v) { P.deleteProperty('SET_PW'); ui.alert('أُلغيت حماية الإعدادات بكلمة مرور.'); return; }
  if (!/^\S{4,20}$/.test(v)) { ui.alert('كلمة المرور يجب أن تكون من 4 إلى 20 حرفًا أو رقمًا بلا مسافات.'); return; }
  P.setProperty('SET_PW', v); P.deleteProperty('SET_PW_FAIL'); P.deleteProperty('SET_PW_LOCK');
  let mail = '';
  try { MailApp.sendEmail(Session.getEffectiveUser().getEmail(), 'قارئ الفواتير: عُيّنت كلمة مرور الإعدادات', 'عُيّنت كلمة مرور جديدة لإعدادات تطبيق قارئ الفواتير. إن أُدخلت خطأ أكثر من 3 مرات تصلك على هذا البريد.'); mail = '\nأُرسل بريد تأكيد إلى ' + Session.getEffectiveUser().getEmail() + '.'; }
  catch (e) { mail = '\n⚠ تعذّر إرسال البريد: ' + (e && e.message || e); }
  ui.alert('✓ حُفظت كلمة مرور الإعدادات.' + mail);
}

// ======================================================================================
// ---------- الرفع في الخلفية على الخادم (طلب المستخدم 9 ديسمبر) ----------
// فواتير مجلد Drive لا يحتاج رفعها إلى الآيباد: التطبيق يضعها في ورقة «طابور الرفع»، ومؤقت Apps Script (كل دقيقة) يرفعها واحدة واحدة
// بقواعد fiApprove نفسها (رقم مؤقت، ملف في مجلد الربع، رفض المكررة)، حتى لو أُغلق الآيباد. القفل يُؤخذ لكل فاتورة وحدها فلا يتعطل التطبيق.
// المؤقت يُحذف وحده عندما يفرغ الطابور. يحتاج موافقة المالك مرة واحدة على صلاحية المؤقتات (القائمة: «⏱ تفعيل الرفع في الخلفية»)
// ======================================================================================
const UQ_SHEET = 'طابور الرفع', UQ_HEAD = ['معرّف التطبيق', 'الطلب', 'الحالة', 'النتيجة', 'أُضيفت', 'بواسطة', 'عولجت'];
const UQ_WAIT = 'بانتظار', UQ_OK = 'تم', UQ_BAD = 'لم تُرفع';
function uqSheet_(ss) {
  let sh = sheet_(ss, UQ_SHEET);
  if (!sh) { sh = ss.insertSheet(UQ_SHEET); sh.getRange(1, 1, 1, UQ_HEAD.length).setValues([UQ_HEAD]).setFontWeight('bold'); if (sh.setFrozenRows) sh.setFrozenRows(1); if (sh.setRightToLeft) sh.setRightToLeft(true); }
  else if (sh.getMaxColumns() < DET_HEAD.length || !str_(sh.getRange(1, DET_HEAD.length).getValue())) { if (sh.getMaxColumns() < DET_HEAD.length) sh.insertColumnsAfter(sh.getMaxColumns(), DET_HEAD.length - sh.getMaxColumns()); sh.getRange(1, DET_HEAD.length).setValue(DET_HEAD[DET_HEAD.length - 1]).setFontWeight('bold'); } // عمود «الاسم في الفاتورة» في ورقة قديمة
  return sh;
}
function uqTrig_(on) {
  const t = ScriptApp.getProjectTriggers().filter(x => x.getHandlerFunction() === 'fiQueueRun');
  if (on && !t.length) ScriptApp.newTrigger('fiQueueRun').timeBased().everyMinutes(1).create();
  if (!on) t.forEach(x => ScriptApp.deleteTrigger(x));
}
// إضافة فواتير إلى الطابور (داخل القفل). فواتير Drive فقط: لا ملف مرفق في الطلب
function fiQueue_(ss, b, who) {
  const items = (Array.isArray(b.items) ? b.items : []).slice(0, 300).filter(it => it && str_(it.id) && !it.b64 && str_(it.srcId));
  if (!items.length) return { ok: false, fi: 1, error: 'لا توجد فواتير من مجلد Drive لإضافتها إلى طابور الرفع' };
  try { uqTrig_(true); } catch (e) { return { ok: false, fi: 1, code: 'trig', error: 'الرفع في الخلفية غير مفعّل بعد: افتح الإقرار، ومن قائمة «قارئ الفواتير» اختر «⏱ تفعيل الرفع في الخلفية» ووافق على الصلاحية مرة واحدة' }; }
  const sh = uqSheet_(ss), v = values_(sh), ids = {}, old = Date.now() - 7 * 864e5; items.forEach(it => { ids[str_(it.id)] = 1; });
  // الطلب الأحدث لنفس الفاتورة يحل محل القديم الذي لم يُعالج، والمعالَجة منذ أكثر من 7 أيام تُحذف
  for (let i = v.length - 1; i >= 1; i--) { const st = str_(v[i][2]), at = v[i][6] instanceof Date ? v[i][6].getTime() : 0;
    if ((ids[str_(v[i][0])] && st === UQ_WAIT) || (st !== UQ_WAIT && at && at < old)) sh.deleteRow(i + 1); }
  const now = new Date();
  sh.getRange(sh.getLastRow() + 1, 1, items.length, UQ_HEAD.length).setValues(items.map(it => [str_(it.id), JSON.stringify(Object.assign({}, it, { action: 'fiApprove' })), UQ_WAIT, '', now, who || '', '']));
  return { ok: true, fi: 1, queued: items.length };
}
// سحب فواتير من الطابور (داخل القفل، فلا يتداخل مع fiQueueRun): يُحذف فقط ما زال «بانتظار»
function fiQueueCancel_(ss, b) {
  const want = {}; (b.ids || []).slice(0, 300).forEach(i => { want[str_(i)] = 1; });
  const sh = sheet_(ss, UQ_SHEET), cancelled = [], done = []; if (!sh) return { ok: true, fi: 1, cancelled, done };
  const v = values_(sh);
  for (let i = v.length - 1; i >= 1; i--) { const id = str_(v[i][0]); if (!want[id]) continue;
    if (str_(v[i][2]) === UQ_WAIT) { sh.deleteRow(i + 1); cancelled.push(id); } else done.push(id); }
  return { ok: true, fi: 1, cancelled, done };
}
// نتائج الطابور لفواتير هذا الجهاز (قراءة فقط)
function fiQueueGet_(ss, b) {
  const want = {}; (b.ids || []).slice(0, 2000).forEach(i => { want[str_(i)] = 1; });
  const sh = sheet_(ss, UQ_SHEET), out = {}; let wait = 0; if (!sh) return { ok: true, fi: 1, res: out, wait };
  values_(sh).slice(1).forEach(r => { const id = str_(r[0]), st = str_(r[2]); if (st === UQ_WAIT) wait++; if (!want[id]) return;
    let res = null; try { res = st === UQ_WAIT ? null : JSON.parse(str_(r[3])); } catch (e) { res = { ok: false, fi: 1, error: 'نتيجة غير مقروءة' }; }
    out[id] = { st, res }; }); // الأحدث يغلب (الصفوف مرتبة بوقت الإضافة)
  // طلب عولج وحُذف من الطابور (بعد 7 أيام): إن كان للفاتورة صف «نشطة» في «تفاصيل الفواتير» فقد رُفعت، فلا تُرفع مرة ثانية
  const miss = Object.keys(want).filter(id => !out[id]);
  if (miss.length) { const det = sheet_(ss, DET_SHEET), dv = det ? values_(det) : [];
    dv.slice(1).forEach(r => { const id = str_(r[DC.id]); if (!want[id] || (out[id] && out[id].st !== 'old')) return; const n = idS_(r[DC.inv]), st = str_(r[DC.st]);
      if (idOk_(n) && /^نشطة/.test(st)) out[id] = { st: 'old', res: { ok: true, fi: 1, serial: n, invId: n, name: str_(r[DC.file]), url: str_(r[DC.url]), row: 0, dupOf: [], note: '' } }; }); }
  return { ok: true, fi: 1, res: out, wait };
}
// يشغّله المؤقت كل دقيقة: يرفع الفواتير المنتظرة واحدة واحدة حتى 4.5 دقائق، والقفل يُترك بين كل فاتورة وأخرى
function fiQueueRun() {
  const ss = SpreadsheetApp.getActiveSpreadsheet(), t0 = Date.now(), lock = LockService.getScriptLock();
  while (Date.now() - t0 < 270000) {
    if (!lock.tryLock(20000)) break; let more = false;
    try {
      const sh = sheet_(ss, UQ_SHEET); if (!sh) break;
      const v = values_(sh), i = v.findIndex((r, k) => k > 0 && str_(r[2]) === UQ_WAIT); if (i < 0) break;
      let body = null, r; try { body = JSON.parse(str_(v[i][1])); } catch (e) { }
      try { r = body ? fiApprove_(ss, body, str_(v[i][5])) : { ok: false, fi: 1, error: 'طلب تالف في طابور الرفع' }; } catch (e) { r = { ok: false, fi: 1, error: String(e && e.message || e) }; }
      r = r || { ok: false, fi: 1, error: 'لا نتيجة' }; delete r.state;
      sh.getRange(i + 1, 3, 1, 2).setValues([[r.ok ? UQ_OK : UQ_BAD, JSON.stringify(r).slice(0, 45000)]]); sh.getRange(i + 1, 7).setValue(new Date()); SpreadsheetApp.flush();
      more = v.some((x, k) => k > 0 && k !== i && str_(x[2]) === UQ_WAIT);
    } finally { lock.releaseLock(); }
    if (!more) break;
  }
  try { const sh = sheet_(ss, UQ_SHEET); if (!sh || !values_(sh).some((r, k) => k > 0 && str_(r[2]) === UQ_WAIT)) uqTrig_(false); } catch (e) { }
}
// من القائمة مرة واحدة: موافقة المالك على صلاحية المؤقتات (و Drive)
function enableBgUpload() {
  ScriptApp.getProjectTriggers(); DriveApp.getRootFolder().getName();
  SpreadsheetApp.getUi().alert('✓ الرفع في الخلفية مفعّل. فواتير مجلد Drive تُرفع الآن على الخادم حتى لو أُغلق الآيباد.');
}


// ======================================================================================
// ---------- الإدخال اليدوي في الملف النهائي (قرار المستخدم 9 ديسمبر): مورد جديد، فاتورة يدوية ----------
// القوائم في التطبيق تعرض الأسماء ويُخزَّن الرقم. كل رقم جديد = أكبر رقم موجود + 1 (و + 100 لـ SupID و ProductID)، يُحسب داخل القفل لحظة الكتابة
// ======================================================================================
function supAdd_(ss, b, who) {
  const T = tgt_(ss), sh = sheet_(T, 'SuppliersT'); if (!sh) return { ok: false, error: 'لا توجد ورقة SuppliersT في الملف النهائي' };
  const name = String(b.name == null ? '' : b.name).trim().replace(/\s+/g, ' '), vat = vatDigits_(normD_(b.vat));
  if (!name || name.length > 150) return { ok: false, field: 'name', error: 'اكتب اسم المورد' };
  if (vat && BLOCKED_VAT_.indexOf(Number(vat.slice(0, 10))) >= 0) return { ok: false, field: 'vat', error: 'هذا الرقم الضريبي رقمنا كمشترٍ، ولا يُقبل لمورد' };
  if (!/^3\d{13}3$/.test(vat) || vatShort_(vat) === null) return { ok: false, field: 'vat', error: 'الرقم الضريبي 15 رقمًا، يبدأ بـ 3 وينتهي بـ 3' };
  supUncache_(T); const v = values_(sh), h = v[0].map(str_), c = n => hIdx_(h, n);
  if (c('SupID') < 0 || c('SupfName') < 0 || c('VATID') < 0) return { ok: false, error: 'ينقص SuppliersT عمود SupID أو SupfName أو VATID' };
  const k = vatShort_(vat), nk = nameKey_(name);
  const d = v.slice(1).find(r => vatShort_(r[c('VATID')]) === k || (str_(r[c('SupfName')]) && nameKey_(r[c('SupfName')]) === nk));
  if (d) return { ok: false, code: 'dup', supId: str_(d[c('SupID')]), error: 'المورد موجود: «' + str_(d[c('SupfName')]) + '» برقم SupID ' + str_(d[c('SupID')]) + '. لا يُضاف مرة أخرى' };
  const id = v.slice(1).reduce((m, r) => Math.max(m, Number(str_(r[c('SupID')])) || 0), 0) + ID_JUMP_, row = h.map(() => ''), put = (n, x) => { if (c(n) >= 0) row[c(n)] = x; };
  put('SupID', id); put('SupfName', safe_(name)); put('VATID', k); put('Active', true); put('RegDate', new Date()); put('EnteredBy', who);
  const r0 = sh.getLastRow() + 1; sh.getRange(r0, c('VATID') + 1).setNumberFormat('0'); sh.getRange(r0, 1, 1, h.length).setValues([row]); supUncache_(T);
  log_(ss, [['مورد جديد (يدوي)', 'SupID ' + id + ': ' + name + ' | ' + k]], 0, 1);
  return { ok: true, supId: id, name, vat: String(k), msg: 'أُضيف المورد «' + name + '» برقم SupID ' + id + ' (أكبر رقم ' + (id - ID_JUMP_) + ' + ' + ID_JUMP_ + ')' };
}
// فاتورة يدوية: المورد يُختار من القائمة (SupID)، والملف اختياري. تمر بنفس قواعد الرفع: البيانات الأساسية، والتكرار، والرقم، ونسخ الملف
function invAdd_(ss, b, who) {
  const T = tgt_(ss), inv = b.inv || {}, sid = str_(inv.SupID);
  const sv = values_(sheet_(T, 'SuppliersT')); if (!sv.length) return { ok: false, error: 'لا توجد ورقة SuppliersT في الملف النهائي' };
  const h = sv[0].map(str_), cs = hIdx_(h, 'SupID'), cn = hIdx_(h, 'SupfName'), cv = hIdx_(h, 'VATID');
  const s = sv.find((r, i) => i > 0 && str_(r[cs]) === sid); if (!sid || !s) return { ok: false, field: 'sup', error: 'اختر المورد من القائمة' };
  const short = vatShort_(s[cv]); if (short === null) return { ok: false, field: 'sup', error: 'الرقم الضريبي لهذا المورد في SuppliersT غير صالح. صحّحه أولًا' };
  const pj = str_(inv.Project), pd = str_(inv.Product);
  { const bad = manRefBad_(T, sid, pj, pd); if (bad) return bad; } // أسرع: تُقرأ ProjectsT فقط إن اختير مشروع، وجداول المنتجات فقط إن اختير منتج
  const body = { id: 'manual-' + Utilities.getUuid().slice(0, 8), manual: true, nofile: !b.b64, b64: b.b64, mime: b.mime, ext: b.ext,
    inv: { InvoiceNo: str_(inv.InvoiceNo), Date: str_(inv.Date), Total: inv.Total, Vat: inv.Vat, Vendor: str_(s[cn]), VATID: String(short), Payment: str_(inv.Payment), Project: pj, Product: pd, Note: str_(inv.Note) } };
  const r = fiApprove_(ss, body, who);
  return Object.assign(r, { manual: 1 });
}
function manRefBad_(T, sid, pj, pd) {
  if (pj) { const t = values_(sheet_(T, 'ProjectsT')), c = t.length ? hIdx_(t[0].map(str_), 'ProjectID') : -1;
    if (c < 0 || !t.some((r, i) => i > 0 && str_(r[c]) === pj)) return { ok: false, field: 'proj', error: 'المشروع غير موجود في ProjectsT' }; }
  if (pd) { const d = prodData_(T), by = {}; d.products.forEach(p => { by[p.id] = p; });
    const tg = id => { const p = by[id]; return p && p.merge && p.merge !== id ? p.merge : id; };
    if (!d.links.some(l => l.a && String(l.s) === sid && String(tg(l.p)) === pd)) return { ok: false, field: 'prod', error: 'المنتج ليس من منتجات هذا المورد. اربطه أولًا' }; }
  return null;
}
// تعديل بيانات فاتورة موجودة في الملف النهائي (من صفحة «الملف النهائي»): نفس InvID ونفس الصف دائمًا، مع فحص البيانات الأساسية والتكرار. لا يُعاد تسمية ملفها
function invEdit_(ss, b, who) {
  const T = tgt_(ss), id = idS_(b.invId), inv = b.inv || {}; if (!idOk_(id)) return { ok: false, error: 'رقم InvID غير صحيح' };
  const sh = sheet_(T, 'InvoiceT'), v = values_(sh); if (!v.length) return { ok: false, error: 'لا توجد ورقة InvoiceT في الملف النهائي' };
  const h = v[0].map(str_), c = n => hIdx_(h, n), ci = c('InvID'), ri = v.findIndex((r, i) => i > 0 && idEq_(r[ci], id));
  if (ri < 0) return { ok: false, error: 'لم أجد الفاتورة ' + idTxt_(id) + ' في InvoiceT بالملف النهائي' };
  const no = str_(inv.InvoiceNo).trim(), sid = str_(inv.SupID), d = str_(inv.Date), tot = Number(inv.Total), vat = Number(inv.Vat);
  const miss = [!no && 'رقم الفاتورة', !/^\d{4}-\d{2}-\d{2}$/.test(d) && 'التاريخ', !(tot > 0) && 'مبلغ الفاتورة', !(vat > 0) && 'الضريبة', !sid && 'المورد'].filter(Boolean);
  if (miss.length) return { ok: false, error: 'ناقص أو غير صحيح: ' + miss.join('، ') };
  if (vat >= tot) return { ok: false, field: 'vat', error: 'الضريبة أكبر من مبلغ الفاتورة أو تساويه' };
  const sv = values_(sheet_(T, 'SuppliersT')), sh0 = sv.length ? sv[0].map(str_) : [], cs = hIdx_(sh0, 'SupID'), cn = hIdx_(sh0, 'SupfName');
  const s = sv.find((r, i) => i > 0 && str_(r[cs]) === sid); if (!s) return { ok: false, field: 'sup', error: 'المورد غير موجود في SuppliersT' };
  const L = declLists_(T), pj = str_(inv.Project), pd = str_(inv.Product);
  if (pj && !L.projects.some(p => String(p.id) === pj)) return { ok: false, field: 'proj', error: 'المشروع غير موجود في ProjectsT' };
  if (pd && (L.sup[Number(sid)] || []).map(String).indexOf(pd) < 0 && pd !== str_(v[ri][c('Product')])) return { ok: false, field: 'prod', error: 'المنتج ليس من منتجات هذا المورد. اربطه أولًا' };
  // التكرار بالرقم الضريبي (كل أرقام SupID التي لها نفس الرقم الضريبي المختصر)، لا برقم المورد وحده
  const cvat = hIdx_(sh0, 'VATID'), vs = cvat >= 0 ? vatShort_(s[cvat]) : null, sids = {}; sids[sid] = 1;
  if (vs !== null) sv.slice(1).forEach(r => { if (vatShort_(r[cvat]) === vs) sids[str_(r[cs])] = 1; });
  const k = invKey_(no), dup = v.find((r, i) => i > 0 && i !== ri && sids[str_(r[c('SupID')])] && invKey_(r[c('InvoiceNo')]) === k);
  if (dup) return { ok: false, code: 'dup', error: 'مكررة: لهذا المورد فاتورة بنفس الرقم برقم InvID ' + idTxt_(str_(dup[ci])) };
  rowGuard_(sh, ci, id, ri + 1);
  const old = v[ri], ch = [], put = (n, x) => { const i = c(n); if (i < 0) return; const o = old[i]; if (dKey_(o) === dKey_(x) && str_(o) === str_(x)) return; sh.getRange(ri + 1, i + 1).setValue(x); ch.push(n); };
  put('InvoiceNo', safe_(no)); put('SupID', Number(sid) || sid); put('InvDate', new Date(+d.slice(0, 4), +d.slice(5, 7) - 1, +d.slice(8, 10)));
  put('Invamount', tot); put('InvVat', vat); put('ProjectID', pj === '' ? '' : Number(pj)); put('Product', pd === '' ? '' : Number(pd));
  if ('Payment' in inv) put('Paymethod', safe_(str_(inv.Payment))); if ('Note' in inv) put('InvNote', safe_(str_(inv.Note)));
  if (ch.length) { const rv = c('Revdate'); if (rv >= 0) sh.getRange(ri + 1, rv + 1).setValue(new Date()); log_(ss, [['تعديل فاتورة (الملف النهائي)', 'InvID ' + id + ': ' + ch.join('، ') + ' · ' + who]], 0, 0); }
  // تغيّر التاريخ إلى ربع آخر: يُنقل ملف الفاتورة إلى مجلد ربعه ويُحدَّث InvFile (بلا إعادة تسمية: قاعدة 8 ديسمبر)
  let moved = '';
  if (ch.indexOf('InvDate') >= 0) { try { const q = qName_(d), fid = driveId_(str_(old[c(INV_URL_COL)] || '') || str_(old[c('InvFileUrl')] || ''));
    if (q && fid) { const S = fiState_(ss), f = DriveApp.getFileById(fid), p = parentOf_(f);
      if (S.df && (!p || p.getName() !== q)) { const qf = subFolder_(S.df, q).f; f.moveTo(qf); moved = q; invFileSet_(T, ri + 1, q + '/' + f.getName(), f.getUrl()); } } } catch (e) { moved = ''; } }
  return { ok: true, invId: id, changed: ch, supName: cn >= 0 ? str_(s[cn]) : '', moved };
}
// فحص الإعداد (قراءة فقط): ما يلزم ليعمل التطبيق، وما ينقص وأين يُصلح
function setupCheck_(ss) {
  const out = [], add = (ok, t, fix) => out.push({ ok: !!ok, t, fix: fix || '' }), P = PropertiesService.getScriptProperties(), c = cfgRead_(ss);
  add(true, 'نسخة كود الخادم: ' + CODE_VER);
  let T = null; try { T = tgt_(ss); } catch (e) { add(false, e.message, 'الإعدادات ← المجلدات والملف النهائي'); }
  if (T) { const k = tgtCheck_(T);
    add(k.ok, 'الملف النهائي: ' + k.name + (k.ok ? ' (InvoiceT فيها ' + k.info.rows + ' فاتورة، والرقم الأكبر حسب معادلة AppSheet ' + k.info.maxInv + '، فالرقم التالي ' + k.info.next + ')' : '. ينقص: ' + k.miss.join('، ')), k.ok ? '' : 'أصلح الملف أو اختر ملفًا آخر من الإعدادات');
    if (k.ok) { add(true, 'طريقة الدفع تُكتب في عمود Paymethod، وقائمتها من قيمه مع «مدين»');
      add(k.info.fileCol, k.info.fileCol ? 'عمود InvFileDoc موجود، ويُكتب فيه رابط ملف الفاتورة' : 'لا يوجد عمود InvFileDoc في InvoiceT: لن يُكتب رابط الملف'); } }
  const d = folderOk_((c[CFG_DST] || {}).id); add(!!d, d ? 'مجلد الوجهة: ' + d.getName() + ' (مجلدات الأرباع تُنشأ تلقائيًا)' : 'مجلد الوجهة غير محدد أو لا يمكن فتحه', 'الإعدادات ← المجلدات والملف النهائي');
  const sid = (c[CFG_SRC] || {}).id; if (sid) { const s = folderOk_(sid); add(!!s, s ? 'مجلد المصدر في Drive: ' + s.getName() : 'مجلد المصدر في Drive لا يمكن فتحه', 'الإعدادات ← المجلدات والملف النهائي'); } else add(true, 'مجلد المصدر في Drive غير محدد (اختياري)');
  const pw = !!P.getProperty('SET_PW'); add(pw, pw ? 'كلمة مرور الإعدادات مضبوطة' : 'كلمة مرور الإعدادات غير مضبوطة', 'من قائمة «قارئ الفواتير» ← «🔒 كلمة مرور إعدادات التطبيق»');
  const ai = !!aiKey_(); add(ai, ai ? 'القراءة السحابية مفعّلة (مفتاح Gemini المجاني)' : 'القراءة السحابية غير مفعّلة: القراءة على الجهاز فقط', 'من قائمة «قارئ الفواتير» ← «القراءة السحابية: وضع مفتاح Gemini المجاني»');
  // الرفع في الخلفية: الصلاحية، وعدد الفواتير المنتظرة في الطابور، ووجود مؤقت fiQueueRun إن كان فيه منتظرة
  let trig = true, has = false; try { has = ScriptApp.getProjectTriggers().some(x => x.getHandlerFunction() === 'fiQueueRun'); } catch (e) { trig = false; }
  let wait = 0, oldest = 0; try { const q = sheet_(ss, UQ_SHEET); if (q) values_(q).slice(1).forEach(r => { if (str_(r[2]) === UQ_WAIT) { wait++; const t = r[4] instanceof Date ? r[4].getTime() : 0; if (t && (!oldest || t < oldest)) oldest = t; } }); } catch (e) { }
  if (!trig) add(false, 'الرفع في الخلفية غير مفعّل', 'من قائمة «قارئ الفواتير» ← «⏱ تفعيل الرفع في الخلفية»');
  else if (wait && !has) add(false, 'في طابور الرفع ' + wait + ' فاتورة ولا يوجد مؤقت يرفعها', 'من قائمة «قارئ الفواتير» ← «⏱ تفعيل الرفع في الخلفية»، ثم أعد الرفع من التطبيق');
  else if (wait && oldest && Date.now() - oldest > 15 * 60000) add(false, 'في طابور الرفع ' + wait + ' فاتورة تنتظر منذ أكثر من 15 دقيقة', 'افتح Apps Script ← Executions وتحقق من أخطاء fiQueueRun');
  else add(true, wait ? 'الرفع في الخلفية يعمل: ' + wait + ' فاتورة في الطابور' : 'الرفع في الخلفية مسموح، والطابور فارغ');
  const old = tgtSelf_(ss) ? 0 : values_(sheet_(ss, 'InvoiceT')).length - 1; // نفس الملف: فواتير InvoiceT هنا هي فواتير الإقرار لا فواتير قديمة
  if (old > 0) add(false, 'في «نموذج الفواتير» ' + old + ' فاتورة قديمة من الطريقة السابقة', 'من قائمة «قارئ الفواتير» ← «🧹 حذف فواتير «نموذج الفواتير» القديمة»');
  return { ok: true, items: out, ver: CODE_VER };
}
// قرار المستخدم (البند 10): حذف فواتير «نموذج الفواتير» القديمة بعد نسخة احتياطية كاملة من الملف. لا يمس الملف النهائي
function clearOldInvoices() {
  const ui = SpreadsheetApp.getUi(), ss = SpreadsheetApp.getActiveSpreadsheet(), sh = sheet_(ss, 'InvoiceT');
  const n = sh ? Math.max(sh.getLastRow() - 1, 0) : 0;
  if (tgtSelf_(ss)) { ui.alert(SELF_MSG_); return; }
  if (!n) { ui.alert('لا توجد فواتير في InvoiceT في «نموذج الفواتير».'); return; }
  if (ui.alert('حذف الفواتير القديمة', 'ستُحذف ' + n + ' فاتورة من InvoiceT في «نموذج الفواتير»، وتُفرَّغ ورقة «تفاصيل الفواتير». قبل ذلك تُحفظ نسخة كاملة من الملف في Drive. لا يُمس الملف النهائي ولا ملفات الفواتير في مجلد الوجهة. متابعة؟', ui.ButtonSet.YES_NO) !== ui.Button.YES) return;
  const lock = LockService.getScriptLock(); if (!lock.tryLock(30000)) { ui.alert('الإقرار مشغول الآن، أعد المحاولة بعد لحظات'); return; }
  try {
    const f = DriveApp.getFileById(ss.getId()), p = parentOf_(f), name = ss.getName() + ' - نسخة قبل حذف الفواتير القديمة ' + Utilities.formatDate(new Date(), Session.getScriptTimeZone(), 'yyyy-MM-dd HHmm');
    const cp = p ? f.makeCopy(name, p) : f.makeCopy(name); const ck = sheet_(SpreadsheetApp.openById(cp.getId()), 'InvoiceT');
    if (!ck || ck.getLastRow() - 1 !== n) { ui.alert('تعذّر التحقق من النسخة الاحتياطية، فلم يُحذف شيء.'); return; }
    sh.deleteRows(2, n);
    const det = sheet_(ss, DET_SHEET); if (det && det.getLastRow() > 1) det.deleteRows(2, det.getLastRow() - 1);
    log_(ss, [['حذف الفواتير القديمة', n + ' فاتورة. النسخة الاحتياطية: ' + name]], 0, 0);
    ui.alert('✓ حُذفت ' + n + ' فاتورة. النسخة الاحتياطية: «' + name + '» (' + cp.getUrl() + ')');
  } finally { lock.releaseLock(); }
}

// ---------- «⋯ المزيد» ← تحديث بيانات المنتجات والموردين من ExpensesT (قاعدة المستخدم 10 ديسمبر) ----------
// ExpensesT يُقرأ فقط ولا يُكتب فيه أبدًا. يُحدَّث في «نموذج الفواتير»: SuppliersT و ProductsT و SupplierProductT
// بالمقارنة صفًا صفًا: تُضاف الجديدة، وتُحدَّث الخانات المختلفة، ولا يُحذف أي صف (صفوف التطبيق تبقى كما هي)
// ولا يُكتب فوق رقم مستخدم لمورد/منتج آخر (تعارض يُعرض ولا يُنفَّذ). الخطوة 1 refPlan (قراءة فقط) ثم refApply بعد موافقة المستخدم
const REF2_ = [
  { name: 'SuppliersT', id: 'SupID', title: 'الموردون' },
  { name: 'ProductsT', id: 'ProductID', title: 'المنتجات' },
  { name: 'SupplierProductT', id: 'ID', title: 'ربط المنتجات بالموردين', pair: true }];
const refAppRow_ = (r, h) => { const i = hIdx_(h, 'EnteredBy'); return i >= 0 && /application|التطبيق/i.test(str_(r[i])); };
const refNorm_ = v => { if (v instanceof Date) return Utilities.formatDate(v, Session.getScriptTimeZone(), 'yyyy-MM-dd HH:mm').replace(/ 00:00$/, '');
  if (v === true || v === false) return v ? 'TRUE' : 'FALSE'; if (typeof v === 'number') return isFinite(v) ? (Number.isInteger(v) ? v.toFixed(0) : String(v)) : '';
  const s = String(v == null ? '' : v).trim(); if (/^(true|false)$/i.test(s)) return s.toUpperCase(); return s.replace(/^(\d+)\.0+$/, '$1'); };
const refInt_ = v => { const s = refNorm_(v); return /^\d+$/.test(s) ? Number(s) : null; };
function refExpBook_(ss) {
  const x = (cfgRead_(ss)[CFG_EXP] || {}).id; if (!x) { const e = new Error('لم يُحدَّد ملف ExpensesT بعد: الصق رابطه'); e.code = 'nolink'; throw e; }
  const bk = bookOk_(x); if (!bk) { const e = new Error('لا يمكن فتح ملف ExpensesT المحدد (تأكد من الرابط وأن حساب الإقرار يستطيع فتحه)'); e.code = 'nolink'; throw e; }
  if (bk.getId() === ss.getId()) { const e = new Error('ملف ExpensesT المحدد هو «نموذج الفواتير» نفسه'); e.code = 'nolink'; throw e; }
  return bk;
}
function refInfo_(ss) { const x = cfgRead_(ss)[CFG_EXP] || {}; return { ok: true, ref: 1, exp: { set: !!x.id, name: x.name || '' } }; }
function refExpSet_(ss, b, who) {
  const id = driveId_(b.link); if (!id) return { ok: false, ref: 1, error: 'الصق رابط ملف ExpensesT (Google Sheet)' };
  if (id === ss.getId()) return { ok: false, ref: 1, error: 'هذا هو «نموذج الفواتير» نفسه: الصق رابط ExpensesT' };
  const bk = bookOk_(id); if (!bk) return { ok: false, ref: 1, error: 'لم أستطع فتح هذا الملف (تأكد من الرابط وأن حساب الإقرار يستطيع فتحه)' };
  const miss = REF2_.map(t => t.name).filter(n => !sheet_(bk, n)); if (miss.length) return { ok: false, ref: 1, error: 'لا توجد في هذا الملف ورقة: ' + miss.join('، ') };
  cfgWrite_(ss, CFG_EXP, id, bk.getName(), bk.getUrl(), who); try { expUncache_(ss); } catch (e) { }
  return { ok: true, ref: 1, exp: { set: true, name: bk.getName() } };
}
// يبني الخطة كاملة (بدون أي كتابة). T = «نموذج الفواتير»، M = ExpensesT
function refPlan0_(ss) {
  const M = refExpBook_(ss), tabs = {}, out = [];
  REF2_.forEach(t => { const ms = sheet_(M, t.name), ls = sheet_(ss, t.name), mv = values_(ms), lv = values_(ls);
    tabs[t.name] = { t, ms, ls, mv, lv, mh: mv.length ? mv[0].map(str_) : [], lh: lv.length ? lv[0].map(str_) : [] }; });
  const full = r => r.some(v => v !== '' && v != null);
  const ident = (name, r, h) => { if (name === 'SuppliersT') { const v = vatShort_(r[hIdx_(h, 'VATID')]); return { vat: v, nm: nameKey_(r[hIdx_(h, 'SupfName')]) }; }
    return { nm: prodKey_(r[hIdx_(h, 'ProductName')]) }; };
  const map = { SuppliersT: {}, ProductsT: {} }; // رقم في ExpensesT ← رقم نفس المورد/المنتج هنا (عند اختلاف الرقم)
  const have = { SuppliersT: new Set(), ProductsT: new Set() }, bad = { SuppliersT: new Set(), ProductsT: new Set() }; // الأرقام الموجودة هنا بعد التحديث، والمتعارضة
  REF2_.forEach(t => { const X = tabs[t.name], res = { name: t.name, title: t.title, add: [], upd: [], clash: [], dup: [], orphan: [], kept: 0, missCols: [], noSheet: !X.ls, noSrc: !X.ms, mRows: 0, lRows: 0 };
    out.push(res); if (!X.ms || !X.mv.length) return;
    const mh = X.mh, lh = X.ls && X.lv.length ? X.lh : mh.slice(), lRows = X.ls ? X.lv.slice(1) : [];
    X.lhEff = lh; res.missCols = mh.filter(n => n && hIdx_(lh, n) < 0);
    const cols = mh.map((n, i) => ({ n, mi: i, li: hIdx_(lh, n) })).filter(c => c.n && c.li >= 0);
    const li = n => hIdx_(lh, n), mi = n => hIdx_(mh, n);
    res.lRows = lRows.filter(full).length; res.mRows = X.mv.slice(1).filter(full).length;
    const lbl = (r, h) => t.pair ? '' : str_(r[hIdx_(h, t.name === 'SuppliersT' ? 'SupfName' : 'ProductName')]);
    if (!t.pair) {
      const lId = {}, lByVat = {}, lByNm = {};
      lRows.forEach((r, k) => { const id = refInt_(r[li(t.id)]); if (id == null) return; lId[id] = { r, row: k + 2 }; have[t.name].add(id);
        const d = ident(t.name, r, lh); if (d.vat != null) lByVat[d.vat] = lByVat[d.vat] != null ? lByVat[d.vat] : id; if (d.nm) lByNm[d.nm] = lByNm[d.nm] != null ? lByNm[d.nm] : id; });
      const seen = {};
      X.mv.slice(1).forEach(r => { if (!full(r)) return; const id = refInt_(r[mi(t.id)]); if (id == null || seen[id]) return; seen[id] = 1;
        const d = ident(t.name, r, mh), L = lId[id];
        if (L) { const e = ident(t.name, L.r, lh), app = refAppRow_(L.r, lh);
          const diff = t.name === 'SuppliersT' ? (d.vat != null && e.vat != null ? d.vat !== e.vat : app && d.nm && e.nm && d.nm !== e.nm) : app && d.nm && e.nm && d.nm !== e.nm;
          if (diff) { bad[t.name].add(id); res.clash.push({ id, here: lbl(L.r, lh) + (e.vat ? ' (' + e.vat + ')' : ''), there: lbl(r, mh) + (d.vat ? ' (' + d.vat + ')' : '') }); return; }
          const ch = []; cols.forEach(c => { if (c.n.toLowerCase() === t.id.toLowerCase()) return; if (t.name === 'SuppliersT' && /^supfname$/i.test(c.n)) return; /* اسم المورد يُعدَّل في SuppliersT يدويًا فقط (قاعدة 10 ديسمبر) */ const a = refNorm_(L.r[c.li]), b = refNorm_(r[c.mi]); if (a !== b) ch.push({ c: c.n, li: c.li, from: a, to: b, v: r[c.mi] }); });
          if (ch.length) res.upd.push({ id, label: lbl(r, mh), row: L.row, ch }); return; }
        const o = t.name === 'SuppliersT' && d.vat != null && lByVat[d.vat] != null ? lByVat[d.vat] : t.name === 'ProductsT' && d.nm && lByNm[d.nm] != null ? lByNm[d.nm] : null;
        if (o != null) { map[t.name][id] = o; res.dup.push({ id, label: lbl(r, mh), here: o }); return; }
        res.add.push({ id, label: lbl(r, mh), vals: cols.map(c => [c.li, r[c.mi]]) }); have[t.name].add(id); });
      res.kept = lRows.filter(r => { const id = refInt_(r[li(t.id)]); return id != null && !seen[id]; }).length;
    } else {
      const S = mi('SupID'), P = mi('ProductID'), LS = li('SupID'), LP = li('ProductID'), LI = li('ID'), MI = mi('ID');
      if (S < 0 || P < 0 || LS < 0 || LP < 0) { res.error = 'ينقص عمود SupID أو ProductID'; return; }
      const lPair = {}, lIds = new Set(); let maxId = 0;
      lRows.forEach((r, k) => { const s = refInt_(r[LS]), p = refInt_(r[LP]); if (LI >= 0) { const n = refInt_(r[LI]); if (n != null) { lIds.add(n); maxId = Math.max(maxId, n); } } if (s == null || p == null) return; const key = s + '|' + p; if (!lPair[key]) lPair[key] = { r, row: k + 2 }; });
      X.mv.slice(1).forEach(r => { if (MI >= 0) { const n = refInt_(r[MI]); if (n != null) maxId = Math.max(maxId, n); } });
      const seen = {};
      X.mv.slice(1).forEach(r => { if (!full(r)) return; let s = refInt_(r[S]), p = refInt_(r[P]); if (s == null || p == null) return;
        const s0 = s, p0 = p; if (map.SuppliersT[s] != null) s = map.SuppliersT[s]; if (map.ProductsT[p] != null) p = map.ProductsT[p];
        if (bad.SuppliersT.has(s0) || bad.ProductsT.has(p0)) { res.orphan.push({ id: s0 + '|' + p0, label: 'مورد ' + s0 + ' ↔ منتج ' + p0 + ' — رقم ' + (bad.SuppliersT.has(s0) ? 'المورد' : 'المنتج') + ' لشيء آخر هنا (متعارض)' }); return; }
        const key = s + '|' + p; if (seen[key]) return; seen[key] = 1;
        const L = lPair[key], label = 'مورد ' + s + ' ↔ منتج ' + p + (s !== s0 || p !== p0 ? ' (في ExpensesT: ' + s0 + ' ↔ ' + p0 + ')' : '');
        if (L) { const ch = []; cols.forEach(c => { if (/^(id|supid|productid)$/i.test(c.n)) return; const a = refNorm_(L.r[c.li]), b = refNorm_(r[c.mi]); if (a !== b) ch.push({ c: c.n, li: c.li, from: a, to: b, v: r[c.mi] }); });
          if (ch.length) res.upd.push({ id: key, label, row: L.row, ch }); return; }
        if (!have.SuppliersT.has(s) || !have.ProductsT.has(p)) { res.orphan.push({ id: key, label: label + (!have.SuppliersT.has(s) ? ' — المورد غير موجود' : ' — المنتج غير موجود') }); return; }
        let nid = MI >= 0 ? refInt_(r[MI]) : null, note = '';
        if (LI >= 0) { if (nid == null || lIds.has(nid)) { const was = nid; nid = ++maxId; note = was != null ? 'رقم الربط ' + was + ' مستخدم هنا، فأخذ ' + nid : ''; } lIds.add(nid); }
        res.add.push({ id: key, label: label + (note ? ' — ' + note : ''), vals: cols.map(c => [c.li, /^supid$/i.test(c.n) ? s : /^productid$/i.test(c.n) ? p : /^id$/i.test(c.n) ? nid : r[c.mi]]) }); });
      res.kept = Object.keys(lPair).filter(k => !seen[k]).length;
    }
  });
  const sig = Utilities.base64Encode(Utilities.computeDigest(Utilities.DigestAlgorithm.MD5, JSON.stringify(out.map(o => [o.name, o.add.map(a => [a.id, a.vals.map(v => refNorm_(v[1]))]), o.upd.map(u => [u.id, u.ch.map(c => [c.c, c.to])])])), Utilities.Charset.UTF_8));
  return { M, tabs, out, sig };
}
const refShort_ = out => out.map(o => ({ name: o.name, title: o.title, error: o.error || (o.noSrc ? 'غير موجودة في ExpensesT' : ''), noSheet: o.noSheet, mRows: o.mRows, lRows: o.lRows, kept: o.kept, missCols: o.missCols,
  add: o.add.length, upd: o.upd.length, clash: o.clash, dup: o.dup.slice(0, 50), nDup: o.dup.length, orphan: o.orphan.slice(0, 50), nOrphan: o.orphan.length,
  addL: o.add.slice(0, 60).map(a => ({ id: a.id, label: a.label })), updL: o.upd.slice(0, 60).map(u => ({ id: u.id, label: u.label, ch: u.ch.map(c => ({ c: c.c, from: c.from, to: c.to })) })) }));
function refPlan_(ss) { const P = refPlan0_(ss); return { ok: true, ref: 1, from: P.M.getName(), sig: P.sig, sheets: refShort_(P.out) }; }
function refApply_(ss, b, who) {
  const P = refPlan0_(ss); if (b.sig && b.sig !== P.sig) return { ok: false, ref: 1, code: 'changed', error: 'تغيّرت البيانات منذ المعاينة. راجع الملخص الجديد ثم وافق مرة أخرى', from: P.M.getName(), sig: P.sig, sheets: refShort_(P.out) };
  const done = [];
  P.out.forEach(o => { const X = P.tabs[o.name]; const r = { name: o.name, title: o.title, add: 0, upd: 0, cells: 0, skipF: [] };
    done.push(r); if (o.error || !X.ms || (!o.add.length && !o.upd.length)) return;
    let sh = X.ls; if (!sh) { sh = ss.insertSheet(o.name); sh.getRange(1, 1, 1, X.mh.length).setValues([X.mh]); X.lv = [X.mh]; }
    const W = Math.max(sh.getLastColumn(), X.lhEff.length), n = sh.getLastRow();
    const fr = n > 1 ? sh.getRange(2, 1, n - 1, W).getFormulas() : [], fCol = new Set(); fr.forEach(row => row.forEach((f, i) => { if (f) fCol.add(i); }));
    if (o.upd.length && n > 1) { // تُكتب الخانات المتغيرة وحدها (لا أعمدة كاملة)، والنص الذي يبدأ بصفر يبقى نصًا
      const idc = X.t.pair ? -1 : hIdx_(X.lhEff, X.t.id || '');
      o.upd.forEach(u => { if (idc >= 0 && refInt_(sh.getRange(u.row, idc + 1).getValue()) !== refInt_(u.id)) return; // الصف تغيّر مكانه منذ المعاينة: لا نكتب فيه
        u.ch.forEach(c => { if (fCol.has(c.li)) { if (r.skipF.indexOf(c.c) < 0) r.skipF.push(c.c); return; }
          const rg = sh.getRange(u.row, c.li + 1); if (typeof c.v === 'string' && /^0\d/.test(c.v)) rg.setNumberFormat('@'); rg.setValue(c.v); r.cells++; }); r.upd++; }); }
    if (o.add.length) { const rows = o.add.map(a => { const x = new Array(W).fill(''); a.vals.forEach(([i, v]) => { if (!fCol.has(i)) x[i] = v; }); return x; });
      const at = sh.getLastRow() + 1; sh.getRange(at, 1, rows.length, W).setValues(rows);
      if (n > 1) { const last = sh.getRange(n, 1, 1, W).getFormulasR1C1()[0]; last.forEach((f, i) => { if (f) sh.getRange(at, i + 1, rows.length, 1).setFormulaR1C1(f); }); }
      const vc = hIdx_(X.lhEff, 'VATID'); if (vc >= 0) sh.getRange(at, vc + 1, rows.length, 1).setNumberFormat('0');
      r.add = rows.length; }
  });
  try { supUncache_(ss); } catch (e) { }
  try { log_(ss, [['تحديث المنتجات والموردين من ExpensesT', done.map(d => d.name + ': +' + d.add + ' جديد، ' + d.upd + ' مُحدَّث').join(' | ') + ' — ' + who]], 0, 0); } catch (e) { }
  const after = REF2_.map(t => ({ name: t.name, rows: values_(sheet_(ss, t.name)).slice(1).filter(x => x.some(v => v !== '' && v != null)).length }));
  return { ok: true, ref: 1, applied: 1, from: P.M.getName(), done, after, sheets: refShort_(P.out), at: new Date().toISOString() };
}
function refSync2Menu() {
  const ss = SpreadsheetApp.getActiveSpreadsheet(), ui = SpreadsheetApp.getUi();
  let p; try { p = refPlan_(ss); } catch (e) { ui.alert(String(e.message || e)); return; }
  const txt = p.sheets.map(s => s.title + ' (' + s.name + '): ' + (s.error || ('+' + s.add + ' جديد، ' + s.upd + ' تتغير، ' + s.clash.length + ' متعارض لن يُغيَّر، ' + s.nDup + ' مكرر لن يُضاف'))).join('\n');
  if (ui.alert('تحديث المنتجات والموردين من ' + p.from + ' (قراءة فقط منه)', txt + '\n\nتطبيق التحديث على «نموذج الفواتير»؟', ui.ButtonSet.YES_NO) !== ui.Button.YES) return;
  const lock = LockService.getScriptLock(); if (!lock.tryLock(30000)) { ui.alert('الإقرار مشغول الآن، أعد المحاولة بعد لحظات'); return; }
  try { const r = refApply_(ss, { sig: p.sig }, Session.getActiveUser().getEmail() || 'القائمة'); ui.alert(r.ok ? '✓ تم: ' + r.done.map(d => d.title + ' +' + d.add + ' / ' + d.upd + ' مُحدَّث').join('، ') : r.error); } finally { lock.releaseLock(); }
}
// ---------- «⋯ المزيد» ← تصدير الإقرار إلى Excel: كل أعمدة InvoiceT، المنتج باسمه، المورد برقمه واسمه ورقمه الضريبي، المشروع برقمه (قراءة فقط) ----------
function declXls_(ss, headOnly) { // headOnly: أسماء الأعمدة فقط (لنافذة ترتيب أعمدة ملف Excel)
  const t = values_(sheet_(ss, 'InvoiceT')); if (!t.length) return { ok: true, xls: 1, head: [], rows: [] };
  const tz = Session.getScriptTimeZone(), h = t[0].map(str_);
  const s = values_(sheet_(ss, 'SuppliersT')), sup = {}; if (s.length) { const sh = s[0].map(str_), a = hIdx_(sh, 'SupID'), n = hIdx_(sh, 'SupfName'), v = hIdx_(sh, 'VATID'); if (a >= 0) s.slice(1).forEach(r => { const k = refNorm_(r[a]); if (k) sup[k] = [n >= 0 ? str_(r[n]) : '', v >= 0 ? vatDigits_(r[v]) : '']; }); }
  const p = values_(sheet_(ss, 'ProductsT')), prod = {}; if (p.length) { const ph = p[0].map(str_), a = hIdx_(ph, 'ProductID'), n = hIdx_(ph, 'ProductName'); if (a >= 0 && n >= 0) p.slice(1).forEach(r => { const k = refNorm_(r[a]); if (k) prod[k] = str_(r[n]); }); }
  const iSup = hIdx_(h, 'SupID'), iPd = hIdx_(h, 'Product') >= 0 ? hIdx_(h, 'Product') : hIdx_(h, 'ProductID'), iPj = hIdx_(h, 'ProjectID'), iVat = hIdx_(h, 'VATID');
  const head = [], kinds = [];
  h.forEach((n, i) => { if (!n) return; if (i === iSup) { head.push('رقم المورد (SupID)', 'اسم المورد', 'الرقم الضريبي للمورد'); kinds.push('n', 's', 'vat'); }
    else if (i === iPd) { head.push('اسم المنتج'); kinds.push('s'); } else if (i === iPj) { head.push('رقم المشروع (ProjectID)'); kinds.push('n'); }
    else if (i === iVat) { head.push(n); kinds.push('vat'); } else { head.push(n); kinds.push(''); } });
  if (headOnly) return { ok: true, xls: 1, head, kinds, rows: [] };
  const fmt = v => v instanceof Date ? { d: Utilities.formatDate(v, tz, 'yyyy-MM-dd') } : v;
  const rows = t.slice(1).filter(r => r.some(v => v !== '' && v != null)).map(r => { const o = [];
    h.forEach((n, i) => { if (!n) return; const v = r[i];
      if (i === iSup) { const k = refNorm_(v), x = sup[k] || ['', '']; o.push(refInt_(v) != null ? refInt_(v) : str_(v), x[0], x[1]); }
      else if (i === iPd) { const k = refNorm_(v); o.push(k ? (prod[k] != null ? prod[k] : str_(v)) : ''); }
      else if (i === iPj) o.push(refInt_(v) != null ? refInt_(v) : str_(v));
      else if (i === iVat) o.push(v === '' || v == null ? '' : vatDigits_(v));
      else o.push(fmt(v)); }); return o; });
  return { ok: true, xls: 1, title: ss.getName(), head, kinds, rows };
}
