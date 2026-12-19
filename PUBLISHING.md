# نشر الإضافة

الإضافة مبنية ومختبرة، وملف `meem-0.1.0.vsix` مرفق بإصدار GitHub `v0.1.0`. بقي نشرها في المتجرين، وهذا يحتاج حسابيك
ورموزهما، فلا يُنفَّذ آلياً من هنا. اسم الناشر في `package.json` هو `meemlang`؛ إن اخترت اسماً آخر فغيّر حقل `publisher`
وأعد البناء (`npm run package`) قبل النشر، لأن معرّف الإضافة يصير `<الناشر>.meem`.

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
   npx vsce publish --packagePath meem-0.1.0.vsix
   ```
   أو بلا تسجيل دخول محفوظ: `VSCE_PAT=<الرمز> npx vsce publish --packagePath meem-0.1.0.vsix`
4. **تحقق**: تظهر بعد دقائق على https://marketplace.visualstudio.com/items?itemName=meemlang.meem
   (يمر الملف أولاً بفحص آلي للبرمجيات الخبيثة؛ قد يأخذ حتى ساعة).

بديل يدوي: في صفحة الناشر «New extension ← Visual Studio Code» وارفع `meem-0.1.0.vsix`.

## 2) Open VSX (لـVSCodium وGitpod وغيرهما)

1. **سجّل الدخول** في https://open-vsx.org بحساب GitHub (Log in with GitHub).
2. **وقّع اتفاقية الناشر**: الملف الشخصي (Profile) ← «Publisher Agreement» ← اربطه بحساب Eclipse ووقّع. بلا توقيع يُرفض النشر.
3. **أنشئ رمز وصول**: Settings ← Access Tokens ← Generate New Token.
4. **أنشئ مساحة الاسم** (مرة واحدة)، ثم انشر:
   ```sh
   npx ovsx create-namespace meemlang -p <الرمز>
   npx ovsx publish meem-0.1.0.vsix -p <الرمز>
   ```
5. **اطلب توثيق مساحة الاسم** (اختياري، ويزيل تحذير «unverified»): افتح طلباً في
   https://github.com/EclipseFdn/open-vsx.org/issues بعنوان «Claim namespace meemlang»، واذكر أن الناشر
   صاحب المستودع https://github.com/Malk-Aldawsari/meem-vscode.
6. **تحقق**: https://open-vsx.org/extension/meemlang/meem

## 3) الإصدارات القادمة

1. حدّث `version` في `package.json` و`CHANGELOG.md`، وعدّل اسم الملف في سكربت `package` إن لزم.
2. إن تغيرت الكلمات المحجوزة في المجمّع: `MEEM=/path/to/meem npm run generate-grammar` ثم راجع الفرق.
3. الاختبارات في الحاوية (README ← Development) ثم `npm run package`.
4. وسم `vX.Y.Z` وإصدار GitHub بالملف، ثم الأمران:
   ```sh
   npx vsce publish --packagePath meem-X.Y.Z.vsix
   npx ovsx publish meem-X.Y.Z.vsix -p <رمز Open VSX>
   ```

## ملاحظات

- لا تودِع أي رمز في المستودع؛ والمستودع عام.
- `vsce` يحوّل الروابط النسبية للصور في README إلى روابط GitHub (`raw/HEAD/...`)، فالصور تظهر في المتجر ما دام المستودع عاماً
  والصور في الفرع الافتراضي.
- رخصة الإضافة Apache-2.0، والاسم والشعار علامتان تجاريتان (TRADEMARKS.md)؛ المتجران لا يطلبان شيئاً إضافياً لذلك.
