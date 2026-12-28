// إنشاء حساب موظف (أو إعادة تعيينه) من سطر الأوامر، وهو طريق أول مدير للنظام. يقرأ DATABASE_URL من البيئة أو من .env.
//   داخل الحاوية/الإنتاج (الأمر مجمّع في dist):  node dist/create-staff-user.js --email admin@example.org --name "مدير النظام" --role system_admin
//   في التطوير:                                   pnpm staff:create --email cw@example.org --name "باحث" --role researcher,committee_member
// --role: رموز الأدوار مفصولة بفواصل. لا يُجمع auditor مع غيره. إعادة التعيين تستبدل أدوار الحساب كلها بما يُمرَّر هنا.
// خيارات إضافية: --promote (تحويل حساب متقدم بالبريد نفسه إلى موظف عن قصد)، --keep-totp (إعادة تعيين كلمة المرور فقط)،
//                --enable (إعادة تفعيل حساب معطّل).
// تُطبع كلمة المرور المؤقتة مرة واحدة فقط، ويُلزم صاحبها بتغييرها وتفعيل تطبيق المصادقة عند أول دخول.
import "dotenv/config";
import { parseArgs } from "node:util";
import { getDb } from "../server/db";
import { ROLE_LABELS_AR, STAFF_ROLES } from "../shared/permissions";
import {
  ProvisionError,
  parseRoleArgument,
  provisionStaffUser,
} from "../server/auth/staffAccounts";

const args =
  '--email <البريد> --name "<الاسم>" --role <دور[,دور...]> [--promote] [--keep-totp] [--enable]';
const usage = [
  "الاستخدام:",
  `  داخل الحاوية/الإنتاج:  node dist/create-staff-user.js ${args}`,
  `  في التطوير:            pnpm staff:create ${args}`,
  "",
  "الأدوار (افصل بينها بفاصلة، مثل --role researcher,committee_chair):",
  ...STAFF_ROLES.map(role => `  ${role.padEnd(20)} ${ROLE_LABELS_AR[role]}`),
  "  المدقق auditor لا يُجمع مع أي دور آخر.",
].join("\n");

async function main(): Promise<number> {
  let values: {
    email?: string;
    name?: string;
    role?: string;
    promote?: boolean;
    "keep-totp"?: boolean;
    enable?: boolean;
    help?: boolean;
  };
  try {
    ({ values } = parseArgs({
      options: {
        email: { type: "string" },
        name: { type: "string" },
        role: { type: "string" },
        promote: { type: "boolean" },
        "keep-totp": { type: "boolean" },
        enable: { type: "boolean" },
        help: { type: "boolean", short: "h" },
      },
      strict: true,
    }));
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    console.error(usage);
    return 2;
  }
  if (values.help) {
    console.log(usage);
    return 0;
  }
  if (!values.email || !values.role) {
    console.error(usage);
    return 2;
  }
  const parsed = parseRoleArgument(values.role);
  if ("error" in parsed) {
    console.error(parsed.error);
    console.error(usage);
    return 2;
  }
  if (!process.env.DATABASE_URL) {
    console.error("DATABASE_URL غير مضبوط (في البيئة أو ملف .env).");
    return 2;
  }

  const db = await getDb();
  try {
    const result = await provisionStaffUser({
      email: values.email,
      name: values.name,
      roles: parsed.roles,
      promoteApplicant: values.promote === true,
      keepTotp: values["keep-totp"] === true,
      enable: values.enable === true,
    });
    const roleText = result.roles.map(role => `${ROLE_LABELS_AR[role]} (${role})`).join("، ");
    console.log(
      result.action === "created"
        ? `تم إنشاء حساب الموظف رقم ${result.userId} للبريد ${result.email} بالأدوار: ${roleText}.`
        : `تمت إعادة تعيين الحساب رقم ${result.userId} (${result.email}) بالأدوار: ${roleText}، وأُبطلت ${result.revokedSessions} جلسة.`
    );
    if (result.disabled)
      console.log("تنبيه: الحساب معطّل ولن يتمكن من الدخول. أضف --enable لإعادة تفعيله.");
    console.log("");
    console.log("كلمة المرور المؤقتة (تظهر هذه المرة فقط، سلّمها لصاحبها بقناة آمنة):");
    console.log(`  ${result.temporaryPassword}`);
    console.log("");
    console.log(
      result.totpReset
        ? "عند أول دخول: يغيّر كلمة المرور ويفعّل تطبيق المصادقة (TOTP)."
        : "عند أول دخول: يغيّر كلمة المرور؛ تطبيق المصادقة الحالي يبقى كما هو."
    );
    return 0;
  } catch (error) {
    console.error(
      error instanceof ProvisionError
        ? error.message
        : `تعذر تنفيذ الأمر: ${error instanceof Error ? error.message : String(error)}`
    );
    return 1;
  } finally {
    // drizzle(DATABASE_URL) ينشئ مجمع اتصالات mysql2 بواجهة الاستدعاء الراجع؛ نغلقه ليخرج الأمر فورًا.
    const pool = (db as unknown as { $client?: { end?: (callback: () => void) => unknown } } | null)
      ?.$client;
    if (pool?.end)
      await new Promise<void>(resolve => {
        try {
          pool.end!(() => resolve());
        } catch {
          resolve();
        }
      });
  }
}

main().then(
  code => process.exit(code),
  error => {
    console.error(error);
    process.exit(1);
  }
);
