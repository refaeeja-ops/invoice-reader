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
const CODE_VER = 20261257;
// طرق الدفع المسموحة في Paymethod (قاعدة المستخدم 10 ديسمبر): لا يُكتب غيرها
const PAYS_ = ['حوالة', 'بطاقة', 'مدين', 'دائن (مقدم)', 'نقدي'];
const payOk_ = v => { const t = String(v == null ? '' : v).trim(); return PAYS_.indexOf(t) >= 0 ? t : ''; };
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
// قاعدة المستخدم 18 ديسمبر: المورد برقم ضريبي مخالف (مثل 9 خانات) يُفحص تكرار فواتيره بالرقم المسجّل كما هو:
// يطابق الرقم نفسه، أو رقمًا ضريبيًا في الفاتورة يبدأ به (الرقم المسجّل ناقص من آخره)
const vatRaw_ = v => { if (vatShort_(v) !== null) return null; const d = vatDigits_(v); return d.length >= 5 && BLOCKED_VAT_.indexOf(Number(d.slice(0, 10))) < 0 ? d : null; };
const vatRawHit_ = (raw, inv) => { const f = vatDigits_(inv); return !!raw && !!f && (f === raw || f.indexOf(raw) === 0 || raw.indexOf(f) === 0); };
const vatKey_ = v => { const s = vatShort_(v); if (s !== null) return String(s); const r = vatRaw_(v); return r ? 'r' + r : null; };
// سبب مخالفة رقم ضريبي لمورد (فارغ = سليم): يُحفظ في السجلات مختصرًا 10 خانات أو كاملًا 15 خانة
const vatBad_ = v => { const d = vatDigits_(v); if (!d) return 'فارغ'; if (d.length !== 10 && d.length !== 15) return 'طوله ' + d.length + (d.length > 2 && d.length < 11 ? ' خانات' : ' خانة') + ' (المطلوب 10 أو 15)';
  if (d[0] !== '3') return 'لا يبدأ بالرقم 3'; if (d.length === 15 && d[14] !== '3') return 'لا ينتهي بالرقم 3'; if (BLOCKED_VAT_.indexOf(Number(d.slice(0, 10))) >= 0) return 'رقمنا كمشترٍ وليس رقم المورد'; return ''; };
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
const DET_HEAD = ['InvID', 'معرّف التطبيق', 'الملف', 'التسلسلي', 'ملف الوجهة', 'مشابهة للفاتورة', 'الحالة', 'بواسطة', 'آخر تحديث', 'الاسم في الفاتورة', 'مصدر البيانات'];
const DC = { inv: 0, id: 1, file: 2, ser: 3, url: 4, dup: 5, st: 6, who: 7, at: 8, nm: 9, src: 10 }; // src: مصدر الخانات الخمس (طلب المستخدم 18 ديسمبر) — انظر srcOk_ // nm: اسم المورد كما كُتب في الفاتورة إذا اختلف عن اسمه المسجل في SuppliersT
function detSheet_(ss) {
  let sh = sheet_(ss, DET_SHEET);
  if (!sh) { sh = ss.insertSheet(DET_SHEET); sh.getRange(1, 1, 1, DET_HEAD.length).setValues([DET_HEAD]).setFontWeight('bold'); sh.setFrozenRows(1); if (sh.setRightToLeft) sh.setRightToLeft(true); }
  else { if (sh.getMaxColumns() < DET_HEAD.length) sh.insertColumnsAfter(sh.getMaxColumns(), DET_HEAD.length - sh.getMaxColumns());
    const hr = sh.getRange(1, 1, 1, DET_HEAD.length).getValues()[0]; if (DET_HEAD.some((x, i) => !str_(hr[i]))) sh.getRange(1, 1, 1, DET_HEAD.length).setValues([DET_HEAD.map((x, i) => str_(hr[i]) || x)]).setFontWeight('bold'); } // أعمدة جديدة في ورقة قديمة
  return sh;
}
// مصدر بيانات الفاتورة في خانة واحدة: «1» ثم حرف لكل خانة بالترتيب المورد، رقم الفاتورة، التاريخ، المبلغ، الضريبة
// q باركود · t قالب المورد · a قراءة تلقائية (نص أو ذكاء) · m يدوي · - فارغة · ? غير معروف (فاتورة قديمة عُدّلت)
const srcOk_ = v => { v = str_(v); return /^1[qtam\-?]{5}$/.test(v) ? v : ''; };
const SRC_POS_ = { SupID: 1, InvoiceNo: 2, InvDate: 3, Invamount: 4, InvVat: 5 };
function srcEdit_(ss, invId, ch) { // تعديل من نافذة ✏️: الخانات التي تغيّرت تصير «يدوي»
  const pos = ch.map(n => SRC_POS_[n]).filter(Boolean); if (!pos.length) return '';
  const det = detSheet_(ss), o = detByInv_(ss, invId); if (!o) return ''; // صفوف AppSheet لا صف لها في «تفاصيل الفواتير»
  const a = (srcOk_(o.r[DC.src]) || '1?????').split(''); pos.forEach(i => { a[i] = 'm'; }); const v = a.join('');
  det.getRange(o.row, DC.src + 1).setValue(v); return v;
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
// معرّف جديد لـ SupID و ProductID ورقم الربط بصيغة UNIQUEID() في AppSheet: 8 خانات عشوائية من 0-9 و a-f، مثل 3fa9c07e (قرار المستخدم 12 ديسمبر، بدل أكبر رقم + 10).
// لا يتكرر: يُفحص مقابل كل المعرّفات في الإقرار و ExpensesT (قراءة الآن داخل القفل). المعرّفات نصوص؛ القديمة (أرقام) تبقى كما هي
// مفتاح المقارنة: الرقم بلا أصفار بادئة («007» = «7»)، والمعرّف النصي بأحرف صغيرة
const idKey_ = v => { const s = refNorm_(v); if (/^\d+$/.test(s)) return String(Number(s)); return /^[0-9a-z]{1,32}$/i.test(s) ? s.toLowerCase() : null; };
// المعرّف كما يُكتب: الرقم القديم رقمًا، والجديد نصًا
const idOut_ = v => { const k = idKey_(v); return k == null ? '' : /^\d+$/.test(k) ? Number(k) : k; };
// المعرّفات المستخدمة في جدول name (عمود col) في الإقرار و ExpensesT معًا. ExpensesT محدد ولا يُقرأ الآن → خطأ (لا نولّد معرّفًا قد يتكرر هناك)
function uidTaken_(ss, name, col, extra) {
  const set = new Set(), add = v => { const k = idKey_(v); if (k != null) set.add(k); };
  const sh = sheet_(ss, name); if (sh && sh.getLastRow() > 1) { const h = sh.getRange(1, 1, 1, sh.getLastColumn()).getValues()[0].map(str_), c = hIdx_(h, col); if (c >= 0) sh.getRange(2, c + 1, sh.getLastRow() - 1, 1).getValues().forEach(r => add(r[0])); }
  if ((cfgRead_(ss)[CFG_EXP] || {}).id) { const R = refX_(ss, { live: 1 });
    if (!R.live || !R.t) throw Object.assign(new Error('تعذّر الوصول إلى سجلات المشاريع (ExpensesT) للتأكد أن المعرّف الجديد غير مستخدم هناك. أعد المحاولة بعد عودة الاتصال'), { code: 'exp' });
    const t = R.t[name] || [], c = t.length ? hIdx_(t[0].map(str_), col) : -1; if (c >= 0) t.slice(1).forEach(r => add(r[c])); }
  (extra || []).forEach(add); return set;
}
// 8 خانات عشوائية؛ فيها حرف واحد على الأقل (لا تُخلط برقم قديم) وليست مثل 12e45678 (يحوّلها الشيت إلى رقم علمي)
function uidNew_(taken) {
  for (let i = 0; i < 500; i++) { const s = Utilities.getUuid().replace(/-/g, '').slice(0, 8).toLowerCase();
    if (!/^[0-9a-f]{8}$/.test(s) || !/[a-f]/.test(s) || /^\d+e\d+$/.test(s) || taken.has(s)) continue; taken.add(s); return s; }
  throw new Error('تعذّر توليد معرّف جديد');
}
// خلية المعرّف بتنسيق نص قبل الكتابة (لا يحوّلها الشيت)
function uidFmt_(sh, row, c0) { if (sh && row > 0 && c0 >= 0) sh.getRange(row, c0 + 1).setNumberFormat('@'); }
// AppSheet يكتب في InvoiceT بلا قفل السكربت: قبل تعديل صف أو حذفه نتأكد أن رقم InvID ما زال في الصف نفسه، وإلا نتوقف دون كتابة (يُعاد المحاولة لاحقًا)
function rowGuard_(sh, col0, id, row) {
  if (!row || col0 < 0) return;
  if (!idEq_(sh.getRange(row, col0 + 1).getValue(), id)) throw Object.assign(new Error('تغيّرت ورقة InvoiceT أثناء الحفظ (تعديل من AppSheet؟)، فلم يُكتب شيء. أعد المحاولة بعد لحظات'), { code: 'moved' });
}
// قرار المستخدم 11 ديسمبر: قبل إضافة مورد جديد إلى SuppliersT في الإقرار يُبحث عنه في SuppliersT بملف ExpensesT الأصلي (قراءة فقط) بالرقم الضريبي القصير.
// إن وُجد يُستورد بنفس رقمه وبياناته (إن لم يكن رقمه مستخدمًا في الإقرار لمورد آخر)، مع تنبيه للمستخدم. لا يُكتب شيء في ExpensesT
function expSupFind_(ss, sk, memo) {
  if (sk == null) return null;
  if (!memo.v) { memo.v = []; memo.h = []; const R = refX_(ss, { live: 1 }); // قراءة الآن (وتُحدَّث النسخة المؤقتة)
    if (R.live && R.t && R.t.SuppliersT) { memo.v = R.t.SuppliersT; memo.h = memo.v.length ? memo.v[0].map(str_) : []; } else memo.err = R.err || 'تعذّر فتح ExpensesT'; }
  const cv = hIdx_(memo.h, 'VATID'), ci = hIdx_(memo.h, 'SupID'); if (cv < 0 || ci < 0) return null;
  const r = memo.v.find((x, i) => i > 0 && vatShort_(x[cv]) === sk); if (!r || refInt_(r[ci]) == null) return null;
  return { id: refInt_(r[ci]), name: hIdx_(memo.h, 'SupfName') >= 0 ? str_(r[hIdx_(memo.h, 'SupfName')]) : '', r, h: memo.h };
}
// صف SuppliersT في الإقرار من صف ExpensesT: الأعمدة بنفس الاسم، والرقم الضريبي القصير
function expSupRow_(ex, dh, sk, by) {
  const row = dh.map(n => { if (!n || /^mergebatch$/i.test(n)) return ''; const i = hIdx_(ex.h, n); return i < 0 ? '' : ex.r[i]; });
  const put = (n, v, keep) => { const i = hIdx_(dh, n); if (i >= 0 && !(keep && row[i] !== '' && row[i] != null)) row[i] = v; };
  put('SupID', ex.id); put('VATID', sk); put('Active', true, 1); put('EnteredBy', by, 1);
  return row;
}
function commit_(ss, list, who, opt) {
  opt = opt || {};
  // opt.book: الملف النهائي (ExpensesT أو نسخته) الذي يكتب فيه التطبيق مباشرة (قرار المستخدم 9 ديسمبر). لا تُضاف فيه أعمدة جديدة أبدًا
  const B = opt.book && opt.book.getId() !== ss.getId() ? opt.book : null, tag = tagOf_(B), bk = B || ss;
  const invSh = sheet_(bk, 'InvoiceT'), supSh = sheet_(bk, 'SuppliersT');
  if (!invSh || !supSh) throw new Error('لم أجد ورقة InvoiceT أو SuppliersT في «' + bk.getName() + '»');
  const det = detSheet_(ss), dv = opt.dv || values_(det), now = new Date(); // opt.dv/iv/sv/arch: جداول قرأها المستدعي (تفادي قراءتها مرة أخرى)
  // الموردون: المطابقة بالرقم الضريبي المختصر، والجديد بمعرّف عشوائي من 8 خانات لا يتكرر في الإقرار ولا ExpensesT (uidNew_)
  const sv = opt.sv && opt.sv.length ? opt.sv : supFor_(bk, list.map(d => d && d.VATID)), sh = sv[0].map(str_); // القائمة المدمجة: ExpensesT + الجديد في الإقرار
  const LH = supSh.getLastColumn() ? supSh.getRange(1, 1, 1, supSh.getLastColumn()).getValues()[0].map(str_) : []; // أعمدة ورقة الإقرار (يُكتب فيها المورد الجديد)
  if (B) { const m = ['SupID', 'SupfName', 'VATID'].filter(n => hIdx_(LH, n) < 0); if (m.length) throw new Error('أعمدة ناقصة في SuppliersT بالملف النهائي: ' + m.join('، ')); }
  else ['SupID', 'SupfName', 'VATID', 'Active', 'EnteredBy'].forEach(n => { if (hIdx_(LH, n) < 0) ensureCol_(supSh, LH, n); });
  ['SupID', 'SupfName', 'VATID'].forEach(n => { if (hIdx_(sh, n) < 0) sh.push(n); });
  const SL = n => hIdx_(LH, n), S = n => hIdx_(sh, n), supByVat = {}, supIds = {}, expMemo = {}; let supTaken = null;
  sv.slice(1).forEach(r => { const id = idKey_(r[S('SupID')]); if (id != null) supIds[id] = 1; const n = vatShort_(r[S('VATID')]); if (n !== null && supByVat[n] === undefined) supByVat[n] = r[S('SupID')]; });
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
      const keep = (k, v) => v !== undefined && v !== null ? v : dr ? (dr.r[k] ?? '') : '';
      if (row) row[DC.st] = str_(row[DC.st]) + tag; st = st + tag;
      const drow = row || [invId, id, keep(DC.file, d.File === undefined ? undefined : safe_(d.File)), keep(DC.ser, d.Serial), keep(DC.url, d.Url), keep(DC.dup, d.Dup), st, who, now, keep(DC.nm, d.InvName === undefined ? undefined : safe_(str_(d.InvName))), keep(DC.src, d.Src === undefined ? undefined : srcOk_(d.Src))];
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
      const row = detPut('محذوفة' + why, dr ? null : [invId, id, safe_(d.File), d.Serial || '', '', '', 'محذوفة' + why, who, now, '', '']);
      out.push({ id, invId, deleted: !!ir, removed: true, row }); lines.push(['فاتورة محذوفة', 'InvID ' + invId + (ir ? ' حُذفت من InvoiceT' : ' لم تكن في InvoiceT') + (d.DeleteReason ? ' (' + d.DeleteReason + ')' : '')]); return;
    }
    if (!d.Verified) { // أُلغي اعتمادها في التطبيق: تبقى في InvoiceT بحالة «قيد المراجعة» حتى تُعتمد من جديد
      if (ir && I(INV_VER_COL) >= 0) { invSh.getRange(ir, I(INV_VER_COL) + 1).setValue(HELD_TXT_); iv[ir - 1][I(INV_VER_COL)] = HELD_TXT_; out.push({ id, invId, held: true }); }
      else out.push({ id, wait: true, skipped: 'غير معتمدة: تُنقل عند اعتمادها' });
      return;
    }
    const miss = reqMiss_(d, opt.loose); if (miss.length) { out.push({ id, skipped: 'بيانات أساسية ناقصة: ' + miss.join('، ') }); return; }
    if (sk === null) { const bl = vat && BLOCKED_VAT_.indexOf(Number(vat.slice(0, 10))) >= 0; out.push({ id, skipped: bl ? 'الرقم الضريبي ' + vat + ' ليس رقم المورد (رقمنا كمشترٍ)' : 'رقم ضريبي غير صالح «' + (vat || 'فارغ') + '»' }); return; }
    let supImp = null;
    if (sup === undefined || sup === '') {
      const ex = expSupFind_(ss, sk, expMemo); let row;
      if (expMemo.err && (cfgRead_(ss)[CFG_EXP] || {}).id) { out.push({ id, skipped: 'تعذّر الوصول إلى سجلات المشاريع (ExpensesT) للتأكد أن المورد ' + sk + ' غير موجود هناك، فلم تُعتمد الفاتورة. أعد المحاولة بعد عودة الاتصال' }); return; } // قرار المستخدم 11 ديسمبر
      if (ex && !supIds[ex.id]) { // موجود في ExpensesT (أُضيف هناك حديثًا): تُسجَّل الفاتورة برقمه هناك. لا نسخة في الإقرار: القوائم من ExpensesT مباشرة
        sup = idOut_(ex.id); supImp = { id: sup, name: ex.name };
        supLines.push(['مورد من ExpensesT', 'SupID ' + sup + ': ' + ex.name + ' | ' + sk + ' (موجود في سجلات المشاريع فاستُخدم رقمه)']);
        supByVat[sk] = sup; supIds[idKey_(sup)] = 1; { const mr = sh.map(n => { const j = hIdx_(ex.h, n); return j < 0 ? '' : ex.r[j]; }); sv.push(mr); }
      } else {
        if (!supTaken) { try { supTaken = uidTaken_(bk, 'SuppliersT', 'SupID', Object.keys(supIds)); } catch (e) { out.push({ id, skipped: e.message }); return; } }
        sup = uidNew_(supTaken); row = LH.map(() => '');
        const sp = (n, v) => { if (SL(n) >= 0) row[SL(n)] = v; };
        sp('SupID', sup); sp('SupfName', str_(d.Vendor) || 'مورد بدون اسم'); sp('VATID', sk); sp('Active', true); sp('EnteredBy', appBy_(who)); if (B) sp('RegDate', now);
        supLines.push(['مورد جديد', 'SupID ' + sup + ': ' + row[SL('SupfName')] + ' | ' + sk + (ex ? ' — ⚠ موجود في ExpensesT برقم ' + ex.id + ' لكن الرقم مستخدم هنا لمورد آخر' : expMemo.err ? ' — لم يُفحص ExpensesT: ' + expMemo.err : '')]);
        const r0 = supSh.getLastRow() + 1; supSh.getRange(r0, SL('VATID') + 1).setNumberFormat('0'); uidFmt_(supSh, r0, SL('SupID')); supSh.getRange(r0, 1, 1, LH.length).setValues([row]);
        { const mr = sh.map(n => { const j = hIdx_(LH, n); return j < 0 ? '' : row[j]; }); sv.push(mr); }
        supByVat[sk] = sup; supIds[sup] = 1;
      }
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
      if ((!upd || !same('Payment')) && PT >= 0) row[PT] = payOk_(d.Payment);
      if (!upd || !same('Note')) w('InvNote', safe_(d.Note));
      if (!upd || !same('Project')) w('ProjectID', /^\d+$/.test(pj) ? Number(pj) : safe_(pj));
      w('RevDate', now); if (!B) { w('VATID', vat); w(INV_VER_COL, 'مدقق'); }
      { // مثل صفوف AppSheet (في «نموذج الفواتير» أيضًا، قرار المستخدم 10 ديسمبر): الحالة والمراجعة TRUE، وتاريخ الإدخال، و«سداد فوري» يُكتب مبلغه وتاريخه في الدفع
        w('InvStatus', true); w('InvRevstatus', true); if (!upd || !str_(row[I('InvEnteryDate')])) w('InvEnteryDate', now);
        }
      if (d.Url !== undefined) { w(INV_FILE_COL, d.File ? safe_((d.Folder ? d.Folder + '/' : '') + d.File) : ''); w(INV_URL_COL, /^https:\/\//.test(str_(d.Url)) ? str_(d.Url) : ''); } // مكان ملف الفاتورة ورابطه
      if (PD >= 0 && d.Product !== undefined && d.Product !== '' && (!upd || !same('Product'))) row[PD] = idKey_(d.Product) != null ? idOut_(d.Product) : d.Product;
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
    out.push({ id, invId: nid, row: detNo, invRow: rowNo, updated: !!ir, supImp });
    lines.push([ir ? 'فاتورة حُدّثت' : 'فاتورة جديدة', 'InvID ' + nid + ': فاتورة ' + no + ' | ' + (d.Vendor || '') + ' | SupID ' + sup]);
  });
  const nNew = out.filter(o => o.invId && !o.updated && !o.removed && !o.kept && !o.held && !o.dup).length;
  if (lines.length || supLines.length) log_(ss, supLines.concat(lines), nNew, supLines.length);
  if (supLines.length) supUncache_(bk);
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
// وإن لم يوجد يُضاف مورد جديد برقم Max(SupID)+10.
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
  const supByVat = {}, warn = [], badSup = [], dupSup = {}; let supTaken = null, asText = 0;
  sv.slice(1).forEach((r, k) => {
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
      if (!supTaken) supTaken = uidTaken_(ss, 'SuppliersT', 'SupID');
      sup = uidNew_(supTaken);
      const row = sh.map(() => '');
      row[S('SupID')] = sup; row[S('SupfName')] = name; row[S('VATID')] = sk; row[S('Active')] = true; row[S('EnteredBy')] = appBy_(who);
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

let T0_ = 0; // بداية الطلب: زمن التنفيذ على الخادم يُرسل للتطبيق (srvMs) لقياس السرعة
function json_(o) {
  if (T0_ && o && typeof o === 'object' && !Array.isArray(o) && o.srvMs === undefined) o.srvMs = Date.now() - T0_;
  return ContentService.createTextOutput(JSON.stringify(o)).setMimeType(ContentService.MimeType.JSON);
}
function sheet_(ss, name) {
  return ss.getSheets().filter(s => s.getName().trim().toLowerCase() === name.toLowerCase())[0] || null;
}
// ======================================================================================
// القوائم من سجلات المشاريع مباشرة (قرار المستخدم 11 ديسمبر): الموردون والمنتجات والربط والمشاريع تُقرأ من ExpensesT الأصلي (قراءة فقط)،
// ونسخة مؤقتة 60 دقيقة على الخادم (تبقى حتى 6 ساعات للاستعمال عند تعذّر الوصول). أوراق الإقرار تحمل الجديد فقط حتى يُرحَّل
// ======================================================================================
const REFX_TABS_ = ['SuppliersT', 'ProductsT', 'SupplierProductT', 'ProjectsT'], REFX_FRESH_ = 3600 * 1000, REFX_KEY_ = 'refx';
let REFX_M_ = null; // نسخة هذا التنفيذ
function refXLive_(ss) {
  const X = refExpBook_(ss), tz = Session.getScriptTimeZone(), o = { at: Date.now(), t: {} };
  REFX_TABS_.forEach(n => { o.t[n] = values_(sheet_(X, n)).map(r => r.map(v => v instanceof Date ? Utilities.formatDate(v, tz, 'yyyy-MM-dd') : v)); });
  try { const C = CacheService.getScriptCache(), t = JSON.stringify(o), n = Math.ceil(t.length / 90000), m = {};
    if (n <= 80) { for (let i = 0; i < n; i++) m[REFX_KEY_ + ':' + i] = t.slice(i * 90000, (i + 1) * 90000); m[REFX_KEY_] = JSON.stringify({ n, at: o.at }); C.putAll(m, 21600); } } catch (e) { }
  return o;
}
function refXCached_() {
  try { const C = CacheService.getScriptCache(), m = C.get(REFX_KEY_); if (!m) return null; const o = JSON.parse(m), ks = Array.from({ length: o.n }, (_, i) => REFX_KEY_ + ':' + i), parts = C.getAll(ks), txt = ks.map(k => parts[k]);
    return txt.every(x => typeof x === 'string') ? JSON.parse(txt.join('')) : null; } catch (e) { return null; }
}
// opt.live: قراءة الآن (مثلًا قبل إضافة مورد جديد). النتيجة: { t, at, live, stale, err }
function refX_(ss, opt) {
  opt = opt || {};
  if (REFX_M_ && (!opt.live || REFX_M_.live)) return REFX_M_;
  const c = opt.live ? null : refXCached_();
  if (c && Date.now() - c.at < REFX_FRESH_) return (REFX_M_ = Object.assign(c, { live: false, stale: false, err: '' }));
  try { const o = refXLive_(ss); return (REFX_M_ = Object.assign(o, { live: true, stale: false, err: '' })); }
  catch (e) { const er = String(e && e.message || e), old = c || refXCached_();
    if (old) return (REFX_M_ = Object.assign(old, { live: false, stale: true, err: er }));
    return (REFX_M_ = { t: null, at: 0, live: false, stale: true, err: er }); }
}
function refXUncache_() { REFX_M_ = null; try { CacheService.getScriptCache().remove(REFX_KEY_); } catch (e) { } }
const refXInfo_ = R => ({ at: R.at ? new Date(R.at).toISOString() : '', stale: !!R.stale, err: R.err || '', none: !R.t });
// مفتاح كل سجل: الرقم، ومفتاح الهوية (الرقم الضريبي القصير / الاسم الموحَّد / زوج المورد والمنتج)
const REFX_ID_ = { SuppliersT: 'SupID', ProductsT: 'ProductID', ProjectsT: 'ProjectID' };
function refXKey_(name, h, r) {
  if (name === 'SuppliersT') { const i = hIdx_(h, 'VATID'); return i < 0 ? null : vatShort_(r[i]); }
  if (name === 'ProductsT') { const i = hIdx_(h, 'ProductName'); return i < 0 ? null : prodKey_(r[i]) || null; }
  if (name === 'SupplierProductT') { const a = refInt_(r[hIdx_(h, 'SupID')]), b = refInt_(r[hIdx_(h, 'ProductID')]); return a == null || b == null ? null : a + '|' + b; }
  return null;
}
// الجدول المدمج (قراءة فقط): صفوف ExpensesT أولًا، ثم صفوف الإقرار التي ليست نسخة من سجل في ExpensesT.
// عمود __src: x = من ExpensesT، new = جديد في الإقرار، dup = موجود في ExpensesT برقم آخر، clash = رقمه في ExpensesT لسجل آخر، loc = مشروع محلي. __row = رقم صفه في الإقرار
// RV_M_: نسخة هذا الطلب من القوائم المدمجة، للطلبات التي تقرأ فقط (boot، tabData، ...): تُبنى مرة واحدة بدل عدة مرات
let RV_M_ = null;
function refVals_(ss, name, R) {
  R = R || refX_(ss);
  if (RV_M_) { const k = ss.getId() + '|' + name + '|' + (R.at || 0) + (R.live ? 'l' : ''); if (!RV_M_[k]) RV_M_[k] = refVals0_(ss, name, R); return RV_M_[k]; }
  return refVals0_(ss, name, R);
}
function refVals0_(ss, name, R) {
  const L = values_(sheet_(ss, name)), E = R.t && R.t[name] || [];
  if (!E.length) return L; // لا يوجد ExpensesT ولا نسخة: أوراق الإقرار كما كانت
  const lh = L.length ? L[0].map(str_) : [], eh = E[0].map(str_), H = lh.filter(Boolean).length ? lh.slice() : eh.slice();
  eh.forEach(n => { if (n && hIdx_(H, n) < 0) H.push(n); }); const nS = H.length; H.push('__src', '__row');
  const pick = h => { const ix = H.slice(0, nS).map(n => hIdx_(h, n)); return r => ix.map(j => j < 0 ? '' : r[j]); }, pe = pick(eh), pl = pick(lh);
  const full = r => r.some(v => v !== '' && v != null), idc = REFX_ID_[name], ei = idc ? hIdx_(eh, idc) : -1, li = idc ? hIdx_(lh, idc) : -1;
  const eById = {}, eKey = {}, out = [H];
  E.slice(1).forEach(r => { if (!full(r)) return; const id = ei >= 0 ? refInt_(r[ei]) : null, k = refXKey_(name, eh, r); if (id != null && eById[id] === undefined) eById[id] = k; if (k != null && eKey[k] === undefined) eKey[k] = id; out.push(pe(r).concat(['x', ''])); });
  L.slice(1).forEach((r, i) => { if (!full(r)) return; const id = li >= 0 ? refInt_(r[li]) : null, k = refXKey_(name, lh, r);
    let src;
    if (name === 'ProjectsT') src = id != null && eById[id] !== undefined ? '' : 'loc';
    else if (name === 'SupplierProductT') src = k != null && eKey[k] !== undefined ? '' : 'new';
    else if (id != null && eById[id] !== undefined) src = eById[id] === k || k == null ? '' : 'clash';
    else src = k != null && eKey[k] !== undefined ? 'dup' : 'new';
    if (src) out.push(pl(r).concat([src, i + 2])); });
  return out;
}
// صف في القوائم (يظهر للاختيار): من ExpensesT أو جديد في الإقرار
const refShow_ = (h, r) => { const i = hIdx_(h, '__src'); return i < 0 || r[i] === 'x' || r[i] === 'new'; };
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
  { const R = refX_(book); if (R.t && R.t.SuppliersT && R.t.SuppliersT.length) { // القائمة المدمجة؛ رقم ضريبي غير معروف: قراءة ExpensesT الآن
      let v = refVals_(book, 'SuppliersT', R); const want = (vats || []).map(x => vatShort_(vatDigits_(x))).filter(x => x !== null), cv = hIdx_(v[0].map(str_), 'VATID'), have = {};
      if (cv >= 0) v.slice(1).forEach(r => { const k = vatShort_(r[cv]); if (k !== null) have[k] = 1; });
      if (want.some(k => !have[k]) && !R.live) { const R2 = refX_(book, { live: 1 }); if (R2.t) v = refVals_(book, 'SuppliersT', R2); }
      return v; } }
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
  // الصيغة دائمًا XXXX-YYYY (قاعدة المستخدم؛ الأرقام القديمة XXXX-YY تبقى صالحة): إن أعطت المعادلة أقل من 4 خانات (لا توجد أرقام طويلة بعد) نأخذ أكبر رقم في أول أي InvID + 1، ونكمل بالأصفار إلى 4 خانات
  let n = base + 1; if (n < 1000) { let m = 0; (vals || []).forEach(v => { const k = idNum_(v); if (k > m) m = k; }); n = Math.max(n, m + 1); }
  return { n, p: String(n).padStart(4, '0'), top, taken };
}
// الرقم الجديد كاملًا. UNIQUEID() في AppSheet حروف ست عشرية (0-9 و a-f)، فالجزء الثاني منها بأحرف كبيرة. لا يتكرر الرقم كاملًا أبدًا
function asNewId_(vals, want) {
  const x = asNext_(vals), H = '0123456789ABCDEF';
  const w = idS_(want).toUpperCase(); if (w && w.split('-')[0] === x.p && /^\d+-[0-9A-F]{4}$/.test(w) && !x.taken[w]) return w; // الرقم الذي حُسب قبل قليل ما زال صالحًا (فلا يُعاد تسمية الملف)
  for (let i = 0; i < 400; i++) { let id = x.p + '-'; for (let k = 0; k < 4; k++) id += H[Math.floor(Math.random() * 16)]; if (!x.taken[id]) return id; } // 4 أحرف عشوائية (قاعدة المستخدم 10 ديسمبر): XXXX-YYYY
  throw new Error('تعذّر إيجاد رقم InvID غير مستخدم للرقم ' + x.n);
}
// عمود InvID من الورقة الآن (AppSheet يكتب في نفس الورقة): يُقرأ داخل القفل لحظة الكتابة
function invIdCol_(invSh) { const h = invSh.getRange(1, 1, 1, Math.max(invSh.getLastColumn(), 1)).getValues()[0].map(str_), c = hIdx_(h, 'InvID'), lr = invSh.getLastRow();
  if (c < 0) throw new Error('لم أجد عمود InvID في ورقة InvoiceT'); return lr > 1 ? invSh.getRange(2, c + 1, lr - 1, 1).getValues().map(r => r[0]) : []; }
const invKey_ = s => normD_(str_(s)).toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '').replace(/^0+(?=.)/, '');
const dKey_ = v => { if (v instanceof Date) return Utilities.formatDate(v, (typeof Session !== 'undefined' && Session.getScriptTimeZone()) || 'GMT', 'yyyy-MM-dd');
  const t = str_(v), m = /^(\d{4})[\/.\-](\d{1,2})[\/.\-](\d{1,2})/.exec(t); return m ? m[1] + '-' + ('0' + m[2]).slice(-2) + '-' + ('0' + m[3]).slice(-2) : t.slice(0, 10); }; // تاريخ نصي مثل 2026/10/20 يُقرأ أيضًا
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
  const R = refX_(ss); // القوائم من ExpensesT: وقت آخر قراءة جزء من بصمة النسخة المحلية
  let st = ''; try { st = CODE_VER + '|' + DriveApp.getFileById(ss.getId()).getLastUpdated().getTime() + '|' + (kind || '') + '|' + (since || '') + '|' + (R.at || 0) + (R.stale ? 's' : ''); } catch (e) { }
  if (stamp && st && stamp === st) return { ok: true, tab: 1, same: 1, stamp: st };
  const r = tabData0_(ss, kind, since); if (r && r.ok) r.stamp = st; return r;
}
function tabData0_(ss, kind, since) {
  const tz = Session.getScriptTimeZone(), fmt = v => v instanceof Date ? Utilities.formatDate(v, tz, Utilities.formatDate(v, tz, 'HH:mm') === '00:00' ? 'yyyy-MM-dd' : 'yyyy-MM-dd HH:mm') : v; // وقت الرفع يظهر بالساعة
  const nonEmpty = r => r.some(v => v !== '' && v != null);
  const s = refVals_(ss, 'SuppliersT');
  if (kind === 'sup') { const sh = s.length ? s[0].map(str_) : [], ci = hIdx_(sh, '__src'), keep = sh.map((n, i) => !/^__(src|row)$/.test(n) && !/^mergebatch$/i.test(n) ? i : -1).filter(i => i >= 0); // القائمة: ExpensesT + الجديد في الإقرار
    const SRC = { x: 'سجلات المشاريع', new: '🆕 جديد في الإقرار — ينتظر الترحيل' };
    return { ok: true, tab: 1, title: ss.getName(), head: keep.map(i => sh[i]).concat(ci >= 0 ? ['المصدر'] : []), rows: s.slice(1).filter(nonEmpty).filter(r => refShow_(sh, r)).map(r => keep.map(i => fmt(r[i])).concat(ci >= 0 ? [SRC[r[ci]] || ''] : [])), lists: declLists_(ss), refx: refXInfo_(refX_(ss)) }; }
  const t = values_(sheet_(ss, 'InvoiceT')); if (!t.length) return { ok: true, tab: 1, title: ss.getName(), head: [], rows: [], total: 0 };
  const h = t[0].map(str_), si = h.indexOf('SupID'), ii = h.indexOf('InvID'), names = {}, vats = {};
  if (s.length) { const sh = s[0].map(str_), a = sh.indexOf('SupID'), n = sh.indexOf('SupfName'), v = hIdx_(sh, 'VATID'); if (a >= 0 && n >= 0) s.slice(1).forEach(r => { if (names[str_(r[a])] === undefined) { names[str_(r[a])] = r[n]; if (v >= 0) vats[str_(r[a])] = str_(r[v]); } }); } // الرقم الضريبي للمورد من SuppliersT (عرض فقط)
  let rows = t.slice(1).filter(nonEmpty); const total = rows.length; let older = 0;
  // آخر 6 أشهر فقط عند الفتح (since = yyyy-MM-dd من التطبيق)، والأقدم عند الطلب. الفاتورة بلا تاريخ تُعرض دائمًا
  const di = h.indexOf('InvDate') >= 0 ? h.indexOf('InvDate') : h.indexOf('Date');
  if (since && di >= 0 && /^\d{4}-\d{2}-\d{2}$/.test(since)) rows = rows.filter(r => { const v = r[di], d = v instanceof Date ? Utilities.formatDate(v, tz, 'yyyy-MM-dd') : str_(v).slice(0, 10); if (/^\d{4}-\d{2}-\d{2}$/.test(d) && d < since) { older++; return false; } return true; });
  if (ii >= 0) rows.sort((x, y) => idNum_(y[ii]) - idNum_(x[ii]) || (idS_(y[ii]) > idS_(x[ii]) ? 1 : idS_(y[ii]) < idS_(x[ii]) ? -1 : 0)); // الأحدث أولًا (الرقم في أول InvID)
  const invNm = {}, invSrc = {}; { const det = sheet_(ss, DET_SHEET), dv = det ? values_(det) : []; dv.slice(1).forEach(r => { const k = idS_(r[DC.inv]); if (k && r.length > DC.nm && !/^محذوفة/.test(str_(r[DC.st]))) { invNm[k] = str_(r[DC.nm]); invSrc[k] = r.length > DC.src ? srcOk_(r[DC.src]) : ''; } }); } // آخر صف لكل InvID
  rows = rows.slice(0, 8000).map(r => { const o = r.map(fmt); if (si >= 0) { const nm = str_(names[str_(r[si])]), w = ii >= 0 ? invNm[idS_(r[ii])] || '' : ''; o.push(nm, w && nameKey_(w) !== nameKey_(nm) ? w : '', vats[str_(r[si])] || '', ii >= 0 ? invSrc[idS_(r[ii])] || '' : ''); } return o; });
  // قاعدة المستخدم 18 ديسمبر: مورد برقم ضريبي مخالف للقواعد (فارغ، طوله ليس 10 أو 15، لا يبدأ بـ3، أو 15 خانة لا تنتهي بـ3، أو رقمنا كمشترٍ) → تنبيه في ملخص الإقرار
  const badVat = []; { const cnt = {}; if (si >= 0) t.slice(1).forEach(r => { const k = str_(r[si]); if (k) cnt[k] = (cnt[k] || 0) + 1; });
    if (s.length) { const sh = s[0].map(str_), a = sh.indexOf('SupID'), n = sh.indexOf('SupfName'), v = hIdx_(sh, 'VATID'), seen = {}; if (a >= 0 && v >= 0) s.slice(1).filter(nonEmpty).forEach(r => { const id = str_(r[a]); if (!id || seen[id]) return; seen[id] = 1;
      const why = vatBad_(r[v]); if (why) badVat.push({ id, name: n >= 0 ? str_(r[n]) : '', vat: str_(r[v]), why, n: cnt[id] || 0 }); }); }
    badVat.sort((x, y) => y.n - x.n); }
  return { ok: true, tab: 1, title: ss.getName(), head: si >= 0 ? h.concat(['اسم المورد', 'الاسم في الفاتورة', 'الرقم الضريبي للمورد', 'مصدر البيانات']) : h, rows, total, older, since: older ? since : '', lists: declLists_(ss), badVat: badVat.slice(0, 100) };
}
// قوائم المشاريع والمنتجات ومنتجات كل مورد (لتعديل المشروع والمنتج من تبويب «الإقرار»)
function declLists_(ss) {
  const rd = n => { const t = refVals_(ss, n); if (!t.length) return []; const h = t[0].map(str_); return t.slice(1).filter(r => refShow_(h, r)).map(r => { const o = {}; h.forEach((k, i) => { if (k) o[k.toLowerCase()] = r[i]; }); return o; }); }; // من ExpensesT + الجديد في الإقرار
  const yes = v => v === true || /^(true|1|نعم)$/i.test(str_(v)), no = v => v === false || /^(false|0|لا)$/i.test(str_(v)), int = v => /^\d+$/.test(str_(v)) ? Number(str_(v)) : null;
  const projects = rd('ProjectsT').map(r => ({ id: int(r.projectid), name: str_(r.projectname), active: !('projectstatus' in r) || yes(r.projectstatus) })) // لا عمود ProjectStatus (ورقة «نموذج الفواتير»): كل المشاريع تظهر.filter(p => p.id != null);
  const all = rd('ProductsT').map(r => ({ id: idKey_(r.productid), name: str_(r.productname), merge: idKey_(r.mergtargetproductid), nw: r.__src === 'new' })).filter(p => p.id != null);
  const byId = {}; all.forEach(p => { byId[p.id] = p; });
  const tgt = id => { const p = byId[id]; return p && p.merge && p.merge !== id ? p.merge : id; };
  const sup = {}; rd('SupplierProductT').forEach(r => { if (no(r.active)) return; const s = idKey_(r.supid), p = idKey_(r.productid); if (s == null || p == null) return; const t = tgt(p); (sup[s] = sup[s] || []); if (sup[s].indexOf(t) < 0) sup[s].push(t); });
  // طرق الدفع قائمة ثابتة (قاعدة المستخدم 10 ديسمبر): لم نعد نقرأ InvoiceT كاملة لعدّها (أسرع)
  const pays = PAYS_.slice(); // ثابتة (قاعدة المستخدم 10 ديسمبر)
  return { projects, products: all.filter(p => !p.merge || p.merge === p.id).map(p => Object.assign({ id: p.id, name: p.name }, p.nw ? { nw: 1 } : {})), sup, pays, refx: refXInfo_(refX_(ss)) };
}
// ---------- المنتجات وربطها بالموردين (ProductsT و SupplierProductT) ----------
// توحيد اسم المنتج للمقارنة: المسافات (وبعد «و»)، حالة الأحرف، الهمزات، التاء المربوطة، الألف المقصورة، التشكيل والتطويل
const prodKey_ = s => normD_(str_(s)).toLowerCase().replace(/[ً-ْـ]/g, '').replace(/[أإآ]/g, 'ا').replace(/ة/g, 'ه').replace(/ى/g, 'ي').replace(/\s+/g, ' ').replace(/(^| )و /g, '$1و').trim();
const tf_ = v => v === true || /^(true|1|نعم)$/i.test(str_(v));
// قراءة الجداول الثلاثة: المنتجات (بلا المدمجة)، الموردون، والربط
function prodData_(ss) {
  const tab = n => { const sh = sheet_(ss, n), t = values_(sh); return { sh, t, h: t.length ? t[0].map(str_) : [] }; }; // أوراق الإقرار (يُكتب فيها الجديد فقط)
  const int = v => idKey_(v); // معرّفات نصية: الأرقام القديمة والجديدة من 8 خانات
  const P = tab('ProductsT'), S = tab('SuppliersT'), L = tab('SupplierProductT'), R = refX_(ss);
  // القوائم: ExpensesT (x = لا يُعدَّل من التطبيق) + الجديد في الإقرار (row = صفه في ورقة الإقرار)
  const M = n => { const v = refVals_(ss, n, R), h = v.length ? v[0].map(str_) : [], sc = hIdx_(h, '__src'), rc = hIdx_(h, '__row');
    return { h, rows: v.slice(1).map((r, i) => ({ r, x: sc >= 0 && r[sc] === 'x', show: refShow_(h, r), row: sc < 0 ? i + 2 : Number(r[rc]) || 0 })) }; };
  const PM = M('ProductsT'), SM = M('SuppliersT'), LM = M('SupplierProductT');
  const pi = hIdx_(PM.h, 'ProductID'), pn = hIdx_(PM.h, 'ProductName'), pa = hIdx_(PM.h, 'Active'), pm = hIdx_(PM.h, 'MergTargetProductID');
  const products = pi < 0 ? [] : PM.rows.filter(o => o.show).map(o => ({ id: int(o.r[pi]), name: pn >= 0 ? str_(o.r[pn]) : '', active: pa >= 0 ? tf_(o.r[pa]) : null, merge: pm >= 0 ? int(o.r[pm]) : null, row: o.row, x: o.x })).filter(p => p.id != null);
  const si = hIdx_(SM.h, 'SupID'), sn = hIdx_(SM.h, 'SupfName'), sv = hIdx_(SM.h, 'VATID');
  const sups = si < 0 ? [] : SM.rows.map(o => ({ id: int(o.r[si]), name: sn >= 0 ? str_(o.r[sn]) : '', vat: sv >= 0 ? vatShort_(o.r[sv]) : null, x: o.x })).filter(x => x.id != null);
  const ls = hIdx_(LM.h, 'SupID'), lp = hIdx_(LM.h, 'ProductID'), la = hIdx_(LM.h, 'Active');
  const links = ls < 0 || lp < 0 ? [] : LM.rows.filter(o => o.show).map(o => ({ s: int(o.r[ls]), p: int(o.r[lp]), a: la >= 0 ? !(o.r[la] === false || /^(false|0|لا)$/i.test(str_(o.r[la]))) : true, row: o.row, x: o.x })).filter(x => x.s != null && x.p != null);
  return { P, S, L, products, sups, links, R };
}
function prodLists_(ss) {
  const d = prodData_(ss);
  return { ok: true, prod: 1, products: d.products.filter(p => !p.merge || p.merge === p.id).map(p => ({ id: p.id, name: p.name, active: p.active, x: p.x ? 1 : 0 })),
    sups: d.sups.map(x => ({ id: x.id, name: x.name, vat: x.vat == null ? null : String(x.vat) })), links: d.links.map(x => ({ s: x.s, p: x.p, a: x.a, x: x.x ? 1 : 0 })), lists: declLists_(ss) };
}
// op: add {name, linkSup?} | edit {id, name, active} | link {sup, pid, active}  — داخل القفل
function prodOp_(ss, b, who) {
  if (b && b.op === 'add') { const R = refX_(ss, { live: 1 }); if (!R.live && (cfgRead_(ss)[CFG_EXP] || {}).id) return { ok: false, error: 'تعذّر الوصول إلى سجلات المشاريع (ExpensesT) للتأكد أن المنتج غير موجود هناك. أعد المحاولة بعد عودة الاتصال' }; }
  const d = prodData_(ss), by = who, msgs = [], XMSG = ' في سجلات المشاريع (ExpensesT): يُعدَّل من AppSheet لا من التطبيق';
  if (!d.P.sh) return { ok: false, error: 'لا توجد ورقة ProductsT في الإقرار' };
  const dup = (name, except) => d.products.find(p => p.id !== except && prodKey_(p.name) === prodKey_(name));
  const cleanName = v => String(v == null ? '' : v).trim().replace(/\s+/g, ' ');
  const link = (s, p, a) => {
    if (!d.sups.some(x => x.id === s)) throw new Error('المورد غير موجود في SuppliersT');
    if (!d.products.some(x => x.id === p)) throw new Error('المنتج غير موجود في ProductsT');
    if (!d.L.sh) throw new Error('لا توجد ورقة SupplierProductT في الإقرار');
    const L = d.L, c = n => hIdx_(L.h, n) + 1, ex = d.links.find(x => x.s === s && x.p === p); // لا تُضاف أعمدة في الملف النهائي
    const setC = (r, n, v) => { if (c(n) > 0) L.sh.getRange(r, c(n)).setValue(v); };
    if (ex && ex.x && ex.a !== a) throw new Error('هذا الربط' + XMSG);
    if (ex) { if (ex.a === a) throw Object.assign(new Error(a ? 'المنتج مربوط بهذا المورد مسبقًا' : 'لم يتغيّر شيء'), { dupLink: true });
      if (c('Active') < 1) throw new Error('لا يوجد عمود Active في SupplierProductT لإيقاف الربط');
      setC(ex.row, 'Active', a); setC(ex.row, 'EnteredBy', by); ex.a = a; return a ? 'أُعيد تفعيل الربط' : 'أُوقف الربط'; }
    if (!a) return 'لم يتغيّر شيء';
    const row = L.h.map(() => ''), put = (n, v) => { if (c(n) > 0) row[c(n) - 1] = v; };
    put('SupID', idOut_(s)); put('ProductID', idOut_(p)); put('Active', true); put('EnteredBy', by);
    let lid = ''; if (c('ID') > 0) { lid = uidNew_(uidTaken_(ss, 'SupplierProductT', 'ID', L.t.slice(1).map(r => r[c('ID') - 1]))); put('ID', lid); } // رقم الربط: معرّف عشوائي من 8 خانات لا يتكرر في الملفين (قرار المستخدم 12 ديسمبر)
    const at = L.sh.getLastRow() + 1; if (c('ID') > 0) uidFmt_(L.sh, at, c('ID') - 1); L.sh.getRange(at, 1, 1, row.length).setValues([row]); L.t.push(row); d.links.push({ s, p, a: true, row: at }); return 'رُبط المنتج بالمورد' + (lid ? ' (رقم الربط ' + lid + ')' : '');
  };
  const P = d.P, pc = n => hIdx_(P.h, n) + 1;
  if (pc('ProductID') < 1 || pc('ProductName') < 1) return { ok: false, error: 'ينقص ProductsT عمود ProductID أو ProductName' };
  try {
    if (b.op === 'add') {
      const name = cleanName(b.name); if (!name || name.length > 120) return { ok: false, error: 'اكتب اسم المنتج' };
      const h = dup(name); if (h) return { ok: false, code: 'dup', dupId: h.id, error: 'الاسم مستخدم سابقًا: «' + h.name + '» (رقم ' + h.id + ')' };
      const id = uidNew_(uidTaken_(ss, 'ProductsT', 'ProductID', d.products.map(p => p.id))), row = P.h.map(() => ''); // معرّف عشوائي من 8 خانات لا يتكرر في الملفين (قرار المستخدم 12 ديسمبر)
      row[pc('ProductID') - 1] = id; row[pc('ProductName') - 1] = name; if (pc('Active') > 0) row[pc('Active') - 1] = false; if (pc('EnteredBy') > 0) row[pc('EnteredBy') - 1] = by;
      { const at = P.sh.getLastRow() + 1; uidFmt_(P.sh, at, pc('ProductID') - 1); P.sh.getRange(at, 1, 1, row.length).setValues([row]); } d.products.push({ id, name, active: false });
      msgs.push('أُضيف المنتج «' + name + '» برقم ' + id);
      if (b.linkSup != null && b.linkSup !== '') msgs.push(link(idKey_(b.linkSup), id, true));
      SpreadsheetApp.flush(); return Object.assign(prodLists_(ss), { id, msg: msgs.join('. ') });
    }
    if (b.op === 'edit') {
      const id = idKey_(b.id), p = d.products.find(x => x.id === id); if (!p) return { ok: false, error: 'المنتج غير موجود في ProductsT' };
      if (p.x) return { ok: false, error: 'هذا المنتج' + XMSG };
      const name = cleanName(b.name); if (!name || name.length > 120) return { ok: false, error: 'اكتب اسم المنتج' };
      const h = dup(name, id); if (h) return { ok: false, code: 'dup', dupId: h.id, error: 'الاسم مستخدم لمنتج آخر: «' + h.name + '» (رقم ' + h.id + ')' };
      P.sh.getRange(p.row, pc('ProductName')).setValue(name); if (pc('Active') > 0) P.sh.getRange(p.row, pc('Active')).setValue(!!b.active); if (pc('EnteredBy') > 0) P.sh.getRange(p.row, pc('EnteredBy')).setValue(by);
      SpreadsheetApp.flush(); return Object.assign(prodLists_(ss), { id, msg: 'حُفظ تعديل المنتج (رقمه لم يتغيّر)' });
    }
    if (b.op === 'link') {
      const sK = idKey_(b.sup), pK = idKey_(b.pid); if (!sK || !pK || sK === '0' || pK === '0') return { ok: false, error: 'اختر المورد والمنتج قبل الربط' };
      const m = link(sK, pK, b.active !== false);
      SpreadsheetApp.flush(); return Object.assign(prodLists_(ss), { id: pK, msg: m });
    }
  } catch (er) { return { ok: false, code: er && er.dupLink ? 'dupLink' : '', error: String(er && er.message || er) }; }
  return { ok: false, error: 'طلب غير معروف' };
}
// تعديل مشروع أو منتج فاتورة في InvoiceT (ونفس الفاتورة في VatReport إن وُجدت) — داخل القفل
// pre: {L, t} قرأها invSetMany_ مرة واحدة لكل الدفعة (أسرع). body.prev: القيم التي رآها الجهاز عند التحميل؛ إن غيّرها جهاز آخر لا نكتب فوقها
function invSet_(ss0, body, who, pre) {
  const id = idS_(body.invId); if (!idOk_(id)) return { ok: false, error: 'رقم الفاتورة غير صحيح' };
  let ss; try { ss = tgt_(ss0); } catch (e) { return { ok: false, code: 'tgt', error: e.message }; } // التعديل في الملف النهائي (ومنه صفوف AppSheet: قرار المستخدم)
  const L = pre && pre.L || declLists_(ss), set = {};
  if ('projectId' in body) { const v = body.projectId === '' || body.projectId == null ? '' : Number(body.projectId); if (v !== '' && !L.projects.some(p => p.id === v)) return { ok: false, error: 'المشروع غير موجود في ProjectsT' }; set.project = v; }
  if ('productId' in body) { const k = body.productId === '' || body.productId == null ? '' : idKey_(body.productId); if (k !== '' && (k == null || !L.products.some(p => p.id === k))) return { ok: false, error: 'المنتج غير موجود في ProductsT' }; set.product = k === '' ? '' : idOut_(k); }
  if ('paymethod' in body) { const v = String(body.paymethod == null ? '' : body.paymethod).trim(); if (v && !payOk_(v)) return { ok: false, error: 'طريقة الدفع غير صحيحة: الخيارات ' + PAYS_.join('، ') }; set.pay = v; }
  const pjName = 'project' in set ? ((L.projects.find(p => p.id === set.project) || {}).name || '') : null;
  const pdName = 'product' in set ? ((L.products.find(p => p.id === idKey_(set.product)) || {}).name || '') : null;
  let clash = null;
  const upd = (sh, vat) => {
    const t = pre && pre.t || values_(sh); if (!t.length) return 0; const h = t[0].map(str_), ci = hIdx_(h, 'InvID'); if (ci < 0) return 0;
    const ri = t.findIndex((r, i) => i > 0 && idEq_(r[ci], id)); if (ri < 0) return 0;
    if (trLocked_(h, t[ri])) return -1; // نُقلت إلى سجلات المشاريع
    // حماية عدة أجهزة: القيمة في الإقرار الآن تختلف عمّا رآه هذا الجهاز (وعن القيمة الجديدة) = عدّلها جهاز آخر بعد التحميل: لا نكتب فوقها
    if (body.prev && typeof body.prev === 'object') { const P = body.prev, pdc = hIdx_(h, 'Product') >= 0 ? hIdx_(h, 'Product') : hIdx_(h, 'ProductID'), cur = {}, now = c => c >= 0 ? str_(t[ri][c]) : '';
      [['pj', 'project', hIdx_(h, 'ProjectID')], ['pd', 'product', pdc], ['pm', 'pay', hIdx_(h, 'Paymethod')]].forEach(([k, sk, c]) => { if (!(sk in set) || !(k in P) || c < 0) return;
        const n = now(c); if (n !== str_(P[k]) && n !== str_(set[sk])) cur[k] = n; });
      if (Object.keys(cur).length) { clash = cur; return -2; } }
    const put = (c, v) => { if (c >= 0) { sh.getRange(ri + 1, c + 1).setValue(v); t[ri][c] = v; } };
    const pji = hIdx_(h, 'ProjectID');
    if ('project' in set) { put(pji, set.project); if (vat) { if (/^productname$/i.test(h[pji + 1] || '')) put(pji + 1, pjName); else put(hIdx_(h, 'ProjectName'), pjName); } }
    if ('pay' in set) put(hIdx_(h, 'Paymethod'), safe_(set.pay));
    if ('product' in set) {
      put(hIdx_(h, 'Product'), set.product); put(hIdx_(h, 'ProductID'), set.product);
      if (vat) h.forEach((k, i) => { if (/^productname$/i.test(k) && i !== pji + 1) put(i, pdName); });
    }
    return 1;
  };
  const inv = pre && pre.sh || sheet_(ss, 'InvoiceT'), u0 = inv ? upd(inv, false) : 0; if (u0 === -1) return { ok: false, code: 'moved', error: TR_LOCK_MSG_ };
  if (u0 === -2) return { ok: false, code: 'conflict', invId: id, cur: clash, error: 'عدّل جهاز آخر هذه الفاتورة بعد تحميل الجدول، فلم يُكتب فوق تعديله. حدّث الجدول وراجعها' }; if (!u0) return { ok: false, error: 'لم أجد الفاتورة ' + id + ' في InvoiceT بالملف النهائي' };
  const v = 0; // VatReport في الملف النهائي معادلات يديرها AppSheet: لا نكتب فيها
  const appId = '';
  return { ok: true, invId: id, vat: !!v, app: !!appId, appId, pay: 'pay' in set };
}

// أرقام الموردين المختصرة في SuppliersT فقط (لتنبيه «مورد غير مسجل») بدل كل الجداول المرجعية
function supVats_(ss) {
  const t = refVals_(ss, 'SuppliersT'); if (!t.length) return { ok: true, vats: [] };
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

function doPost(e) { T0_ = Date.now(); FI_ST_MEMO_ = null; RV_M_ = null;
  let body;
  try { body = JSON.parse(e.postData.contents); } catch (err) { return json_({ ok: false, error: 'بيانات غير صالحة' }); }
  if (/^(boot|sup|projects|tabData|prodLists|declFile|declXls|invCheck)$/.test(body && body.action || '')) RV_M_ = {}; // قراءة فقط: لا يُكتب شيء في القوائم أثناء الطلب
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
  if (body.action === 'flogList') { try { return json_(flList_(SpreadsheetApp.getActiveSpreadsheet())); } catch (er) { return json_({ ok: false, flog: 1, error: String(er && er.message || er) }); } } // 🗂 سجل الملفات (قراءة فقط)
  if (body.action === 'setPw') { try { return json_(setPw_(body, who)); } catch (er) { return json_({ ok: false, setpw: 1, error: String(er && er.message || er) }); } } // كلمة مرور إعدادات التطبيق
  // القراءة من الملف النهائي (الرابط في الإعدادات). بلا رابط: رسالة واضحة code 'tgt'
  const tgtRd = f => { try { return json_(f(tgt_(SpreadsheetApp.getActiveSpreadsheet()))); } catch (er) { return json_({ ok: false, tab: 1, code: er && er.code || '', error: String(er && er.message || er) }); } };
  if (body.action === 'sup') return tgtRd(T => supVats_(T));
  if (body.action === 'refxNow') return tgtRd(T => { refXUncache_(); const R = refX_(T, { live: 1 }); return { ok: !R.err, refx: refXInfo_(R), error: R.err || '' }; }); // «🔄 قراءة الآن» من سجلات المشاريع (قراءة فقط)
  if (body.action === 'projects') return tgtRd(T => { const L = declLists_(T); return { ok: true, projects: L.projects, pays: L.pays }; }); // قائمة المشاريع (ProjectsT) وطرق الدفع (PayType)
  if (body.action === 'tabData') return tgtRd(T => tabData_(T, body.kind, body.since, body.stamp));
  if (body.action === 'prodLists') return tgtRd(T => prodLists_(T)); // المنتجات والموردون والربط (قراءة فقط)
  if (body.action === 'refInfo') { try { return json_(refInfo_(SpreadsheetApp.getActiveSpreadsheet())); } catch (er) { return json_({ ok: false, ref: 1, error: String(er && er.message || er) }); } } // «⋯ المزيد»: ملف ExpensesT المحدد (قراءة فقط)
  if (body.action === 'refPlan') { try { return json_(refPlan_(SpreadsheetApp.getActiveSpreadsheet())); } catch (er) { return json_({ ok: false, ref: 1, code: er && er.code || '', error: String(er && er.message || er) }); } } // معاينة التحديث من ExpensesT (قراءة فقط من الملفين)
  if (/^tr(Info|Check|Status|MapGet|List|St)$/.test(body.action || '')) { try { return json_(body.action === 'trSt' ? trSt_(SpreadsheetApp.getActiveSpreadsheet()) : body.action === 'trList' ? trList_(SpreadsheetApp.getActiveSpreadsheet()) : body.action === 'trInfo' ? trInfo_(SpreadsheetApp.getActiveSpreadsheet()) : body.action === 'trMapGet' ? trMapGet_(SpreadsheetApp.getActiveSpreadsheet()) : body.action === 'trStatus' ? { ok: true, tr: 1, job: trJobOut_(trJob_()) } : trCheck_(SpreadsheetApp.getActiveSpreadsheet(), body)); } catch (er) { return json_({ ok: false, tr: 1, code: er && er.code || '', error: String(er && er.message || er) }); } } // «📤 نقل إلى سجلات المشاريع»: قراءة فقط
  if (/^tr(Start|Stop|Clear|MapSet|Del|List)$/.test(body.action || '') && !setTokOk_(body)) return json_({ ok: false, tr: 1, code: 'pw', error: 'افتح ⚙️ الإعدادات بكلمة المرور أولًا، ثم أعد المحاولة' });
  if (body.action === 'declFile') return tgtRd(T => declFile_(T, body)); // معاينة ملف فاتورة في جدول الإقرار داخل التطبيق (قراءة فقط، الملف المرتبط بصف InvoiceT فقط)
  if (body.action === 'declXls') return tgtRd(T => declXls_(T, body.headOnly)); // تصدير الإقرار إلى Excel (قراءة فقط)
  if (body.action === 'setupCheck') { try { return json_(setupCheck_(SpreadsheetApp.getActiveSpreadsheet())); } catch (er) { return json_({ ok: false, error: String(er && er.message || er) }); } } // فحص الإعداد (قراءة فقط)
  if (body.action === 'fiQueueGet') { try { return json_(fiQueueGet_(SpreadsheetApp.getActiveSpreadsheet(), body)); } catch (er) { return json_({ ok: false, fi: 1, error: String(er && er.message || er) }); } } // طابور الرفع: قراءة فقط
  if (body.action === 'invCheck') { try { return json_(invCheck_(SpreadsheetApp.getActiveSpreadsheet(), body)); } catch (er) { return json_({ ok: false, error: String(er && er.message || er) }); } } // قراءة فقط
  if (/^fi(State|List|File)$/.test(body.action || '')) { // «رفع جديد»: قراءة فقط، بلا قفل
    const ss0 = SpreadsheetApp.getActiveSpreadsheet();
    try { return json_(body.action === 'fiState' ? { ok: true, fi: 1, state: fiState_(ss0).st } : body.action === 'fiList' ? fiList_(ss0) : fiFile_(ss0, body)); }
    catch (er) { return json_({ ok: false, fi: 1, error: String(er && er.message || er) }); }
  }
  // 🔒 الإعدادات والدمج والتفريغ تحتاج كلمة مرور الإعدادات (رمز مؤقت 30 دقيقة من setPw) متى عُيّنت كلمة مرور
  if (/^(refExpSet|refApply)$/.test(body.action || '') && !setTokOk_(body)) return json_({ ok: false, ref: 1, code: 'pw', error: 'افتح الإعدادات بكلمة المرور أولًا، ثم أعد المحاولة' });
  if (body.action === 'fiSet' && !setTokOk_(body)) return json_({ ok: false, fi: 1, code: 'pw', error: 'افتح الإعدادات بكلمة المرور أولًا (⚙ في الصفحة الرئيسية)، ثم أعد المحاولة' });
  // الإقرار مشغول بطلب آخر أكثر من 30 ثانية: رسالة واضحة بدل صفحة خطأ (والتطبيق يعيد المحاولة تلقائيًا)
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(30000)) { 
    return json_({ ok: false, busy: true, fi: /^fi/.test(body.action || '') ? 1 : undefined, error: 'الإقرار مشغول بطلب آخر الآن. أعد المحاولة بعد لحظات' }); }
  try {
    const ss = SpreadsheetApp.getActiveSpreadsheet();
    if (/^fi(Set|Approve|Reject|Done|Undo|Organize|Queue)$/.test(body.action || '')) {
      try { const f = { fiSet: fiSet_, fiApprove: fiApprove_, fiReject: fiReject_, fiDone: fiDone_, fiUndo: fiUndo_, fiOrganize: fiOrganize_, fiQueue: fiQueue_ }[body.action], r = f(ss, body, who);
        if (body.action === 'fiUndo' && r && r.ok && body.keep && !body.restore) flMark_(ss, [{ id: body.id, invId: r.invId, st: 'deleted', note: body.why || 'حُذفت من الإقرار' }]); // 🗂 سجل الملفات
        return json_(r); }
      catch (er) { return json_({ ok: false, fi: 1, error: String(er && er.message || er) }); }
    }
    if (body.action === 'fiApproveMany') { // رفع عدة فواتير في طلب واحد (نفس قواعد fiApprove لكل فاتورة). يتوقف قبل حد الوقت، والتطبيق يرسل الباقي
      const t0 = Date.now(), items = Array.isArray(body.items) ? body.items.slice(0, 10) : [], results = [], pre = {};
      for (const it of items) { if (results.length && Date.now() - t0 > 90000) break; if (it && !it.fdev) it.fdev = body.fdev;
        let r; try { r = fiApprove_(ss, it, who, pre); } catch (er) { r = { ok: false, fi: 1, error: String(er && er.message || er) }; }
        if (!r.ok && !/^(dup|missing|locked)$/.test(r.code || '')) { pre.invV = null; pre.dv = null; pre.supV = null; } // بعد أي فشل: الفاتورة التالية تقرأ كل شيء من جديد
        results.push(r); if (!r.ok && (r.code === 'folders' || r.code === 'exp')) break; }
      flFlush_(ss, pre); // 🗂 سجل الملفات: كتابة واحدة للدفعة
      return json_({ ok: true, fi: 1, many: 1, results });
    }
    if (body.action === 'fiQueueCancel') { try { return json_(fiQueueCancel_(ss, body)); } catch (er) { return json_({ ok: false, fi: 1, error: String(er && er.message || er) }); } } // سحب فاتورة من طابور الرفع قبل أن يبدأ رفعها
    if (/^tr(Start|Step|Stop|Clear|MapSet|Del)$/.test(body.action || '')) { try { return json_(body.action === 'trDel' ? trDel_(ss, body, who) : body.action === 'trMapSet' ? trMapSet_(ss, body, who) : body.action === 'trStart' ? trStart_(ss, body, who) : body.action === 'trStop' ? trStop_(ss, who) : body.action === 'trClear' ? trClear_(ss, body, who) : { ok: true, tr: 1, job: trJobOut_(trStep_(ss, TR_STEP_MS)) }); } catch (er) { return json_({ ok: false, tr: 1, code: er && er.code || '', error: String(er && er.message || er) }); } } // النقل إلى سجلات المشاريع (ExpensesT)
    if (body.action === 'flog') { try { return json_(flPut_(ss, body, who)); } catch (er) { return json_({ ok: false, flog: 1, error: String(er && er.message || er) }); } } // 🗂 سجل الملفات: أسطر ملفات الجهاز
    if (body.action === 'invSet') return json_(invSet_(ss, body, who));
    if (body.action === 'invSetMany') { // حفظ تعديلات الإقرار كلها في طلب واحد: القوائم وInvoiceT تُقرأ مرة واحدة (داخل القفل)
      const items = Array.isArray(body.items) ? body.items.slice(0, 300) : [], t0 = Date.now(), results = [];
      let T; try { T = tgt_(ss); } catch (e) { return json_({ ok: false, code: 'tgt', error: e.message }); }
      const sh = sheet_(T, 'InvoiceT'), pre = { L: declLists_(T), sh, t: sh ? values_(sh) : [] };
      for (const it of items) { if (Date.now() - t0 > 240000) break; let r; try { r = invSet_(ss, it, who, pre); } catch (er) { r = { ok: false, error: String(er && er.message || er) }; } results.push(r); }
      return json_({ ok: true, many: 1, results, ms: Date.now() - t0 });
    }
    if (body.action === 'invPull') { try { return json_(invPull_(ss, body, who)); } catch (er) { return json_({ ok: false, code: er && er.code || '', error: String(er && er.message || er) }); } } // التراجع عن رفع فاتورة (طلب المستخدم 17 ديسمبر)
    if (body.action === 'invEdit') { try { return json_(invEdit_(ss, body, who)); } catch (er) { return json_({ ok: false, code: er && er.code || '', error: String(er && er.message || er) }); } } // تعديل بيانات فاتورة من صفحة الملف النهائي
    if (body.action === 'supAdd') { try { return json_(supAdd_(ss, body, who)); } catch (er) { return json_({ ok: false, code: er && er.code || '', error: String(er && er.message || er) }); } } // مورد جديد يدويًا
    if (body.action === 'invAddMany') { // عدة فواتير يدوية في طلب واحد (أسرع: اتصال وقفل وفتح ملف مرة واحدة)
      const t0 = Date.now(), items = Array.isArray(body.items) ? body.items.slice(0, 8) : [], results = [];
      for (const it of items) { if (results.length && Date.now() - t0 > 90000) break;
        let r; try { if (it && !it.fdev) it.fdev = body.fdev; r = invAdd_(ss, it, who); } catch (er) { r = { ok: false, manual: 1, code: er && er.code || '', error: String(er && er.message || er) }; }
        results.push(r); if (!r.ok && (r.code === 'tgt' || r.code === 'folders')) break; }
      return json_({ ok: true, manual: 1, many: 1, results });
    }
    if (body.action === 'invAdd') { try { return json_(invAdd_(ss, body, who)); } catch (er) { return json_({ ok: false, code: er && er.code || '', error: String(er && er.message || er) }); } } // فاتورة يدوية
    if (body.action === 'refExpSet') { try { return json_(refExpSet_(ss, body, who)); } catch (er) { return json_({ ok: false, ref: 1, error: String(er && er.message || er) }); } } // رابط ExpensesT (للقراءة منه فقط)
    if (body.action === 'refApply') { try { return json_(refApply_(ss, body, who)); } catch (er) { return json_({ ok: false, ref: 1, code: er && er.code || '', error: String(er && er.message || er) }); } } // تطبيق التحديث في «نموذج الفواتير» فقط
    if (body.action === 'refSync') { try { return json_(refSync_(ss)); } catch (er) { return json_({ ok: false, error: String(er && er.message || er) }); } } // تحديث الموردين والمنتجات من ExpensesT
    if (body.action === 'prod') { let T; try { T = tgt_(ss); } catch (er) { return json_({ ok: false, code: 'tgt', error: er.message }); } return json_(prodOp_(T, body, who)); } // إضافة منتج أو تعديله أو ربطه بمورد (في الملف النهائي)
    // appInvoices (الكتابة المباشرة في InvoiceT بلا اعتماد) حُذف 12 ديسمبر: الفاتورة تصل الإقرار فقط عبر fiApprove بعد الاعتماد
    if (body.action === 'copyToInvoiceT') return json_({ ok: true, direct: true, results: [], copy: { msg: 'لا توجد فواتير معتمدة بانتظار النقل.' } });
    if (body.action === 'zones') { zonesWrite_(ss, body.put, who); const z = zonesRead_(ss); return json_({ ok: true, zones: z.zones, deleted: z.deleted }); }
    // الطريقة القديمة (إرسال بلا نوع طلب) أُوقفت: كل الحفظ يمر عبر fiApprove بعد الاعتماد
    return json_({ ok: false, error: 'طلب غير معروف. حدّث التطبيق (أعد تحميل الصفحة)' });
  } finally { lock.releaseLock(); }
}


function zonesGet_(ss1) { const z = zonesRead_(ss1);
  return { ok: true, ver: CODE_VER, title: ss1.getName(), zones: z.zones, deleted: z.deleted, ai: !!aiKey_() }; }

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
  let sc = AI_SCHEMA_; // body.fp: معالج قالب المورد يطلب اقتراح «بصمة المورد» أيضًا
  if (body.fp) { sc = Object.assign({}, AI_SCHEMA_, { properties: Object.assign({}, AI_SCHEMA_.properties, { vendor_fingerprint: { type: 'STRING' } }) });
    parts.push({ text: 'Also return vendor_fingerprint: a short constant text printed in the SELLER\'s header that appears on every invoice of this seller and identifies it, copied exactly as printed. Prefer the seller\'s commercial registration number (CR, س.ت, السجل التجاري) or VAT number digits, else its phone number, else a distinctive part of its name. Never a date, amount, invoice number or the buyer\'s data.' }); }
  return aiCall_(parts, sc, body.tier === 'light' ? 'light' : 'best');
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
  // (أُزيل سطر نُسخ خطأً من detSheet_ كان يضيف أعمدة «تفاصيل الفواتير» إلى هذه الورقة)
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
// ملف فاتورة في الإقرار: يُعطى فقط الملف المكتوب في InvFileDoc (أو InvFileUrl) لصف InvoiceT بهذا الرقم، حتى يُعرض في التطبيق بلا حاجة لتسجيل Google في المتصفح
function declFile_(T, b) { // b.have: وقت تعديل النسخة المحفوظة في الجهاز؛ إن لم يتغير الملف لا يُرسل من جديد (same)
  const sh = sheet_(T, 'InvoiceT'); if (!sh || sh.getLastRow() < 2) return { ok: false, error: 'لا توجد صفوف في InvoiceT' };
  const h = sh.getRange(1, 1, 1, sh.getLastColumn()).getValues()[0].map(str_), ci = hIdx_(h, 'InvID'); let cu = hIdx_(h, INV_URL_COL); if (cu < 0) cu = hIdx_(h, 'InvFileUrl');
  if (ci < 0 || cu < 0) return { ok: false, error: 'لا يوجد عمود InvID أو InvFileDoc في InvoiceT' };
  const n = sh.getLastRow() - 1, ids = sh.getRange(2, ci + 1, n, 1).getValues(), k = ids.findIndex(x => idEq_(x[0], b.id)); if (k < 0) return { ok: false, error: 'الفاتورة غير موجودة في الإقرار' }; // عمودان فقط بدل الورقة كلها
  const u = str_(sh.getRange(k + 2, cu + 1).getValue()), m = u.match(/\/d\/([\w-]{20,})/) || u.match(/[?&]id=([\w-]{20,})/); if (!m) return { ok: false, error: 'لا يوجد رابط ملف Drive لهذه الفاتورة' };
  let f; try { f = DriveApp.getFileById(m[1]); } catch (e) { return { ok: false, error: 'تعذّر فتح الملف في Drive (حُذف أو لا توجد صلاحية)' }; }
  if (f.isTrashed()) return { ok: false, error: 'الملف في سلة المهملات في Drive' };
  const mt = String(f.getLastUpdated().getTime()) + ':' + f.getSize();
  if (b.have && String(b.have) === mt) return { ok: true, same: 1, fid: m[1], mt };
  if (f.getSize() > 20e6) return { ok: false, big: 1, error: 'الملف أكبر من 20 ميجابايت: افتحه في Drive' };
  return { ok: true, name: f.getName(), mime: f.getMimeType(), fid: m[1], mt, b64: Utilities.base64Encode(f.getBlob().getBytes()) };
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
// قرار المستخدم 12 ديسمبر: لا تُرفع إلى الإقرار فاتورة موجودة في ExpensesT (نفس الرقم الضريبي القصير للمورد ونفس رقم الفاتورة). قراءة فقط، مرة لكل طلب/دفعة
let EXK_M_ = null;
function expInvKeys_(ss, pre) {
  if (pre && pre.exk) return pre.exk; if (EXK_M_) return EXK_M_;
  let R; if (!(cfgRead_(ss)[CFG_EXP] || {}).id) R = { off: 1, m: {} };
  else try { const X = refExpBook_(ss), E = trTab_(X, 'InvoiceT'), S = trTab_(X, 'SuppliersT'), m = {}, sv = {}, sn = {};
    const a = trC_(S, 'SupID'), vi = trC_(S, 'VATID'), ni = trC_(S, 'SupfName'); if (a >= 0) S.v.slice(1).forEach(r => { const k = str_(r[a]); if (k && sv[k] === undefined) { sv[k] = vi >= 0 ? vatKey_(r[vi]) : null; sn[k] = ni >= 0 ? str_(r[ni]) : ''; } });
    const ci = trC_(E, 'InvID'), cn = trC_(E, 'InvoiceNo'), cs = trC_(E, 'SupID'), cv = trC_(E, 'VATID'), cd = trC_(E, 'InvDate'), ca = trC_(E, 'Invamount'), tz = Session.getScriptTimeZone();
    if (ci >= 0 && cn >= 0) E.v.slice(1).forEach(r => { const no = invKey_(r[cn]); if (!no) return; const s = cs >= 0 ? str_(r[cs]) : ''; let v = cv >= 0 ? vatKey_(r[cv]) : null; if (v == null && s) v = sv[s] != null ? sv[s] : null; if (v == null) return;
      const d = cd >= 0 ? r[cd] : ''; (m['v' + v + '|' + no] = m['v' + v + '|' + no] || []).push({ invId: idS_(r[ci]), no: str_(r[cn]), date: d instanceof Date ? Utilities.formatDate(d, tz, 'yyyy-MM-dd') : str_(d), total: ca >= 0 ? r[ca] : '', vendor: sn[s] || '', vatNo: String(v).replace(/^r/, ''), src: 'x' }); });
    R = { m }; } catch (e) { R = { err: String(e && e.message || e), m: {} }; }
  EXK_M_ = R; if (pre) pre.exk = R; return R;
}
function fiDups_(book, vat, no, invV, skip, supV) {
  const out = [], k = invKey_(no), short = vatShort_(vat); if (!k || (short === null && !vatRaw_(vat))) return out;
  const sup = supV ? true : sheet_(book, 'SuppliersT'), inv = invV ? true : sheet_(book, 'InvoiceT'); if (!sup || !inv) return out;
  const sv = supV || refVals_(book, 'SuppliersT'); if (!sv.length) return out; const sh = sv[0].map(str_), cs = hIdx_(sh, 'SupID'), cv = hIdx_(sh, 'VATID'), ids = {};
  if (cs >= 0 && cv >= 0) sv.slice(1).forEach(r => { if ((short !== null && vatShort_(r[cv]) === short) || vatRawHit_(vatRaw_(r[cv]), vat)) ids[str_(r[cs])] = 1; });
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
  const sup = {}, raws = []; if (sv.length) { const sh = sv[0].map(str_), cs = hIdx_(sh, 'SupID'), cv = hIdx_(sh, 'VATID'); if (cs >= 0 && cv >= 0) sv.slice(1).forEach(r => { const v = vatShort_(r[cv]); if (v !== null) sup[str_(r[cs])] = v; else { const w = vatRaw_(r[cv]); if (w) { sup[str_(r[cs])] = 'r' + w; raws.push(w); } } }); }
  const ih = iv[0].map(str_), ci = hIdx_(ih, 'InvID'), cn = hIdx_(ih, 'InvoiceNo'), cp = hIdx_(ih, 'SupID'), cu = hIdx_(ih, INV_URL_COL), cu2 = hIdx_(ih, 'InvFileUrl'), have = {}, url = {};
  iv.slice(1).forEach(r => { const v = sup[str_(r[cp])], k = invKey_(r[cn]), n = str_(r[ci]); if (v != null && k) (have[v + '|' + k] = have[v + '|' + k] || []).push(n); [cu, cu2].forEach(c => { if (c >= 0 && !url[n] && /^https?:/.test(str_(r[c]))) url[n] = str_(r[c]); }); });
  // الفواتير التي دُمجت في ExpensesT ثم حُذفت من الإقرار عند «بدء دورة جديدة»: من «سجل الدمج» (مع الأرقام التي تغيّرت بسبب تعارض)
  const gone = {}, ren = {}, gk = {}; // قرار المستخدم 10 ديسمبر: ExpensesT وسجل الدمج القديم لا يُستعملان في التحقق؛ المقارنة مع InvoiceT في «نموذج الفواتير» فقط
  const found = {}, missing = [], files = {}, merged = {}, mergedKey = {};
  items.forEach(it => { const v = vatShort_(vatDigits_(it.vat)), k = invKey_(it.no), n = str_(it.inv); let hit = v !== null && k ? have[v + '|' + k] : null;
    if (k) raws.forEach(w => { if (vatRawHit_(w, it.vat) && have['r' + w + '|' + k]) hit = (hit || []).concat(have['r' + w + '|' + k]); }); // مورد برقم ضريبي مخالف
    if (hit) { found[str_(it.id)] = hit; const u = hit.map(n => url[n]).find(Boolean); if (u) files[str_(it.id)] = u; }
    else if (n && (gone[n] || (ren[n] && gone[ren[n]]))) merged[str_(it.id)] = ren[n] && gone[ren[n]] ? ren[n] : n; // ليست مفقودة: دُمجت في ExpensesT
    else { missing.push(str_(it.id)); if (v !== null && k && gk[v + '|' + k]) mergedKey[str_(it.id)] = gk[v + '|' + k]; } }); // mergedKey: نفس المورد والرقم دُمج سابقًا في ExpensesT (تنبيه فقط)
  // اشتباه تكرار (تنبيه فقط، لا يمنع الرفع): نفس المورد ونفس التاريخ ونفس الإجمالي، لكن رقم الفاتورة مختلف. item.d = التاريخ، item.t = الإجمالي
  const soft = {}; { const cd0 = hIdx_(ih, 'InvDate'), ca0 = hIdx_(ih, 'Invamount'), cents = v => { const n = Number(String(v == null ? '' : v).replace(/,/g, '')); return v === '' || v == null || !isFinite(n) ? null : Math.round(n * 100); };
    if (cd0 >= 0 && ca0 >= 0 && items.some(it => it.d && it.t != null && it.t !== '')) { const by = {};
      iv.slice(1).forEach(r => { const v = sup[str_(r[cp])], c = cents(r[ca0]), d = dKey_(r[cd0]); if (v == null || c == null || !d) return; (by[v + '|' + d + '|' + c] = by[v + '|' + d + '|' + c] || []).push([str_(r[ci]), invKey_(r[cn])]); });
      items.forEach(it => { const v = vatShort_(vatDigits_(it.vat)), c = cents(it.t), d = str_(it.d).slice(0, 10), k = invKey_(it.no); if (found[str_(it.id)] || v === null || c == null || !/^\d{4}-\d{2}-\d{2}$/.test(d)) return;
        const hit = (by[v + '|' + d + '|' + c] || []).filter(([n, kk]) => kk !== k).map(([n]) => n); if (hit.length) soft[str_(it.id)] = hit.slice(0, 5); }); } }
  // b.orig: تفاصيل الفاتورة الأصلية لكل مكررة محتملة (للمقارنة جنبًا إلى جنب في التطبيق): من InvoiceT واسم المورد من SuppliersT ورابط ملفها
  let origs = null;
  if (b.orig) { origs = {}; const cd = hIdx_(ih, 'InvDate'), ca = hIdx_(ih, 'Invamount'), cv = hIdx_(ih, 'InvVat'), cf = hIdx_(ih, INV_FILE_COL), cb = hIdx_(ih, 'EnteredBy'), cnt = hIdx_(ih, 'InvNote');
    const sn = {}; if (sv.length) { const sh = sv[0].map(str_), cs = hIdx_(sh, 'SupID'), cnm = hIdx_(sh, 'SupfName'); if (cs >= 0 && cnm >= 0) sv.slice(1).forEach(r => { sn[str_(r[cs])] = str_(r[cnm]); }); }
    const g = (r, c) => c >= 0 ? r[c] : '', day = v => v instanceof Date ? Utilities.formatDate(v, Session.getScriptTimeZone(), 'yyyy-MM-dd') : str_(v), num = v => v === '' || v == null ? '' : v;
    const want = {}; Object.keys(found).forEach(k => found[k].forEach(n => { want[n] = 1; })); Object.keys(soft).forEach(k => soft[k].forEach(n => { want[n] = 1; }));
    iv.slice(1).forEach(r => { const n = str_(r[ci]); if (!want[n] || origs[n]) return;
      origs[n] = { invId: n, no: str_(g(r, cn)), date: day(g(r, cd)), total: num(g(r, ca)), vat: num(g(r, cv)), vendor: sn[str_(g(r, cp))] || '', vatNo: sup[str_(g(r, cp))] != null ? String(sup[str_(g(r, cp))]) : '',
        file: str_(g(r, cf)), url: url[n] || '', note: str_(g(r, cnt)), by: /^application/i.test(str_(g(r, cb))) ? 'التطبيق' : str_(g(r, cb)) ? 'يدويًا' : '' }; }); }
  return { ok: true, ver: CODE_VER, checked: items.length, missing, found, files, merged, mergedKey, origs, soft, at: new Date().toISOString() }; // found: أرقام InvID لكل فاتورة (يقارنها التطبيق برقمه). files: رابط ملفها في مجلد الوجهة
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
  if (sup) { const sv = supV || refVals_(ss, 'SuppliersT'); if (sv.length) { const sh = sv[0].map(str_), cs = hIdx_(sh, 'SupID'), cf = hIdx_(sh, 'SupfName'); if (cs >= 0 && cf >= 0) { const s = sv.find((x, i) => i > 0 && str_(x[cs]) === str_(g('SupID'))); if (s) vendor = str_(s[cf]); } } }
  const dr = detByInv_(ss, n), url = dr ? str_(dr.r[DC.url]) : '';
  return { invId: n, no: str_(g('InvoiceNo')), date: day(g('InvDate')), total: g('Invamount'), vat: g('InvVat'), vendor, project: str_(g('ProjectID')), pay: str_(g('Paymethod')),
    note: str_(g('InvNote')), status: str_(g(INV_VER_COL)), by: /^application/i.test(str_(g('EnteredBy'))) ? 'التطبيق' : str_(g('EnteredBy')) ? 'يدويًا' : '', file: dr ? str_(dr.r[DC.file]) : '', url: /^https:\/\//.test(url) ? url : '' };
}
// اعتماد أي فاتورة (مهما كان مصدرها: ملفات، كاميرا، لصق، مجلد Drive، مجلد الكمبيوتر) في خطوة واحدة داخل القفل:
// الرقم ← ملف في مجلد الوجهة باسم «الرقم الضريبي-InvID» ← السجل في InvoiceT. إن فشل السجل تُحذف النسخة الجديدة ولا يُستهلك الرقم.
// b.b64: الملف من التطبيق؛ وإلا b.srcId: ملف في مجلد المصدر في Drive. b.nofile: لا ملف محفوظ لهذه الفاتورة (تُعتمد بلا نسخة)
// pre (من fiApproveMany_ فقط، والقفل محجوز طوال الطلب): جداول قُرئت مرة واحدة للدفعة كلها. قبل كل فاتورة نتأكد أنها ما زالت مطابقة للورقة:
// إن تغيّر عدد الصفوف أو الأعمدة (أضاف AppSheet أو غيره صفًا) تُقرأ كاملة من جديد، وأعمدة InvID ورقم الفاتورة والمورد تُقرأ من الورقة الآن لكل فاتورة (فحص التكرار مباشر)
function fiPreInv_(pre, sh) {
  const lr = sh.getLastRow(), lc = sh.getLastColumn(), v = pre.invV;
  if (!v || !v.length || lr !== v.length || lc !== v[0].length) return (pre.invV = values_(sh));
  if (lr > 1) { const h = v[0].map(str_); ['InvID', 'InvoiceNo', 'SupID', 'VATID'].forEach(n => { const c = hIdx_(h, n); if (c < 0) return;
    sh.getRange(2, c + 1, lr - 1, 1).getValues().forEach((r, i) => { v[i + 1][c] = r[0]; }); }); }
  return v;
}
function fiPreDet_(pre, det) { const lr = det.getLastRow(), v = pre.dv; if (!v || lr !== v.length || (v.length && det.getLastColumn() !== v[0].length)) pre.dv = values_(det); return pre.dv; }
function fiApprove_(ss, b, who, pre) {
  const S = fiState_(ss, false, true);
  if (!S.bk) { try { tgt_(ss); } catch (e) { return { ok: false, fi: 1, code: 'tgt', state: S.st, error: e.message }; } }
  if (!S.st.ready) return { ok: false, fi: 1, code: 'folders', state: S.st, error: 'حدّد مجلد الوجهة في Drive من ⚙️ الإعدادات' };
  const id = str_(b.id), inv = b.inv || {}; if (!id) return { ok: false, fi: 1, error: 'فاتورة بلا معرّف' };
  // قاعدة المستخدم 12 ديسمبر: لا تصل أي فاتورة إلى الإقرار إلا بعد ضغط زر «اعتماد» يدويًا في التطبيق
  if (b.approved !== true) return { ok: false, fi: 1, code: 'notapproved', error: 'رُفضت: الفاتورة لم تُعتمد بزر «اعتماد» في التطبيق. حدّث التطبيق (أعد تحميل الصفحة) ثم اعتمدها' };
  if (b.edit && idOk_(b.edit.invId) && trIsMoved_(tgt_(ss), b.edit.invId)) return { ok: false, fi: 1, code: 'moved', error: TR_LOCK_MSG_ };
  const tag = tagOf_(S.bk);
  const vat = vatDigits_(inv.VATID);
  { const miss = reqMiss_(inv, !!b.manual); if (miss.length) return { ok: false, fi: 1, code: 'missing', missing: miss, error: 'لا تُعتمد الفاتورة قبل استكمال: ' + miss.join('، ') }; }
  if (vat && BLOCKED_VAT_.indexOf(Number(vat.slice(0, 10))) >= 0) return { ok: false, fi: 1, error: 'الرقم الضريبي ' + vat + ' ليس رقم المورد (رقمنا كمشترٍ). صحّحه ثم اعتمد الفاتورة' };
  // كل جدول يُقرأ مرة واحدة فقط في هذا الاعتماد
  const det = detSheet_(ss), dv = pre ? fiPreDet_(pre, det) : values_(det), old = detRow_(det, id, dv, tag); let oldInv = old ? idS_(old.r[DC.inv]) : '';
  const one = S.bk.getId() === ss.getId();
  let supV; if (pre && pre.supV && pre.supV.length) { const sh = pre.supV[0].map(str_), cv = hIdx_(sh, 'VATID'), k = vatShort_(vat); // المورد معروف في نسخة الدفعة: لا قراءة جديدة
    if (cv >= 0 && (k === null || pre.supV.some((r, i) => i > 0 && vatShort_(r[cv]) === k))) supV = pre.supV; }
  if (!supV) { supV = supFor_(S.bk, [inv.VATID]); if (pre) pre.supV = supV; }
  let archC = null; const arch = () => archC || (archC = one ? archLinks_(ss) : {}); // الأرشيف «فواتير التطبيق» يُقرأ فقط عند الحاجة (فواتير قديمة بلا صف في «تفاصيل الفواتير»)
  const invSh = sheet_(S.bk, 'InvoiceT'); if (!invSh) return { ok: false, fi: 1, error: 'لم أجد ورقة InvoiceT في الملف «' + S.bk.getName() + '»' };
  const invV = pre ? fiPreInv_(pre, invSh) : values_(invSh);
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
  if (!(edit && !edit.changed)) { const K = expInvKeys_(ss, pre), sk = vatShort_(vat), nk = invKey_(inv.InvoiceNo);
    if (K.err) return { ok: false, fi: 1, code: 'expx', error: 'تعذّر الوصول إلى سجلات المشاريع (ExpensesT) للتحقق من التكرار، فلم تُرفع الفاتورة. أعد المحاولة لاحقًا. ' + K.err };
    let hit = sk !== null && nk ? (K.m['v' + sk + '|' + nk] || []) : [];
    if (nk) Object.keys(K.m).forEach(key => { const m = /^vr(\d+)\|(.*)$/.exec(key); if (m && m[2] === nk && vatRawHit_(m[1], vat)) hit = hit.concat(K.m[key]); }); // مورد برقم ضريبي مخالف: بالرقم المسجّل
    if (hit.length) return { ok: false, fi: 1, code: 'dup', dupX: 1, dupOf: hit.map(o => o.invId), orig: hit.slice(0, 3), error: 'مكررة: نفس المورد ونفس رقم الفاتورة موجودة في سجلات المشاريع (ExpensesT) برقم ' + hit.map(o => idTxt_(o.invId)).join('، ') }; }
  // فاتورة جديدة تاريخها في ربع رُحِّل: لا تُحفظ حتى يختار المستخدم (مع ربعها أو الربع القادم). التعديل وإعادة الاعتماد لا يُسألان
  let lateTo = '';
  if (!edit && !own) { const dq = qName_(dKey_(inv.Date)); if (dq) { const done = pre ? (pre.doneQ || (pre.doneQ = trDoneQs_(S.bk, invV))) : trDoneQs_(S.bk, invV);
    if (done[dq]) { const nx = trNextOpen_(done, dq);
      if (b.lateQ === 'next') lateTo = nx; else if (b.lateQ !== 'own') return { ok: false, fi: 1, code: 'lateq', q: dq, next: nx, error: 'تاريخ الفاتورة في ' + dq + ' وقد رُحِّل هذا الربع إلى سجل المصاريف. اختر: تبقى مع ربعها (ترحيل تكميلي) أو تُنقل إلى ' + nx }; } } }
  const ext = (String(b.ext || '').match(/^\.[a-z0-9]{2,5}$/i) || ['.pdf'])[0].toLowerCase();
  const nameOf = n => (vatShort_(vat) !== null ? String(vatShort_(vat)) : 'بدون') + '-' + idLbl_(n) + ext; // الرقم الضريبي المختصر (10 أرقام) - InvID (أو مN للرقم المؤقت)
  let name = b.nofile ? '' : nameOf(serial);
  // الملف في مجلد ربع تاريخ الفاتورة داخل مجلد الوجهة: نُعيد تسمية النسخة السابقة (وننقلها إن تغيّر الربع)، وإلا ننشئ نسخة جديدة
  let file = null, created = false, oldName = '', oldParent = null, qd = null;
  const qDir = () => (qd || (qd = pre && pre.q && pre.q[qName_(inv.Date)] || subFolder_(S.df, qName_(inv.Date)))).f; // مجلد الربع: يُبحث عنه مرة واحدة لكل دفعة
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
  if (lateTo && res.invRow) { try { const h0 = invSh.getRange(1, 1, 1, invSh.getLastColumn()).getValues()[0].map(str_); ensureCol_(invSh, h0, TQ_COL); const tc = hIdx_(invSh.getRange(1, 1, 1, invSh.getLastColumn()).getValues()[0].map(str_), TQ_COL);
    if (tc >= 0) invSh.getRange(res.invRow, tc + 1).setNumberFormat('@').setValue(lateTo); if (pre) pre.invV = null; } catch (e) { console.warn('TransferQ', e); } }
  if (isNew) P.setProperty(FI_LAST, String(serial));
  if (pre && qd) { pre.q = pre.q || {}; pre.q[qName_(inv.Date)] = { f: qd.f, made: false }; } // لا يُحذف عند فشل فاتورة لاحقة (فيه هذه الفاتورة)
  // اسم المورد في SuppliersT لا يتغير من الفاتورة أبدًا (updName يُتجاهل): يُعدَّل من SuppliersT يدويًا فقط (قرار المستخدم 10 ديسمبر)
  const nameUpd = '';
  flSaved_(ss, b, who, { invId: res.invId, url: file ? file.getUrl() : '' }, pre); // 🗂 سجل الملفات
  return { ok: true, fi: 1, serial, name, url: file ? file.getUrl() : '', dupOf: dups, note, row: res.row, invId: res.invId, nameUpd, supImp: res.supImp || null };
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
  const cf = cfgRead_(ss), t = (cf['نسخة الدمج من ExpensesT'] || {}).id, x = (cf[CFG_EXP] || {}).id, bk = (t && bookOk_(t)) || (x ? bookOk_(x) : null); // نسخة الدمج إن وُجدت (فيها الموردون المدموجون)، وإلا الأصلي — قراءة فقط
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
  const invOf = f => { const a = byFile[f.getId()]; if (a) return a; const m = /^(?:\d{15}|\d{10}|بدون)-(\d+(?:-[0-9A-Fa-f]{2,4})?)(?:\.[^.]+)?$/.exec(str_(f.getName()).trim()); const n = m ? idS_(m[1]).toUpperCase() : ''; return n && rows[n] ? n : ''; };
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
  { const iv = o ? idS_(o.r[DC.inv]) : idS_(b.serial); if (idOk_(iv) && trIsMoved_(T, iv)) return { ok: false, fi: 1, code: 'moved', error: TR_LOCK_MSG_ }; }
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

// «إغلاق الدورة» (الدمج في ExpensesT) حُذف بقرار المستخدم 10 ديسمبر: كل البيانات في «نموذج الفواتير». الكود القديم في الفرع backup-before-contradictions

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
  return { ok: true, dev: 1, ver: CODE_VER, devs, last: null };
}

// ---------- 🗂 سجل الملفات (قرار المستخدم 12 ديسمبر): كل ملف أُضيف من أي جهاز وحالته بالنسبة للإقرار ----------
// ورقة «سجل الملفات» في الإقرار. الملفات الجديدة فقط (من يوم التفعيل). كل مستخدم يرى كل الأجهزة.
// الحالات: review ⏳ / approved ✓ / dup ♻ (التطبيق) — saved ☁ / moved 🚚 / deleted 🗑 (الخادم أو التطبيق)
// المحذوفة تبقى حتى إقفال ربعها؛ المُرحَّلة تبقى حتى إقفال الربع التالي (ونسختها في ملف Excel للربع)
const FL_SHEET = 'سجل الملفات';
const FL_H = ['FileLogID', 'FileName', 'Source', 'DeviceID', 'DeviceName', 'AddedBy', 'AddedAt', 'VendorName', 'VendorVAT', 'InvoiceNo', 'InvDate', 'Amount', 'InvID', 'Status', 'StatusNote', 'FileUrl', 'Quarter', 'UpdatedAt'];
const FL_ = {}; FL_H.forEach((h, i) => { FL_[h] = i; });
const FL_SRV_ = { saved: 1, moved: 1 }; // حالات يملكها الخادم: لا يغيّرها التطبيق
let FL_Q_ = null; // تحديثات معلّقة في هذا التنفيذ (الرفع الجماعي يكتبها مرة واحدة)
function flSheet_(ss, make) {
  let sh = sheet_(ss, FL_SHEET); if (sh || !make) return sh;
  sh = ss.insertSheet(FL_SHEET); sh.getRange(1, 1, 1, FL_H.length).setValues([FL_H]).setFontWeight('bold').setBackground('#eef1f5'); sh.setFrozenRows(1);
  ['FileLogID', 'DeviceID', 'VendorVAT', 'InvoiceNo', 'InvDate', 'InvID', 'Quarter'].forEach(h => sh.getRange(1, FL_[h] + 1, sh.getMaxRows(), 1).setNumberFormat('@'));
  return sh;
}
const flQ_ = (date, at) => qName_(dKey_(date)) || (at ? qName_(Utilities.formatDate(new Date(at), Session.getScriptTimeZone(), 'yyyy-MM-dd')) : '');
const flQk_ = q => { const m = /^Q([1-4])-(\d{4})$/.exec(str_(q)); return m ? +m[2] * 10 + +m[1] : 0; }; // للمقارنة بين الأرباع
// تطبيق تغييرات على السجل. كل عنصر: { id, invId?, set: {عمود: قيمة}, make: يُنشأ إن لم يوجد, cli: من التطبيق (لا يغيّر حالات الخادم) }
function flApply_(ss, items) {
  if (!items || !items.length) return { n: 0 };
  const sh = flSheet_(ss, items.some(it => it.make)); if (!sh) return { n: 0 };
  const v = values_(sh), head = (v[0] || []).map(str_); FL_H.forEach((h, i) => { if (head[i] !== h) sh.getRange(1, i + 1).setValue(h); });
  const byId = {}, byInv = {}; v.slice(1).forEach((r, i) => { const k = str_(r[FL_.FileLogID]); if (k) byId[k] = { r, ri: i + 1 }; const n = idS_(r[FL_.InvID]).toUpperCase(); if (n) byInv[n] = { r, ri: i + 1 }; });
  const now = new Date(), dirty = {}, add = []; let n = 0;
  items.forEach(it => {
    const id = str_(it.id); let o = id ? byId[id] : null; if (!o && it.invId) o = byInv[idS_(it.invId).toUpperCase()] || null;
    if (!o) { if (!it.make || !id) return; const nr = FL_H.map(() => ''); nr[FL_.FileLogID] = id; add.push(nr); o = byId[id] = { r: nr, ri: 0, fresh: 1 }; }
    const r = o.r, ri = o.ri;
    const st = str_(r[FL_.Status]), s = it.set || {};
    if (it.cli && !o.fresh && (FL_SRV_[st] || (st === 'deleted' && str_(r[FL_.InvID])))) return; // بعد وصولها الإقرار: الخادم وحده يغيّر حالتها
    const fl = it.fill || {}; Object.keys(fl).forEach(k => { if (FL_[k] != null && fl[k] != null && (r[FL_[k]] === '' || r[FL_[k]] == null)) r[FL_[k]] = fl[k]; }); // تُملأ إن كانت فارغة فقط
    Object.keys(s).forEach(k => { if (FL_[k] == null || s[k] == null) return; if (k === 'AddedAt' && r[FL_.AddedAt]) return; r[FL_[k]] = s[k]; });
    r[FL_.Quarter] = flQ_(r[FL_.InvDate], r[FL_.AddedAt]) || r[FL_.Quarter]; r[FL_.UpdatedAt] = now;
    if (ri) dirty[ri] = 1; if (r[FL_.InvID]) byInv[idS_(r[FL_.InvID]).toUpperCase()] = o; n++;
  });
  Object.keys(dirty).forEach(ri => { sh.getRange(+ri + 1, 1, 1, FL_H.length).setValues([v[ri].slice(0, FL_H.length).concat(FL_H.map(() => '')).slice(0, FL_H.length)]); });
  if (add.length) sh.getRange(sh.getLastRow() + 1, 1, add.length, FL_H.length).setValues(add);
  return { n };
}
function flPush_(ss, it, pre) { if (pre) { (pre.flq = pre.flq || []).push(it); return; } try { flApply_(ss, [it]); } catch (e) { console.warn('flog', e); } }
function flFlush_(ss, pre) { if (!pre || !pre.flq || !pre.flq.length) return; const q = pre.flq; pre.flq = []; try { flApply_(ss, q); } catch (e) { console.warn('flog', e); } }
// بعد حفظ فاتورة في الإقرار (fiApprove_): InvID ورابط الملف. الإدخال اليدوي يُنشئ سطره هنا؛ تعديل فاتورة قديمة لا يُنشئ سطرًا (الملفات الجديدة فقط)
function flSaved_(ss, b, who, r, pre) {
  const inv = b.inv || {}, d = b.fdev || {}, edit = !!(b.edit && b.edit.invId);
  flPush_(ss, { id: str_(b.id), invId: edit ? b.edit.invId : '', make: !edit, fill: edit ? {} : { FileName: b.manual ? (b.b64 ? 'إدخال يدوي (مع ملف)' : 'إدخال يدوي') : str_(b.fname) || 'ملف', Source: b.manual ? 'يدوي' : str_(b.fsrc), DeviceID: str_(d.id).slice(0, 16), DeviceName: str_(d.name).slice(0, 40), AddedBy: who, AddedAt: new Date() },
    set: { VendorName: str_(inv.Vendor), VendorVAT: str_(inv.VATID), InvoiceNo: str_(inv.InvoiceNo), InvDate: dKey_(inv.Date), Amount: inv.Total === '' || inv.Total == null ? '' : Number(inv.Total) || str_(inv.Total), InvID: idS_(r.invId), Status: 'saved', StatusNote: '', FileUrl: str_(r.url) } }, pre);
}
// من التطبيق: أسطر الملفات التي على الجهاز (تحت المراجعة، معتمدة، مكررة، محذوفة)
function flPut_(ss, b, who) {
  const d = b.dev || {}, ST = { review: 1, approved: 1, dup: 1, deleted: 1 };
  const items = (Array.isArray(b.rows) ? b.rows.slice(0, 200) : []).filter(x => x && str_(x.id) && ST[x.st]).map(x => ({ id: str_(x.id).slice(0, 60), make: true, cli: true, set: {
    FileName: str_(x.f).slice(0, 200), Source: str_(x.src).slice(0, 30), DeviceID: str_(d.id).replace(/[^A-Za-z0-9]/g, '').slice(0, 16), DeviceName: str_(d.name).slice(0, 40), AddedBy: who,
    AddedAt: x.at && !isNaN(Date.parse(x.at)) ? new Date(x.at) : new Date(), VendorName: str_(x.vn).slice(0, 120), VendorVAT: str_(x.vat).slice(0, 20), InvoiceNo: str_(x.no).slice(0, 40), InvDate: dKey_(x.d),
    Amount: x.amt === '' || x.amt == null || isNaN(+x.amt) ? '' : +x.amt, Status: x.st, StatusNote: str_(x.note).slice(0, 300) } }));
  const r = flApply_(ss, items);
  let gone = null; if (Array.isArray(b.have)) { try { gone = flHave_(ss, b, items.map(i => i.id)); } catch (e) { console.warn('flog have', e); } }
  return { ok: true, flog: 1, n: r.n, ids: items.map(i => i.id), have: gone ? 1 : 0, gone: gone ? gone.n : 0 };
}
// جرد الجهاز (إصلاح 16 ديسمبر): التطبيق يرسل معرّفات كل فواتيره الموجودة فعلًا (القائمة + المحذوفات). سطر لهذا الجهاز ما زال
// «تحت المراجعة/معتمدة/مكررة» وفاتورته لم تعد على الجهاز (حذف نهائي، 🧹 إزالة كل السجلات، ضمّ، تنظيف المحذوفات القديمة) يصير:
// «في الإقرار» إن وُجدت في InvoiceT (نفس الرقم الضريبي المختصر ورقم الفاتورة)، وإلا «محذوفة: لم تعد على الجهاز». يرجع لحالته إن عاد الجهاز وأرسله
function flHave_(ss, b, sentIds) {
  const dev = str_((b.dev || {}).id).replace(/[^A-Za-z0-9]/g, '').slice(0, 16); if (!dev) return null;
  const have = {}; b.have.slice(0, 20000).forEach(k => { have[str_(k).slice(0, 60)] = 1; }); (sentIds || []).forEach(k => { have[k] = 1; });
  const sh = flSheet_(ss, false); let n = 0;
  if (sh) {
    const v = values_(sh), miss = [];
    // InvID مربوط بسطر آخر في السجل («في الإقرار» أو «مُرحَّلة»): هذا السطر نسخة مكررة حُذفت، لا يُحسب «في الإقرار» مرة ثانية (إصلاح 18 ديسمبر)
    const taken = {}; v.slice(1).forEach(r => { const st = str_(r[FL_.Status]), n = idS_(r[FL_.InvID]).toUpperCase(); if (n && (st === 'saved' || st === 'moved')) taken[n] = 1; });
    v.slice(1).forEach(r => { const id = str_(r[FL_.FileLogID]), st = str_(r[FL_.Status]); if (id && str_(r[FL_.DeviceID]) === dev && /^(review|approved|dup)$/.test(st) && !have[id]) miss.push(r); });
    if (miss.length) {
      let found = {}; try { const c = invCheck_(ss, { items: miss.map(r => ({ id: str_(r[FL_.FileLogID]), vat: str_(r[FL_.VendorVAT]), no: str_(r[FL_.InvoiceNo]) })) }); if (c && c.ok && c.found) found = c.found; } catch (e) { console.warn('flog have check', e); }
      flApply_(ss, miss.map(r => { const id = str_(r[FL_.FileLogID]), hit = found[id], n = hit && hit.length ? idS_(hit[0]) : '';
        if (n && !taken[n.toUpperCase()]) { taken[n.toUpperCase()] = 1; return { id, set: { Status: 'saved', InvID: n, StatusNote: 'وُجدت في الإقرار بعد مسحها من الجهاز' } }; }
        return { id, set: { Status: 'deleted', StatusNote: n ? 'نسخة مكررة للفاتورة ' + n + ' في الإقرار، حُذفت من الجهاز' : 'لم تعد على الجهاز (حُذفت نهائيًا أو مُسحت من التطبيق)' } }; }));
      n = miss.length;
    }
  }
  try { PropertiesService.getScriptProperties().setProperty('FLINV_' + dev, JSON.stringify({ at: new Date().toISOString(), n: Object.keys(have).length })); } catch (e) { }
  return { n };
}
// قراءة فقط: السجل كاملًا + الأجهزة. سطر «في الإقرار» لم يعد رقمه في InvoiceT يظهر «محذوفة: لم تعد في الإقرار» (دون كتابة)
function flList_(ss) {
  const sh = flSheet_(ss, false), v = sh ? values_(sh) : [], tz = Session.getScriptTimeZone();
  const have = {}; try { const t = values_(sheet_(ss, 'InvoiceT')), ci = t.length ? hIdx_(t[0].map(str_), 'InvID') : -1; if (ci >= 0) t.slice(1).forEach(r => { const k = idS_(r[ci]).toUpperCase(); if (k) have[k] = 1; }); } catch (e) { }
  const iso = x => x instanceof Date ? x.toISOString() : str_(x);
  const rows = v.slice(1).filter(r => str_(r[FL_.FileLogID])).map(r => { const o = {}; FL_H.forEach((h, i) => { o[h] = r[i] instanceof Date ? iso(r[i]) : r[i] === '' ? '' : r[i]; });
    o.InvID = idS_(o.InvID); if (o.Status === 'saved' && o.InvID && !have[o.InvID.toUpperCase()]) { o.Status = 'deleted'; o.StatusNote = o.StatusNote || 'لم تعد في الإقرار'; o.gone = 1; } return o; });
  const P = PropertiesService.getScriptProperties().getProperties(), devs = [];
  Object.keys(P).forEach(k => { if (k.indexOf('DEV_') !== 0) return; try { const o = JSON.parse(P[k]); if (o && o.id) devs.push({ id: o.id, name: o.name, by: o.by, at: o.at, rev: o.rev, pend: o.pend }); } catch (e) { } });
  Object.keys(P).forEach(k => { if (k.indexOf('FLINV_') !== 0) return; try { const o = JSON.parse(P[k]), id = k.slice(6); let d = devs.find(z => str_(z.id).replace(/[^A-Za-z0-9]/g, '').slice(0, 16) === id); if (!d) devs.push(d = { id }); d.inv = o.at; d.flid = id; } catch (e) { } }); // آخر جرد للسجل من كل جهاز
  return { ok: true, flog: 1, list: 1, rows, devs, at: new Date().toISOString(), tz };
}
// حذف من الإقرار (🗑 فاتورة واحدة، 🧹 مسح سجلات): السطر يصير «محذوفة» مع السبب، أو «مُرحَّلة» إن كانت رُحِّلت
function flMark_(ss, list) { try { flApply_(ss, list.filter(o => o && (o.id || o.invId)).map(o => ({ id: str_(o.id), invId: o.invId, set: { Status: o.st, StatusNote: str_(o.note).slice(0, 300) } }))); } catch (e) { console.warn('flog', e); } }
// إقفال الربع (مسح المُرحَّلة): أسطرها «مُرحَّلة»؛ تُحذف «المحذوفة» من الأرباع المقفلة وما قبلها، و«المُرحَّلة» من الأرباع السابقة لها
function flClose_(ss, ids, qs) {
  try {
    flMark_(ss, ids.map(id => ({ invId: id, st: 'moved', note: 'رُحِّلت مع إقفال الربع' })));
    const top = Math.max.apply(null, (qs || []).map(flQk_).concat([0])); if (!top) return;
    const sh = flSheet_(ss, false); if (!sh) return; const v = values_(sh), del = [];
    v.slice(1).forEach((r, i) => { const st = str_(r[FL_.Status]), k = flQk_(r[FL_.Quarter]); if (!k) return; if ((st === 'deleted' && k <= top) || (st === 'moved' && k < top)) del.push(i + 2); });
    for (let i = del.length - 1; i >= 0;) { let j = i; while (j > 0 && del[j - 1] === del[j] - 1) j--; sh.deleteRows(del[j], del[i] - del[j] + 1); i = j - 1; }
  } catch (e) { console.warn('flog', e); }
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
  // (أُزيل سطر نُسخ خطأً من detSheet_ كان يضيف أعمدة «تفاصيل الفواتير» إلى هذه الورقة)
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
// القوائم في التطبيق تعرض الأسماء ويُخزَّن الرقم. كل رقم جديد = أكبر رقم موجود + 1 (و SupID و ProductID ورقم الربط: 8 خانات عشوائية، قرار 12 ديسمبر)، يُحسب داخل القفل لحظة الكتابة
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
  const xm = {}, ex = expSupFind_(ss, k, xm), used = ex && v.slice(1).some(r => idKey_(r[c('SupID')]) === ex.id);
  if (xm.err && (cfgRead_(ss)[CFG_EXP] || {}).id) return { ok: false, error: 'تعذّر الوصول إلى سجلات المشاريع (ExpensesT) للتأكد أن المورد غير موجود هناك. أعد المحاولة بعد عودة الاتصال' }; // قرار المستخدم 11 ديسمبر
  if (ex && !used) return { ok: true, supId: ex.id, name: ex.name, vat: String(k), imported: 1, msg: 'المورد موجود في سجلات المشاريع (ExpensesT) باسم «' + ex.name + '» برقم SupID ' + ex.id + '، فلم يُضف مرة ثانية. اختره من القائمة' };
  { const mx = refVals_(ss, 'SuppliersT'), mh = mx.length ? mx[0].map(str_) : [], mc = hIdx_(mh, 'SupID'), mv = hIdx_(mh, 'VATID'); if (mv >= 0) { const o = mx.find((r, i) => i > 0 && vatShort_(r[mv]) === k); if (o) return { ok: false, code: 'dup', supId: str_(o[mc]), error: 'المورد موجود في سجلات المشاريع برقم SupID ' + str_(o[mc]) + '. لا يُضاف مرة أخرى' }; }
    if (mc >= 0) mx.slice(1).forEach(r => { const n = idKey_(r[mc]); if (n != null) v.push(Object.assign([], { [c('SupID')]: n })); }); }
  let taken; try { taken = uidTaken_(T, 'SuppliersT', 'SupID', v.slice(1).map(r => r[c('SupID')])); } catch (e) { return { ok: false, error: e.message }; } // معرّف عشوائي لا يتكرر في الملفين
  const id = uidNew_(taken), row = h.map(() => ''), put = (n, x) => { if (c(n) >= 0) row[c(n)] = x; };
  put('SupID', id); put('SupfName', safe_(name)); put('VATID', k); put('Active', true); put('RegDate', new Date()); put('EnteredBy', who);
  const r0 = sh.getLastRow() + 1; sh.getRange(r0, c('VATID') + 1).setNumberFormat('0'); uidFmt_(sh, r0, c('SupID')); sh.getRange(r0, 1, 1, h.length).setValues([row]); supUncache_(T);
  log_(ss, [['مورد جديد (يدوي)', 'SupID ' + id + ': ' + name + ' | ' + k]], 0, 1);
  return { ok: true, supId: id, name, vat: String(k), msg: 'أُضيف المورد «' + name + '» برقم SupID ' + id + ' (معرّف عشوائي من 8 خانات بصيغة AppSheet)' };
}
// فاتورة يدوية: المورد يُختار من القائمة (SupID)، والملف اختياري. تمر بنفس قواعد الرفع: البيانات الأساسية، والتكرار، والرقم، ونسخ الملف
function invAdd_(ss, b, who) {
  const T = tgt_(ss), inv = b.inv || {}, sid = str_(inv.SupID);
  const sv = refVals_(T, 'SuppliersT'); if (!sv.length) return { ok: false, error: 'لا توجد ورقة SuppliersT في الملف النهائي' };
  const h = sv[0].map(str_), cs = hIdx_(h, 'SupID'), cn = hIdx_(h, 'SupfName'), cv = hIdx_(h, 'VATID');
  const s = sv.find((r, i) => i > 0 && str_(r[cs]) === sid); if (!sid || !s) return { ok: false, field: 'sup', error: 'اختر المورد من القائمة' };
  const short = vatShort_(s[cv]); if (short === null) return { ok: false, field: 'sup', error: 'الرقم الضريبي لهذا المورد في SuppliersT غير صالح. صحّحه أولًا' };
  const pj = str_(inv.Project), pd = str_(inv.Product);
  { const bad = manRefBad_(T, sid, pj, pd); if (bad) return bad; } // أسرع: تُقرأ ProjectsT فقط إن اختير مشروع، وجداول المنتجات فقط إن اختير منتج
  const body = { id: 'manual-' + Utilities.getUuid().slice(0, 8), fdev: b.fdev, manual: true, approved: true, /* الإدخال اليدوي: الحفظ نفسه هو الاعتماد (إلى أن يُقرَّر غير ذلك) */ nofile: !b.b64, b64: b.b64, mime: b.mime, ext: b.ext,
    inv: { InvoiceNo: str_(inv.InvoiceNo), Date: str_(inv.Date), Total: inv.Total, Vat: inv.Vat, Vendor: str_(s[cn]), VATID: String(short), Payment: str_(inv.Payment), Project: pj, Product: pd, Note: str_(inv.Note), Src: '1mmmmm' } };
  const r = fiApprove_(ss, body, who);
  return Object.assign(r, { manual: 1 });
}
function manRefBad_(T, sid, pj, pd) {
  if (pj) { const t = refVals_(T, 'ProjectsT'), c = t.length ? hIdx_(t[0].map(str_), 'ProjectID') : -1;
    if (c < 0 || !t.some((r, i) => i > 0 && str_(r[c]) === pj)) return { ok: false, field: 'proj', error: 'المشروع غير موجود في ProjectsT' }; }
  if (pd) { const d = prodData_(T), by = {}; d.products.forEach(p => { by[p.id] = p; });
    const tg = id => { const p = by[id]; return p && p.merge && p.merge !== id ? p.merge : id; };
    if (!d.links.some(l => l.a && l.s === idKey_(sid) && String(tg(l.p)) === idKey_(pd))) return { ok: false, field: 'prod', error: 'المنتج ليس من منتجات هذا المورد. اربطه أولًا' }; }
  return null;
}
// تعديل بيانات فاتورة موجودة في الملف النهائي (من صفحة «الملف النهائي»): نفس InvID ونفس الصف دائمًا، مع فحص البيانات الأساسية والتكرار. لا يُعاد تسمية ملفها
function invEdit_(ss, b, who) {
  const T = tgt_(ss), id = idS_(b.invId), inv = b.inv || {}; if (!idOk_(id)) return { ok: false, error: 'رقم InvID غير صحيح' };
  const sh = sheet_(T, 'InvoiceT'), v = values_(sh); if (!v.length) return { ok: false, error: 'لا توجد ورقة InvoiceT في الملف النهائي' };
  const h = v[0].map(str_), c = n => hIdx_(h, n), ci = c('InvID'), ri = v.findIndex((r, i) => i > 0 && idEq_(r[ci], id));
  if (ri < 0) return { ok: false, error: 'لم أجد الفاتورة ' + idTxt_(id) + ' في InvoiceT بالملف النهائي' };
  if (trLocked_(h, v[ri])) return { ok: false, code: 'moved', error: TR_LOCK_MSG_ };
  const no = str_(inv.InvoiceNo).trim(), sid = str_(inv.SupID), d = str_(inv.Date), tot = Number(inv.Total), vat = Number(inv.Vat);
  const miss = [!no && 'رقم الفاتورة', !/^\d{4}-\d{2}-\d{2}$/.test(d) && 'التاريخ', !(tot > 0) && 'مبلغ الفاتورة', !(vat > 0) && 'الضريبة', !sid && 'المورد'].filter(Boolean);
  if (miss.length) return { ok: false, error: 'ناقص أو غير صحيح: ' + miss.join('، ') };
  if (vat >= tot) return { ok: false, field: 'vat', error: 'الضريبة أكبر من مبلغ الفاتورة أو تساويه' };
  const sv = refVals_(T, 'SuppliersT'), sh0 = sv.length ? sv[0].map(str_) : [], cs = hIdx_(sh0, 'SupID'), cn = hIdx_(sh0, 'SupfName');
  const s = sv.find((r, i) => i > 0 && str_(r[cs]) === sid); if (!s) return { ok: false, field: 'sup', error: 'المورد غير موجود في SuppliersT' };
  const L = declLists_(T), pj = str_(inv.Project), pd = str_(inv.Product);
  if (pj && !L.projects.some(p => String(p.id) === pj)) return { ok: false, field: 'proj', error: 'المشروع غير موجود في ProjectsT' };
  if (pd && (L.sup[idKey_(sid)] || []).map(String).indexOf(idKey_(pd)) < 0 && pd !== str_(v[ri][c('Product')])) return { ok: false, field: 'prod', error: 'المنتج ليس من منتجات هذا المورد. اربطه أولًا' };
  // التكرار بالرقم الضريبي (كل أرقام SupID التي لها نفس الرقم الضريبي المختصر)، لا برقم المورد وحده
  const cvat = hIdx_(sh0, 'VATID'), vs = cvat >= 0 ? vatShort_(s[cvat]) : null, sids = {}; sids[sid] = 1;
  if (vs !== null) sv.slice(1).forEach(r => { if (vatShort_(r[cvat]) === vs) sids[str_(r[cs])] = 1; });
  const k = invKey_(no), dup = v.find((r, i) => i > 0 && i !== ri && sids[str_(r[c('SupID')])] && invKey_(r[c('InvoiceNo')]) === k);
  if (dup) return { ok: false, code: 'dup', error: 'مكررة: لهذا المورد فاتورة بنفس الرقم برقم InvID ' + idTxt_(str_(dup[ci])) };
  rowGuard_(sh, ci, id, ri + 1);
  // قرار المستخدم 10 ديسمبر: رقم الفاتورة والمورد والتاريخ يُعدَّلون بعد الرفع في صفوف التطبيق فقط، لا في صفوف AppSheet
  if (!/^application/i.test(str_(v[ri][c('EnteredBy')]))) { const o = v[ri];
    if (str_(o[c('InvoiceNo')]) !== no || str_(o[c('SupID')]) !== sid || dKey_(o[c('InvDate')]) !== d)
      return { ok: false, code: 'appsheet', error: 'هذه الفاتورة أُدخلت من AppSheet: لا يتغير رقمها ولا موردها ولا تاريخها من التطبيق (عدّلها في AppSheet). يمكن تعديل المبلغ والضريبة والمشروع والمنتج والدفع والملاحظات' }; }
  const old = v[ri], ch = [], put = (n, x) => { const i = c(n); if (i < 0) return; const o = old[i]; if (dKey_(o) === dKey_(x) && str_(o) === str_(x)) return; sh.getRange(ri + 1, i + 1).setValue(x); ch.push(n); };
  put('InvoiceNo', safe_(no)); put('SupID', idOut_(sid) || sid); put('InvDate', new Date(+d.slice(0, 4), +d.slice(5, 7) - 1, +d.slice(8, 10)));
  put('Invamount', tot); put('InvVat', vat); put('ProjectID', pj === '' ? '' : Number(pj)); put('Product', pd === '' ? '' : idOut_(pd) || pd);
  if ('Payment' in inv) { const pv = str_(inv.Payment).trim(); if (pv && !payOk_(pv)) return { ok: false, field: 'pay', error: 'طريقة الدفع غير صحيحة: الخيارات ' + PAYS_.join('، ') }; put('Paymethod', pv); } if ('Note' in inv) put('InvNote', safe_(str_(inv.Note)));
  if (ch.length) { const rv = c('Revdate'); if (rv >= 0) sh.getRange(ri + 1, rv + 1).setValue(new Date()); log_(ss, [['تعديل فاتورة (الملف النهائي)', 'InvID ' + id + ': ' + ch.join('، ') + ' · ' + who]], 0, 0); }
  // تغيّر التاريخ إلى ربع آخر: يُنقل ملف الفاتورة إلى مجلد ربعه ويُحدَّث InvFile (بلا إعادة تسمية: قاعدة 8 ديسمبر)
  let moved = '';
  if (ch.indexOf('InvDate') >= 0) { try { const q = qName_(d), fid = driveId_(str_(old[c(INV_URL_COL)] || '') || str_(old[c('InvFileUrl')] || ''));
    if (q && fid) { const S = fiState_(ss), f = DriveApp.getFileById(fid), p = parentOf_(f);
      if (S.df && (!p || p.getName() !== q)) { const qf = subFolder_(S.df, q).f; f.moveTo(qf); moved = q; invFileSet_(T, ri + 1, q + '/' + f.getName(), f.getUrl()); } } } catch (e) { moved = ''; } }
  let src = ''; try { src = srcEdit_(ss, id, ch); } catch (e) { }
  return { ok: true, invId: id, changed: ch, supName: cn >= 0 ? str_(s[cn]) : '', moved, src };
}
// ↩ التراجع عن رفع فاتورة (طلب المستخدم 17 ديسمبر): يُحذف سطرها من InvoiceT ويُنقل ملفها من مجلد الوجهة إلى سلة Drive.
// mode 'back': يُعاد ملفها وبياناتها إلى التطبيق لتعود «تحت المراجعة» ثم تُرفع من جديد برقم جديد. mode 'del': حذف نهائي.
// صفوف التطبيق فقط (لا صفوف AppSheet)، ولا الفواتير المُرحَّلة إلى سجلات المشاريع. الملف يُقرأ قبل أي حذف.
function invPull_(ss, b, who) {
  const T = tgt_(ss), id = idS_(b.invId), why = str_(b.why).trim().slice(0, 300), back = b.mode === 'back';
  if (!idOk_(id)) return { ok: false, error: 'رقم InvID غير صحيح' };
  if (!why) return { ok: false, error: 'اكتب سبب التراجع' };
  const sh = sheet_(T, 'InvoiceT'), v = sh ? values_(sh) : []; if (!v.length) return { ok: false, error: 'لا توجد ورقة InvoiceT في الإقرار' };
  const h = v[0].map(str_), c = n => hIdx_(h, n), ci = c('InvID'), ri = v.findIndex((r, i) => i > 0 && idEq_(r[ci], id));
  if (ri < 0) return { ok: false, code: 'gone', error: 'الفاتورة ' + idTxt_(id) + ' غير موجودة في الإقرار (رُبما حُذفت من قبل)' };
  const r = v[ri], g = n => { const i = c(n); return i >= 0 ? r[i] : ''; };
  if (trLocked_(h, r)) return { ok: false, code: 'moved', error: TR_LOCK_MSG_ };
  if (!/^application/i.test(str_(g('EnteredBy')))) return { ok: false, code: 'appsheet', error: 'هذه الفاتورة أُدخلت من AppSheet وليست مرفوعة من التطبيق: احذفها من AppSheet' };
  const url = str_(g(INV_URL_COL)) || str_(g('InvFileUrl')), fid = driveId_(url); let f = null; try { if (fid) f = DriveApp.getFileById(fid); } catch (e) { f = null; }
  const sid = str_(g('SupID')), sv = refVals_(T, 'SuppliersT'), sh0 = sv.length ? sv[0].map(str_) : [], cs = hIdx_(sh0, 'SupID'), s = cs >= 0 ? sv.find((x, i) => i > 0 && idEq_(x[cs], sid)) : null;
  const sg = n => { const i = hIdx_(sh0, n); return s && i >= 0 ? str_(s[i]) : ''; };
  const inv = { no: str_(g('InvoiceNo')), date: dKey_(g('InvDate')), total: g('Invamount'), vat: g('InvVat'), supId: sid, vendor: sg('SupfName') || sg('SupName'), vatId: sg('VATID') || str_(g('VATID')),
    project: str_(g('ProjectID')), product: str_(g('Product')), pay: str_(g('Paymethod')), note: str_(g('InvNote')) };
  let out = { ok: true, invId: id, mode: back ? 'back' : 'del', inv };
  if (back) { // نقرأ الملف أولًا: إن تعذّر لا يُحذف شيء
    if (!f || f.isTrashed()) return { ok: false, code: 'nofile', error: 'لا يوجد ملف لهذه الفاتورة في مجلد الوجهة، فلا يمكن إعادتها للمراجعة. اختر «احذفها نهائيًا» ثم ارفع ملفها من جديد' };
    if (f.getSize() > 20e6) return { ok: false, code: 'nofile', error: 'ملف الفاتورة أكبر من 20 ميجابايت فلا يمكن إعادته إلى التطبيق. اختر «احذفها نهائيًا» ثم ارفعه من جديد' };
    out.name = f.getName(); out.mime = f.getMimeType(); out.b64 = Utilities.base64Encode(f.getBlob().getBytes());
  }
  rowGuard_(sh, ci, id, ri + 1); sh.deleteRow(ri + 1);
  let trashed = false; if (f) { try { f.setTrashed(true); trashed = true; } catch (e) { } }
  out.trashed = trashed;
  const txt = (back ? 'أُعيدت للمراجعة في التطبيق' : 'حُذفت (تراجع عن الرفع)') + ': ' + safe_(why);
  try { const d = detByInv_(ss, id); if (d) { const det = sheet_(ss, DET_SHEET), st = str_(d.r[DC.st]), tg = (st.match(/@[\w-]{6}$/) || [''])[0]; det.getRange(d.row, DC.url + 1).setValue(''); det.getRange(d.row, DC.st + 1, 1, 3).setValues([[txt + tg, who, new Date()]]); } } catch (e) { }
  flMark_(ss, [{ invId: id, st: 'deleted', note: txt }]);
  log_(ss, [['تراجع عن رفع فاتورة', 'InvID ' + id + ' (' + inv.no + ') ' + txt + (trashed ? ' · نُقل ملفها إلى سلة Drive' : '') + ' · ' + who]], 0, 0);
  return out;
}
// فحص الإعداد (قراءة فقط): ما يلزم ليعمل التطبيق، وما ينقص وأين يُصلح
function setupCheck_(ss) {
  const out = [], add = (ok, t, fix) => out.push({ ok: !!ok, t, fix: fix || '' }), P = PropertiesService.getScriptProperties(), c = cfgRead_(ss);
  add(true, 'نسخة كود الخادم: ' + CODE_VER);
  let T = null; try { T = tgt_(ss); } catch (e) { add(false, e.message, 'الإعدادات ← المجلدات والملف النهائي'); }
  if (T) { const k = tgtCheck_(T);
    add(k.ok, 'الملف النهائي: ' + k.name + (k.ok ? ' (InvoiceT فيها ' + k.info.rows + ' فاتورة، والرقم الأكبر حسب معادلة AppSheet ' + k.info.maxInv + '، فالرقم التالي ' + k.info.next + ')' : '. ينقص: ' + k.miss.join('، ')), k.ok ? '' : 'أصلح الملف أو اختر ملفًا آخر من الإعدادات');
    if (k.ok) { add(true, 'طريقة الدفع تُكتب في عمود Paymethod، وخياراتها ثابتة: ' + PAYS_.join('، '));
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
const refInt_ = v => idKey_(v); // مفتاح المعرّف (نص): الأرقام القديمة والمعرّفات الجديدة من 8 خانات (قرار المستخدم 12 ديسمبر)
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
      const lPair = {}, lIds = new Set();
      lRows.forEach((r, k) => { const s = refInt_(r[LS]), p = refInt_(r[LP]); if (LI >= 0) { const n = refInt_(r[LI]); if (n != null) lIds.add(n); } if (s == null || p == null) return; const key = s + '|' + p; if (!lPair[key]) lPair[key] = { r, row: k + 2 }; });
      const taken = new Set(lIds); X.mv.slice(1).forEach(r => { if (MI >= 0) { const n = refInt_(r[MI]); if (n != null) taken.add(n); } });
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
        if (LI >= 0) { if (nid == null || lIds.has(nid)) { const was = nid; nid = uidNew_(taken); note = was != null ? 'رقم الربط ' + was + ' مستخدم هنا، فأخذ ' + nid : ''; } lIds.add(nid); taken.add(nid); }
        res.add.push({ id: key, label: label + (note ? ' — ' + note : ''), vals: cols.map(c => [c.li, /^supid$/i.test(c.n) ? idOut_(s) : /^productid$/i.test(c.n) ? idOut_(p) : /^id$/i.test(c.n) ? idOut_(nid) : r[c.mi]]) }); });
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
  const s = refVals_(ss, 'SuppliersT'), sup = {}; if (s.length) { const sh = s[0].map(str_), a = hIdx_(sh, 'SupID'), n = hIdx_(sh, 'SupfName'), v = hIdx_(sh, 'VATID'); if (a >= 0) s.slice(1).forEach(r => { const k = refNorm_(r[a]); if (k) sup[k] = [n >= 0 ? str_(r[n]) : '', v >= 0 ? vatDigits_(r[v]) : '']; }); }
  const p = refVals_(ss, 'ProductsT'), prod = {}; if (p.length) { const ph = p[0].map(str_), a = hIdx_(ph, 'ProductID'), n = hIdx_(ph, 'ProductName'); if (a >= 0 && n >= 0) p.slice(1).forEach(r => { const k = refNorm_(r[a]); if (k) prod[k] = str_(r[n]); }); }
  const iSup = hIdx_(h, 'SupID'), iPd = hIdx_(h, 'Product') >= 0 ? hIdx_(h, 'Product') : hIdx_(h, 'ProductID'), iPj = hIdx_(h, 'ProjectID'), iVat = hIdx_(h, 'VATID');
  const head = [], kinds = [];
  h.forEach((n, i) => { if (!n) return; if (i === iSup) { head.push('رقم المورد (SupID)', 'اسم المورد', 'الرقم الضريبي للمورد'); kinds.push('n', 's', 'vat'); }
    else if (i === iPd) { head.push('اسم المنتج'); kinds.push('s'); } else if (i === iPj) { head.push('رقم المشروع (ProjectID)'); kinds.push('n'); }
    else if (i === iVat) { head.push(n); kinds.push('vat'); } else { head.push(n); kinds.push(''); } });
  if (headOnly) return { ok: true, xls: 1, head, kinds, rows: [] };
  const fmt = v => v instanceof Date ? { d: Utilities.formatDate(v, tz, 'yyyy-MM-dd') } : v;
  const rows = t.slice(1).filter(r => r.some(v => v !== '' && v != null)).map(r => { const o = [];
    h.forEach((n, i) => { if (!n) return; const v = r[i];
      if (i === iSup) { const k = refNorm_(v), x = sup[k] || ['', '']; o.push(refInt_(v) != null ? idOut_(v) : str_(v), x[0], x[1]); }
      else if (i === iPd) { const k = refNorm_(v); o.push(k ? (prod[k] != null ? prod[k] : str_(v)) : ''); }
      else if (i === iPj) o.push(refInt_(v) != null ? idOut_(v) : str_(v));
      else if (i === iVat) o.push(v === '' || v == null ? '' : vatDigits_(v));
      else o.push(fmt(v)); }); return o; });
  return { ok: true, xls: 1, title: ss.getName(), head, kinds, rows };
}

// ======================================================================================
// ---------- «⋯ المزيد» ← 📤 نقل إلى سجلات المشاريع (ExpensesT) حسب الربع (قرار المستخدم 10 ديسمبر) ----------
// الهدف: ملف ExpensesT المحدد في الإعدادات (CFG_EXP). إضافة فقط: لا يُعدَّل ولا يُحذف صف موجود فيه، ولا تُضاف إليه أعمدة.
// قبل أي كتابة: نسخة كاملة من ExpensesT في مجلد النسخ الاحتياطية، والتحقق منها (الأوراق والصفوف والأعمدة وأول وآخر InvID).
// الفواتير: تُتخطى المكررة (نفس الرقم الضريبي المختصر للمورد + نفس رقم الفاتورة)، و InvID الموجود هناك لفاتورة أخرى (تنبيه).
// الموردون والمنتجات والروابط: الجديدة تُضاف. الرقم المستخدم هناك لسجل آخر = تعارض: لا يُنقل ذلك السجل (تنبيه)، والفواتير تُنقل.
// كل فاتورة نُقلت وتأكد وجودها في ExpensesT يُكتب وقت نقلها في عمود TransferredAt بورقة InvoiceT في الإقرار.
// ======================================================================================
const TR_COL = 'TransferredAt', TR_LOG = 'سجل النقل', TR_LOG_HEAD = ['الوقت', 'الربع', 'بواسطة', 'النوع', 'الرقم', 'التفاصيل'];
const TR_CFG_FOLDER = 'مجلد نسخ ExpensesT الاحتياطية', TR_JOB = 'TR_JOB', TR_TABS = ['InvoiceT', 'SuppliersT', 'ProductsT', 'SupplierProductT'];
const TR_CHUNK = 20, TR_STEP_MS = 20000;
// ---------- فاتورة متأخرة بعد ترحيل ربعها (قرار المستخدم 18 ديسمبر): خياران — تبقى مع ربعها (ترحيل تكميلي) أو تُنقل إلى ربع قادم ----------
// التاريخ لا يتغير أبدًا (اختيار المستخدم)؛ الربع الجديد يُكتب في عمود TransferQ بورقة InvoiceT في الإقرار، والترحيل والقائمة يتبعانه
const TQ_COL = 'TransferQ', TR_DONEQ = 'TR_DONE_Q';
const trQk_ = q => { const m = /^Q([1-4])-(\d{4})$/.exec(str_(q)); return m ? +m[2] * 4 + +m[1] - 1 : -1; };
const trQn_ = k => 'Q' + (k % 4 + 1) + '-' + Math.floor(k / 4);
// ربع الفاتورة في الترحيل: TransferQ إن كُتب، وإلا ربع تاريخها
function trRowQ_(T, r) { const c = trC_(T, TQ_COL), t = c >= 0 ? str_(r[c]) : ''; if (trQk_(t) >= 0) return t; const cd = trC_(T, 'InvDate'); return cd < 0 ? '' : qName_(dKey_(r[cd])); }
// الأرباع التي رُحِّلت: من سجل الأرباع المكتملة، ومن «سجل النقل» (اكتمل النقل)، ومن صفوف عليها وقت ترحيل
function trDoneQs_(ss, invV) {
  const out = {}; try { (JSON.parse(PropertiesService.getScriptProperties().getProperty(TR_DONEQ) || '[]') || []).forEach(q => { if (trQk_(q) >= 0) out[q] = 1; }); } catch (e) { }
  try { const L = sheet_(ss, TR_LOG); if (L && L.getLastRow() > 1) L.getRange(2, 2, L.getLastRow() - 1, 3).getValues().forEach(r => { if (/^اكتمل النقل/.test(str_(r[2])) && trQk_(r[0]) >= 0) out[str_(r[0])] = 1; }); } catch (e) { }
  try { const T = invV && invV.length ? { h: invV[0].map(str_), v: invV } : trTab_(ss, 'InvoiceT'), ct = trC_(T, TR_COL); if (ct >= 0) T.v.slice(1).forEach(r => { if (str_(r[ct])) { const q = trRowQ_(T, r); if (q) out[q] = 1; } }); } catch (e) { }
  return out;
}
function trDoneAdd_(q) { const P = PropertiesService.getScriptProperties(); let a = []; try { a = JSON.parse(P.getProperty(TR_DONEQ) || '[]') || []; } catch (e) { } if (a.indexOf(q) < 0) { a.push(q); P.setProperty(TR_DONEQ, JSON.stringify(a.slice(-60))); } }
// أول ربع بعد q لم يُرحَّل
function trNextOpen_(done, q) { let k = trQk_(q) + 1; while (done[trQn_(k)]) k++; return trQn_(k); }
function trTab_(bk, name) { const sh = sheet_(bk, name), v = sh ? values_(sh) : []; return { sh, v, h: v.length ? v[0].map(str_) : [], name }; }
const trC_ = (T, n) => hIdx_(T.h, n);
const trFull_ = r => r.some(x => x !== '' && x != null);
function trJob_() { try { return JSON.parse(PropertiesService.getScriptProperties().getProperty(TR_JOB) || 'null'); } catch (e) { return null; } }
function trJobSave_(j) { PropertiesService.getScriptProperties().setProperty(TR_JOB, JSON.stringify(j)); }
const trStamp_ = () => Utilities.formatDate(new Date(), Session.getScriptTimeZone(), 'yyyy-MM-dd HH:mm');
const trProdCol_ = T => trC_(T, 'ProductID') >= 0 ? 'ProductID' : 'Product';
function trExp_(ss, id) { // ExpensesT: من الإعدادات، أو من المهمة الجارية
  if (!id) return refExpBook_(ss);
  const bk = bookOk_(id); if (!bk) throw new Error('لا يمكن فتح ملف سجلات المشاريع (ExpensesT)'); if (bk.getId() === ss.getId()) throw new Error('ملف ExpensesT المحدد هو الإقرار نفسه'); return bk;
}
// الأرباع في الإقرار: كل ربع وعدد فواتيره والمنقول منها (قراءة فقط)
function trInfo_(ss) {
  const T = trTab_(ss, 'InvoiceT'), q = {}; let noDate = 0;
  if (T.v.length) { const ci = trC_(T, 'InvID'), cd = trC_(T, 'InvDate'), ct = trC_(T, TR_COL);
    T.v.slice(1).forEach(r => { if (ci < 0 || !idOk_(r[ci])) return; const k = trRowQ_(T, r); if (!k) { noDate++; return; }
      const o = q[k] = q[k] || { q: k, n: 0, t: 0, last: '', open: trQOpen_(k) }; o.n++;
      if (ct >= 0 && str_(r[ct])) { o.t++; const s = r[ct] instanceof Date ? Utilities.formatDate(r[ct], Session.getScriptTimeZone(), 'yyyy-MM-dd HH:mm') : str_(r[ct]); if (s > o.last) o.last = s; } }); }
  const qs = Object.keys(q).map(k => q[k]).sort((a, b) => (b.q.slice(3) + b.q[1]).localeCompare(a.q.slice(3) + a.q[1]));
  const x = cfgRead_(ss)[CFG_EXP] || {};
  const left = qs.reduce((a, o) => a + o.n - o.t, 0), moved = qs.reduce((a, o) => a + o.t, 0);
  return { ok: true, tr: 1, quarters: qs, noDate, left, moved, exp: { set: !!x.id, name: x.name || '' }, job: trJobOut_(trJob_()) };
}
const trJobOut_ = J => J ? { nBlk: J.nBlk || 0, blk: J.blk || [], rm: J.rm || [], id: J.id, q: J.q, st: J.st, total: J.total, done: J.done, cur: J.cur || '', at: J.at, end: J.end || '', by: J.by, err: J.err || '', bk: J.bk, exp: J.exp && J.exp.name,
  refs: J.refs || null, nDup: J.nDup || 0, nIdClash: J.nIdClash || 0, clash: J.clash || [], warn: J.warn || [], dup: J.dup || [], idClash: J.idClash || [], noTrig: !!J.noTrig, beat: J.beat || 0 } : null;

const TR_NOTE = 'TransferNote'; // رسالة الترحيل لكل فاتورة في الإقرار فقط (قرار المستخدم 11 ديسمبر): «⛔» خطأ لم تُرحَّل بسببه (InvRevstatus = FALSE)، «ℹ» تغيير رقم
// مقارنة جدول مرجعي (الموردون أو المنتجات) بين الإقرار و ExpensesT: بالمفتاح (رقم ضريبي قصير أو اسم موحَّد) ثم بالرقم
function trRef2_(D, E, name, idc, kf, lbl, cols, needKey) {
  const d = D[name], e = E[name], R = { add: [], same: 0, clash: [], bad: {}, badVat: {}, remap: {}, rm: [] };
  if (!d.sh || d.v.length < 2) return R;
  const ei = trC_(e, idc), di = trC_(d, idc); if (ei < 0 || di < 0) { R.error = 'ينقص عمود ' + idc + ' في ' + name; return R; }
  const eBy = {}, eKey = {}, dBy = {};
  e.v.slice(1).forEach(r => { const id = refInt_(r[ei]); if (id == null) return; if (!eBy[id]) eBy[id] = r; const k = kf(e, r); if (k != null && eKey[k] == null) eKey[k] = id; });
  d.v.slice(1).forEach(r => { const id = refInt_(r[di]); if (id != null && !dBy[id]) dBy[id] = r; });
  const fv = (T, r, c) => { const i = trC_(T, c); return i < 0 ? '' : c === 'VATID' ? String(vatShort_(r[i]) != null ? vatShort_(r[i]) : str_(r[i])) : str_(r[i]); };
  const diff = (r, x) => [[idc, String(refInt_(r[di])), x ? String(refInt_(x[ei])) : '']].concat(cols.map(c => [c, fv(d, r, c), x ? fv(e, x, c) : '']));
  const seen = {};
  d.v.slice(1).forEach(r => { if (!trFull_(r)) return; const id = refInt_(r[di]); if (id == null || seen[id]) return; seen[id] = 1;
    const k = kf(d, r);
    if (k == null) { if (needKey) { if (eBy[id] && lbl(e, eBy[id]) === lbl(d, r)) { R.same++; return; } R.badVat[id] = lbl(d, r) || String(id); return; } if (eBy[id]) R.same++; else R.add.push({ id, r, label: lbl(d, r) }); return; }
    const o = eKey[k];
    if (o != null) { if (o === id) { R.same++; return; }
      const t = dBy[o]; if (t && kf(d, t) !== k) { R.bad[id] = 1; R.clash.push({ id, here: lbl(d, r), there: lbl(e, eBy[o]) + ' برقم ' + o + '، والرقم ' + o + ' في الإقرار لسجل آخر (' + lbl(d, t) + ')', f: diff(r, eBy[o]) }); return; }
      R.remap[id] = o; R.rm.push({ id, to: o, label: lbl(d, r) }); return; }
    const x = eBy[id]; if (!x) { R.add.push({ id, r, label: lbl(d, r) }); return; }
    R.bad[id] = 1; R.clash.push({ id, here: lbl(d, r), there: lbl(e, x), f: diff(r, x) }); });
  return R;
}
// سبب عدم ترحيل فاتورة (فارغ = تُرحَّل)
function trWhy_(P, s, p, dV, eV) {
  if (s == null) return 'رقم المورد (SupID) فارغ';
  if (P.sup.badVat[s] != null) return 'الرقم الضريبي للمورد ' + s + ' (' + P.sup.badVat[s] + ') فارغ أو غير صحيح في SuppliersT';
  if (P.sup.bad[s]) { const c = P.sup.clash.find(x => x.id === s); return 'تعارض في المورد ' + s + ': في الإقرار «' + (c ? c.here : '') + '» وفي ExpensesT «' + (c ? c.there : '') + '»'; }
  if (!dV[s] && !eV[s]) return 'المورد ' + s + ' غير موجود في SuppliersT';
  if (p != null && P.prod.bad[p]) { const c = P.prod.clash.find(x => x.id === p); return 'تعارض في المنتج ' + p + ': في الإقرار «' + (c ? c.here : '') + '» وفي ExpensesT «' + (c ? c.there : '') + '»'; }
  return '';
}
// تغيير رقم المورد/المنتج في الإقرار إلى رقمه في ExpensesT (قرار المستخدم 11 ديسمبر) + رسالة على الفواتير التي تغيّرت
function trRemap_(P, log) {
  const D = P.D, sm = P.sup.remap, pm = P.prod.remap, notes = {};
  if (!Object.keys(sm).length && !Object.keys(pm).length) return 0;
  const fix = (T, col, map, keepIfExists) => { const c = trC_(T, col); if (c < 0 || !T.sh) return [];
    const have = {}; if (keepIfExists) T.v.slice(1).forEach(r => { const v = refInt_(r[c]); if (v != null) have[v] = 1; });
    const rows = []; T.v.forEach((r, i) => { if (!i) return; const v = refInt_(r[c]); if (v == null || map[v] == null) return;
      if (keepIfExists && have[map[v]]) { log.push(['لم يتغير في ' + T.name, v, 'الرقم ' + map[v] + ' موجود في ' + T.name + ' بالإقرار']); return; }
      r[c] = idOut_(map[v]); T.sh.getRange(i + 1, c + 1).setValue(r[c]); rows.push({ i, from: v, to: map[v] }); });
    return rows; };
  fix(D.SuppliersT, 'SupID', sm, true); fix(D.ProductsT, 'ProductID', pm, true);
  fix(D.SupplierProductT, 'SupID', sm); fix(D.SupplierProductT, 'ProductID', pm);
  const I = D.InvoiceT; let n = 0;
  fix(I, 'SupID', sm).forEach(x => { (notes[x.i] = notes[x.i] || []).push('رقم المورد تغيّر من ' + x.from + ' إلى ' + x.to + ' ليطابق سجلات المشاريع (نفس الرقم الضريبي)'); });
  fix(I, trProdCol_(I), pm).forEach(x => { (notes[x.i] = notes[x.i] || []).push('رقم المنتج تغيّر من ' + x.from + ' إلى ' + x.to + ' ليطابق سجلات المشاريع (نفس الاسم)'); });
  const nc = trC_(I, TR_NOTE);
  if (nc >= 0) Object.keys(notes).forEach(i => { const v = 'ℹ ' + notes[i].join('، '); I.v[i][nc] = v; I.sh.getRange(+i + 1, nc + 1).setValue(v); n++; });
  P.sup.rm.forEach(a => log.push(['رقم مورد تغيّر في الإقرار', a.id + ' → ' + a.to, a.label + ' — نفس الرقم الضريبي في ExpensesT']));
  P.prod.rm.forEach(a => log.push(['رقم منتج تغيّر في الإقرار', a.id + ' → ' + a.to, a.label + ' — نفس الاسم في ExpensesT']));
  SpreadsheetApp.flush(); return n;
}
// الفواتير التي لم تُرحَّل بسبب خطأ: غير معتمدة (InvRevstatus = FALSE) + الرسالة في TransferNote
function trBlock_(P) {
  const I = P.D.InvoiceT, nc = trC_(I, TR_NOTE), rc = trC_(I, 'InvRevstatus'); if (nc < 0) return;
  P.blk.forEach(b => { const v = '⛔ لم تُرحَّل: ' + b.why; if (I.v[b.row - 1][nc] !== v) I.sh.getRange(b.row, nc + 1).setValue(v); if (rc >= 0) I.sh.getRange(b.row, rc + 1).setValue(false); });
  SpreadsheetApp.flush();
}
// خطة النقل لربع واحد (قراءة فقط من الملفين)
function trPlan_(ss, X, q) {
  const D = {}, E = {}; TR_TABS.forEach(n => { D[n] = trTab_(ss, n); E[n] = trTab_(X, n); });
  TR_TABS.forEach(n => { if (!E[n].sh || !E[n].v.length) throw new Error('لا توجد ورقة ' + n + ' في «' + X.getName() + '»'); });
  if (!D.InvoiceT.v.length) throw new Error('لا توجد ورقة InvoiceT في الإقرار');
  const P = { q, D, E, sup: null, prod: null, link: null, inv: [], dup: [], idClash: [], already: [], blk: [], nDone: 0, warn: [], missCols: {} };
  TR_TABS.forEach(n => { if (D[n].h.length) { const used = trUsed_(n, E[n].h, D[n].h); const m = D[n].h.filter(h => h && h !== TR_COL && h !== TR_NOTE && !used[h.toLowerCase()]); if (m.length) P.missCols[n] = m; } });
  const supLbl = (T, r) => { const n = str_(r[trC_(T, 'SupfName')]), v = trC_(T, 'VATID') >= 0 ? vatShort_(r[trC_(T, 'VATID')]) : null; return n + (v != null ? ' (' + v + ')' : ''); };
  // قرار المستخدم 11 ديسمبر: المورد يُقارَن بالرقم الضريبي القصير (10 خانات) والمنتج بالاسم الموحَّد.
  // موجود هناك بنفس الرقم = موجود؛ برقم آخر = تُرحَّل فواتيره برقم ExpensesT ويتغير رقمه في الإقرار؛ غير موجود ورقمه حر = يُضاف؛
  // غير موجود ورقمه مستخدم لسجل آخر = تعارض (لا يُضاف، ولا تُرحَّل فواتيره). المورد بلا رقم ضريبي صحيح لا يُضاف ولا تُرحَّل فواتيره
  P.sup = trRef2_(D, E, 'SuppliersT', 'SupID', (T, r) => trC_(T, 'VATID') < 0 ? null : vatShort_(r[trC_(T, 'VATID')]), supLbl, ['SupfName', 'VATID'], true);
  P.prod = trRef2_(D, E, 'ProductsT', 'ProductID', (T, r) => prodKey_(r[trC_(T, 'ProductName')]) || null, (T, r) => str_(r[trC_(T, 'ProductName')]), ['ProductName'], false);
  // الروابط: الزوج (مورد، منتج) الموجود هناك لا يُضاف. رقم الربط المستخدم لزوج آخر، أو ربط بمورد/منتج متعارض = تعارض
  P.link = (() => { const d = D.SupplierProductT, e = E.SupplierProductT, R = { add: [], same: 0, clash: [] };
    if (!d.sh || d.v.length < 2) return R;
    const ds = trC_(d, 'SupID'), dp = trC_(d, 'ProductID'), di = trC_(d, 'ID'), es = trC_(e, 'SupID'), ep = trC_(e, 'ProductID'), ei = trC_(e, 'ID');
    if (ds < 0 || dp < 0 || es < 0 || ep < 0) { R.error = 'ينقص عمود SupID أو ProductID في SupplierProductT'; return R; }
    const ePair = {}, eId = {}; e.v.slice(1).forEach(r => { const s = refInt_(r[es]), p = refInt_(r[ep]); if (s != null && p != null) ePair[s + '|' + p] = 1; if (ei >= 0) { const n = refInt_(r[ei]); if (n != null && !eId[n]) eId[n] = [s, p]; } });
    const seen = {};
    d.v.slice(1).forEach(r => { if (!trFull_(r)) return; const s0 = refInt_(r[ds]), p0 = refInt_(r[dp]); if (s0 == null || p0 == null) return;
      const s = P.sup.remap[s0] != null ? P.sup.remap[s0] : s0, p = P.prod.remap[p0] != null ? P.prod.remap[p0] : p0, k = s + '|' + p; if (seen[k]) return; seen[k] = 1;
      const id = di >= 0 ? refInt_(r[di]) : null, lbl = 'مورد ' + s + ' ↔ منتج ' + p;
      if (ePair[k]) { R.same++; return; }
      if (P.sup.badVat[s0] != null) { R.clash.push({ id: id != null ? id : k, here: lbl, there: 'المورد ' + s0 + ' بلا رقم ضريبي صحيح' }); return; }
      if (P.sup.bad[s0] || P.prod.bad[p0]) { R.clash.push({ id: id != null ? id : k, here: lbl, there: 'رقم ' + (P.sup.bad[s0] ? 'المورد ' + s0 : 'المنتج ' + p0) + ' لسجل آخر هناك' }); return; }
      if (id != null && ei >= 0 && eId[id]) { R.clash.push({ id, here: lbl, there: 'رقم الربط ' + id + ' هناك لـ مورد ' + eId[id][0] + ' ↔ منتج ' + eId[id][1] }); return; }
      R.add.push({ id: id != null ? id : k, r, label: lbl + (id == null && ei >= 0 ? ' (بلا رقم: يأخذ رقمًا جديدًا)' : ''), noId: id == null && di >= 0, row: d.v.indexOf(r) + 1 }); });
    return R; })();
  // الفواتير
  const DI = D.InvoiceT, EI = E.InvoiceT, c = n => trC_(DI, n), ce = n => trC_(EI, n);
  if (c('InvID') < 0 || ce('InvID') < 0) throw new Error('ينقص عمود InvID في InvoiceT');
  const vm = T => { const m = {}, t = T.SuppliersT, si = trC_(t, 'SupID'), vi = trC_(t, 'VATID'), ni = trC_(t, 'SupfName'); if (si < 0) return m;
    t.v.slice(1).forEach(r => { const id = refInt_(r[si]); if (id != null && !m[id]) m[id] = { v: vi < 0 ? null : vatShort_(r[vi]), k: vi < 0 ? null : vatKey_(r[vi]), n: ni < 0 ? '' : str_(r[ni]) }; }); return m; };
  const dV = vm(D), eV = vm(E);
  const key = (T, r, m) => { const s = refInt_(r[trC_(T, 'SupID')]), vc = trC_(T, 'VATID'); let v = vc >= 0 ? vatKey_(r[vc]) : null; if (v == null && s != null && m[s]) v = m[s].k;
    const no = invKey_(r[trC_(T, 'InvoiceNo')]); if (!no) return ''; return v != null ? 'v' + v + '|' + no : s != null ? 's' + s + '|' + no : ''; };
  const eKey = {}, eIds = {}; EI.v.slice(1).forEach(r => { const id = idS_(r[ce('InvID')]); if (!idOk_(id)) return; const U = id.toUpperCase(); if (!eIds[U]) eIds[U] = r; const k = key(EI, r, eV); if (k && !eKey[k]) eKey[k] = id; });
  const seenK = {}, ct = c(TR_COL), pc = c(trProdCol_(DI));
  DI.v.slice(1).forEach((r, k) => { const id = idS_(r[c('InvID')]); if (!idOk_(id)) return; if (trRowQ_(DI, r) !== q) return;
    if (ct >= 0 && str_(r[ct])) { P.nDone++; return; }
    const s = refInt_(r[c('SupID')]), kk = key(DI, r, dV), info = { id, row: k + 2, sup: s != null && dV[s] ? dV[s].n : '', vat: s != null && dV[s] && dV[s].v != null ? String(dV[s].v) : '', no: str_(r[c('InvoiceNo')]), date: dKey_(r[c('InvDate')]) };
    if (!info.sup && s != null && eV[s]) info.sup = eV[s].n;
    const ex = eIds[id.toUpperCase()];
    if (ex) { if (kk && key(EI, ex, eV) === kk) P.already.push(info); else P.idClash.push(Object.assign(info, { orig: (eV[refInt_(ex[ce('SupID')])] || {}).n || '' })); return; }
    if (kk && eKey[kk]) { P.dup.push(Object.assign(info, { orig: eKey[kk] })); return; }
    if (kk && seenK[kk]) { P.dup.push(Object.assign(info, { orig: seenK[kk], twin: 1 })); return; }
    if (kk) seenK[kk] = id;
    const p = pc >= 0 ? refInt_(r[pc]) : null, why = trWhy_(P, s, p, dV, eV);
    if (why) { P.blk.push(Object.assign(info, { why, sid: s })); return; }
    if (s != null && P.sup.remap[s] != null) info.ns = P.sup.remap[s];
    if (p != null && P.prod.remap[p] != null) info.np = P.prod.remap[p];
    P.inv.push(info); });
  P.inv.sort((a, b) => a.date < b.date ? -1 : a.date > b.date ? 1 : 0);
  return P;
}
const trLim_ = (a, n) => (a || []).slice(0, n || 200).map(o => { const x = Object.assign({}, o); delete x.r; delete x.row; return x; });
function trPlanOut_(P, X) {
  const R = x => ({ add: x.add.length, same: x.same, clash: x.clash.slice(0, 200), addL: trLim_(x.add, 100), error: x.error || '', rm: (x.rm || []).slice(0, 200), badVat: Object.keys(x.badVat || {}).filter(k => P.blk.some(b => String(b.sid) === k)).map(k => ({ id: +k, label: x.badVat[k] })).slice(0, 200) }); // فقط موردو فواتير هذا الربع
  return { ok: true, tr: 1, q: P.q, exp: X.getName(), inv: P.inv.length, already: P.already.length, done: P.nDone, dup: trLim_(P.dup), nDup: P.dup.length, idClash: trLim_(P.idClash), nIdClash: P.idClash.length,
    warn: trLim_(P.warn), nWarn: P.warn.length, blk: trLim_(P.blk), nBlk: P.blk.length, sup: R(P.sup), prod: R(P.prod), link: R(P.link), missCols: P.missCols };
}
function trCheck_(ss, b) { const q = str_(b.q); if (!/^Q[1-4]-\d{4}$/.test(q)) return { ok: false, tr: 1, error: 'اختر ربع السنة' };
  const X = trExp_(ss), P = trPlan_(ss, X, q); return trPlanOut_(P, X); }

// ---------- مراجعة 18 ديسمبر: سلامة سجل المصاريف قبل الترحيل، ومطابقة الحقول بعد الكتابة وقبل المسح ----------
// الأعمدة التي لا بد منها في ExpensesT (قرار المستخدم 18 ديسمبر: «صلاحية الملفات» = سلامة سجل المصاريف قبل النقل)
const TR_NEED_ = { InvoiceT: ['InvID', 'InvoiceNo', 'SupID', 'InvDate', 'Invamount', 'InvVat'], SuppliersT: ['SupID', 'SupfName', 'VATID'], ProductsT: ['ProductID', 'ProductName'], SupplierProductT: ['SupID', 'ProductID'] };
function trExpOk_(X) {
  const bad = [];
  Object.keys(TR_NEED_).forEach(n => { const T = trTab_(X, n); if (!T.sh) { bad.push('لا توجد ورقة ' + n); return; } if (!T.v.length || !T.h.some(Boolean)) { bad.push('ورقة ' + n + ' بلا صف عناوين'); return; }
    const miss = TR_NEED_[n].filter(c => trC_(T, c) < 0); if (miss.length) bad.push(n + ': ينقص عمود ' + miss.join('، '));
    const seen = {}, dupH = T.h.filter(h => { const k = h.toLowerCase().replace(/\s/g, ''); if (!k) return false; if (seen[k]) return true; seen[k] = 1; return false; }); if (dupH.length) bad.push(n + ': عمود مكرر ' + dupH.join('، ')); });
  if (bad.length) { const e = new Error('سجل المصاريف «' + X.getName() + '» غير سليم، فلم يُنقل شيء: ' + bad.join(' | ') + '. أصلحه ثم أعد المحاولة'); e.code = 'expbad'; throw e; }
}
// الحقول الأساسية لفاتورة في الإقرار (صف d) ومثيلتها في ExpensesT (صف e) بعد الكتابة: ما الذي يختلف؟ (فارغ = مطابقة)
const TR_CMP_ = [['InvoiceNo', 'رقم الفاتورة', 'no'], ['SupID', 'المورد', 'id'], ['InvDate', 'التاريخ', 'd'], ['Invamount', 'المبلغ', 'n'], ['InvVat', 'الضريبة', 'n']];
function trSrcCol_(D, E, n) { const M = trMap_().InvoiceT || {}, own = Object.keys(M).find(x => x.toLowerCase() === n.toLowerCase()), lk = (TR_LOCK_.InvoiceT || []).some(l => l.toLowerCase() === n.toLowerCase());
  return trC_(D, own == null || lk ? n : M[own] || n); }
function trDiff_(D, d, E, e) {
  const nv = v => { if (v === '' || v == null) return null; const x = Number(String(v).replace(/,/g, '')); return isFinite(x) ? Math.round(x * 100) : String(v).trim(); };
  const eq = (k, a, b) => k === 'no' ? invKey_(a) === invKey_(b) : k === 'd' ? dKey_(a) === dKey_(b) : k === 'n' ? nv(a) === nv(b) : refInt_(a) === refInt_(b) || (refInt_(a) == null && refInt_(b) == null);
  const out = []; TR_CMP_.forEach(([n, lbl, k]) => { const ci = trSrcCol_(D, E, n), ce = trC_(E, n); if (ci < 0 || ce < 0) return; if (!eq(k, d[ci], e[ce])) out.push(lbl); }); return out;
}
// إضافة صفوف إلى ورقة في ExpensesT بأسماء الأعمدة (الأعمدة المشتركة فقط). أعمدة المعادلات في آخر صف لا تُكتب، وتُنسخ معادلتها
function trAppend_(T, src, rows, tab) {
  if (!rows.length) return 0;
  const sh = T.sh, lc = Math.max(sh.getLastColumn(), T.h.length), lr = sh.getLastRow(), fx = lr >= 2 ? sh.getRange(lr, 1, 1, lc).getFormulas()[0] : [];
  const fCols = {}; fx.forEach((f, i) => { if (f) fCols[i] = 1; });
  const M = trMap_()[tab || T.name] || {}, lk = TR_LOCK_[tab || T.name] || [];
  const map = T.h.map(n => { if (!n || n === TR_COL) return -1; const k = n.toLowerCase().replace(/\s/g, ''); const own = Object.keys(M).find(x => x.toLowerCase().replace(/\s/g, '') === k);
    if (own == null || lk.some(l => l.toLowerCase() === k)) return trC_(src, n); return M[own] ? trC_(src, M[own]) : -1; }); // ربط الأعمدة: العمود الذي اختاره المستخدم، وإلا نفس الاسم
  const dc = /^invoicet$/i.test(T.name) ? trC_(T, 'InvDate') : -1, asDate = v => { if (v instanceof Date || !/^\d{4}[\/.\-]\d{1,2}[\/.\-]\d{1,2}$/.test(str_(v))) return v; const k = dKey_(v); return new Date(k + 'T00:00:00'); }; // التاريخ النصي يُكتب تاريخًا في ExpensesT
  const out = rows.map(r => T.h.concat(new Array(Math.max(0, lc - T.h.length)).fill('')).map((n, i) => fCols[i] || map[i] < 0 ? '' : i === dc ? asDate(r[map[i]]) : r[map[i]]));
  const r0 = lr + 1, idc = trC_(T, 'InvID');
  // مراجعة 18 ديسمبر: إن أضاف أحد (AppSheet) صفًا منذ قراءة آخر صف، نتوقف بدل أن نكتب فوقه
  SpreadsheetApp.flush(); if (sh.getLastRow() !== lr) { const e = new Error('أُضيف صف جديد في ' + T.name + ' بسجل المصاريف أثناء الترحيل (من AppSheet غالبًا)، فتوقفت الكتابة حتى لا يُكتب فوقه. أعد تشغيل الترحيل: يكمل من حيث توقف'); e.code = 'race'; throw e; }
  if (idc >= 0) sh.getRange(r0, idc + 1, out.length, 1).setNumberFormat('@'); // InvID نص دائمًا
  let i = 0; while (i < lc) { if (fCols[i]) { i++; continue; } let j = i; while (j + 1 < lc && !fCols[j + 1]) j++;
    sh.getRange(r0, i + 1, out.length, j - i + 1).setValues(out.map(r => r.slice(i, j + 1))); i = j + 1; }
  if (lr >= 2) Object.keys(fCols).forEach(cc => { const s = sh.getRange(lr, +cc + 1); if (s.getFormula()) s.copyTo(sh.getRange(r0, +cc + 1, out.length, 1), SpreadsheetApp.CopyPasteType.PASTE_FORMULA, false); });
  const vc = trC_(T, 'VATID'); if (vc >= 0 && T.name === 'SuppliersT') sh.getRange(r0, vc + 1, out.length, 1).setNumberFormat('0');
  // مراجعة 18 ديسمبر: نقرأ ما كُتب خانةً خانة ونقارنه بما أردنا كتابته (أعمدة المعادلات لا تُقارن)
  SpreadsheetApp.flush();
  const back = sh.getRange(r0, 1, out.length, lc).getValues(), same = (a, b) => { if ((a === '' || a == null) && (b === '' || b == null)) return true;
    if (a instanceof Date || b instanceof Date) return dKey_(a) === dKey_(b); const x = Number(a), y = Number(b); if (str_(a) !== '' && str_(b) !== '' && isFinite(x) && isFinite(y)) return Math.abs(x - y) < 0.005; return str_(a).trim().toLowerCase() === str_(b).trim().toLowerCase(); };
  const bad = []; out.forEach((r, i) => r.forEach((v, j) => { if (fCols[j] || bad.length > 5) return; if (!same(v, back[i][j])) bad.push('صف ' + (r0 + i) + ' عمود ' + (T.h[j] || j + 1)); }));
  if (bad.length) { const e = new Error('ما كُتب في ' + T.name + ' بسجل المصاريف لا يطابق الإقرار (' + bad.join('، ') + '). توقف الترحيل'); e.code = 'verify'; throw e; }
  return out.length;
}
function trLogSheet_(ss) { let sh = sheet_(ss, TR_LOG); if (!sh) { sh = ss.insertSheet(TR_LOG); sh.getRange(1, 1, 1, TR_LOG_HEAD.length).setValues([TR_LOG_HEAD]).setFontWeight('bold'); if (sh.setFrozenRows) sh.setFrozenRows(1); if (sh.setRightToLeft) sh.setRightToLeft(true); } return sh; }
function trLog_(ss, J, rows) { if (!rows.length) return; const now = new Date(); trLogSheet_(ss).getRange(trLogSheet_(ss).getLastRow() + 1, 1, rows.length, TR_LOG_HEAD.length).setValues(rows.map(r => [now, J.q, J.by, r[0], String(r[1] == null ? '' : r[1]), r[2] || ''])); }
function trFolder_(ss, X, who) {
  const c = cfgRead_(ss)[TR_CFG_FOLDER] || {}; let f = folderOk_(c.id);
  if (!f) { const par = parentOf_(DriveApp.getFileById(X.getId())) || DriveApp.getRootFolder(); f = subFolder_(par, 'نسخ ExpensesT الاحتياطية').f; cfgWrite_(ss, TR_CFG_FOLDER, f.getId(), f.getName(), f.getUrl(), who); }
  return f;
}
// نسخة كاملة + التحقق: نفس الأوراق بنفس عدد الصفوف والأعمدة، ونفس أول وآخر InvID في InvoiceT
function trBackup_(bk, name, folder) {
  const file = DriveApp.getFileById(bk.getId()).makeCopy(name, folder); SpreadsheetApp.flush();
  const cp = SpreadsheetApp.openById(file.getId()), bad = [], a = bk.getSheets(), b = cp.getSheets();
  if (a.length !== b.length) bad.push('عدد الأوراق ' + a.length + ' / ' + b.length);
  let rows = 0;
  a.forEach(s => { const t = cp.getSheetByName(s.getName()); if (!t) { bad.push('ورقة ' + s.getName() + ' غير موجودة'); return; }
    if (s.getLastRow() !== t.getLastRow() || s.getLastColumn() !== t.getLastColumn()) bad.push(s.getName() + ' (' + s.getLastRow() + '×' + s.getLastColumn() + ' / ' + t.getLastRow() + '×' + t.getLastColumn() + ')');
    if (s.getName() === 'InvoiceT') rows = s.getLastRow() - 1; });
  const ends = sh => { const T = trTab_(sh, 'InvoiceT'), c = trC_(T, 'InvID'); if (c < 0 || T.v.length < 2) return ''; return idS_(T.v[1][c]) + '…' + idS_(T.v[T.v.length - 1][c]); };
  const e1 = ends(bk), e2 = ends(cp); if (e1 !== e2) bad.push('أول وآخر InvID (' + e1 + ' / ' + e2 + ')');
  if (bad.length) { try { file.setTrashed(true); } catch (e) { } const er = new Error('النسخة الاحتياطية من «' + bk.getName() + '» لا تطابق الأصل: ' + bad.join('، ') + '. لم يُنقل شيء، وحُذفت النسخة الناقصة'); er.code = 'backup'; throw er; }
  return { id: file.getId(), name: file.getName(), url: file.getUrl(), sheets: a.length, rows, ends: e1 };
}
function trTrig_(on) {
  const t = ScriptApp.getProjectTriggers().filter(x => x.getHandlerFunction() === 'trRun');
  if (on && !t.length) ScriptApp.newTrigger('trRun').timeBased().everyMinutes(1).create();
  if (!on) t.forEach(x => ScriptApp.deleteTrigger(x));
}
// بدء النقل (داخل القفل، بكلمة مرور الإعدادات): خطة، ثم نسخة احتياطية سليمة، ثم مهمة تعمل في الخلفية
// قرار المستخدم 12 ديسمبر: لا يُقفل ربع (ترحيل ومسح) قبل انتهائه؛ قبل ذلك مراجعة وتعديل فقط
function trQOpen_(q) { const m = /^Q([1-4])-(\d{4})$/.exec(q || ''); if (!m) return false; const tz = Session.getScriptTimeZone(), today = Utilities.formatDate(new Date(), tz, 'yyyy-MM-dd'), mo = +m[1] * 3 + 1, end = mo > 12 ? (+m[2] + 1) + '-01-01' : m[2] + '-' + String(mo).padStart(2, '0') + '-01'; return today < end; }
function trStart_(ss, b, who) {
  const q = str_(b.q); if (!/^Q[1-4]-\d{4}$/.test(q)) return { ok: false, tr: 1, error: 'اختر ربع السنة' };
  if (trQOpen_(q)) return { ok: false, tr: 1, code: 'open', error: 'لا يُقفل ' + q + ' قبل انتهائه: يبقى متاحًا للمراجعة والتعديل حتى آخر يوم فيه' };
  const J0 = trJob_(); if (J0 && J0.st === 'run') return { ok: false, tr: 1, code: 'running', error: 'يوجد نقل جارٍ الآن (' + J0.q + '). انتظر حتى ينتهي', job: trJobOut_(J0) };
  const X = trExp_(ss); trExpOk_(X); const P = trPlan_(ss, X, q);
  const nRef = P.sup.add.length + P.prod.add.length + P.link.add.length;
  if (!P.inv.length && !P.already.length && !nRef && !P.blk.length && !P.sup.rm.length && !P.prod.rm.length) return Object.assign(trPlanOut_(P, X), { ok: false, code: 'nothing', error: 'لا يوجد ما يُنقل في ' + q });
  const sh = P.D.InvoiceT.sh; ensureCol_(sh, P.D.InvoiceT.h, TR_COL); ensureCol_(sh, P.D.InvoiceT.h, TR_NOTE); sh.getRange(2, trC_(P.D.InvoiceT, TR_COL) + 1, Math.max(1, sh.getMaxRows() - 1), 1).setNumberFormat('yyyy-mm-dd hh:mm:ss');
  const stamp = trStamp_(), fold = trFolder_(ss, X, who), bk = trBackup_(X, X.getName() + ' - نسخة قبل النقل ' + stamp, fold);
  // مراجعة 18 ديسمبر: الترحيل يغيّر الإقرار أيضًا (أرقام الموردين/المنتجات، الموقوفة، وقت الترحيل)، فنُسخته قبل أي كتابة
  let bkD; try { bkD = trBackup_(ss, ss.getName() + ' - نسخة قبل النقل ' + stamp, fold); } catch (e) { try { DriveApp.getFileById(bk.id).setTrashed(true); } catch (e2) { } throw e; }
  const J = { id: stamp, q, by: who, at: new Date().toISOString(), exp: { id: X.getId(), name: X.getName() }, bk, bkD, st: 'run', total: P.inv.length + P.already.length, done: 0, cur: '', refs: null,
    nDup: P.dup.length, nIdClash: P.idClash.length, dup: trLim_(P.dup, 40), idClash: trLim_(P.idClash, 40), nBlk: P.blk.length, blk: trLim_(P.blk, 60), rm: [], warn: [], clash: [] };
  trJobSave_(J);
  trLog_(ss, J, [['بدء النقل', '', 'إلى «' + X.getName() + '». النسخة الاحتياطية: «' + bk.name + '» ' + bk.url + ' (' + bk.sheets + ' أوراق، InvoiceT ' + bk.rows + ' صفًا) | نسخة الإقرار: «' + bkD.name + '» ' + bkD.url + ' (InvoiceT ' + bkD.rows + ' صفًا)']]);
  try { trTrig_(true); } catch (e) { J.noTrig = 1; trJobSave_(J); }
  return { ok: true, tr: 1, started: 1, job: trJobOut_(J) };
}
// خطوة نقل (داخل القفل): الموردون والمنتجات والروابط أولًا، ثم الفواتير بالتاريخ دفعات صغيرة، مع التحقق بعد كل دفعة
function trStep_(ss, ms) {
  const J = trJob_(); if (!J || J.st !== 'run') return J;
  const t0 = Date.now();
  try {
    const X = trExp_(ss, J.exp.id), P = trPlan_(ss, X, J.q), E = P.E, D = P.D, log = [];
    if (!J.refs) {
      trRemap_(P, log); trBlock_(P); // تغيير الأرقام في الإقرار إلى أرقام ExpensesT، والفواتير الموقوفة غير معتمدة مع رسالة
      J.rm = [].concat(P.sup.rm.map(a => ({ k: 'مورد', id: a.id, to: a.to, label: a.label })), P.prod.rm.map(a => ({ k: 'منتج', id: a.id, to: a.to, label: a.label }))).slice(0, 60);
      P.blk.forEach(b => log.push(['لم تُرحَّل بسبب خطأ (غير معتمدة)', b.id, b.why]));
      try { supUncache_(ss); } catch (e) { }
      trLinkIds_(P); // ربط بلا رقم: معرّف عشوائي من 8 خانات لا يتكرر في الملفين، ويُكتب في الإقرار أيضًا
      const n = { sup: trAppend_(E.SuppliersT, D.SuppliersT, P.sup.add.map(a => a.r)), prod: trAppend_(E.ProductsT, D.ProductsT, P.prod.add.map(a => a.r)), link: trAppend_(E.SupplierProductT, D.SupplierProductT, P.link.add.map(a => a.r)) };
      J.refs = n; SpreadsheetApp.flush();
      P.sup.add.forEach(a => log.push(['مورد جديد', a.id, a.label])); P.prod.add.forEach(a => log.push(['منتج جديد', a.id, a.label])); P.link.add.forEach(a => log.push(['ربط جديد', a.id, a.label]));
      [['مورد متعارض (لم يُنقل)', P.sup], ['منتج متعارض (لم يُنقل)', P.prod], ['ربط متعارض (لم يُنقل)', P.link]].forEach(([t, R]) => R.clash.forEach(c => log.push([t, c.id, 'في الإقرار: ' + c.here + ' | في ExpensesT: ' + c.there])));
      J.clash = [].concat(P.sup.clash.map(c => Object.assign({ k: 'مورد' }, c)), P.prod.clash.map(c => Object.assign({ k: 'منتج' }, c)), P.link.clash.map(c => Object.assign({ k: 'ربط' }, c))).slice(0, 60);
      J.warn = trLim_(P.warn, 60);
      P.dup.forEach(d => log.push(['مكررة (لم تُنقل)', d.id, d.sup + ' ' + d.vat + ' رقم ' + d.no + ' — ' + (d.twin ? 'مكررة داخل الإقرار مع ' : 'في ExpensesT برقم ') + d.orig]));
      P.idClash.forEach(d => log.push(['InvID مستخدم في ExpensesT (لم تُنقل)', d.id, d.sup + ' رقم ' + d.no + ' — هناك لفاتورة ' + d.orig]));
      P.warn.forEach(w => log.push(['تنبيه: فاتورة تُنقل برقم متعارض', w.id, w.why]));
      trLog_(ss, J, log.splice(0)); trJobSave_(J);
    }
    const tc = trC_(D.InvoiceT, TR_COL) + 1, mark = list => { const now = new Date(), nc = trC_(D.InvoiceT, TR_NOTE), rc = trC_(D.InvoiceT, 'InvRevstatus'); list.forEach(i => { D.InvoiceT.sh.getRange(i.row, tc).setValue(now);
      if (i.fixErr) { if (nc >= 0) D.InvoiceT.sh.getRange(i.row, nc + 1).setValue(''); if (rc >= 0) D.InvoiceT.sh.getRange(i.row, rc + 1).setValue(true); } }); };
    if (tc < 1) throw new Error('لم أجد عمود ' + TR_COL + ' في الإقرار');
    if (P.already.length) { mark(P.already); J.done += P.already.length; P.already.forEach(a => log.push(['موجودة مسبقًا في ExpensesT (عُلّمت منقولة)', a.id, ''])); }
    const ic = trC_(E.InvoiceT, 'InvID') + 1;
    while (P.inv.length && Date.now() - t0 < ms) {
      const chunk = P.inv.splice(0, TR_CHUNK), nc = trC_(D.InvoiceT, TR_NOTE), rc = trC_(D.InvoiceT, 'InvRevstatus');
      chunk.forEach(i => { const r = D.InvoiceT.v[i.row - 1]; if (nc >= 0 && /^⛔/.test(str_(r[nc]))) { if (rc >= 0) r[rc] = true; i.fixErr = 1; } // صُحِّح الخطأ: تُرحَّل معتمدة
        const sc = trC_(D.InvoiceT, 'SupID'), pc2 = trC_(D.InvoiceT, trProdCol_(D.InvoiceT)); if (i.ns != null && sc >= 0) r[sc] = i.ns; if (i.np != null && pc2 >= 0) r[pc2] = i.np; });
      trAppend_(E.InvoiceT, D.InvoiceT, chunk.map(i => D.InvoiceT.v[i.row - 1])); SpreadsheetApp.flush();
      const lr = E.InvoiceT.sh.getLastRow(), got = {}; E.InvoiceT.sh.getRange(Math.max(2, lr - chunk.length - 50), ic, Math.min(lr - 1, chunk.length + 51), 1).getValues().forEach(r => { got[idS_(r[0]).toUpperCase()] = 1; });
      const miss = chunk.filter(i => !got[i.id.toUpperCase()]); if (miss.length) throw new Error('لم أجد بعد الكتابة في ExpensesT: ' + miss.map(i => i.id).join('، '));
      { const lr2 = E.InvoiceT.sh.getLastRow(), lc2 = Math.max(E.InvoiceT.sh.getLastColumn(), 1), r1 = Math.max(2, lr2 - chunk.length - 50), ev = E.InvoiceT.sh.getRange(r1, 1, lr2 - r1 + 1, lc2).getValues(), by = {};
        ev.forEach(r => { by[idS_(r[ic - 1]).toUpperCase()] = r; });
        const dif = chunk.map(i => [i, trDiff_(D.InvoiceT, D.InvoiceT.v[i.row - 1], E.InvoiceT, by[i.id.toUpperCase()] || [])]).filter(x => x[1].length);
        if (dif.length) throw new Error('بعد الكتابة في ExpensesT لا تطابق الإقرار: ' + dif.slice(0, 5).map(([i, f]) => i.id + ' (' + f.join('، ') + ')').join('، ') + '. توقف الترحيل ولم تُعلَّم منقولة'); }
      mark(chunk); SpreadsheetApp.flush(); J.done += chunk.length; J.cur = chunk[chunk.length - 1].id; J.beat = Date.now(); trJobSave_(J);
    }
    if (!P.inv.length) { J.st = 'done'; J.end = new Date().toISOString(); J.cur = ''; try { trDoneAdd_(J.q); } catch (e) { }
      log.push(['اكتمل النقل', J.done, 'فواتير: ' + J.done + '، موردون: ' + J.refs.sup + '، منتجات: ' + J.refs.prod + '، روابط: ' + J.refs.link + '، مكررة لم تُنقل: ' + J.nDup + '، InvID مستخدم: ' + J.nIdClash + '، لم تُرحَّل بسبب خطأ: ' + (J.nBlk || 0) + '، سجلات متعارضة: ' + J.clash.length]);
      try { trTrig_(false); } catch (e) { } }
    trLog_(ss, J, log); J.beat = Date.now(); trJobSave_(J);
  } catch (e) { J.st = 'err'; J.err = String(e && e.message || e); J.end = new Date().toISOString(); trJobSave_(J); try { trLog_(ss, J, [['توقف النقل بخطأ', J.done, J.err]]); } catch (e2) { } try { trTrig_(false); } catch (e2) { } }
  return J;
}
// المؤقت: يكمل النقل في الخلفية حتى لو أُغلق التطبيق (يُترك القفل بين الخطوات حتى لا يتوقف رفع الفواتير)
function trRun() {
  const ss = SpreadsheetApp.getActiveSpreadsheet(), t0 = Date.now(), lock = LockService.getScriptLock();
  while (Date.now() - t0 < 240000) { const J = trJob_(); if (!J || J.st !== 'run') break;
    if (!lock.tryLock(20000)) break; try { trStep_(ss, TR_STEP_MS); } finally { lock.releaseLock(); } Utilities.sleep(500); }
  const J = trJob_(); if (!J || J.st !== 'run') { try { trTrig_(false); } catch (e) { } }
}
function trStop_(ss, who) { const J = trJob_(); if (!J || J.st !== 'run') return { ok: true, tr: 1, job: trJobOut_(J) };
  J.st = 'stopped'; J.end = new Date().toISOString(); trJobSave_(J); try { trTrig_(false); } catch (e) { } trLog_(ss, J, [['أوقف النقل', J.done, 'أوقفه ' + who + ' بعد ' + J.done + ' من ' + J.total]]); return { ok: true, tr: 1, job: trJobOut_(J) }; }
// مسح المنقولة من الإقرار (يدوي فقط، بكلمة مرور الإعدادات ورمز الحذف): فقط صفوف InvoiceT التي لها TransferredAt ووُجد InvID لها الآن في ExpensesT
function trClear_(ss, b, who) {
  if (!b.dry && !bdOk_(b.code)) return { ok: false, tr: 1, code: 'code', error: 'رمز المسح غير صحيح' };
  const J = trJob_(); if (J && J.st === 'run') return { ok: false, tr: 1, error: 'يوجد نقل جارٍ الآن. انتظر حتى ينتهي' };
  const X = trExp_(ss), D = trTab_(ss, 'InvoiceT'), E = trTab_(X, 'InvoiceT'), ct = trC_(D, TR_COL), ci = trC_(D, 'InvID'), ce = trC_(E, 'InvID');
  if (ct < 0) return { ok: true, tr: 1, cleared: 0, kept: 0, msg: 'لا توجد فواتير منقولة' };
  const have = {}; E.v.slice(1).forEach(r => { const id = idS_(r[ce]); if (idOk_(id) && !have[id.toUpperCase()]) have[id.toUpperCase()] = r; });
  // مراجعة 18 ديسمبر: لا تُمسح فاتورة إلا إن طابقت حقولها الأساسية (رقم الفاتورة، المورد، التاريخ، المبلغ، الضريبة) صفها في ExpensesT
  const rows = [], kept = [], diff = []; D.v.slice(1).forEach((r, k) => { if (!str_(r[ct])) return; const id = idS_(r[ci]), e = idOk_(id) && have[id.toUpperCase()];
    if (!e) { kept.push(id); return; } const f = trDiff_(D, r, E, e); if (f.length) { diff.push({ id, f }); return; } rows.push(k + 2); });
  if (b.dry) return { ok: true, tr: 1, dry: 1, n: rows.length, kept, diff };
  if (!rows.length) return { ok: true, tr: 1, cleared: 0, kept, diff };
  if (b.n != null && +b.n !== rows.length) return { ok: false, tr: 1, code: 'changed', error: 'تغيّر العدد منذ فتح النافذة (' + rows.length + ' الآن). أعد المحاولة', n: rows.length };
  const bk = trBackup_(ss, ss.getName() + ' - قبل مسح المنقولة ' + trStamp_(), trFolder_(ss, X, who)); // نسخة من الإقرار قبل المسح
  const delRows = (sh, rs) => { rs.sort((a, b) => a - b); for (let i = rs.length - 1; i >= 0;) { let j = i; while (j > 0 && rs[j - 1] === rs[j] - 1) j--; sh.deleteRows(rs[j], rs[i] - rs[j] + 1); i = j - 1; } };
  const flIds = [], flQs = {}, cd0 = trC_(D, 'InvDate'); rows.forEach(n => { const r = D.v[n - 1]; flIds.push(idS_(r[ci])); const q = cd0 >= 0 ? qName_(dKey_(r[cd0])) : ''; if (q) flQs[q] = 1; });
  delRows(D.sh, rows);
  flClose_(ss, flIds, Object.keys(flQs)); // 🗂 سجل الملفات: «مُرحَّلة» + تنظيف المحذوفة والمُرحَّلة القديمة
  // قرار المستخدم 11 ديسمبر: صفوف الموردين والمنتجات والربط في الإقرار التي صارت موجودة في سجلات المشاريع بنفس الرقم والرقم الضريبي/الاسم/الزوج تُحذف أيضًا (القوائم من ExpensesT)
  const refDel = {}; try { const R = refX_(ss, { live: 1 }); if (R.live && R.t) ['SuppliersT', 'ProductsT', 'SupplierProductT'].forEach(n => { const sh = sheet_(ss, n); if (!sh) return;
    const v = refVals_(ss, n, R), h = v.length ? v[0].map(str_) : [], rc = hIdx_(h, '__row'); if (rc < 0) return; const keep = {}; v.slice(1).forEach(r => { if (r[rc]) keep[r[rc]] = 1; });
    const L = values_(sh), old = []; L.slice(1).forEach((r, i) => { if (r.some(x => x !== '' && x != null) && !keep[i + 2]) old.push(i + 2); });
    if (old.length) { delRows(sh, old); refDel[n] = old.length; } }); refXUncache_(); supUncache_(ss); } catch (e) { refDel.err = String(e && e.message || e); }
  const refTxt = Object.keys(refDel).filter(k => k !== 'err').map(k => k + ' ' + refDel[k]).join('، ');
  trLog_(ss, { q: '', by: who }, [['مسح المنقولة من الإقرار', rows.length, (refTxt ? 'وحُذف من الأوراق المرجعية ما صار في سجلات المشاريع: ' + refTxt + ' | ' : '') + 'نسخة الإقرار قبل المسح: «' + bk.name + '» ' + bk.url + (kept.length ? ' | بقيت ' + kept.length + ' لم أجدها في ExpensesT: ' + kept.slice(0, 30).join('، ') : '')]]);
  if (diff.length) try { trLog_(ss, { q: '', by: who }, [['لم تُمسح: لا تطابق ExpensesT', diff.length, diff.slice(0, 40).map(o => o.id + ' (' + o.f.join('، ') + ')').join('، ')]]); } catch (e) { }
  return { ok: true, tr: 1, cleared: rows.length, kept, diff, refDel, bk: { name: bk.name, url: bk.url } };
}
// ---------- 🧹 مسح سجلات من الإقرار (قرار المستخدم 12 ديسمبر): قائمة كل الفواتير مع حالة ترحيلها الآن في ExpensesT، والمستخدم يختار ما يُمسح ----------
// st: ok = عليها وقت ترحيل وموجودة الآن في ExpensesT؛ mid = عليها وقت ترحيل لكنها غير موجودة في ExpensesT (تُعامل كغير مُرحَّلة)؛ no = لم تُرحَّل
function trDelRows_(ss, X) {
  const D = trTab_(ss, 'InvoiceT'), E = trTab_(X, 'InvoiceT'), ct = trC_(D, TR_COL), ci = trC_(D, 'InvID'), ce = trC_(E, 'InvID');
  if (ci < 0) throw new Error('لا يوجد عمود InvID في InvoiceT بالإقرار');
  const have = {}; if (ce >= 0) E.v.slice(1).forEach(r => { const id = idS_(r[ce]); if (idOk_(id) && !have[id.toUpperCase()]) have[id.toUpperCase()] = r; });
  const cs = trC_(D, 'SupID'), cn = trC_(D, 'InvoiceNo'), cd = trC_(D, 'InvDate'), ca = trC_(D, 'Invamount'), tz = Session.getScriptTimeZone();
  const names = {}, vats = {}; try { const v = refVals_(ss, 'SuppliersT'), h = v.length ? v[0].map(str_) : [], a = h.indexOf('SupID'), n = h.indexOf('SupfName'), vi = hIdx_(h, 'VATID'); if (a >= 0 && n >= 0) v.slice(1).forEach(r => { const k = str_(r[a]); if (names[k] === undefined) { names[k] = str_(r[n]); vats[k] = vi >= 0 ? vatKey_(r[vi]) : null; } }); } catch (e) { }
  // التكرار (طلب المستخدم 12 ديسمبر): نفس الرقم الضريبي القصير للمورد + نفس رقم الفاتورة، في ExpensesT برقم InvID آخر، أو مكررة داخل الإقرار
  const eSup = {}; try { const t = trTab_(X, 'SuppliersT'), a = trC_(t, 'SupID'), vi = trC_(t, 'VATID'); if (a >= 0 && vi >= 0) t.v.slice(1).forEach(r => { const k = str_(r[a]); if (k && eSup[k] === undefined) eSup[k] = vatKey_(r[vi]); }); } catch (e) { }
  const key = (T, r, vm) => { const vc = trC_(T, 'VATID'), sc = trC_(T, 'SupID'), nc = trC_(T, 'InvoiceNo'); if (nc < 0) return ''; const no = invKey_(r[nc]); if (!no) return '';
    let v = vc >= 0 ? vatKey_(r[vc]) : null; const s = sc >= 0 ? str_(r[sc]) : ''; if (v == null && s) v = vm[s] != null ? vm[s] : null; return v != null ? 'v' + v + '|' + no : s ? 's' + s + '|' + no : ''; };
  const eKey = {}; if (ce >= 0) E.v.slice(1).forEach(r => { const id = idS_(r[ce]), k = key(E, r, eSup); if (k && idOk_(id)) (eKey[k] = eKey[k] || []).push(id); });
  const out = [], dKey = {}; D.v.slice(1).forEach((r, k) => { const id = idS_(r[ci]); if (!id && !r.some(x => x !== '' && x != null)) return;
    const moved = ct >= 0 && !!str_(r[ct]), eRow = idOk_(id) && have[id.toUpperCase()], dif = moved && eRow ? trDiff_(D, r, E, eRow) : [], inX = !!eRow && !dif.length, dv = cd >= 0 ? r[cd] : '', kk = key(D, r, Object.assign({}, eSup, vats));
    const dupX = kk && eKey[kk] ? eKey[kk].filter(x => x.toUpperCase() !== id.toUpperCase()) : [];
    const o = { row: k + 2, id, sup: cs >= 0 ? (names[str_(r[cs])] || str_(r[cs])) : '', no: cn >= 0 ? str_(r[cn]) : '', date: dv instanceof Date ? Utilities.formatDate(dv, tz, 'yyyy-MM-dd') : str_(dv), amt: ca >= 0 ? str_(r[ca]) : '', st: moved && inX ? 'ok' : moved ? 'mid' : 'no', diff: dif, dupX: dupX.slice(0, 5), twin: [] };
    if (kk) { (dKey[kk] = dKey[kk] || []).push(o); } out.push(o); });
  Object.keys(dKey).forEach(k => { const g = dKey[k]; if (g.length > 1) g.forEach(o => { o.twin = g.filter(x => x !== o).map(x => x.id).slice(0, 5); }); });
  return { D, rows: out };
}
// رمز الحالة عند InvID في تبويب الإقرار (قرار المستخدم 12 ديسمبر): up = مرفوعة مسبقًا، dx = مكررة في ExpensesT، no = لم تُرفع وغير مكررة. قراءة فقط
const trK_ = o => o.st === 'ok' ? 'up' : o.dupX.length ? 'dx' : 'no';
function trSt_(ss) { const X = trExp_(ss), R = trDelRows_(ss, X), st = {}; R.rows.forEach(o => { if (o.id) st[o.id] = trK_(o); }); return { ok: true, tr: 1, st, at: new Date().toISOString() }; }
function trList_(ss) {
  const X = trExp_(ss), R = trDelRows_(ss, X);
  return { ok: true, tr: 1, list: 1, exp: X.getName(), rows: R.rows.map(o => ({ id: o.id, sup: o.sup, no: o.no, date: o.date, amt: o.amt, st: o.st, diff: o.diff, dupX: o.dupX, twin: o.twin })) };
}
function trDel_(ss, b, who) {
  if (!bdOk_(b.code)) return { ok: false, tr: 1, code: 'code', error: 'رمز المسح غير صحيح' };
  const J = trJob_(); if (J && J.st === 'run') return { ok: false, tr: 1, error: 'يوجد ترحيل جارٍ الآن. انتظر حتى ينتهي' };
  const want = {}; (b.ids || []).forEach(x => { const k = idS_(x).toUpperCase(); if (k) want[k] = 1; }); if (!Object.keys(want).length) return { ok: false, tr: 1, error: 'لم تُختر أي فاتورة' };
  const X = trExp_(ss), R = trDelRows_(ss, X), pick = R.rows.filter(o => o.id && want[o.id.toUpperCase()]);
  const bad = pick.filter(o => o.st !== 'ok' && !o.dupX.length); // تُفحص الحالة من جديد لحظة المسح؛ المكررة الموجودة في ExpensesT برقم آخر لا تحتاج تأكيدًا
  if (bad.length && !b.ack) return { ok: false, tr: 1, code: 'ack', error: bad.length + ' من المختارة لم تُرحَّل إلى ExpensesT. أكّد أنك تريد مسحها', bad: bad.map(o => o.id) };
  if (!pick.length) return { ok: true, tr: 1, cleared: 0 };
  const bk = trBackup_(ss, ss.getName() + ' - قبل مسح سجلات ' + trStamp_(), trFolder_(ss, X, who)); // نسخة كاملة من الإقرار قبل المسح
  const delRows = (sh, rs) => { rs.sort((a, b) => a - b); for (let i = rs.length - 1; i >= 0;) { let j = i; while (j > 0 && rs[j - 1] === rs[j] - 1) j--; sh.deleteRows(rs[j], rs[i] - rs[j] + 1); i = j - 1; } };
  delRows(R.D.sh, pick.map(o => o.row));
  flMark_(ss, pick.map(o => ({ invId: o.id, st: o.st === 'ok' ? 'moved' : 'deleted', note: o.st === 'ok' ? 'رُحِّلت ثم مُسحت من الإقرار' : 'مُسحت من الإقرار (🧹 مسح سجلات)' }))); // 🗂 سجل الملفات
  let det = 0; try { const sh = sheet_(ss, DET_SHEET); if (sh) { const ids = {}; pick.forEach(o => ids[o.id.toUpperCase()] = 1); const v = values_(sh), rs = []; v.slice(1).forEach((r, i) => { const k = idS_(r[DC.inv]).toUpperCase(); if (k && ids[k]) rs.push(i + 2); }); if (rs.length) { delRows(sh, rs); det = rs.length; } } } catch (e) { }
  // كما في مسح المُرحَّلة: صفوف الموردين والمنتجات والربط في الإقرار التي صارت موجودة في ExpensesT تُحذف؛ الجديد 🆕 الذي لم يُرحَّل يبقى
  const refDel = {}; try { const RX = refX_(ss, { live: 1 }); if (RX.live && RX.t) ['SuppliersT', 'ProductsT', 'SupplierProductT'].forEach(n => { const sh = sheet_(ss, n); if (!sh) return;
    const v = refVals_(ss, n, RX), h = v.length ? v[0].map(str_) : [], rc = hIdx_(h, '__row'); if (rc < 0) return; const keep = {}; v.slice(1).forEach(r => { if (r[rc]) keep[r[rc]] = 1; });
    const L = values_(sh), old = []; L.slice(1).forEach((r, i) => { if (r.some(x => x !== '' && x != null) && !keep[i + 2]) old.push(i + 2); });
    if (old.length) { delRows(sh, old); refDel[n] = old.length; } }); refXUncache_(); supUncache_(ss); } catch (e) { refDel.err = String(e && e.message || e); }
  try { trLog_(ss, { q: '', by: who }, [['مسح سجلات من الإقرار', pick.length, (bad.length ? 'منها ' + bad.length + ' لم تُرحَّل (بتأكيد المستخدم): ' + bad.map(o => o.id).slice(0, 60).join('، ') + ' | ' : '') + 'تفاصيل الفواتير ' + det + ' | نسخة الإقرار قبل المسح: «' + bk.name + '» ' + bk.url]]); } catch (e) { }
  return { ok: true, tr: 1, cleared: pick.length, notMoved: bad.length, det, refDel, bk: { name: bk.name, url: bk.url } };
}
const trLocked_ = (h, r) => { const c = hIdx_(h, TR_COL); return c >= 0 && !!str_(r[c]); };
const TR_LOCK_MSG_ = 'هذه الفاتورة رُحِّلت إلى سجلات المشاريع (ExpensesT)، فلا تُعدَّل من التطبيق. عدّلها في سجلات المشاريع';
function trIsMoved_(T, id) { const sh = sheet_(T, 'InvoiceT'), v = values_(sh); if (!v.length) return false; const h = v[0].map(str_), ci = hIdx_(h, 'InvID'); if (ci < 0 || hIdx_(h, TR_COL) < 0) return false;
  const r = v.find((x, i) => i > 0 && idEq_(x[ci], id)); return !!r && trLocked_(h, r); }

// ---------- ربط الأعمدة للترحيل (قرار المستخدم 11 ديسمبر): لكل عمود في ExpensesT يُختار عمود الإقرار الذي يُكتب فيه ----------
// لا يغيّر عناوين الأعمدة ولا ترتيبها في أي من الملفين. الافتراضي: العمود الذي له نفس الاسم. يُحفظ في خصائص السكربت (واحد لكل الأجهزة)
const TR_MAP = 'TR_MAP';
const TR_LOCK_ = { InvoiceT: ['InvID', 'InvoiceNo', 'SupID', 'InvDate'], SuppliersT: ['SupID', 'SupfName', 'VATID'], ProductsT: ['ProductID', 'ProductName'], SupplierProductT: ['SupID', 'ProductID', 'ID'] };
function trMap_() { try { return JSON.parse(PropertiesService.getScriptProperties().getProperty(TR_MAP) || '{}') || {}; } catch (e) { return {}; } }
// أعمدة الإقرار المستخدمة في الترحيل (بالأحرف الصغيرة)
function trUsed_(tab, eh, dh) { const M = trMap_()[tab] || {}, lk = (TR_LOCK_[tab] || []).map(x => x.toLowerCase()), used = {}, dl = dh.map(h => h.toLowerCase());
  eh.forEach(n => { if (!n) return; const k = n.toLowerCase(), own = Object.keys(M).find(x => x.toLowerCase() === k); const src = own == null || lk.indexOf(k) >= 0 ? n : M[own]; if (src && dl.indexOf(String(src).toLowerCase()) >= 0) used[String(src).toLowerCase()] = 1; });
  return used; }
// روابط بلا رقم (ID): تأخذ معرّفًا عشوائيًا من 8 خانات لا يتكرر في الملفين (قرار المستخدم 12 ديسمبر)، ويُكتب في صف الإقرار قبل الإضافة إلى ExpensesT
function trLinkIds_(P) {
  const d = P.D.SupplierProductT, e = P.E.SupplierProductT, di = trC_(d, 'ID'), ei = trC_(e, 'ID'); if (di < 0 || ei < 0) return;
  const todo = P.link.add.filter(a => a.noId); if (!todo.length) return;
  const taken = new Set(); d.v.slice(1).forEach(r => { const k = refInt_(r[di]); if (k != null) taken.add(k); }); e.v.slice(1).forEach(r => { const k = refInt_(r[ei]); if (k != null) taken.add(k); });
  todo.forEach(a => { const mx = uidNew_(taken); a.r[di] = mx; uidFmt_(d.sh, a.row, di); d.sh.getRange(a.row, di + 1).setValue(mx); a.id = mx; a.label = a.label.replace(' (بلا رقم: يأخذ رقمًا جديدًا)', ' (رقم جديد ' + mx + ')'); });
  SpreadsheetApp.flush();
}
// قراءة فقط: أعمدة الملفين في الأوراق الأربع + الربط المحفوظ + مثال من أول صف في الإقرار
function trMapGet_(ss) {
  const X = trExp_(ss), M = trMap_(), tabs = TR_TABS.map(n => { const D = trTab_(ss, n), E = trTab_(X, n), lk = TR_LOCK_[n] || [];
    const tz = Session.getScriptTimeZone(), show = v => v instanceof Date ? Utilities.formatDate(v, tz, 'yyyy-MM-dd') : str_(v).slice(0, 60);
    const ex = D.v.length > 1 ? D.v[D.v.length - 1] : [];
    const sample = {}; D.h.forEach((h, i) => { if (h) sample[h] = show(ex[i]); });
    const own = M[n] || {}, cols = E.h.map((h, i) => { if (!h) return { t: '', i, blank: 1 }; const k = h.toLowerCase(), o = Object.keys(own).find(x => x.toLowerCase() === k), locked = lk.some(l => l.toLowerCase() === k);
      const di = trC_(D, h); return { t: h, i, locked, src: locked || o == null ? (di >= 0 ? D.h[di] : '') : own[o] || '', set: !locked && o != null }; });
    return { name: n, exp: E.h, decl: D.h.filter(h => h && h !== TR_COL), cols, sample, noSheet: !E.sh || !D.sh }; });
  return { ok: true, tr: 1, map: 1, exp: X.getName(), tabs, saved: !!PropertiesService.getScriptProperties().getProperty(TR_MAP) }; // saved: الربط حُفظ مرة على الأقل (الترحيل التلقائي يتخطى الخطوة)
}
function trMapSet_(ss, b, who) {
  const X = trExp_(ss), all = trMap_(), put = b.map || {}, bad = [];
  Object.keys(put).forEach(n => { if (TR_TABS.indexOf(n) < 0) return; const D = trTab_(ss, n), E = trTab_(X, n), lk = (TR_LOCK_[n] || []).map(x => x.toLowerCase()), m = {};
    Object.keys(put[n] || {}).forEach(t => { const tk = String(t).toLowerCase(); if (lk.indexOf(tk) >= 0) return; if (trC_(E, t) < 0) { bad.push(n + ': ' + t + ' ليس في ExpensesT'); return; }
      const sv = str_(put[n][t]); if (sv && (sv === TR_COL || trC_(D, sv) < 0)) { bad.push(n + ': ' + sv + ' ليس في الإقرار'); return; }
      if (sv.toLowerCase() !== tk) m[t] = sv; }); // يُحفظ فقط ما يخالف «نفس الاسم»
    all[n] = m; });
  if (bad.length) return { ok: false, tr: 1, error: 'لم يُحفظ الربط: ' + bad.join('، ') };
  PropertiesService.getScriptProperties().setProperty(TR_MAP, JSON.stringify(all));
  try { trLog_(ss, { q: '', by: who }, [['حفظ ربط الأعمدة', '', JSON.stringify(all).slice(0, 4000)]]); } catch (e) { }
  return trMapGet_(ss);
}
