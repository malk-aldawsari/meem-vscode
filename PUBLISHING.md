# نشر الإضافة

التوزيع الآن من موقعنا عبر إصدارات GitHub، لا من المتجر. الرابط الذي يوضع في الموقع ثابت لا يتغير بين الإصدارات:

- https://github.com/Malk-Aldawsari/meem-vscode/releases/latest/download/meem.vsix
- https://github.com/Malk-Aldawsari/meem-vscode/releases/latest/download/meem.vsix.sha256

## خطوات كل إصدار

1. حدّث `version` في `package.json` (`npm version X.Y.Z --no-git-tag-version`) و`CHANGELOG.md`.
2. إن تغيّرت اللغة: `MEEM=/path/to/meem npm run generate-grammar` ثم راجع الفرق.
3. شغّل الاختبارات في الحاوية (README ← Development)، ثم أودِع.
4. `npm run package` يبني أربعة ملفات: `meem-X.Y.Z.vsix` و`meem.vsix` (نسخة مطابقة باسم ثابت)، ولكل منهما `.sha256`.
5. ادفع الوسم وأنشئ الإصدار **بالملفات الأربعة كلها**:
   ```sh
   git tag -a vX.Y.Z -m "Meem for VS Code X.Y.Z" && git push origin master vX.Y.Z
   gh release create vX.Y.Z --verify-tag --title "Meem for VS Code X.Y.Z" --notes-file notes.md \
     meem-X.Y.Z.vsix meem-X.Y.Z.vsix.sha256 meem.vsix meem.vsix.sha256
   ```
   **لا تنسَ `meem.vsix` و`meem.vsix.sha256`**: بدونهما ينكسر رابط الموقع، ولا يصل التحديث الذاتي إلى أحد.
   ولا تجعله prerelease ولا draft، فالرابط الثابت والتحديث الذاتي يقرآن «latest» وحده.
6. تحقق من الرابط الثابت (بعد دقيقتين من النشر: GitHub يخزّن «latest» مؤقتاً نحو دقيقة، فقد يعطي قبلها 404 أو الإصدار السابق):
   ```sh
   curl -fLO https://github.com/Malk-Aldawsari/meem-vscode/releases/latest/download/meem.vsix
   curl -fLO https://github.com/Malk-Aldawsari/meem-vscode/releases/latest/download/meem.vsix.sha256
   sha256sum -c meem.vsix.sha256
   ```
   ثم اختبار ترقية المجمّع من إصدار قديم: `MEEM_TEST_PART=installed MEEM_TEST_UPGRADE_FROM=/path/meem-0.19.2-linux-x86_64`،
   واختبار تحديث نسخة قديمة من GitHub نفسه: `MEEM_TEST_PART=installed MEEM_TEST_GITHUB=1` في الحاوية.

## إصدارات المجمّع: ما يُثبَّت تلقائياً وما يُسأل عنه

قبل 1.0: تغيّر الرقم الأوسط كاسر (تسأل الإضافة المستخدم مرة)، وتغيّر الأخير آمن (يُثبَّت تلقائياً). ومن 1.0 الكاسر تغيّر الرقم الأول.
لتغيير ذلك في إصدار بعينه ضع في ملاحظاته على GitHub أحد السطرين كما هو (لا يظهر في الصفحة)، والمقارنة بالإصدار الذي قبله:

```html
<!-- meem:breaking -->
<!-- meem:compatible -->
```

وفي الإصدار الذي يصلح خللاً يمس أمان البرامج ضع هذا السطر أيضاً:

```html
<!-- meem:safety -->
```

فيقول السؤال «includes safety fixes» ما دام هذا الإصدار أحدث من نسخة المستخدم. و0.22.1 مسجّل كذلك في `src/breaking.ts`.

- إن وُجد الاثنان فهو كاسر. و0.22.1 كاسر دائماً، مسجّل في `src/breaking.ts`.
- دليل الترحيل يُفتح حين تذكر ملاحظات الإصدار الكاسر اسم ملفه، وإلا فُتحت صفحة الإصدار الأحدث. ويُفتح من وسم الإصدار الأحدث نفسه، فيجب أن يكون الملف فيه بهذا الاسم: `docs/handbook/migration/0.22-to-0.23.md`،
  أو `0.23-to-0.23.1.md` لإصدار كاسر داخل السلسلة نفسها. وإن كان بين المستخدم والأحدث أكثر من دليل فُتح المجلد كله.

## المتجران (لاحقاً، إن أردت)

النشر فيهما يحتاج حسابيك ورموزهما، فلا يُنفَّذ آلياً من هنا. اسم الناشر في `package.json` هو `meemlang`؛ إن اخترت اسماً آخر
فغيّر حقل `publisher` وأعد البناء قبل النشر، لأن معرّف الإضافة يصير `<الناشر>.meem`. من يثبّتها من متجر لا يعمل عنده التحديث الذاتي.

## 1) VS Code Marketplace

1. **أنشئ الناشر** (مرة واحدة): ادخل https://marketplace.visualstudio.com/manage بحساب Microsoft، ثم «Create publisher»:
   - ID: `meemlang` (لا يتغير بعد إنشائه)، والاسم الظاهر: `Meem`.
2. **أنشئ رمز وصول (PAT)** من Azure DevOps (https://dev.azure.com ← User settings ← Personal access tokens ← New Token):
   - Organization: **All accessible organizations** (إن اخترت منظمة واحدة رفض vsce الرمز).
   - Scopes: Custom defined ← **Marketplace ← Manage**.
   - مدته قصيرة إن شئت (30 يوماً مثلاً)، واحفظه في مدير كلمات المرور لا في ملف داخل المستودع.
3. **انشر الملف المبني نفسه** (بلا إعادة بناء، فيطابق المرفق بإصدار GitHub):
   ```sh
   cd meem-vscode
   npx vsce login meemlang            # يسأل عن الرمز
   npx vsce publish --packagePath meem-X.Y.Z.vsix
   ```
   أو بلا تسجيل دخول محفوظ: `VSCE_PAT=<الرمز> npx vsce publish --packagePath meem-X.Y.Z.vsix`
4. **تحقق**: تظهر بعد دقائق على https://marketplace.visualstudio.com/items?itemName=meemlang.meem
   (يمر الملف أولاً بفحص آلي للبرمجيات الخبيثة؛ قد يأخذ حتى ساعة).

بديل يدوي: في صفحة الناشر «New extension ← Visual Studio Code» وارفع `meem-X.Y.Z.vsix`.

## 2) Open VSX (لـVSCodium وGitpod وغيرهما)

1. **سجّل الدخول** في https://open-vsx.org بحساب GitHub (Log in with GitHub).
2. **وقّع اتفاقية الناشر**: الملف الشخصي (Profile) ← «Publisher Agreement» ← اربطه بحساب Eclipse ووقّع. بلا توقيع يُرفض النشر.
3. **أنشئ رمز وصول**: Settings ← Access Tokens ← Generate New Token.
4. **أنشئ مساحة الاسم** (مرة واحدة)، ثم انشر:
   ```sh
   npx ovsx create-namespace meemlang -p <الرمز>
   npx ovsx publish meem-X.Y.Z.vsix -p <الرمز>
   ```
5. **اطلب توثيق مساحة الاسم** (اختياري، ويزيل تحذير «unverified»): افتح طلباً في
   https://github.com/EclipseFdn/open-vsx.org/issues بعنوان «Claim namespace meemlang»، واذكر أن الناشر
   صاحب المستودع https://github.com/Malk-Aldawsari/meem-vscode.
6. **تحقق**: https://open-vsx.org/extension/meemlang/meem

## 3) الإصدارات القادمة في المتجرين

بعد خطوات الإصدار أعلاه:

```sh
npx vsce publish --packagePath meem-X.Y.Z.vsix
npx ovsx publish meem-X.Y.Z.vsix -p <رمز Open VSX>
```

## ملاحظات

- لا تودِع أي رمز في المستودع؛ والمستودع عام.
- `vsce` يحوّل الروابط النسبية للصور في README إلى روابط GitHub (`raw/HEAD/...`)، فالصور تظهر في المتجر ما دام المستودع عاماً
  والصور في الفرع الافتراضي.
- رخصة الإضافة Apache-2.0، والاسم والشعار علامتان تجاريتان (TRADEMARKS.md)؛ المتجران لا يطلبان شيئاً إضافياً لذلك.
