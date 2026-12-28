// بذور سجل القرارات المؤسسية. يقرأ DATABASE_URL من البيئة أو من .env.
//   في التطوير:  npx tsx scripts/seed-decision-register.ts            (يدرج الرموز الناقصة فقط)
//                npx tsx scripts/seed-decision-register.ts --dry-run  (يعرض ما سيُدرج دون كتابة)
// الإدراج متساوي الأثر بالرمز: لا يُكتب فوق بند موجود أبدًا (حتى لو حرره مسؤول السياسة أو حُسم)، فتشغيله مرتين لا يغيّر شيئًا.
// البذور بلا منشئ ولا محرر (createdByUserId = updatedByUserId = NULL)، ولكل بند مُدرج حدث «created» في institutional_decision_events.
import "dotenv/config";
import { inArray } from "drizzle-orm";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { institutionalDecisionEvents, institutionalDecisions } from "../drizzle/schema";
import type { DbOrTx } from "../server/db";
import {
  DECISION_REGISTER_SEEDS,
  registerSnapshot,
  seedRowValues,
  type DecisionRegisterSeed,
} from "../server/domain/decisionRegister";

export type SeedDecisionRegisterResult = { inserted: string[]; existing: string[] };

/** يدرج البذور الناقصة في معاملة واحدة. INSERT IGNORE على القيد الفريد للرمز يحمي التشغيلين المتزامنين. */
export async function seedDecisionRegister(
  db: DbOrTx,
  seeds: readonly DecisionRegisterSeed[] = DECISION_REGISTER_SEEDS
): Promise<SeedDecisionRegisterResult> {
  return db.transaction(async tx => {
    const inserted: string[] = [];
    const existing: string[] = [];
    for (const seed of seeds) {
      const values = seedRowValues(seed);
      const result = await tx.insert(institutionalDecisions).ignore().values(values);
      const header = (Array.isArray(result) ? result[0] : result) as {
        affectedRows?: number;
        insertId?: number;
      };
      if (Number(header.affectedRows ?? 0) !== 1) {
        existing.push(seed.code);
        continue;
      }
      inserted.push(seed.code);
      await tx.insert(institutionalDecisionEvents).values({
        decisionId: Number(header.insertId),
        actorUserId: null,
        action: "created",
        before: null,
        after: registerSnapshot(values),
      });
    }
    return { inserted, existing };
  });
}

/** الرموز التي ستُدرج (للعرض بلا كتابة). */
export async function missingSeedCodes(
  db: DbOrTx,
  seeds: readonly DecisionRegisterSeed[] = DECISION_REGISTER_SEEDS
): Promise<string[]> {
  const rows = await db
    .select({ code: institutionalDecisions.code })
    .from(institutionalDecisions)
    .where(
      inArray(
        institutionalDecisions.code,
        seeds.map(seed => seed.code)
      )
    );
  const present = new Set(rows.map(row => row.code));
  return seeds.map(seed => seed.code).filter(code => !present.has(code));
}

async function main(): Promise<number> {
  let values: { "dry-run"?: boolean; help?: boolean };
  try {
    ({ values } = parseArgs({
      options: { "dry-run": { type: "boolean" }, help: { type: "boolean", short: "h" } },
      strict: true,
    }));
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    return 2;
  }
  if (values.help) {
    console.log("الاستخدام: npx tsx scripts/seed-decision-register.ts [--dry-run]");
    return 0;
  }
  if (!process.env.DATABASE_URL) {
    console.error("DATABASE_URL غير مضبوط (في البيئة أو ملف .env).");
    return 2;
  }
  const { getDb } = await import("../server/db");
  const db = await getDb();
  if (!db) {
    console.error("تعذر الاتصال بقاعدة البيانات.");
    return 1;
  }
  try {
    if (values["dry-run"]) {
      const missing = await missingSeedCodes(db);
      console.log(
        missing.length
          ? `سيُدرج ${missing.length} بندًا: ${missing.join("، ")}`
          : "كل بنود السجل موجودة؛ لا شيء يُدرج."
      );
      return 0;
    }
    const result = await seedDecisionRegister(db);
    console.log(
      `أُدرج ${result.inserted.length} بندًا في سجل القرارات، وبقي ${result.existing.length} بندًا موجودًا دون تغيير.`
    );
    if (result.inserted.length) console.log(`المُدرجة: ${result.inserted.join("، ")}`);
    return 0;
  } finally {
    // drizzle(DATABASE_URL) ينشئ مجمع mysql2 بواجهة الاستدعاء الراجع: end() لا يعيد وعدًا، فاستدعاء .catch عليه يرمي TypeError بعد
    // بذر ناجح ويخرج الأمر بالرمز 1. يُغلق كما في create-staff-user.ts وseed-local.ts.
    const pool = (db as unknown as { $client?: { end?: (callback: () => void) => unknown } })
      .$client;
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

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().then(
    code => process.exit(code),
    error => {
      console.error(error instanceof Error ? error.message : error);
      process.exit(1);
    }
  );
}
