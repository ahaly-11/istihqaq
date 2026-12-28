# Contributing / المساهمة

## العربية

شكرًا لاهتمامك بتطوير «استحقاق».

ابدأ بـ [البنية التقنية](docs/architecture.ar.md): فيها خريطة المستودع، ومسار الاستدعاء، وكيف تضيف حقلًا أو صلاحية أو شاشة أو هجرة. وما ينقص المنصة في [النواقص المعروفة](docs/roadmap.md)، وهو موضع جيد لتبدأ منه. قبل عمل كبير افتح Issue لنتفق على الفكرة.

### الإعداد

1. انسخ المستودع (Fork) ثم استنسخه.
2. اختر إحدى طرق التشغيل الثلاث في [README](README.md): بيئة Docker، أو حاوية التطوير، أو بلا Docker (Node 22.13 أو أحدث، وpnpm 10 عبر `corepack enable`، أو `npm install -g pnpm@10` إن لم يتوفر corepack).
3. أنشئ فرعًا لتغييرك، وافتح طلب دمج (Pull Request) إلى `main` مع وصف واضح.

### قبل فتح الطلب

- شغّل `pnpm format` (تنسيق الكود) و`pnpm check` (فحص الأنواع للكود والاختبارات) و`pnpm test`. الاختبارات المعتمدة على قاعدة البيانات تحتاج خادم MySQL 8 (انظر README)، والفحص الآلي يشغّلها على كل طلب دمج.
- إن غيّرت `drizzle/schema.ts` فشغّل `pnpm db:generate` وأضف الهجرة الناتجة مع التغيير.
- أضف اختبارًا لكل سلوك جديد أو إصلاح.
- لا تحذف اختبارات العقود (`*.contract.test.ts`) ولا تخفف قيودها؛ أصلح الكود بدلًا من ذلك.

### قواعد المشروع

- **الجوال أولًا:** معظم المستخدمين يفتحون المنصة من الهاتف. صمّم وافحص أي تغيير في الواجهة بعرض 390px أولًا ثم الحاسوب. استخدم المكونات المشتركة (أهداف لمس 44px، وإجراء رئيسي واحد).
- **نص الواجهة بالعربية الواضحة:** كلمات عملية يفهمها الناس، دون رموز داخلية أو مصطلحات تقنية.
- **لا تكتب اسم أي جهة في الكود:** الاسم والشعار والألوان تأتي من `config/organization.json` وإعدادات الجهة.
- **لا ترفع بيانات شخصية حقيقية أو أسرارًا:** لا ملفات `.env` ولا مفاتيح ولا أرقام جوال أو هويات حقيقية. استخدم بيانات وهمية.
- **لغة الكود:** الأسماء بالإنجليزية. التعليقات الحالية أغلبها بالعربية، فاتبع لغة الملف؛ والتعليق الجديد بالعربية أو الإنجليزية مقبول. اكتب السبب لا تاريخ العمل، ولا تذكر أرقام مهام أو وثائق غير منشورة.
- لا تُضف وحدة مدفوعات أو صرف؛ هي معطّلة عمدًا في هذا الإصدار.

للثغرات الأمنية راجع [SECURITY.md](SECURITY.md)، وللسلوك العام [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md).

## English

Thanks for helping improve Istihqaq.

Start with [architecture](docs/architecture.md): it has the repository map, the life of a request, how to add a field, a permission, a screen or a migration, and a glossary of the Arabic terms. [Known gaps](docs/roadmap.md) is a good place to look for something to work on. Before a large change, open an issue so we can agree on the idea.

### Setup

1. Fork and clone the repository.
2. Pick one of the three ways to run it in the [README](README.md): the Docker stack, the dev container, or without Docker (Node 22.13 or newer, and pnpm 10 through `corepack enable`, or `npm install -g pnpm@10` if corepack is missing).
3. Create a branch for your change and open a pull request against `main` with a clear description.

### Before opening a PR

- Run `pnpm format` (code formatting), `pnpm check` (type check for app code and tests) and `pnpm test`. Database-backed tests need a MySQL 8 server (see the README); CI runs them on every pull request.
- If you change `drizzle/schema.ts`, run `pnpm db:generate` and commit the migration it writes.
- Add a test for every new behavior or fix.
- Do not delete or loosen contract tests (`*.contract.test.ts`); fix the code instead.

### Project rules

- **Mobile first:** most users open the platform on a phone. Design and check every UI change at 390px width first, then desktop. Reuse the shared components (44px touch targets, one primary action).
- **UI text in plain Arabic business words:** no internal codes or technical jargon.
- **Never hard-code an organization's name:** name, logos and colors come from `config/organization.json` and the organization settings.
- **Never commit real personal data or secrets:** no `.env` files, keys, or real phone numbers or IDs. Use fictitious data.
- **Code language:** identifiers are in English. Existing comments are mostly Arabic, so follow the file; new comments in either language are welcome. Explain why, not the history of the work, and do not cite task numbers. Pull requests and issues in Arabic or English are both fine.
- Do not add a payments or disbursement module; it is intentionally disabled in this release.

For security issues see [SECURITY.md](SECURITY.md); for conduct see [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md).
