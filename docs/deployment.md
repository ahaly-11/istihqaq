# Deployment guide / دليل النشر

This guide is in English. The Arabic part below is a summary, not a full translation. / هذا الدليل بالإنجليزية، والجزء العربي التالي ملخص له وليس ترجمة كاملة.

> The trial stack (`docker-compose.local.yml`) uses public demo secrets. Never use it in production.

<div dir="rtl">

## ملخص بالعربية

بيئة التجربة (`docker-compose.local.yml`) أسرارها منشورة في المستودع، فلا تستعملها أبدًا في الإنتاج. للنشر:

1. **جهّز** خادم Linux عليه Docker وCompose v2، ونطاقًا فرعيًا، ومزود رسائل نصية يستقبل طلب POST بصيغة JSON على عنوان `https`.
2. **الإعدادات:** انسخ `.env.production.example` إلى `.env.production` واملأ القيم الفارغة. أوامر توليد الأسرار في [القسم 3](#3-generating-secrets).
3. **هوية الجهة:** عدّل `config/organization.json` وضع الشعارات **قبل** بناء الصورة ([القسم 4](#4-brand-your-organization)).
4. **التشغيل:** شغّل الأمر في [القسم 1](#1-components). تُطبَّق هجرات قاعدة البيانات وحدها عند الإقلاع.
5. **أول مرة:** املأ سجل القرارات، ثم أنشئ حساب مدير النظام ([القسم 5](#5-first-start-decision-register-and-first-admin)). وانتبه: إعادة تشغيل أمر إنشاء الحساب على بريد موجود تستبدل كل أدواره، فاكتبها كلها في كل مرة.
6. **HTTPS:** ضع أمام التطبيق وكيلًا عكسيًا يتولى HTTPS، واضبط `TRUST_PROXY` بعدد الوكلاء ([القسم 8](#8-https-and-reverse-proxy)).
7. **النسخ الاحتياطي:** انسخ القاعدة ومجلد المرفقات معًا، وجرّب الاستعادة ([القسم 6](#6-volumes-backups-and-restore)). واحفظ `DATA_ENCRYPTION_KEY` في مكان غير مكان النسخ، فبدونه لا تُفتح المرفقات.

**ثلاثة تنبيهات قبل البيانات الحقيقية:**

- نسخة القاعدة الاحتياطية تحمل الأسماء وأرقام الهوية والدخل نصًا مقروءًا. المشفّر هو المرفقات وأسرار تطبيق المصادقة فقط، فشفّر قرص الخادم والنسخ.
- لرسائل الدخول سقف يومي للمنصة كلها. من يملك عدة عناوين يستطيع استنفاده، فاضبط حدًا للإنفاق عند مزود الرسائل وتنبيهًا على السجل ([القسم 2](#2-environment-variables)).
- إن توقفت هجرة في منتصفها فلا تُعد التشغيل أملًا في أن تكتمل. استعد النسخة التي أخذتها قبل التحديث ([القسم 7](#7-updating-and-failed-migrations)).

</div>

## 1. Components

- **app:** the image built by `Dockerfile` (Node 22 Alpine, runs as the non-root `node` user, listens on port 3000; `PORT`/`HOST` default to `3000`/`0.0.0.0`).
- **mysql:** MySQL 8 (utf8mb4). The compose file uses 8.4 LTS, which is the version to choose for your own server too.
- Optional S3-compatible storage (e.g. MinIO) instead of the local uploads folder.

`docker-compose.prod.yml` is a ready example (app + MySQL, secrets taken from environment variables, no values in the file). It runs on plain Docker Compose v2 on any Linux server, and on platforms that accept a compose file (Coolify, Portainer and similar):

```bash
cp .env.production.example .env.production     # then fill in the empty values (section 3 generates them)
docker compose -f docker-compose.prod.yml --env-file .env.production up -d --build
```

`.env.production` is git-ignored, so it never reaches the repository. Every later `docker compose` command needs the same two options. To keep the commands below short, define them once in your shell:

```bash
prod() { docker compose -f docker-compose.prod.yml --env-file .env.production "$@"; }
prod ps
```

To run the image without Compose, against a MySQL 8 server you already have (8.4 LTS recommended), list the variables of section 2 (including `DATABASE_URL`) in a file and pass it to `docker run`:

```bash
docker build -t istihqaq-platform .
docker run -d --env-file app.env -p 127.0.0.1:3000:3000 -v istihqaq_data:/app/data istihqaq-platform
```

First start, in order: bring the stack up (migrations run by themselves), **fill the decision register** (section 5), create the first admin (section 5), then sign in and set up your programs.

## 2. Environment variables

Names only; set values in `.env.production` or your platform's secret store, never in the repository. `docker-compose.prod.yml` passes every variable below to the app.

Required in production:

| Variable              | Meaning                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| --------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `DATABASE_URL`        | MySQL connection URL. The compose file builds it from the `MYSQL_*` values, so set it yourself only when you run the image without Compose. Use letters and digits only in the password (it sits inside the URL). For a database on another server, connect over TLS by ending the URL with `?ssl={"rejectUnauthorized":true}`. On the same machine or a private Docker network, end it with `?allowPublicKeyRetrieval=true` instead, as the compose file does; with neither, MySQL 8 refuses the first sign-in of a user. |
| `JWT_SECRET`          | Session signing secret, random, at least 32 characters.                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `DATA_ENCRYPTION_KEY` | 32 random bytes, base64. Encrypts **every uploaded document** (local volume and S3) and the staff TOTP secrets, and derives the fingerprints that detect duplicate household members and invoices. It does **not** encrypt the rest of the database (section 6). If you lose it, the uploaded documents cannot be recovered. Do not change it after the first start: there is no key rotation yet.                                                                                                                         |
| `SMS_PROVIDER`        | `webhook` in production. `console` writes codes to the server log and is refused in production.                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `SMS_WEBHOOK_URL`     | Your SMS gateway endpoint; it receives a JSON POST `{ to, message, sender }`. It must use `https`, otherwise the server does not start. Plain `http` is accepted only for a gateway on the same machine (`localhost`). Redirects are not followed.                                                                                                                                                                                                                                                                         |

With the compose example also: `MYSQL_PASSWORD` and `MYSQL_ROOT_PASSWORD` (the database user and name default to `support` / `support_platform` via `MYSQL_USER` / `MYSQL_DATABASE`).

Common optional settings:

| Variable                                                                                                     | Meaning                                                                                                                                                                                                                                                                                 |
| ------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `SMS_WEBHOOK_TOKEN`, `SMS_SENDER_NAME`                                                                       | Gateway auth token, and the sender name (default: the platform name in `config/organization.json`).                                                                                                                                                                                     |
| `TRUST_PROXY`                                                                                                | Number of trusted reverse proxies (default 1 in production). Set to the real hop count so client IPs and rate limits are correct.                                                                                                                                                       |
| `RUN_MIGRATIONS`                                                                                             | Apply database migrations on start (default true in production).                                                                                                                                                                                                                        |
| `APPLICANT_SESSION_DAYS`, `STAFF_SESSION_HOURS`, `APPLICANT_SESSION_IDLE_DAYS`, `STAFF_SESSION_IDLE_MINUTES` | Session lifetime and idle timeout.                                                                                                                                                                                                                                                      |
| `OTP_DAILY_GLOBAL_LIMIT`                                                                                     | Sign-in messages the whole platform may send in 24 hours (default 2000).                                                                                                                                                                                                                |
| `AUTH_IP_LIMIT_OTP_SEND`, `AUTH_IP_DAILY_LIMIT_OTP_SEND`                                                     | Requests for a sign-in code from one IP address: per 10 minutes (default 5) and per 24 hours (default 200).                                                                                                                                                                             |
| `AUTH_IP_LIMIT_OTP_VERIFY`, `AUTH_IP_LIMIT_STAFF`                                                            | Code checks, and attempts at each staff sign-in step, from one IP address per 10 minutes (default 10 each).                                                                                                                                                                             |
| `STORAGE_DRIVER`                                                                                             | `local` (default) or `s3`.                                                                                                                                                                                                                                                              |
| `STORAGE_LOCAL_DIR`                                                                                          | Upload folder; the image sets `/app/data/uploads`.                                                                                                                                                                                                                                      |
| `S3_ENDPOINT`, `S3_REGION`, `S3_BUCKET`, `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY`, `S3_FORCE_PATH_STYLE`   | S3 storage settings.                                                                                                                                                                                                                                                                    |
| `UPLOAD_DAILY_QUOTA_MB`                                                                                      | Per-user upload quota per 24 h.                                                                                                                                                                                                                                                         |
| `ORGANIZATION_PROFILE_PATH`                                                                                  | Alternative organization profile JSON.                                                                                                                                                                                                                                                  |
| `JOBS_ENABLED`, `JOBS_INTERVAL_SECONDS`, `NOTIFY_SMS_ENABLED`, `WORKFLOW_FREEZE`                             | Scheduler and workflow switches. `JOBS_INTERVAL_SECONDS` is a whole number, 30 or more; the others accept only `true` or `false`. `NOTIFY_SMS_ENABLED=true` also sends case notifications by SMS. `WORKFLOW_FREEZE=true` stops every application transition with a maintenance message. |
| `VITE_ANALYTICS_ENDPOINT`, `VITE_ANALYTICS_WEBSITE_ID`                                                       | Optional analytics; set as build variables and also at runtime.                                                                                                                                                                                                                         |

Do not set `ENABLE_DEMO_LOGIN`, `LOCAL_TRIAL` or `ALLOW_CLOCK_OVERRIDE` in production. The server refuses to start in production with a `JWT_SECRET` or `DATA_ENCRYPTION_KEY` value that is published in this repository (`.env.example`, the local and dev-container compose files).

### Limits on sign-in codes

Each code costs you an SMS, so three limits apply to requesting one: per phone number (3 in 15 minutes, 10 in 24 hours, fixed in `server/auth/otp.ts`), per IP address, and for the whole platform.

- **Do not lower the per-address limits without measuring.** Mobile networks put many people behind one address, so a low limit can lock out real applicants. If applicants report that they are refused, raise it.
- **The platform cap can be used up by an attacker with several addresses.** When it is reached, applicants signing in from a new browser get no code until the 24-hour window moves on; a browser that has signed in with the same number before is not affected. Set a spending limit and per-destination limits at your SMS provider too, and raise an alert when this line appears in the server log: `[Auth] Global daily OTP limit`.
- The per-address counters live in the server's memory, so a restart clears them.

## 3. Generating secrets

```bash
openssl rand -base64 32     # DATA_ENCRYPTION_KEY (32 bytes, base64)
openssl rand -base64 48     # JWT_SECRET
openssl rand -hex 24        # database passwords (letters and digits only)
```

Store them in a password manager or your platform's secret store.

## 4. Brand your organization

Edit `config/organization.json` and put logos in `client/public/brand/` **before building** the image (`config/` is copied into the image). Alternatively mount a different JSON file and set `ORGANIZATION_PROFILE_PATH`.

## 5. First start: decision register and first admin

**Decision register (required once).** The register lists the policy questions that programs refer to, each with a default answer. A question that is missing from the register is treated as unanswered, and the parts of a program that depend on it are sent to manual study or blocked. A new database starts with an empty register, so fill it:

```bash
prod exec app node dist/seed-decision-register.js --dry-run   # shows what would be added
prod exec app node dist/seed-decision-register.js
```

It only adds missing entries and never overwrites one, so it is safe to run again after an update. The answers it adds are platform defaults, not your organization's decisions: the screen at `/admin/decisions` marks them as such; review them before you accept real applications.

**First admin.** There is no default account. Create the first one inside the running container:

```bash
prod exec app node dist/create-staff-user.js \
  --email it-admin@example.org --name "System Admin" --role system_admin
```

The command prints a temporary password once; at first sign-in the user changes it and enrolls an authenticator app. The system admin then creates the other accounts from `/admin/users`. The system admin role manages accounts only and does not see application data.

### Staff commands inside the container

In development the same command is `pnpm staff:create`. In production there is no `pnpm` script; run the file as above. `--help` lists the options:

- `--email`, `--name`, `--role`: required. `--role` takes one or more roles separated by commas. `auditor` cannot be combined with other roles.
- `--keep-totp`: reset the password only and keep the authenticator.
- `--enable`: re-enable a disabled account.
- `--promote`: turn an applicant account with the same email into a staff account.

**Running it on an existing account replaces all of its roles with what you pass in `--role`.** It also issues a new temporary password and signs the person out everywhere. So when someone loses their phone, pass every role they already hold:

```bash
prod exec app node dist/create-staff-user.js \
  --email researcher@example.org --name "Researcher" --role researcher,proxy_applicant
```

For changing roles only, use `/admin/users` instead.

## 6. Volumes, backups and restore

- `mysql_data` (`/var/lib/mysql`): the database.
- `app_data` (`/app/data`): uploaded documents when `STORAGE_DRIVER=local`. With `s3`, back up the bucket instead.

Back up both together, on a schedule:

```bash
prod exec -T mysql sh -c 'mysqldump -u root -p"$MYSQL_ROOT_PASSWORD" --single-transaction "$MYSQL_DATABASE"' > backup.sql
prod exec -T app tar -czf - -C /app/data . > uploads.tar.gz
```

> **The dump is readable by anyone who gets the file.** Uploaded documents and staff TOTP secrets are encrypted, but the answers families give are not: `backup.sql` contains names, phone numbers, national IDs, income and case notes in plain text. Encrypt the server's disk, encrypt the dump before it leaves the server, and limit who can read either. [Privacy](privacy.md) lists what is encrypted and what is not.

**Back up `DATA_ENCRYPTION_KEY` too, separately from the data.** Without it the documents in the backup cannot be opened, and a key stored next to the backup protects nobody.

**Restore.** The commands below replace the current database, so check first that you are on the right server. Use the same `DATA_ENCRYPTION_KEY` as the original installation.

```bash
prod up -d mysql
prod stop app
prod exec -T mysql sh -c 'mysql -u root -p"$MYSQL_ROOT_PASSWORD" -e "DROP DATABASE IF EXISTS $MYSQL_DATABASE; CREATE DATABASE $MYSQL_DATABASE CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_ai_ci"'
prod exec -T mysql sh -c 'mysql -u root -p"$MYSQL_ROOT_PASSWORD" "$MYSQL_DATABASE"' < backup.sql
prod run --rm --no-deps -T app tar -xzf - -C /app/data < uploads.tar.gz
prod up -d
```

Practise this on a separate machine before you need it. A restore has worked when you can sign in and open an uploaded document.

The platform does not delete old applications by itself, so backups and the database keep growing, and what you delete elsewhere stays in old backups. Decide how long you keep them.

## 7. Updating and failed migrations

1. Take a backup (section 6).
2. Pull the new code and run the same `up -d --build` command. Migrations in `drizzle/` run automatically before the server accepts requests.
3. Run the decision register command again to add any new entries.

**If a migration stops half way.** MySQL commits every `CREATE` and `ALTER` statement at once, so a failed migration is not undone: some of its changes stay. The server then refuses to start, Compose keeps restarting it, and each new attempt fails on the part that was already applied.

1. Stop the app and read the reason in the lines that start with `[Migrate]`:

   ```bash
   prod stop app
   prod logs --tail 100 app
   ```

2. Restore the backup you took before the update (section 6), but do not run its last line yet.
3. Go back to the code version you had before, then start it: `prod up -d --build`.
4. Fix the cause (a full disk and an interrupted container are common ones), then update again.

On a new installation with no data yet, `prod down -v` deletes the database **and the uploads** so you can start clean. Never use it once you have real applications. If you have data and no backup, do not delete anything: compare the failed file in `drizzle/` with the tables and finish the missing statements by hand.

**If the server says migrations were skipped.** It stops with an error that names the migrations folder when a migration there has an older timestamp than the last one applied, because that migration would never run. This happens when you add your own migrations and then merge newer ones from here. Regenerate yours with `pnpm db:generate` so that they come last.

**Time zone.** The app runs in UTC and sets every MySQL session to UTC, so the time zone of your servers does not affect it. If you read the database by hand, run `SET time_zone = '+00:00'` first to see the same times.

## 8. HTTPS and reverse proxy

Do not expose port 3000 directly. Put a reverse proxy (Traefik, Caddy, nginx, a cloud load balancer) in front, terminate TLS there, forward to the app, and set `TRUST_PROXY` to the number of proxies in front of the app (add one for a CDN). The compose example publishes the app on `127.0.0.1:3000` only (change it with `APP_BIND_ADDRESS` / `APP_PORT`), so a proxy on the same host can reach it while the internet cannot. Over HTTPS the app sends `Strict-Transport-Security` with `includeSubDomains`, so give it its own subdomain unless every subdomain below its address is also served over HTTPS. On a platform whose proxy joins the Docker network itself, remove the `ports:` section and keep `expose`.

The app accepts plain JSON requests only and refuses compressed request bodies (status 415). Browsers do not compress what they send; only check that nothing in front of the app does. Compressed responses are not affected.

Each signed-in user can have at most two large uploads (over 1 MB) in progress at once; a third is refused with a message asking them to wait.

**Run one app instance.** Sign-in rate limits and the upload limit are counted in the memory of the server process, so two instances would each allow the full number. Scheduled jobs take a database lock and are safe either way.

## 9. Health check

`GET /healthz` is checked by the image's `HEALTHCHECK` every 30 seconds (60 s start period, to allow migrations). Point your monitor or load balancer at the same path.

## 10. Production checklist

- All secrets are unique and random; none are the demo values.
- `SMS_PROVIDER=webhook` with a working `https` gateway, a spending limit at the provider, and an alert on the daily limit.
- HTTPS enabled and `TRUST_PROXY` correct.
- Disk and backups encrypted; backups scheduled; a restore tested, opening an uploaded document afterwards.
- `DATA_ENCRYPTION_KEY` stored safely outside the server, separate from the backups.
- Decision register filled, and its default answers reviewed.
- Organization profile customized.
- [Privacy](privacy.md) read, and your own notice to families and retention period decided.
- The project is an early release; review it against your own security and privacy requirements first. The payments module is disabled.
