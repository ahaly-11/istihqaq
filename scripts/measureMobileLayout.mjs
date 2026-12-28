// فحص تخطيط الجوال: يفتح كل مسار في scripts/mobile-routes.json عند كل عرض فيه
// (360 و390 و430px افتراضيًا) في Chrome عبر بروتوكول DevTools (CDP)، ويقيس:
//   1. التمرير الأفقي للصفحة: scrollWidth > clientWidth، أو عنصر ظاهر أعرض من الشاشة خارج حاويات التمرير الأفقي المقصودة (auto/scroll)،
//      ولو قصّته حاوية overflow-x:hidden مثل #root، فالمقصوص لا يبلغه المستخدم.
//   2. أهداف اللمس: كل عنصر تفاعلي ظاهر أصغر من 44×44 (getBoundingClientRect). الرابط داخل سطر نص يُعد تنبيهًا لا فشلًا (WCAG 2.5.8)،
//      وخانة الاختيار داخل <label> بحجم كافٍ تُقاس بحجم الـ label.
// الدخول بحسابات scripts/seed-local.ts الحقيقية: المتقدم برمز الجوال من بديل الرسائل (/codes/<جوال>)، والموظف بكلمة المرور ورمز
// المصادقة الحالي من مساعد التجربة (/api/state). الجلسة تُضبط كعكةً في المتصفح (Network.setCookie) ولا تُطبع.
//
// الاستعمال (بعد local-up.ps1 أو بناء محلي مع seed-local):
//   node scripts/measureMobileLayout.mjs                        # كل المسارات والعروض، ورمز خروج 1 عند أي مخالفة
//   node scripts/measureMobileLayout.mjs --only=/casework       # المسارات التي تحتوي النص فقط
//   node scripts/measureMobileLayout.mjs --json=report.json     # التقرير الكامل في ملف
// عناصر المسار: {app:<جوال>} أحدث طلب للمتقدم، و{round:<بريد>} أحدث جولة في «جولاتي»، و{appeal:<بريد>} أول اعتراض في طابور ذلك المراجع
// (المستلم أولًا ثم قيد المراجعة ثم أي حالة، appeals.queue بجلسته). و"steps" في المسار نقرات متتابعة بعد التحميل قبل القياس (لشاشة لا
// يبلغها رابط، مثل درج محرر المعايير): {"click": "<نص الزر>", "contains": true?, "scope": "<محدد CSS>"?}، و"expect" شرط بعدها:
// {"dialog": "<اسم الحوار أو عنوانه>", "selector": "<محدد CSS ظاهر>", "text": "<نص يحويه العنصر الظاهر>"}، وعدم تحققه فشل. وفي خطوة النقر "within": "<نص>" يحصر البحث في أول article يحوي النص (زر يتكرر في بطاقات). والحوار المفتوح يُقاس تمريره الأفقي أيضًا.
// الارتفاع الرأسي (390×844): لكل مسار نسبة scrollHeight ÷ (innerHeight − ارتفاع ActionBar الثابت) للصفحة أو للحوار المفتوح،
// تُطبع وتُكتب في JSON (heightRatio) عند كل عرض، وتشمل الحاويات الداخلية ذات overflow-y auto/scroll؛ وعند قياس حوار يُطرح شريط داخل الحوار فقط (شريط الصفحة خلف طبقة الحوار فلا يُطرح، 0 إن لم يوجد)؛ و"maxScreens": رقم يفشل المسار إن تجاوزته عند عرض واحد فقط (heightGateWidth، الافتراضي 390). وخطوة {"fill": {"selector": "<CSS>", "value": "<نص>"}} تملأ حقلًا قبل القياس.
// المتغيرات: MOBILE_BASE_URL (افتراضيًا http://127.0.0.1:3000)، MOBILE_HELPER_URL (مساعد التجربة/بديل الرسائل، افتراضيًا
// http://127.0.0.1:4999)، MOBILE_CDP_URL (افتراضيًا http://127.0.0.1:9222)، MOBILE_ROUTES (ملف المسارات)، CHROME_PATH.
// إن لم يكن Chrome مفتوحًا بمنفذ التصحيح يُشغَّل مخفيًا (--headless=new) بملف تعريف مؤقت ويُغلق في النهاية.
import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  FILL_SCRIPT,
  HEIGHT_SCRIPT,
  contentHeight,
  exceedsMaxScreens,
  heightGateApplies,
  heightRatio,
  parseMaxScreens,
  parseStep,
  stepOutcome,
  stepsReached,
} from "./mobileMeasureLib.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const BASE_URL = (process.env.MOBILE_BASE_URL ?? "http://127.0.0.1:3000").replace(/\/$/, "");
const HELPER_URL = (process.env.MOBILE_HELPER_URL ?? "http://127.0.0.1:4999").replace(/\/$/, "");
const CDP_URL = (process.env.MOBILE_CDP_URL ?? "http://127.0.0.1:9222").replace(/\/$/, "");
const ROUTES_FILE = resolve(process.env.MOBILE_ROUTES ?? join(here, "mobile-routes.json"));
const arg = name =>
  process.argv.find(item => item.startsWith(`--${name}=`))?.slice(name.length + 3);
const ONLY = arg("only");
const JSON_OUT = arg("json");
const config = JSON.parse(readFileSync(ROUTES_FILE, "utf8"));
const WIDTHS = config.widths ?? [360, 390, 430];
const HEIGHT = config.height ?? 844;
const MIN_TARGET = config.minTouchTarget ?? 44;
const MOBILE_UA =
  "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Mobile Safari/537.36";
const sleep = ms => new Promise(done => setTimeout(done, ms));

// ---- Chrome و CDP --------------------------------------------------------------------------------------------
async function cdpReachable() {
  try {
    return (await fetch(`${CDP_URL}/json/version`)).ok;
  } catch {
    return false;
  }
}

function chromePath() {
  const candidates = [
    process.env.CHROME_PATH,
    "C:/Program Files/Google/Chrome/Application/chrome.exe",
    "C:/Program Files (x86)/Google/Chrome/Application/chrome.exe",
    "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
    "/usr/bin/google-chrome",
    "/usr/bin/chromium",
    "/usr/bin/chromium-browser",
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  ];
  return candidates.find(item => item && existsSync(item));
}

async function ensureChrome() {
  if (await cdpReachable()) return null;
  const exe = chromePath();
  if (!exe)
    throw new Error(
      `Chrome غير مفتوح بمنفذ التصحيح على ${CDP_URL} ولم يُعثر عليه. شغّله بـ --remote-debugging-port=9222 أو اضبط CHROME_PATH.`
    );
  const port = new URL(CDP_URL).port || "9222";
  const profile = mkdtempSync(join(tmpdir(), "istihqaq-mobile-"));
  const child = spawn(
    exe,
    [
      "--headless=new",
      `--remote-debugging-port=${port}`,
      `--user-data-dir=${profile}`,
      "--no-first-run",
      "--no-default-browser-check",
      "--disable-gpu",
      "about:blank",
    ],
    { stdio: "ignore" }
  );
  for (let attempt = 0; attempt < 50; attempt++) {
    if (await cdpReachable()) return { child, profile };
    await sleep(200);
  }
  child.kill();
  throw new Error(
    `تعذر تشغيل Chrome المخفي بمنفذ التصحيح ${port}. إن كان المنفذ مشغولًا ببرنامج آخر فاختر غيره: MOBILE_CDP_URL=http://127.0.0.1:9333`
  );
}

function connect(url) {
  return new Promise((resolveConnection, reject) => {
    const socket = new WebSocket(url);
    const waiting = new Map();
    const listeners = new Map();
    let counter = 0;
    socket.addEventListener("open", () =>
      resolveConnection({
        send(method, params = {}) {
          return new Promise((done, fail) => {
            const id = ++counter;
            waiting.set(id, { done, fail });
            socket.send(JSON.stringify({ id, method, params }));
          });
        },
        once(method, timeoutMs = 20000) {
          return new Promise(done => {
            const timer = setTimeout(() => {
              listeners.delete(method);
              done(null);
            }, timeoutMs);
            listeners.set(method, params => {
              clearTimeout(timer);
              done(params);
            });
          });
        },
        close() {
          socket.close();
        },
      })
    );
    socket.addEventListener("message", event => {
      const payload = JSON.parse(event.data);
      if (payload.id && waiting.has(payload.id)) {
        const { done, fail } = waiting.get(payload.id);
        waiting.delete(payload.id);
        if (payload.error) fail(new Error(`${payload.error.message} (${payload.error.code})`));
        else done(payload.result);
      }
      if (payload.method && listeners.has(payload.method)) {
        const listener = listeners.get(payload.method);
        listeners.delete(payload.method);
        listener(payload.params);
      }
    });
    socket.addEventListener("error", reject);
  });
}

// ---- الدخول الحقيقي ---------------------------------------------------------------------------------------------
async function trpc(kind, path, input, token, extraCookie) {
  // اتصال مستقل لكل طلب: بين الطلبات قياسات أطول من مهلة خمول الخادم، وإعادة استعمال اتصال أغلقه تعطي «fetch failed».
  const headers = { "Content-Type": "application/json", Connection: "close" };
  const cookies = [token ? `app_session_id=${token}` : null, extraCookie].filter(Boolean);
  if (cookies.length) headers.Cookie = cookies.join("; ");
  const res =
    kind === "query"
      ? await fetch(
          `${BASE_URL}/api/trpc/${path}${input === undefined ? "" : `?input=${encodeURIComponent(JSON.stringify({ json: input }))}`}`,
          { headers }
        )
      : await fetch(`${BASE_URL}/api/trpc/${path}`, {
          method: "POST",
          headers,
          body: JSON.stringify({ json: input ?? null }),
        });
  const body = await res.json().catch(() => ({}));
  const setCookies = res.headers.getSetCookie?.() ?? [];
  const session = setCookies
    .map(cookie => cookie.match(/^app_session_id=([^;]*)/)?.[1])
    .find(Boolean);
  const otpDevice = setCookies.map(cookie => cookie.match(/^otp_device=[^;]*/)?.[0]).find(Boolean);
  if (body.error) throw new Error(`${path}: ${body.error.json?.message ?? res.status}`);
  return { data: body.result?.data?.json, session, otpDevice };
}

const sessions = new Map();
async function applicantSession(phone) {
  const before = Date.now() - 1000;
  // كوكي otp_device من طلب الرمز يعاد مع التحقق كما يفعل المتصفح (server/auth/otp.ts).
  const { otpDevice } = await trpc("mutation", "auth.requestOtp", { phone });
  const e164 = phone.replace(/^0/, "+966");
  for (let attempt = 0; attempt < 30; attempt++) {
    const entry = await fetch(`${HELPER_URL}/codes/${encodeURIComponent(e164)}`)
      .then(r => (r.ok ? r.json() : null))
      .catch(() => null);
    if (entry && entry.at >= before)
      return (
        await trpc("mutation", "auth.verifyOtp", { phone, code: entry.code }, undefined, otpDevice)
      ).session;
    await sleep(300);
  }
  throw new Error(`لم يصل رمز التحقق للرقم ${phone} إلى ${HELPER_URL}`);
}
// جلسة المتقدم تُحفظ بين التشغيلات في ملف مؤقت خارج المستودع (MOBILE_SESSION_CACHE)، وتُفحص بـ auth.me
// قبل إعادة استعمالها. فلا يطلب كل تشغيل كامل رمزًا جديدًا، وحد الرقم 10 رموز في 24 ساعة (server/auth/otp.ts). ولا تُطبع.
const SESSION_CACHE =
  process.env.MOBILE_SESSION_CACHE ?? join(tmpdir(), "istihqaq-mobile-applicant-sessions.json");
const readSessionCache = () => {
  try {
    return JSON.parse(readFileSync(SESSION_CACHE, "utf8"));
  } catch {
    return {};
  }
};
async function cachedApplicantSession(phone) {
  const key = `${BASE_URL} ${phone}`;
  const cached = readSessionCache()[key];
  if (cached && (await trpc("query", "auth.me", undefined, cached).catch(() => null))?.data?.id)
    return cached;
  const session = await applicantSession(phone);
  writeFileSync(SESSION_CACHE, JSON.stringify({ ...readSessionCache(), [key]: session }));
  return session;
}
async function staffSession(email) {
  const state = await fetch(`${HELPER_URL}/api/state`).then(r => r.json());
  const person = state.staff?.find(item => item.email === email);
  if (!person?.password)
    throw new Error(`الحساب ${email} غير موجود في مساعد التجربة (شغّل seed-local أولًا).`);
  const login = await trpc("mutation", "auth.staffLogin", { email, password: person.password });
  if (login.data.next !== "totp")
    throw new Error(`الحساب ${email} لم يطلب رمز المصادقة (${login.data.next}).`);
  const fresh = (await fetch(`${HELPER_URL}/api/state`).then(r => r.json())).staff.find(
    item => item.email === email
  );
  const verified = await trpc("mutation", "auth.staffVerifyTotp", {
    pendingToken: login.data.pendingToken,
    code: fresh.totp,
  });
  if (!verified.session) throw new Error(`لم تُفتح جلسة للحساب ${email}.`);
  return verified.session;
}
async function sessionFor(identity) {
  if (identity === "anonymous") return null;
  if (!sessions.has(identity)) {
    const [kind, who] = identity.split(/:(.*)/s);
    sessions.set(
      identity,
      kind === "applicant"
        ? await cachedApplicantSession(who)
        : kind === "staff"
          ? await staffSession(who)
          : Promise.reject(new Error(`هوية غير معروفة: ${identity}`))
    );
  }
  return sessions.get(identity);
}
const applicationIds = new Map();
/** أحدث طلب للمتقدم بجواله (applications.mine بجلسته)، يحل {app:…} و{appRound:…}. */
async function applicationIdFor(phone) {
  if (!applicationIds.has(phone)) {
    const mine = await trpc(
      "query",
      "applications.mine",
      undefined,
      await sessionFor(`applicant:${phone}`)
    );
    const id = mine.data?.[0]?.application?.id;
    if (!id) throw new Error(`لا طلب للمتقدم ${phone} (شغّل seed-local).`);
    applicationIds.set(phone, id);
  }
  return applicationIds.get(phone);
}
async function resolvePath(path) {
  let resolved = path;
  // {appRound:<جوال>,<بريد>}: جولة مغلقة لطلب ذلك المتقدم بعينه في «جولاتي» لذلك الحساب، صفحة بعد صفحة بمؤشرها
  // لا أحدث جولة مفتوحة له ({round:…}). فيقيس الرئيس شاشة جولة القرار المغلقة لطلب البنود لا الجولة المفتوحة.
  for (const match of Array.from(resolved.matchAll(/\{appRound:(0\d{9}),([^}]+)\}/g))) {
    const [placeholder, phone, email] = match;
    const applicationId = await applicationIdFor(phone);
    const session = await sessionFor(`staff:${email}`);
    let roundId;
    let cursor;
    for (;;) {
      const rows =
        (
          await trpc(
            "query",
            "committee.myRounds",
            cursor ? { tab: "closed", cursor } : { tab: "closed" },
            session
          )
        ).data ?? [];
      roundId = rows.find(row => row.applicationId === applicationId)?.roundId;
      if (roundId || !rows.length) break;
      cursor = rows[rows.length - 1].roundId;
    }
    if (!roundId) throw new Error("لا جولة مغلقة لهذا الطلب في جولات الحساب (شغّل seed-local)");
    resolved = resolved.replace(placeholder, String(roundId));
  }
  for (const match of Array.from(resolved.matchAll(/\{app:(0\d{9})\}/g)))
    resolved = resolved.replace(match[0], String(await applicationIdFor(match[1])));
  // {round:<بريد موظف>}: أحدث جولة في «جولاتي» لذلك العضو أو الرئيس (المفتوحة أولًا ثم المغلقة)، بجلسته (لقياس شاشة الجولة).
  for (const match of Array.from(resolved.matchAll(/\{round:([^}]+)\}/g))) {
    const email = match[1];
    let roundId;
    for (const tab of ["open", "closed"]) {
      roundId ??= (
        await trpc("query", "committee.myRounds", { tab }, await sessionFor(`staff:${email}`))
      ).data?.[0]?.roundId;
    }
    if (!roundId) throw new Error(`لا جولة في «جولاتي» للحساب ${email} (شغّل seed-local).`);
    resolved = resolved.replace(match[0], String(roundId));
  }
  // {appeal:<بريد موظف>}: أول اعتراض في طابور ذلك المراجع (المستلم ثم قيد المراجعة ثم أي حالة)، بجلسته، بدل معرّف ثابت.
  for (const match of Array.from(resolved.matchAll(/\{appeal:([^}]+)\}/g))) {
    const email = match[1];
    let appealId;
    for (const status of ["received", "under_review", undefined]) {
      appealId ??= (
        await trpc(
          "query",
          "appeals.queue",
          status ? { status } : undefined,
          await sessionFor(`staff:${email}`)
        )
      ).data?.items?.[0]?.appealId;
    }
    if (!appealId) throw new Error(`لا اعتراض في طابور ${email} (شغّل seed-local).`);
    resolved = resolved.replace(match[0], String(appealId));
  }
  return resolved;
}

// ---- القياس داخل الصفحة -------------------------------------------------------------------------------------------
const MEASURE = `(() => {
  const MIN = ${MIN_TARGET};
  const vw = document.documentElement.clientWidth;
  const visible = el => { const s = getComputedStyle(el); if (s.display === "none" || s.visibility === "hidden" || Number(s.opacity) === 0) return false; const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0 && !el.closest('[aria-hidden="true"], [inert]'); };
  const clipped = el => { const s = getComputedStyle(el); return s.position === "absolute" && (s.clip === "rect(0px, 0px, 0px, 0px)" || (el.getBoundingClientRect().width <= 1 && el.getBoundingClientRect().height <= 1)); };
  // حاوية تمرير أفقي مقصودة (auto أو scroll) يبلغ المستخدم ما فيها بالسحب. أما hidden وclip فتقص المحتوى ولا تُبلغه، ومنها #root
  // (client/src/index.css)، فالعنصر الأعرض من الشاشة داخلها مقصوص ويُعد فشلًا.
  const inScroller = el => { for (let p = el.parentElement; p && p !== document.body; p = p.parentElement) { const s = getComputedStyle(p); if (["auto", "scroll"].includes(s.overflowX)) return true; } return false; };
  const describe = el => { const r = el.getBoundingClientRect(); return { tag: el.tagName.toLowerCase(), role: el.getAttribute("role") || undefined, text: (el.innerText || el.getAttribute("aria-label") || el.getAttribute("placeholder") || el.value || "").trim().replace(/\\s+/g, " ").slice(0, 50), width: Math.round(r.width), height: Math.round(r.height), left: Math.round(r.left), right: Math.round(r.right), className: String(el.className || "").slice(0, 70) }; };
  const wide = [...document.querySelectorAll("body *")].filter(el => visible(el) && !clipped(el) && !inScroller(el)).filter(el => { const r = el.getBoundingClientRect(); return r.right > vw + 1 || r.left < -1; }).slice(0, 10).map(describe);
  const interactive = [...document.querySelectorAll('a[href], button, input:not([type="hidden"]), select, textarea, summary, [role="button"], [role="tab"], [role="link"], [role="checkbox"], [role="radio"], [role="switch"], [role="menuitem"], [role="combobox"], [tabindex]:not([tabindex="-1"])')].filter(el => visible(el) && !clipped(el));
  const small = [], inline = [];
  for (const el of interactive) {
    let target = el;
    if ((el.type === "checkbox" || el.type === "radio" || el.getAttribute("role") === "checkbox" || el.getAttribute("role") === "radio" || el.getAttribute("role") === "switch") && el.closest("label")) target = el.closest("label");
    if (el.tagName === "INPUT" && el.id) { const label = document.querySelector('label[for="' + CSS.escape(el.id) + '"]'); if (label && (el.type === "checkbox" || el.type === "radio" || el.type === "file")) target = label; }
    const r = target.getBoundingClientRect();
    if (r.width >= MIN && r.height >= MIN) continue;
    const isInline = el.tagName === "A" && getComputedStyle(el).display === "inline" && el.parentElement && /\\S/.test((el.parentElement.innerText || "").replace(el.innerText || "", ""));
    (isInline ? inline : small).push(describe(target));
  }
  // حوار مفتوح (درج أو نافذة ثابتة بتمرير رأسي) لا يزيد عرض الصفحة، فيُقاس تمريره الأفقي بنفسه.
  const dialogOverflow = [...document.querySelectorAll('[role="dialog"]')].filter(visible).filter(el => el.scrollWidth > el.clientWidth + 1).map(el => ({ name: el.getAttribute("aria-label") || ((el.querySelector("h2") || {}).innerText || "dialog").slice(0, 50), scrollWidth: el.scrollWidth, clientWidth: el.clientWidth }));
  return JSON.stringify({ path: location.pathname + location.search, viewport: window.innerWidth, clientWidth: vw, scrollWidth: document.documentElement.scrollWidth, horizontalOverflow: document.documentElement.scrollWidth > vw + 1 || dialogOverflow.length > 0 || wide.length > 0, dialogOverflow, wide, smallTargets: small, inlineLinkWarnings: inline, interactiveCount: interactive.length, title: document.title, heading: (document.querySelector("h1") || {}).innerText || null });
})()`;
const SETTLED = `(() => document.readyState === "complete" && !document.querySelector('[aria-busy="true"], .animate-spin, [data-loading="true"]'))()`;

const CLICK = step => `(() => {
  const within = ${JSON.stringify(step.within ?? null)};
  const scoped = ${JSON.stringify(step.scope ?? null)} ? document.querySelector(${JSON.stringify(step.scope ?? "")}) : document;
  // within: أول عنصر article (أو scope) نصه يحوي هذا النص، لزر يتكرر في بطاقات كثيرة (مثل «تعديل» في كل مسودة).
  const root = within && scoped ? [...scoped.querySelectorAll("article")].find(el => (el.innerText || "").includes(within)) ?? null : scoped;
  if (!root) return "no-scope";
  const want = ${JSON.stringify(step.click)};
  const text = el => (el.innerText || el.getAttribute("aria-label") || "").trim().replace(/\\s+/g, " ");
  // summary: عنوان قسم مطوي (<details>)، يُنقر أولًا ليظهر ما بداخله.
  const target = [...root.querySelectorAll('button, a[href], [role="button"], [role="tab"], summary')].find(el => ${step.contains ? "text(el).includes(want)" : "text(el) === want"});
  if (!target) return "no-target";
  if (target.disabled) return "disabled";
  target.scrollIntoView({ block: "center" }); target.click(); return "clicked";
})()`;
const EXPECT = expect => `(() => {
  const shown = el => { const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0; };
  const dialogs = [...document.querySelectorAll('[role="dialog"]')].filter(shown).map(el => [el.getAttribute("aria-label") || "", (el.querySelector("h2") || {}).innerText || ""].join(" "));
  const dialogOk = !${JSON.stringify(expect?.dialog ?? null)} || dialogs.some(name => name.includes(${JSON.stringify(expect?.dialog ?? "")}));
  const wantText = ${JSON.stringify(expect?.text ?? null)};
  const selectorOk = !${JSON.stringify(expect?.selector ?? null)} || [...document.querySelectorAll(${JSON.stringify(expect?.selector ?? "*")})].some(el => shown(el) && (!wantText || (el.innerText || "").includes(wantText)));
  return JSON.stringify({ ok: dialogOk && selectorOk, dialogs });
})()`;

async function settle(cdp) {
  // صفحة تطبيق واحدة: ننتظر انتهاء التحميل الأولي للبيانات (مؤشرات التحميل) حتى 10 ثوانٍ، ثم ثانية للاستقرار.
  for (let attempt = 0; attempt < 40; attempt++) {
    const settled = await cdp.send("Runtime.evaluate", {
      expression: SETTLED,
      returnByValue: true,
    });
    if (settled.result.value) break;
    await sleep(250);
  }
  await sleep(700);
}

async function measure(cdp, url, route = {}) {
  const loaded = cdp.once("Page.loadEventFired");
  await cdp.send("Page.navigate", { url });
  await loaded;
  await settle(cdp);
  const steps = [];
  for (const raw of route.steps ?? []) {
    const { type, step } = parseStep(raw);
    const expected = type === "fill" ? "filled" : "clicked";
    let done;
    // قد يظهر الهدف بعد اختفاء مؤشر التحميل بقليل، فيُنتظر حتى 10 ثوانٍ. وما لا يظهر بعدها يُحسب فشلًا.
    for (let attempt = 0; attempt < 40; attempt++) {
      done = (
        await cdp.send("Runtime.evaluate", {
          expression: type === "fill" ? FILL_SCRIPT(step) : CLICK(step),
          returnByValue: true,
        })
      ).result.value;
      if (done === expected) break;
      await sleep(250);
    }
    steps.push(stepOutcome(type, step, done));
    if (done !== expected) break;
    await settle(cdp);
  }
  const expectation =
    route.steps || route.expect
      ? JSON.parse(
          (
            await cdp.send("Runtime.evaluate", {
              expression: EXPECT(route.expect),
              returnByValue: true,
            })
          ).result.value
        )
      : null;
  const stepsOk = stepsReached(route, steps) && (!expectation || expectation.ok);
  const result = await cdp.send("Runtime.evaluate", { expression: MEASURE, returnByValue: true });
  if (result.exceptionDetails) throw new Error(result.exceptionDetails.text);
  const heightRaw = JSON.parse(
    (await cdp.send("Runtime.evaluate", { expression: HEIGHT_SCRIPT, returnByValue: true })).result
      .value
  );
  const fullHeight = contentHeight(heightRaw.scrollHeight, heightRaw.scrollers);
  const height = {
    ...heightRaw,
    contentHeight: fullHeight,
    ratio: Number(
      heightRatio(fullHeight, heightRaw.innerHeight, heightRaw.stickyBarHeight).toFixed(2)
    ),
  };
  return {
    ...JSON.parse(result.result.value),
    steps,
    stepsOk,
    dialogs: expectation?.dialogs,
    height,
  };
}

// ---- التشغيل -------------------------------------------------------------------------------------------------------
const routes = config.routes.filter(
  route => !ONLY || route.path.includes(ONLY) || (route.label ?? "").includes(ONLY)
);
if (!routes.length) {
  console.error(`لا مسار في ${ROUTES_FILE} يحوي «${ONLY}».`);
  process.exit(1);
}
const launched = await ensureChrome();
const target = await fetch(`${CDP_URL}/json/new?about:blank`, { method: "PUT" }).then(response =>
  response.json()
);
const cdp = await connect(target.webSocketDebuggerUrl);
await cdp.send("Page.enable");
await cdp.send("Runtime.enable");
await cdp.send("Network.enable");
await cdp.send("Emulation.setUserAgentOverride", { userAgent: MOBILE_UA, platform: "Android" });
await cdp.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });

const report = [];
let failures = 0,
  currentIdentity;
try {
  for (const route of routes) {
    let path;
    try {
      if (route.as !== currentIdentity) {
        await cdp.send("Network.clearBrowserCookies");
        const token = await sessionFor(route.as);
        if (token)
          await cdp.send("Network.setCookie", {
            name: "app_session_id",
            value: token,
            url: BASE_URL,
            httpOnly: true,
            sameSite: "Lax",
          });
        currentIdentity = route.as;
      }
      path = await resolvePath(route.path);
    } catch (error) {
      failures++;
      report.push({ route: route.path, as: route.as, error: error.message });
      console.log(`ERROR | ${route.path} | ${route.as} | ${error.message}`);
      continue;
    }
    for (const width of WIDTHS) {
      await cdp.send("Emulation.setDeviceMetricsOverride", {
        width,
        height: HEIGHT,
        deviceScaleFactor: 2,
        mobile: true,
      });
      const metrics = await measure(cdp, `${BASE_URL}${path}`, route);
      const redirected = metrics.path !== path;
      const maxScreens = parseMaxScreens(route);
      const gated = heightGateApplies(width, config) ? maxScreens : null;
      const tooTall = exceedsMaxScreens(metrics.height.ratio, gated);
      const ok =
        metrics.stepsOk &&
        !metrics.horizontalOverflow &&
        metrics.smallTargets.length === 0 &&
        !tooTall;
      if (!ok) failures++;
      report.push({
        route: route.path,
        label: route.label,
        as: route.as,
        width,
        ok,
        redirected,
        maxScreens,
        heightRatio: metrics.height.ratio,
        ...metrics,
      });
      const reasons = [
        metrics.scrollWidth > metrics.clientWidth + 1
          ? `overflow ${metrics.scrollWidth}>${metrics.clientWidth}`
          : null,
        metrics.wide.length
          ? `${metrics.wide.length} element(s) wider than the screen: ${metrics.wide
              .slice(0, 3)
              .map(item => `${item.tag} «${item.text}» ${item.left}..${item.right}`)
              .join("، ")}`
          : null,
        metrics.smallTargets.length
          ? `${metrics.smallTargets.length} target(s) <${MIN_TARGET}px: ${metrics.smallTargets
              .slice(0, 4)
              .map(
                item =>
                  `${item.tag}${item.role ? `[${item.role}]` : ""} «${item.text}» ${item.width}×${item.height}`
              )
              .join("، ")}`
          : null,
        metrics.inlineLinkWarnings.length
          ? `${metrics.inlineLinkWarnings.length} inline link warning(s)`
          : null,
        redirected ? `landed on ${metrics.path}` : null,
        tooTall ? `height ${metrics.height.ratio} screens > maxScreens ${gated}` : null,
        metrics.dialogOverflow.length
          ? `dialog overflow: ${metrics.dialogOverflow.map(item => `«${item.name}» ${item.scrollWidth}>${item.clientWidth}`).join("، ")}`
          : null,
        metrics.stepsOk
          ? null
          : `steps not reached (${metrics.steps.join(" → ")}; dialogs: ${JSON.stringify(metrics.dialogs ?? [])})`,
      ].filter(Boolean);
      console.log(
        `${ok ? "PASS" : "FAIL"} | ${width}px | ${route.label ?? route.path} (${path}) | ${route.as} | h×${metrics.height.ratio}${gated != null ? `/${gated}` : ""}${reasons.length ? " | " + reasons.join(" | ") : ""}`
      );
    }
  }
} finally {
  cdp.close();
  await fetch(`${CDP_URL}/json/close/${target.id}`).catch(() => undefined);
  // جلسة المتقدم تبقى للتشغيل التالي (SESSION_CACHE)؛ جلسات الموظفين تُغلق.
  for (const [identity, token] of sessions)
    if (typeof token === "string" && !identity.startsWith("applicant:"))
      await trpc("mutation", "auth.logout", undefined, token).catch(() => undefined);
  if (launched) {
    launched.child.kill();
    await sleep(500);
    try {
      rmSync(launched.profile, { recursive: true, force: true });
    } catch {
      /* ملف تعريف مؤقت مقفل: يُترك لنظام التشغيل */
    }
  }
}
if (JSON_OUT) writeFileSync(JSON_OUT, JSON.stringify(report, null, 2), "utf8");
const measured = report.filter(item => item.width);
console.log(
  `\nSUMMARY: ${measured.filter(item => item.ok).length}/${measured.length} route×width checks passed (${routes.length} routes × ${WIDTHS.join("/")}px)${report.some(item => item.error) ? `, ${report.filter(item => item.error).length} route(s) could not be prepared` : ""}`
);
process.exit(failures ? 1 : 0);
