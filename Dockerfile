# syntax=docker/dockerfile:1
#
# صورة الإنتاج لمنصة الدعم، لأي مضيف Docker (دليل النشر: docs/deployment.md).
#
# لماذا node:22-alpine؟ صورة أصغر وسطح هجوم أقل. اعتماديات التشغيل كلها JavaScript خالصة
# (mysql2 وbcryptjs وjose وdrizzle-orm وexpress)، وأدوات البناء ذات الملفات الأصلية
# (esbuild وrollup وlightningcss وtailwind oxide) لها نسخ musl مثبتة في pnpm-lock.yaml.
# وفيها wget (busybox) لفحص الصحة وtini من مستودع Alpine لتمرير إشارات الإيقاف.
#
#   docker build -t istihqaq .
#   docker run --env-file app.env -p 127.0.0.1:3000:3000 -v istihqaq_data:/app/data istihqaq
#   (127.0.0.1: يصل إليه وكيل HTTPS على الخادم نفسه ولا يصل إليه الإنترنت مباشرة، فترويسة عنوان الزائر موثوقة)

ARG NODE_IMAGE=node:22-alpine

# ---------------------------------------------------------------------------
# 1) البناء: كل الاعتماديات (بما فيها أدوات التطوير) ثم pnpm build
# ---------------------------------------------------------------------------
FROM ${NODE_IMAGE} AS build
WORKDIR /app
ENV COREPACK_ENABLE_DOWNLOAD_PROMPT=0
# pnpm 10.34.10 كما في packageManager بـ package.json
RUN corepack enable && corepack prepare pnpm@10.34.10 --activate

COPY package.json pnpm-lock.yaml ./
RUN --mount=type=cache,id=pnpm-store,target=/pnpm/store \
    pnpm install --frozen-lockfile --store-dir /pnpm/store

COPY . .
# متغيرات الواجهة تُضمَّن وقت البناء (اختيارية): مرّرها بـ --build-arg أو "Build Variable" في منصتك.
ARG VITE_ANALYTICS_ENDPOINT
ARG VITE_ANALYTICS_WEBSITE_ID
# فحص الأنواع قبل البناء، للكود والاختبارات وscripts/: صورة بخطأ أنواع لا تُبنى.
RUN pnpm check
# لا تضبط NODE_ENV هنا: pnpm install يتخطى devDependencies معه، وvite build يضبط وضع الإنتاج بنفسه.
RUN pnpm build

# ---------------------------------------------------------------------------
# 2) التشغيل: اعتماديات الإنتاج فقط + الحزمة المبنية + الهجرات
# ---------------------------------------------------------------------------
FROM ${NODE_IMAGE} AS runtime
WORKDIR /app
ENV COREPACK_ENABLE_DOWNLOAD_PROMPT=0

# tini: يمرر SIGTERM إلى node فتتوقف الحاوية فورًا عند إعادة النشر بدل انتظار SIGKILL.
RUN apk add --no-cache tini \
 && corepack enable && corepack prepare pnpm@10.34.10 --activate

COPY package.json pnpm-lock.yaml ./
RUN --mount=type=cache,id=pnpm-store,target=/pnpm/store \
    pnpm install --prod --frozen-lockfile --store-dir /pnpm/store \
 && rm -rf /root/.cache /root/.local/share/pnpm

# الحزمة المبنية: dist/index.js (الخادم)، وdist/public (الواجهة)، وdist/create-staff-user.js
# (أمر إنشاء حساب موظف داخل الحاوية: node dist/create-staff-user.js --email ... --name ... --role system_admin)
COPY --from=build /app/dist ./dist
# الهجرات (sql + meta/_journal.json) تُطبَّق تلقائيًا عند الإقلاع
COPY drizzle ./drizzle
# هوية الجهة (الاسم والشعار والألوان والتواصل): يقرؤها الخادم عند الإقلاع، وORGANIZATION_PROFILE_PATH يستبدلها بملف آخر
COPY config ./config

# مجلد البيانات الدائم (اربطه بـ Volume): الملفات المرفوعة في /app/data/uploads.
# الكود يبقى ملكًا لـ root (قراءة فقط للتطبيق)، والكتابة مسموحة في /app/data فقط.
RUN mkdir -p /app/data/uploads && chown -R node:node /app/data

ENV NODE_ENV=production \
    NPM_CONFIG_UPDATE_NOTIFIER=false \
    PORT=3000 \
    HOST=0.0.0.0 \
    STORAGE_DRIVER=local \
    STORAGE_LOCAL_DIR=/app/data/uploads

USER node
EXPOSE 3000

# يمهل الإقلاع (ومعه الهجرات) 60 ثانية قبل احتساب الفشل.
HEALTHCHECK --interval=30s --timeout=5s --start-period=60s --retries=3 \
  CMD wget -q -O /dev/null "http://127.0.0.1:${PORT}/healthz" || exit 1

ENTRYPOINT ["/sbin/tini", "--"]
CMD ["node", "dist/index.js"]
