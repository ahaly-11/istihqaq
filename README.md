# استحقاق — Istihqaq

[العربية](#العربية) · [English](#english)

منصة عربية مفتوحة المصدر لبرامج الدعم في الجمعيات الخيرية، من طلب الأسرة إلى القرار والاعتراض.<br>
Open-source, Arabic (RTL) case management for charity support programs, from a family's application to the decision and appeal.

[![CI](https://github.com/ahaly-11/istihqaq/actions/workflows/ci.yml/badge.svg)](https://github.com/ahaly-11/istihqaq/actions/workflows/ci.yml)

**Why this exists.** A family that asks a charity for help should learn what was decided, and why. Forms collect applications and spreadsheets store them, but neither stops someone from skipping a step or approving their own proposal. In Istihqaq (Arabic for "entitlement") the server does:

- Whoever studied a case cannot vote on it, and whoever proposed an amount can never approve it.
- Committee members vote without seeing each other's votes.
- No final decision is recorded without a written reason. The family reads it on their phone and can appeal within a set period.

It is built first for charities in Saudi Arabia, which has [more than 8,000 registered nonprofits](https://ncnp.gov.sa/ar) (December 2026). The interface is Arabic, right-to-left, and designed for phones first. It is MIT licensed and self-hosted, and every pull request runs more than 5,600 automated tests, including tests against a real MySQL server.

[Overview in English](#english) · [Start the demo with one command](#en-docker) · [Screenshots](#screenshots) · [Architecture](docs/architecture.md) · [Known gaps](docs/roadmap.md)

---

<a id="العربية"></a>
<div dir="rtl">

## العربية

تقدّم الأسرة طلبها من الجوال، ويدرسه الباحث، وتصوّت عليه اللجنة، ثم يُسجَّل القرار ويُعتمد مبلغ الدعم.

النموذج الإلكتروني يجمع الطلبات، وجدول البيانات يحفظها، لكن أيًّا منهما لا يمنع أحدًا من تجاوز الإجراء. في **استحقاق** يمنعه الخادم نفسه:

- من درس الطلب لا يصوّت عليه، ومن اقترح المبلغ لا يعتمده، ومن سجّل القرار لا يراجع الاعتراض عليه.
- يصوّت عضو اللجنة دون أن يرى أصوات غيره ولا كم صوتًا سُجّل لكل خيار.
- تُحفظ مع كل قراءة للطلب نسخةُ المعايير التي قُرئ بها، فيبقى معروفًا على أي معيار دُرس.
- لا يُسجَّل قرار نهائي بلا سبب مكتوب للأسرة، وتراه الأسرة في صفحة طلبها. وإن رُفض الطلب فلها أن تعترض خلال مهلة محددة.
- ينتهي عمل المنصة عند اعتماد المنفعة، ثم تصرفها الجمعية بطريقتها المعتادة.

### هل تناسب جمعيتك؟

**تناسبك إن كنتم** في السعودية، وتدرسون طلبات أسر، وتقرر فيها لجنة، وتريدون سجلًا يبيّن كيف صدر كل قرار.

**لا تناسبك الآن إن كنتم تحتاجون** صرف المبالغ من المنصة، أو واجهة بغير العربية، أو خدمة جاهزة لا تستضيفونها بأنفسكم، أو استيراد سجلات مستفيدين سابقة.

**تحتاج إلى** شخص تقني يشغّلها ويحدّثها، وخادم عليه Docker، ونطاق يعمل بـ HTTPS، ومزود رسائل نصية يستقبل الطلبات عبر `https`، وشخصين على الأقل لأدوار العمل، والأفضل ثلاثة فأكثر ([لماذا؟](docs/user-guide.ar.md#4-تجهيز-المنصة-لجهتك)).

**أين وصلت؟** هذا إصدارها الأول (0.1.0). يطوّرها ويصونها مطوّر واحد، ولم تستعملها أي جهة بعد.

**حدودها اليوم:** مبنية للسعودية وحدها: أرقام جوال سعودية (`server/auth/phone.ts`)، وصيغة الهوية الوطنية والإقامة (`server/domain/household.ts`)، وتوقيت الرياض، والريال. وكل تثبيت يخدم جهة واحدة، والواجهة بالعربية وحدها. اسم الجهة وشعارها وألوانها من ملف إعداد، لا من الكود. وما ينقصها مذكور في [النواقص المعروفة](docs/roadmap.md).

### أبرز الميزات

- **المتقدمون:** يدخلون برقم الجوال ورمز تحقق (OTP)، ويقدّمون الطلب ويتابعونه ويستكملون النواقص ويعترضون على الرفض. الشاشات مصممة للجوال أولًا.
- **الموظفون:** يدخلون بالبريد وكلمة المرور ورمز تطبيق المصادقة (TOTP).
- **برامج مستقلة:** لكل برنامج أسئلته وشروطه وجداول منافعه، يضبطها مسؤول السياسة من الواجهة. ولكل طلب برنامج واحد.
- **تسعة أدوار للموظفين:** مدخل الطلب بالنيابة، والباحث، وعضو اللجنة، ورئيس اللجنة، وصاحب الاعتماد، والمالية (قراءة وتنزيل القائمة ملف CSV)، ومسؤول السياسة، والمدقق، ومدير النظام. الصلاحيات في `shared/permissions.ts`.
- **اللجنة:** جولات تصويت بنصاب، ثم قرار مسجّل، ثم اعتماد المنفعة.
- **التدقيق:** سجل للأحداث والقرارات، وتتبّع لمسار كل طلب.
- **الهوية:** الاسم والشعار والألوان وبيانات التواصل من `config/organization.json`، وأسماء الأدوار واسم اللجنة من شاشة إعدادات الجهة.
- **الصرف والمدفوعات معطّلان عمدًا** في هذا الإصدار.

### لقطات

من بيئة التجربة، بعرض هاتف وبيانات مخترعة.

<table>
  <tr>
    <td align="center" valign="top"><img src="docs/screenshots/01-home.png" width="240" alt="الصفحة الرئيسية"><br>الصفحة الرئيسية وأنواع الدعم المتاحة</td>
    <td align="center" valign="top"><img src="docs/screenshots/02-applicant-status.png" width="240" alt="صفحة الطلب عند المتقدم"><br>المتقدم يرى نتيجة القرار وسببه</td>
    <td align="center" valign="top"><img src="docs/screenshots/03-casework.png" width="240" alt="طابور الباحث"><br>طابور الباحث: ما ينتظره وما ينتظر المتقدم</td>
  </tr>
  <tr>
    <td align="center" valign="top"><img src="docs/screenshots/04-committee.png" width="240" alt="طلبات اللجنة"><br>جولة مفتوحة تنتظر الحضور والصوت</td>
    <td align="center" valign="top"><img src="docs/screenshots/05-committee-round.png" width="240" alt="جولة تصويت اللجنة"><br>الجولة: الحضور، ثم الإفصاح عن التعارض، ثم الصوت</td>
    <td align="center" valign="top"><img src="docs/screenshots/06-program-editor.png" width="240" alt="لوحة أنواع الدعم والمعايير"><br>لوحة أنواع الدعم والمعايير</td>
  </tr>
</table>

### الوثائق

| تريد أن                                   | اقرأ                                                                                                         |
| ----------------------------------------- | ------------------------------------------------------------------------------------------------------------ |
| تجرّب المنصة أو تجهّزها لجهتك أو تعمل عليها | [دليل الاستخدام](docs/user-guide.ar.md): جولة في عشر دقائق، والحسابات والأسر التجريبية، ومهام كل دور         |
| تعرف ما يُحفظ من بيانات الأسر ومن يراها    | [الخصوصية](docs/privacy.ar.md)                                                                               |
| تنشرها على خادم                           | [دليل النشر](docs/deployment.md): بالإنجليزية، وفي أوله ملخص بالعربية                                        |
| تفهم الكود أو تعدّله                       | [البنية التقنية](docs/architecture.ar.md): خريطة المستودع، ومسار الاستدعاء، وكيف تضيف حقلًا أو صلاحية أو شاشة |
| تعرف ما ينقصها                            | [النواقص المعروفة](docs/roadmap.md)                                                                          |
| تسأل أو تبلّغ عن خطأ                       | [SUPPORT.md](SUPPORT.md)                                                                                     |
| تساهم                                     | [CONTRIBUTING.md](CONTRIBUTING.md)                                                                           |

### طرق التشغيل

الطرق الثلاث مصممة لتعمل على Windows وmacOS وLinux، وما جُرّب منها فعلًا في [البيئات التي جُرّبت](#ar-tested):

| الطريقة                                 | المتطلبات                                                                      | مناسبة لـ                                    |
| --------------------------------------- | ------------------------------------------------------------------------------ | -------------------------------------------- |
| [1) بيئة التجربة بـ Docker](#ar-docker) | Git، ومحرك Docker مع Compose v2 (Docker Desktop، أو Docker Engine على Linux)   | تجربة المنصة كاملة ببيانات مخترعة، بأمر واحد |
| [2) حاوية التطوير](#ar-devcontainer)    | Git، وVS Code مع إضافة Dev Containers، ومحرك Docker. أو GitHub Codespaces وحده | التطوير دون تثبيت Node أو MySQL على جهازك    |
| [3) بلا Docker](#ar-native)             | Git، وNode.js 22.13 أو أحدث، وpnpm 10 (عبر corepack)، وMySQL 8 (يُفضَّل 8.4 LTS)  | التطوير على جهازك مباشرة بقاعدة MySQL لديك   |

<a id="ar-docker"></a>

### 1) البدء السريع: بيئة التجربة بـ Docker

للتجربة على جهازك فقط، لا للإنتاج. أول بناء يستغرق بضع دقائق.

Linux أو macOS أو Git Bash:

```bash
git clone https://github.com/ahaly-11/istihqaq.git
cd istihqaq
bash scripts/local-up.sh
```

Windows PowerShell:

```powershell
git clone https://github.com/ahaly-11/istihqaq.git
cd istihqaq
powershell -ExecutionPolicy Bypass -File .\scripts\local-up.ps1
```

يتحقق السكربت من Docker وCompose v2 ومن أن المنفذين متاحان، ثم يبني الصورة ويشغّل قاعدة MySQL والمنصة ويجهّز البيانات التجريبية. بعد الانتهاء:

| الخدمة                                     | الرابط                |
| ------------------------------------------ | --------------------- |
| المنصة                                     | http://localhost:3000 |
| مساعد التجربة (رموز التحقق ورموز الموظفين) | http://localhost:4999 |

| الخيار                              | في Bash                          | في PowerShell                 |
| ----------------------------------- | -------------------------------- | ----------------------------- |
| منفذ آخر إن كان المنفذ مشغولًا       | `--port 3100 --helper-port 5099` | `-Port 3100 -HelperPort 5099` |
| بلا بيانات تجريبية                  | `--no-seed`                      | `-NoSeed`                     |
| فتح صفحة مساعد التجربة بعد الانتهاء | `--open`                         | `-Open`                       |
| مهلة انتظار الجاهزية بالثواني (300) | `--timeout 600`                  | `-TimeoutSeconds 600`         |

كل المنافذ متاحة من جهازك وحده. ومتغيران يغيّران ما سوى ذلك:

- **`LOCAL_DB_PORT`:** منفذ قاعدة التجربة، وهو 33306. في Bash: `LOCAL_DB_PORT=33400 bash scripts/local-up.sh`
- **`LOCAL_BIND_ADDRESS`:** للتجربة من هاتفك على شبكة منزلية موثوقة. يطبع السكربت حينها روابط الهاتف، ويصل كل من على الشبكة إلى المنصة وإلى صفحة الرموز. في Bash: `LOCAL_BIND_ADDRESS=0.0.0.0 bash scripts/local-up.sh`

وفي PowerShell اضبط المتغير قبل الأمر، ويبقى إلى أن تغلق النافذة:

```powershell
$env:LOCAL_DB_PORT = '33400'
$env:LOCAL_BIND_ADDRESS = '0.0.0.0'
powershell -ExecutionPolicy Bypass -File .\scripts\local-up.ps1
```

**الحسابات التجريبية:** ينشئ التجهيز حسابًا لكل دور وطلبات أسر مخترعة. تجد القائمة وجولة مقترحة في [دليل الاستخدام](docs/user-guide.ar.md). كلمات المرور في `scripts/seed-local.ts`، وهي للتجربة المحلية فقط ولا تُستخدم أبدًا على خادم حقيقي. ويعرض مساعد التجربة رمز التحقق المرسل إلى أي رقم جوال ورمز المصادقة الحالي لكل موظف، فلا تحتاج مزود رسائل ولا تطبيق مصادقة.

**الإيقاف** (تبقى البيانات للتشغيل التالي، والخيار `--reset` أو `-Reset` يحذفها بعد التأكيد):

```bash
bash scripts/local-down.sh
```

```powershell
powershell -ExecutionPolicy Bypass -File .\scripts\local-down.ps1
```

<a id="ar-devcontainer"></a>

### 2) حاوية التطوير (VS Code أو Codespaces)

افتح المستودع في VS Code واختر **Reopen in Container**، أو أنشئ Codespace. تجهّز الحاوية Node 22 وpnpm والاعتماديات، ومعها خدمة MySQL 8 ومتغيرات تطوير جاهزة (`.devcontainer/`). ثم في طرفية الحاوية:

```bash
pnpm db:migrate       # إنشاء الجداول
pnpm decisions:seed   # القيم المبدئية لسجل القرارات
pnpm staff:create --email admin@example.org --name "مدير النظام" --role system_admin
pnpm dev              # http://localhost:3000
pnpm test             # كل الاختبارات، ومعها اختبارات قاعدة البيانات
```

تبدأ المنصة هنا فارغة. ما يطبعه `staff:create` ومكان رموز التحقق مشروحان في آخر الطريقة الثالثة.

<a id="ar-native"></a>

### 3) التشغيل بلا Docker

1. ثبّت Git وNode.js 22.13 أو أحدث (الإصدار الرئيسي في `.nvmrc`)، ثم فعّل pnpm بالإصدار المثبّت في `package.json`: `corepack enable`. قد يحتاج الأمر على Windows نافذة مسؤول لأنه يكتب في مجلد تثبيت Node، وcorepack لا يأتي مع Node 25 فأحدث. إن تعذّر فثبّت pnpm مباشرة: `npm install -g pnpm@10`، وهو ينتقل وحده إلى الإصدار المثبّت في المشروع.
2. جهّز MySQL 8 (يُفضَّل 8.4 LTS) وقاعدة فارغة بترميز utf8mb4، مثل: `CREATE DATABASE support_platform CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_ai_ci;`
3. انسخ `.env.example` إلى `.env`، واضبط فيه `DATABASE_URL` (أبقِ نهايته `?allowPublicKeyRetrieval=true` لقاعدة على جهازك) و`DATA_ENCRYPTION_KEY` (طريقة توليده مكتوبة في الملف).
4. ثم:

```bash
pnpm install
pnpm db:migrate                 # الهجرات لا تُطبَّق تلقائيًا في التطوير
pnpm decisions:seed             # القيم المبدئية لسجل القرارات، مرة واحدة
pnpm staff:create --email admin@example.org --name "مدير النظام" --role system_admin
pnpm dev                        # http://localhost:3000
```

يطبع `staff:create` كلمة مرور مؤقتة مرة واحدة، ويطلب أول دخول تغييرها وربط تطبيق مصادقة. ومع `SMS_PROVIDER=console` تظهر رموز تحقق المتقدمين في سجل الخادم. تبدأ المنصة هنا فارغة، والبيانات التجريبية الكاملة في الطريقة الأولى.

**للإنتاج بلا Docker:** `pnpm build` ثم `pnpm start`. لا يعمل الخادم في الإنتاج بملف `.env` المعدّ للتطوير، فاضبط قبلها:

- `SMS_PROVIDER=webhook` و`SMS_WEBHOOK_URL` بعنوان `https` (الإرسال إلى السجل مرفوض في الإنتاج).
- `JWT_SECRET` و`DATA_ENCRYPTION_KEY` بقيمتين جديدتين تولّدهما أنت (القيم المنشورة في المستودع مرفوضة). ولّد مفتاح التشفير قبل إدخال أي بيانات، ولا تغيّره بعدها.

والتفاصيل في [دليل النشر](docs/deployment.md).

<a id="ar-tested"></a>

### البيئات التي جُرّبت

| البيئة                                                          | ما جُرّب                                                                                                                                                                                                                                                                                     |
| --------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Linux (Ubuntu 24.04 على WSL 2، وDocker Engine 29 مع Compose v2) | الطريقة الأولى كاملة مع البيانات التجريبية، وكل الاختبارات مع MySQL 8.4 على Node 24، والطريقة الثالثة (`pnpm dev` و`pnpm build` و`pnpm start`) على Node 24، وخدمات الإنتاج في `docker-compose.prod.yml` مع أوامر النسخ الاحتياطي والاستعادة في دليل النشر (بلا HTTPS ولا مزود رسائل حقيقي) |
| حاوية التطوير (`.devcontainer/`)                                | تشغيل خدماتها وأمر تجهيزها يدويًا بـ Docker Compose، ثم الهجرات، ثم كل الاختبارات مع قاعدة البيانات على Node 22 (مثل وظيفة CI على Linux). تحتاج الاختبارات كاملة إلى نحو 4 غيغابايت من الذاكرة المتاحة لـ Docker، وتتعثر بأقل من ذلك                                                        |
| Windows 11 (PowerShell)                                         | الطريقة الثالثة على Node 22 بملف `.env`: الهجرات و`staff:create` و`pnpm dev` (ورمز التحقق في السجل) و`pnpm build` و`pnpm start`، وفحص الأنواع، والاختبارات بلا قاعدة بيانات                                                                                                                |

لم تُجرَّب بعد على macOS وDocker Desktop وPodman وGitHub Codespaces. إن جرّبتها على أي منها فأخبرنا بالنتيجة في تبويب Issues.

### تخصيص الهوية لجهتك

1. عدّل `config/organization.json`: الاسم بالعربية والإنجليزية، والألوان، وبيانات التواصل والترخيص.
2. ضع الشعارات في `client/public/brand/` واذكر مساراتها في الملف.
3. أضف `privacyUrl` برابط سياسة الخصوصية التي كتبتها جهتك، فيظهر للأسر في الصفحة الرئيسية وصفحة الدخول.
4. أو استخدم ملفًا آخر عبر المتغير `ORGANIZATION_PROFILE_PATH`.

إن كان في الملف خطأ فلن يعمل الخادم، وستظهر رسالة تحدد الحقل المطلوب تصحيحه.

### الاختبارات

```bash
pnpm install
pnpm check          # فحص الأنواع للتطبيق والاختبارات والسكربتات
pnpm format:check   # فحص تنسيق الكود، ويصلحه pnpm format
pnpm test           # vitest run
```

اختبارات قاعدة البيانات تحتاج خادم MySQL 8 (يُفضَّل 8.4 LTS). وبلا خادم تُتخطى برسالة ويعمل الباقي. لتشغيله بـ Docker:

```bash
docker compose -f docker-compose.local.yml --profile test up -d --wait mysql-test
TEST_MYSQL_REQUIRED=1 pnpm test   # يفشل بدل التخطي إن لم يصل إلى القاعدة
```

وفي PowerShell: `$env:TEST_MYSQL_REQUIRED=1; pnpm test`.

تعمل الاختبارات بتوقيت UTC أيًّا كان توقيت جهازك، كالخادم. ولتجربتها بتوقيت آخر اضبط `TEST_TZ`، مثل `TEST_TZ=Asia/Riyadh`، وهو ما يفعله الفحص الآلي على Linux.

أو وجّهها إلى خادمك: `TEST_MYSQL_URL=mysql://user:pass@host:3306` (يحتاج المستخدم صلاحية إنشاء القواعد والمستخدمين وحذفهم). وعند كل طلب دمج وكل دفع إلى `main` يشغّل [الفحص الآلي](.github/workflows/ci.yml): فحص التنسيق والأنواع وكل الاختبارات مع MySQL على Linux، والاختبارات بلا قاعدة على Windows، وبناء صورة الإنتاج، وتشغيل بيئة التجربة من الصفر.

### التقنيات

React 19 وVite وTailwind CSS في الواجهة، وخادم Express مع tRPC، وقاعدة MySQL 8 عبر Drizzle ORM، وTypeScript، واختبارات Vitest، وDocker.

### هيكل المشروع

- `client/` واجهة React (الصفحات في `client/src/pages`)
- `server/` الخادم وسير العمل والقواعد والمصادقة
- `shared/` ما يشترك فيه الطرفان (الأدوار والصلاحيات وملف الهوية)
- `drizzle/` هجرات قاعدة البيانات
- `config/` ملف هوية الجهة
- `scripts/` تشغيل بيئة التجربة وإيقافها، وإنشاء حسابات الموظفين، والبرامج والبيانات التجريبية، وأدوات التشغيل (`scripts/ops/`)
- `.devcontainer/` حاوية التطوير، و`.github/workflows/` الفحص الآلي
- `docs/` الأدلة

### قبل أن تستقبل بيانات حقيقية

- البرامج الجاهزة وأرقامها أمثلة مخترعة. اعتمد معاييرك قبل استقبال أي طلب.
- اقرأ [دليل النشر](docs/deployment.md) و[الخصوصية](docs/privacy.ar.md). لا تحذف المنصة بيانات الطلبات تلقائيًا، وبعض البيانات الشخصية غير مشفّر داخل قاعدة البيانات.
- جرّب ببيانات مخترعة وحدها.

### الترخيص والمساهمة

الترخيص MIT (انظر [LICENSE](LICENSE)، وتراخيص المكونات المضمّنة في [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)). للمساهمة: [CONTRIBUTING.md](CONTRIBUTING.md). للإبلاغ عن ثغرة: [SECURITY.md](SECURITY.md). السلوك: [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md).

</div>

---

<a id="english"></a>

## English

**Istihqaq** (استحقاق, Arabic for "entitlement") takes a charity's support programs from application to approved benefit. A family applies from a phone, a researcher studies the case, a committee votes, the decision is recorded, and the amount is approved.

A form builder collects applications and a spreadsheet stores them, but neither stops anyone from skipping the procedure. In Istihqaq the server does:

- Whoever studied a case does not vote on it. Whoever proposed an amount cannot approve it. Whoever recorded a decision cannot review its appeal.
- Committee members vote without seeing each other's votes or how many votes each option has.
- Every reading of an application keeps the version of the criteria it was read with, so you can always tell which rules applied.
- No final decision can be recorded without a written reason for the family, and the family sees it on their application page. After a refusal they can appeal within a set time.
- The platform stops at the approved benefit. The charity then pays through its usual channel.

### Is it a fit?

**Yes, if** you are in Saudi Arabia, you study family applications, a committee decides them, and you want a record of how each decision was reached.

**Not yet, if** you need the platform to pay money out, an interface in a language other than Arabic, a hosted service, or an import of existing beneficiary records.

**You will need** a technical person to run and update it, a server with Docker, a domain with HTTPS, an SMS gateway that accepts requests over `https`, and at least two people to fill the working roles, preferably three or more ([why?](docs/user-guide.md#4-set-it-up-for-your-organization)).

**How mature is it?** This is the first release (0.1.0). One developer builds and maintains it, and no organization uses it yet.

**Limits today:** it is built for Saudi Arabia only: Saudi mobile numbers (`server/auth/phone.ts`), the national ID and residence permit format (`server/domain/household.ts`), Riyadh time and riyals (SAR). Each installation serves one organization, and the interface is in Arabic only. The organization's name, logos and colors come from a config file, not from code. What is missing is listed in [known gaps](docs/roadmap.md).

### Key features

- **Applicants** sign in with a phone number and a one-time code (OTP), apply, follow progress, supply missing items and appeal a refusal. Screens are designed for phones first.
- **Staff** sign in with email, password and an authenticator (TOTP) code.
- **Independent programs:** each has its own questions, conditions and benefit tables, set by the policy officer in the interface. Each application belongs to exactly one program.
- **Nine staff roles:** proxy applicant, researcher, committee member, committee chair, approval authority, finance (reads the approved list and downloads it as CSV), policy officer, auditor and system admin. Permissions are in `shared/permissions.ts`.
- **Committee:** voting rounds with a quorum, then a recorded decision, then approval of the benefit.
- **Audit:** a log of events and decisions, and a trace of each application's path.
- **Branding:** name, logos, colors and contact details come from `config/organization.json`; role labels and the committee's name are changed in the organization settings screen.
- **Payments and disbursement are intentionally disabled** in this release.

### Screenshots

Phone-width screens from the trial stack, with invented data.

<table>
  <tr>
    <td align="center" valign="top"><img src="docs/screenshots/01-home.png" width="240" alt="Home page"><br>Home page and the support types on offer</td>
    <td align="center" valign="top"><img src="docs/screenshots/02-applicant-status.png" width="240" alt="The applicant's page for one application"><br>An applicant sees the decision and its reason</td>
    <td align="center" valign="top"><img src="docs/screenshots/03-casework.png" width="240" alt="Researcher queue"><br>Researcher queue: waiting for me, new, waiting for the applicant</td>
  </tr>
  <tr>
    <td align="center" valign="top"><img src="docs/screenshots/04-committee.png" width="240" alt="Committee requests"><br>Committee: an open round waiting for attendance and a vote</td>
    <td align="center" valign="top"><img src="docs/screenshots/05-committee-round.png" width="240" alt="A committee voting round"><br>A round: attendance, then conflict of interest, then the vote</td>
    <td align="center" valign="top"><img src="docs/screenshots/06-program-editor.png" width="240" alt="Support types and criteria board"><br>Board of support types and criteria</td>
  </tr>
</table>

### Documentation

| You want to                                                    | Read                                                                                                                            |
| -------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------- |
| Try the platform, set it up for an organization, or work in it | [User guide](docs/user-guide.md): a ten-minute tour, demo accounts and families, what each role does                            |
| Know what is stored about families and who can see it          | [Privacy](docs/privacy.md)                                                                                                      |
| Deploy it to a server                                          | [Deployment guide](docs/deployment.md)                                                                                          |
| Understand or change the code                                  | [Architecture](docs/architecture.md): repository map, life of a request, how to add a field, a permission or a screen, glossary |
| Know what is missing                                           | [Known gaps](docs/roadmap.md)                                                                                                   |
| Ask a question or report a bug                                 | [SUPPORT.md](SUPPORT.md)                                                                                                        |
| Contribute                                                     | [CONTRIBUTING.md](CONTRIBUTING.md)                                                                                              |

**If you don't read Arabic:** the interface, script messages, code comments and test names are in Arabic. Identifiers, this README and the guides are available in English, and the architecture guide has a [glossary](docs/architecture.md#9-glossary).

### Ways to run it

All three are designed for Windows, macOS and Linux. What has actually been tried is listed under [Tested environments](#en-tested).

| Way                                  | Requirements                                                                                    | Best for                                                   |
| ------------------------------------ | ----------------------------------------------------------------------------------------------- | ---------------------------------------------------------- |
| [1) Docker trial stack](#en-docker)  | Git, and a Docker engine with Compose v2 (Docker Desktop, or Docker Engine on Linux)            | Trying the full platform with invented data, one command   |
| [2) Dev container](#en-devcontainer) | Git, VS Code with the Dev Containers extension, and a Docker engine. Or GitHub Codespaces alone | Developing without installing Node or MySQL locally        |
| [3) Without Docker](#en-native)      | Git, Node.js 22.13 or newer, pnpm 10 (through corepack), MySQL 8 (8.4 LTS recommended)          | Developing directly on your machine against your own MySQL |

<a id="en-docker"></a>

### 1) Quick start: Docker trial stack

For trials on your own machine, not production. The first build takes a few minutes.

Linux, macOS or Git Bash:

```bash
git clone https://github.com/ahaly-11/istihqaq.git
cd istihqaq
bash scripts/local-up.sh
```

Windows PowerShell:

```powershell
git clone https://github.com/ahaly-11/istihqaq.git
cd istihqaq
powershell -ExecutionPolicy Bypass -File .\scripts\local-up.ps1
```

The script checks Docker, Compose v2 and that both ports are free, then builds the image, starts MySQL and the platform, and loads demo data. When it finishes:

| Service                                       | URL                   |
| --------------------------------------------- | --------------------- |
| Platform                                      | http://localhost:3000 |
| Local helper (OTP codes and staff TOTP codes) | http://localhost:4999 |

| Option                                            | Bash                             | PowerShell                    |
| ------------------------------------------------- | -------------------------------- | ----------------------------- |
| Other ports, if one is taken                      | `--port 3100 --helper-port 5099` | `-Port 3100 -HelperPort 5099` |
| No demo data                                      | `--no-seed`                      | `-NoSeed`                     |
| Open the helper page when done                    | `--open`                         | `-Open`                       |
| Seconds to wait until the platform is ready (300) | `--timeout 600`                  | `-TimeoutSeconds 600`         |

All ports are reachable from your machine only. Two variables change the rest:

- **`LOCAL_DB_PORT`:** the trial database port, 33306 by default. In Bash: `LOCAL_DB_PORT=33400 bash scripts/local-up.sh`
- **`LOCAL_BIND_ADDRESS`:** to try the platform from your phone on a trusted home network. The script then prints the phone links, and everyone on that network can reach the platform and the page that shows the codes. In Bash: `LOCAL_BIND_ADDRESS=0.0.0.0 bash scripts/local-up.sh`

In PowerShell, set the variable first; it stays set until you close the window:

```powershell
$env:LOCAL_DB_PORT = '33400'
$env:LOCAL_BIND_ADDRESS = '0.0.0.0'
powershell -ExecutionPolicy Bypass -File .\scripts\local-up.ps1
```

**Demo accounts:** the script creates one account per role and applications from invented families. The [user guide](docs/user-guide.md) lists them and suggests a tour. The passwords are in `scripts/seed-local.ts`; they are for local trials only and must never be used on a real server. The helper page shows the code sent to any phone number and the current authenticator code of each staff account, so you need neither an SMS provider nor an authenticator app.

**Stop** (data is kept for the next run; `--reset` or `-Reset` deletes it after confirmation):

```bash
bash scripts/local-down.sh
```

```powershell
powershell -ExecutionPolicy Bypass -File .\scripts\local-down.ps1
```

<a id="en-devcontainer"></a>

### 2) Dev container (VS Code or Codespaces)

Open the repository in VS Code and choose **Reopen in Container**, or create a Codespace. The container provides Node 22, pnpm and the dependencies, with a MySQL 8 service and ready development variables (`.devcontainer/`). Then, in the container terminal:

```bash
pnpm db:migrate       # create the tables
pnpm decisions:seed   # default decision register
pnpm staff:create --email admin@example.org --name "System Admin" --role system_admin
pnpm dev              # http://localhost:3000
pnpm test             # the full suite, database tests included
```

The platform starts empty here. What `staff:create` prints and where the codes appear is explained at the end of way 3.

<a id="en-native"></a>

### 3) Without Docker

1. Install Git and Node.js 22.13 or newer (the major version is in `.nvmrc`), then enable pnpm at the version pinned in `package.json`: `corepack enable`. On Windows this may need an administrator shell, since it writes to the Node install folder, and corepack no longer ships with Node 25 and later. If it is not available, install pnpm directly: `npm install -g pnpm@10`; it switches to the version pinned in the project by itself.
2. Provide MySQL 8 (8.4 LTS recommended) and an empty utf8mb4 database, for example: `CREATE DATABASE support_platform CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_ai_ci;`
3. Copy `.env.example` to `.env` and set `DATABASE_URL` (keep its `?allowPublicKeyRetrieval=true` ending for a database on your own machine) and `DATA_ENCRYPTION_KEY` (how to generate it is in the file).
4. Then:

```bash
pnpm install
pnpm db:migrate                 # migrations are not applied automatically in development
pnpm decisions:seed             # default decision register, once per database
pnpm staff:create --email admin@example.org --name "System Admin" --role system_admin
pnpm dev                        # http://localhost:3000
```

`staff:create` prints a temporary password once; the first sign-in asks to change it and to enroll an authenticator app. With `SMS_PROVIDER=console`, applicants' codes appear in the server log. The platform starts empty here; the full demo data comes with way 1.

**Production without Docker:** `pnpm build`, then `pnpm start`. In production the server does not start with a development `.env`, so first set:

- `SMS_PROVIDER=webhook` and an `https` address in `SMS_WEBHOOK_URL` (sending to the log is refused in production).
- `JWT_SECRET` and `DATA_ENCRYPTION_KEY` to new values you generate (the values published in this repository are refused). Generate the encryption key before any data is entered and never change it afterwards.

Details are in the [deployment guide](docs/deployment.md).

<a id="en-tested"></a>

### Tested environments

| Environment                                                     | What was tried                                                                                                                                                                                                                                                                                        |
| --------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Linux (Ubuntu 24.04 on WSL 2, Docker Engine 29 with Compose v2) | Way 1 end to end with demo data, the full suite against MySQL 8.4 on Node 24, way 3 (`pnpm dev`, `pnpm build`, `pnpm start`) on Node 24, and the production services in `docker-compose.prod.yml` with the backup and restore commands of the deployment guide (without HTTPS or a real SMS provider) |
| Dev container (`.devcontainer/`)                                | Its services and setup command run by hand with Docker Compose, then migrations, then the full suite with the database on Node 22 (as in the Linux CI job). The full suite needs about 4 GB of memory available to Docker and stalls with less                                                        |
| Windows 11 (PowerShell)                                         | Way 3 on Node 22 with a `.env` file: migrations, `staff:create`, `pnpm dev` (OTP in the log), `pnpm build` and `pnpm start`; the type check; the suite without a database                                                                                                                             |

Not tried yet: macOS, Docker Desktop, Podman and GitHub Codespaces. If you try one of them, please report the result in the Issues tab.

### Brand it for your organization

1. Edit `config/organization.json`: Arabic and English names, colors, contact and license details.
2. Put your logos in `client/public/brand/` and reference them in the file.
3. Add `privacyUrl` with the address of your own privacy notice; families then see the link on the home page and the sign-in page.
4. Or point to another file with the `ORGANIZATION_PROFILE_PATH` variable.

If the file is invalid, the server does not start and the message names the faulty field.

### Running tests

```bash
pnpm install
pnpm check          # type check for the app, the tests and the scripts
pnpm format:check   # code formatting; pnpm format fixes it
pnpm test           # vitest run
```

Database tests need a MySQL 8 server (8.4 LTS recommended). Without one they are skipped with a message and everything else runs. To start one with Docker:

```bash
docker compose -f docker-compose.local.yml --profile test up -d --wait mysql-test
TEST_MYSQL_REQUIRED=1 pnpm test   # fail instead of skipping if the database is unreachable
```

In PowerShell: `$env:TEST_MYSQL_REQUIRED=1; pnpm test`.

Tests run in UTC whatever your machine's time zone is, like the server. To try another one set `TEST_TZ`, for example `TEST_TZ=Asia/Riyadh`, which is what CI does on Linux.

Or point them at your own server: `TEST_MYSQL_URL=mysql://user:pass@host:3306` (the user needs to create and drop databases and users). On every pull request and every push to `main`, [CI](.github/workflows/ci.yml) checks formatting and types and runs the full suite against MySQL on Linux, the suite without a database on Windows, the production image build, and a first run of the trial stack.

### Tech stack

React 19, Vite and Tailwind CSS on the front end; an Express server with tRPC; MySQL 8 through Drizzle ORM; TypeScript; Vitest; Docker.

### Project layout

- `client/` React app (pages in `client/src/pages`)
- `server/` server, workflow, rules and authentication
- `shared/` code shared by both sides (roles, permissions, organization profile)
- `drizzle/` database migrations
- `config/` organization profile
- `scripts/` start and stop the trial stack, staff account creation, sample programs and demo data, operations tools (`scripts/ops/`)
- `.devcontainer/` dev container, `.github/workflows/` CI
- `docs/` guides

### Before you accept real data

- The ready-made programs and their numbers are invented examples. Approve your own criteria before you accept applications.
- Read the [deployment guide](docs/deployment.md) and [privacy](docs/privacy.md). The platform does not delete application data by itself, and some personal data is not encrypted inside the database.
- Test with invented data only.

### License and community

Released under the MIT License ([LICENSE](LICENSE)); licenses of bundled components are in [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md). Contributing: [CONTRIBUTING.md](CONTRIBUTING.md). Report a vulnerability: [SECURITY.md](SECURITY.md). Conduct: [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md).
