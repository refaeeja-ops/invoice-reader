#!/bin/sh
# فحص دليل المساعدة قبل كل إصدار (يُشغَّل من bump.sh). يتوقف عند أي خطأ.
cd "$(dirname "$0")/.." || exit 1
python3 - <<'P' || exit 1
import re,sys,subprocess,tempfile
s=open('help/index.html',encoding='utf-8').read()
bad=0
for i,js in enumerate(re.findall(r'<script[^>]*>(.*?)</script>',s,re.S)):
    f=tempfile.NamedTemporaryFile('w',suffix='.js',delete=False,encoding='utf-8'); f.write(js); f.close()
    r=subprocess.run(['node','--check',f.name],capture_output=True,text=True)
    if r.returncode: print('✗ help/index.html: خطأ JavaScript في السكربت',i+1); print(r.stderr[:1500]); bad=1
for w in ['AppSheet','المحظورات','ممنوع']:
    if w in s: print('✗ help/index.html: كلمة غير مسموحة في الدليل:',w); bad=1
for img in set(re.findall(r"F\('([\w-]+)'",s)):
    import os
    if not os.path.exists(f'help/img/{img}.jpg'): print('✗ صورة مفقودة: help/img/'+img+'.jpg'); bad=1
sys.exit(bad)
P
# تذكير: تغيّر التطبيق ولم يتغير الدليل
if git diff --quiet HEAD -- help/index.html && ! git diff --quiet HEAD -- simple.js index.html app.js scan-ui.js split.js; then
  echo "⚠ تغيّر التطبيق ولم يتغير دليل المساعدة (help/index.html). حدّث الدليل إن تغيّر شيء يراه المستخدم."
fi
echo "✓ دليل المساعدة سليم"
