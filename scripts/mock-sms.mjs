// مساعد التجربة المحلية — لبيئة التجربة واختبار القبول فقط، ولا يُستخدم في الإنتاج أبدًا.
//
// 1) بديل مزود الرسائل (SMS_PROVIDER=webhook): يستقبل POST /sms بصيغة { to, message, sender }
//    ويحفظ آخر رمز لكل رقم بدل إرساله برسالة حقيقية.
// 2) GET /codes/<phone>: آخر رمز لرقم معين (JSON) — يستخدمه سكربت البيانات واختبار القبول.
//    رسائل الإشعارات (kind = 'notification' من مهمة sms_dispatch) تُحفظ في قسم منفصل ولا تمس /codes أبدًا، ولو
//    احتوت ستة أرقام. والرسالة بلا kind تُعامل رمز دخول إن بدأت بنص رمز الدخول، وإلا إشعارًا (توافق مع مزوّد لا يرسل kind).
//    GET /notifications/<phone>: رسائل الإشعارات لرقم (JSON، الأحدث أولًا) — للطرفي.
// 3) GET /: لوحة عربية تعرض رموز التحقق الواردة، وحسابات الموظفين التجريبية مع رمز
//    تطبيق المصادقة (TOTP) الحالي لكل حساب، فتجرب كل الأطراف دون إعداد تطبيق مصادقة.
//
// التشغيل: node scripts/mock-sms.mjs   (أو تلقائيًا عبر docker-compose.local.yml)
import { createHmac } from "node:crypto";
import { readFileSync } from "node:fs";
import http from "node:http";

const PORT = Number(process.env.MOCK_SMS_PORT ?? 4999);
const HOST = process.env.MOCK_SMS_HOST ?? "0.0.0.0";
const TOKEN = process.env.MOCK_SMS_TOKEN ?? "local-sms-token";
const HELPER_FILE = process.env.LOCAL_HELPER_FILE ?? "";
const APP_PORT = process.env.LOCAL_APP_PORT ?? "3000";
const MAX_MESSAGES = 50;
const codes = new Map();
const messages = [];
const notifications = [];
/** بداية نص رمز الدخول في server/auth/sms.ts (otpMessage). */
const OTP_PREFIX = "رمز الدخول";
const isNotification = (kind, message) =>
  kind === "notification" ? true : kind === "otp" ? false : !String(message).startsWith(OTP_PREFIX);

/** RFC 4648 base32 — صيغة أسرار تطبيقات المصادقة. */
function base32Decode(input) {
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
  let bits = 0;
  let value = 0;
  const out = [];
  for (const char of input.replace(/[\s=]/g, "").toUpperCase()) {
    const index = alphabet.indexOf(char);
    if (index < 0) continue;
    value = (value << 5) | index;
    bits += 5;
    if (bits >= 8) {
      out.push((value >>> (bits - 8)) & 255);
      bits -= 8;
    }
  }
  return Buffer.from(out);
}

/** RFC 6238 TOTP (SHA-1، 6 أرقام، 30 ثانية) — مطابق لإعدادات otplib في الخادم. */
function totp(secret, now = Date.now()) {
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(Math.floor(now / 1000 / 30)));
  const digest = createHmac("sha1", base32Decode(secret)).update(counter).digest();
  const offset = digest[digest.length - 1] & 15;
  return ((digest.readUInt32BE(offset) & 0x7fffffff) % 1_000_000).toString().padStart(6, "0");
}

function readHelperFile() {
  if (!HELPER_FILE) return {};
  try {
    return JSON.parse(readFileSync(HELPER_FILE, "utf8"));
  } catch {
    return {};
  }
}

function state() {
  const now = Date.now();
  const file = readHelperFile();
  const staff = Array.isArray(file.staff) ? file.staff : [];
  const applicants = Array.isArray(file.applicants) ? file.applicants : [];
  // ملف المساعد من الإصدار السابق يحمل مجموعات العرض؛ ملف أقدم (role واحد) يُعرض تحت «حسابات أخرى» دون أن تتعطل الصفحة.
  const groupLabels = file.groups && typeof file.groups === "object" ? file.groups : {};
  return {
    secondsLeft: 30 - (Math.floor(now / 1000) % 30),
    applicants: applicants.map(person => ({
      name: person.name,
      phone: person.phone,
      scenario: person.scenario,
      state: person.state,
      referenceCode: person.referenceCode ?? null,
      onBehalf: person.onBehalf === true,
    })),
    groups: Object.entries(groupLabels).map(([key, label]) => ({ key, label: String(label) })),
    staff: staff.map(person => ({
      name: person.name,
      roles: Array.isArray(person.roles) ? person.roles : person.role ? [person.role] : [],
      roleLabel: person.roleLabel ?? person.role ?? "",
      group: person.group ?? "other",
      journey: person.journey ?? "",
      email: person.email,
      password: person.password,
      totp: person.totpSecret ? totp(person.totpSecret, now) : null,
    })),
    messages: messages.slice().reverse(),
    notifications: notifications.slice().reverse(),
  };
}

const page = `<!doctype html>
<html lang="ar" dir="rtl"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>مساعد التجربة المحلية</title>
<style>
  :root { color-scheme: light; --ink:#0f172a; --muted:#64748b; --line:#e2e8f0; --brand:#064e3b; --soft:#ecfdf5; }
  * { box-sizing: border-box; }
  body { margin:0; font-family: system-ui, "Segoe UI", Tahoma, sans-serif; background:#f8fafc; color:var(--ink); }
  main { max-width: 720px; margin: 0 auto; padding: 16px; }
  .warn { background:#fef3c7; border:1px solid #fcd34d; color:#78350f; border-radius:14px; padding:12px 14px; font-size:14px; line-height:1.7; }
  h1 { font-size: 22px; margin: 16px 0 4px; } h2 { font-size: 17px; margin: 22px 0 8px; }
  p.lead { color: var(--muted); margin: 0 0 12px; line-height: 1.7; font-size: 14px; }
  a.open { display:flex; align-items:center; justify-content:center; min-height:48px; background:var(--brand); color:#fff; border-radius:14px; text-decoration:none; font-weight:700; margin: 12px 0; }
  .card { background:#fff; border:1px solid var(--line); border-radius:16px; padding:14px; margin-bottom:10px; }
  .row { display:flex; justify-content:space-between; gap:8px; align-items:center; flex-wrap:wrap; }
  .label { color: var(--muted); font-size: 13px; }
  .code { font-family: ui-monospace, Consolas, monospace; font-size: 26px; font-weight: 800; letter-spacing: 4px; direction: ltr; color: var(--brand); }
  .mono { font-family: ui-monospace, Consolas, monospace; direction:ltr; unicode-bidi: embed; }
  .pill { background: var(--soft); color: var(--brand); border-radius: 999px; padding: 2px 10px; font-size: 12px; font-weight: 700; }
  button.copy { min-height: 44px; min-width: 44px; border:1px solid var(--line); background:#fff; border-radius:10px; padding: 0 12px; font: inherit; cursor:pointer; }
  .empty { color: var(--muted); font-size: 14px; padding: 8px 0; }
  .timer { color: var(--muted); font-size: 13px; }
  h3.group { font-size: 15px; margin: 18px 0 8px; color: var(--brand); border-bottom: 2px solid var(--soft); padding-bottom: 4px; }
  .journey { color: var(--muted); font-size: 13px; line-height: 1.7; margin: 4px 0 6px; }
  .proxy { background:#eff6ff; color:#1e3a8a; }
  nav.jump { display:flex; flex-wrap:wrap; gap:6px; margin: 6px 0 4px; }
  nav.jump a { display:inline-flex; align-items:center; min-height:44px; padding: 0 12px; border:1px solid var(--line); border-radius:999px; background:#fff; color:var(--brand); text-decoration:none; font-size:13px; font-weight:700; }
  .mono, .card strong { overflow-wrap:anywhere; }
</style></head>
<body><main>
  <div class="warn">⚠ أداة للتجربة المحلية فقط. تعرض رموزًا وكلمات مرور تجريبية لتسهيل تجربة الأطراف، ولا تُشغَّل أبدًا في الإنتاج.</div>
  <h1>مساعد التجربة المحلية</h1>
  <p class="lead">افتح المنصة من الزر أدناه. رمز التحقق الذي يُرسل للمتقدم يظهر هنا بدل رسالة الجوال، ورمز تطبيق المصادقة للموظفين يتجدد كل 30 ثانية.</p>
  <a class="open" id="open" href="#">فتح المنصة</a>
  <nav class="jump" id="jump" aria-label="انتقال سريع"></nav>
  <h2 id="sec-messages">رموز التحقق للمتقدمين <span class="pill">رسائل الجوال</span></h2>
  <div id="messages"></div>
  <h2 id="sec-notifications">رسائل الإشعارات النصية <span class="pill">sms_dispatch</span></h2>
  <p class="lead">تظهر هنا رسائل الاستكمال والتذكير والإغلاق والقرار حين تُفعَّل القناة (NOTIFY_SMS_ENABLED=true)، منفصلة عن رموز التحقق.</p>
  <div id="notifications"></div>
  <h2>حسابات الموظفين التجريبية — حساب لكل دور <span class="timer" id="timer"></span></h2>
  <p class="lead">لكل دور حساب مستقل حتى يظهر فصل الواجبات: من يدرس لا يقرر، ومن يكتب المعيار لا ينشره، والمنفعة يقترحها ويراجعها ويعتمدها أربعة أشخاص مختلفين.</p>
  <div id="staff"></div>
  <h2 id="sec-applicants">المتقدمون التجريبيون <span class="pill">الحالة عند التجهيز</span></h2>
  <p class="lead">ادخل برقم أي متقدم من صفحة الدخول (مقدم الطلب)، وسيظهر رمز التحقق أعلى هذه الصفحة. أي رقم جوال سعودي آخر ينشئ متقدمًا جديدًا.</p>
  <div id="applicants"></div>
</main>
<script>
  const appUrl = location.protocol + "//" + location.hostname + ":${APP_PORT}";
  document.getElementById("open").href = appUrl;
  const esc = s => String(s ?? "").replace(/[&<>"']/g, c => ({ "&":"&amp;", "<":"&lt;", ">":"&gt;", '"':"&quot;", "'":"&#39;" })[c]);
  const copyBtn = value => '<button class="copy" data-copy="' + esc(value) + '">نسخ</button>';
  const stateLabels = { submitted: "مقدَّم — بانتظار الدراسة", under_review: "قيد الدراسة — جاهز للقرار", ready_for_committee: "جاهز للجنة", committee_voting: "قيد التصويت", awaiting_documents: "بانتظار مستندات", exception_review: "مراجعة استثناء", approved: "معتمد", rejected: "مرفوض", ineligible: "غير مؤهل", closed: "مغلق", draft: "مسودة" };
  const staffCard = p =>
    '<div class="card"><div class="row"><strong>' + esc(p.name) + '</strong><span class="pill">' + esc(p.roleLabel) + '</span></div>' +
    (p.journey ? '<p class="journey">' + esc(p.journey) + '</p>' : "") +
    '<div class="row"><span class="label">البريد</span><span class="mono">' + esc(p.email) + '</span>' + copyBtn(p.email) + '</div>' +
    '<div class="row"><span class="label">كلمة المرور</span><span class="mono">' + esc(p.password) + '</span>' + copyBtn(p.password) + '</div>' +
    '<div class="row"><span class="label">رمز تطبيق المصادقة</span><span class="code">' + esc(p.totp ?? "—") + '</span>' + (p.totp ? copyBtn(p.totp) : "") + '</div></div>';
  // يجمع الحسابات بمجموعات ملف المساعد (بترتيب رحلة الطلب)، وما لا مجموعة له تحت «حسابات أخرى».
  function renderStaff(data) {
    const groups = data.groups.slice();
    const known = new Set(groups.map(g => g.key));
    if (data.staff.some(p => !known.has(p.group))) groups.push({ key: "__other", label: "حسابات أخرى" });
    const sections = groups.map(g => ({ g, members: data.staff.filter(p => (g.key === "__other" ? !known.has(p.group) : p.group === g.key)) })).filter(s => s.members.length);
    // انتقال سريع أعلى الصفحة: رسائل التحقق تتراكم فوق الحسابات، فيصل المشغّل إلى مجموعة دوره بلمسة واحدة.
    const jump = document.getElementById("jump");
    // لا يُعاد رسم الروابط كل ثانيتين إلا إن تغيرت، حتى لا تضيع لمسة المستخدم أثناء التحديث.
    const jumpHtml = '<a href="#sec-messages">رموز التحقق</a><a href="#sec-notifications">الإشعارات النصية</a>' + sections.map(s => '<a href="#grp-' + esc(s.g.key) + '">' + esc(s.g.label) + '</a>').join("") + '<a href="#sec-applicants">المتقدمون</a>';
    if (jump.innerHTML !== jumpHtml) jump.innerHTML = jumpHtml;
    return sections.map(s => '<h3 class="group" id="grp-' + esc(s.g.key) + '">' + esc(s.g.label) + '</h3>' + s.members.map(staffCard).join("")).join("");
  }
  // الهاتف يفتح الصفحة عبر http، فواجهة الحافظة الحديثة غير متاحة؛ نستخدم البديل القديم عندها.
  async function copyText(value) {
    if (navigator.clipboard && window.isSecureContext) { await navigator.clipboard.writeText(value); return; }
    const area = document.createElement("textarea");
    area.value = value; area.setAttribute("readonly", ""); area.style.position = "fixed"; area.style.opacity = "0";
    document.body.appendChild(area); area.select(); area.setSelectionRange(0, value.length);
    const ok = document.execCommand("copy"); document.body.removeChild(area);
    if (!ok) throw new Error("copy failed");
  }
  document.addEventListener("click", event => {
    const button = event.target && event.target.closest ? event.target.closest("[data-copy]") : null;
    if (!button) return;
    copyText(button.dataset.copy)
      .then(() => { button.textContent = "نُسخ"; })
      .catch(() => { button.textContent = "انسخه يدويًا"; })
      .finally(() => setTimeout(() => (button.textContent = "نسخ"), 1500));
  });
  async function refresh() {
    try {
      const data = await fetch("/api/state", { cache: "no-store" }).then(r => r.json());
      document.getElementById("timer").textContent = "يتجدد رمز المصادقة بعد " + data.secondsLeft + " ث";
      document.getElementById("messages").innerHTML = data.messages.length ? data.messages.map(m =>
        '<div class="card"><div class="row"><span class="mono">' + esc(m.to) + '</span><span class="label">' + esc(new Date(m.at).toLocaleTimeString("ar-SA")) + '</span></div>' +
        '<div class="row"><span class="code">' + esc(m.code) + '</span>' + copyBtn(m.code) + '</div></div>').join("")
        : '<div class="empty">لا توجد رسائل بعد. اطلب رمز تحقق من صفحة دخول المتقدم.</div>';
      document.getElementById("notifications").innerHTML = data.notifications.length ? data.notifications.map(m =>
        '<div class="card"><div class="row"><span class="mono">' + esc(m.to) + '</span><span class="label">' + esc(new Date(m.at).toLocaleTimeString("ar-SA")) + '</span></div>' +
        '<p class="journey">' + esc(m.message) + '</p></div>').join("")
        : '<div class="empty">لا توجد رسائل إشعار. القناة معطلة افتراضيًا.</div>';
      document.getElementById("staff").innerHTML = data.staff.length ? renderStaff(data)
        : '<div class="empty">لم تُجهَّز الحسابات بعد. شغّل أمر تجهيز البيانات التجريبية (انظر الدليل).</div>';
      document.getElementById("applicants").innerHTML = data.applicants.length ? data.applicants.map(a =>
        '<div class="card"><div class="row"><strong>' + esc(a.name) + '</strong><span class="pill">' + esc(stateLabels[a.state] || a.state || "لا يوجد طلب") + '</span></div>' +
        (a.onBehalf ? '<div class="row"><span class="pill proxy">قُدّم بالنيابة</span></div>' : "") +
        (a.scenario ? '<p class="journey">' + esc(a.scenario) + '</p>' : "") +
        (a.referenceCode ? '<div class="row"><span class="label">المرجع</span><span class="mono">' + esc(a.referenceCode) + '</span></div>' : "") +
        '<div class="row"><span class="label">رقم الجوال</span><span class="mono">' + esc(a.phone) + '</span>' + copyBtn(a.phone) + '</div></div>').join("")
        : '<div class="empty">لم تُجهَّز بيانات المتقدمين بعد.</div>';
    } catch {}
  }
  refresh();
  setInterval(refresh, 2000);
</script>
</body></html>`;

http
  .createServer((req, res) => {
    const url = new URL(req.url, `http://127.0.0.1:${PORT}`);
    if (req.method === "POST" && url.pathname === "/sms") {
      if (req.headers.authorization !== `Bearer ${TOKEN}`) {
        res.writeHead(401).end("bad token");
        return;
      }
      const chunks = [];
      req.on("data", chunk => chunks.push(chunk));
      req.on("end", () => {
        try {
          const { to, message, kind } = JSON.parse(Buffer.concat(chunks).toString("utf8"));
          if (to && message && isNotification(kind, message)) {
            notifications.push({
              to,
              message: String(message),
              kind: kind ?? "notification",
              at: Date.now(),
            });
            if (notifications.length > MAX_MESSAGES) notifications.shift();
            console.log(`[helper] notification for ${to}`);
            res
              .writeHead(200, { "Content-Type": "application/json" })
              .end(JSON.stringify({ ok: true }));
            return;
          }
          const code = String(message).match(/\d{6}/)?.[0];
          if (!to || !code) {
            res.writeHead(400).end("no code");
            return;
          }
          const entry = { to, code, at: Date.now(), message };
          codes.set(to, entry);
          messages.push(entry);
          if (messages.length > MAX_MESSAGES) messages.shift();
          console.log(`[helper] code for ${to}: ${code}`);
          res
            .writeHead(200, { "Content-Type": "application/json" })
            .end(JSON.stringify({ ok: true }));
        } catch {
          res.writeHead(400).end("bad json");
        }
      });
      return;
    }
    if (req.method === "GET" && url.pathname.startsWith("/codes/")) {
      const entry = codes.get(decodeURIComponent(url.pathname.slice("/codes/".length)));
      if (!entry) {
        res.writeHead(404).end("none");
        return;
      }
      res.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify(entry));
      return;
    }
    if (req.method === "GET" && url.pathname.startsWith("/notifications/")) {
      const phone = decodeURIComponent(url.pathname.slice("/notifications/".length));
      res
        .writeHead(200, {
          "Content-Type": "application/json; charset=utf-8",
          "Cache-Control": "no-store",
        })
        .end(JSON.stringify(notifications.filter(item => item.to === phone).reverse()));
      return;
    }
    if (req.method === "GET" && url.pathname === "/api/state") {
      res
        .writeHead(200, {
          "Content-Type": "application/json; charset=utf-8",
          "Cache-Control": "no-store",
        })
        .end(JSON.stringify(state()));
      return;
    }
    if (req.method === "GET" && url.pathname === "/") {
      res
        .writeHead(200, { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" })
        .end(page);
      return;
    }
    res.writeHead(404).end("not found");
  })
  .listen(PORT, HOST, () => console.log(`local trial helper on ${HOST}:${PORT}`));
