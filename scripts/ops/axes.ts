/**
 * أداة محاور الحالة داخل صورة التشغيل. تُحزم إلى dist/workflow-axes.js (package.json build)
 * وتُشغَّل: node dist/workflow-axes.js --report | --verify   (DATABASE_URL من البيئة)
 * --report و--verify للقراءة فقط على المنطق المشترك (server/workflow/legacyAxes.ts)،
 * والمنطق في scripts/ops/axesTools.ts واختباره على MySQL حقيقية بجواره. لا يوجد --resync:
 * كل طلب يُنشأ بـ stateVersion أكبر من صفر، فلا صف يحتاج مزامنة الحالة القديمة، والمنفّذ وحده يكتب state.
 *   --report ومعه legacyReopenedProposals: عدد الاقتراحات التي ستُبطلها 0018 (legacy_reopened_decision)
 *                         وpolicyWindows0019: النسخ التي ستصحح 0019 نوافذها بالمؤشر النشط، والتي ستُقاعدها.
 * --households خطوة نشر ملزمة لـ 0021، وتحتاج DATA_ENCRYPTION_KEY (البصمة بمفتاحه المشتق):
 *   --households --report  قراءة فقط قبل التعبئة: الطلبات ذات الهوية القابلة للبصمة، والأسر والالتزامات المتوقعة.
 *   --households [--dry-run] التعبئة متساوية الأثر: الأسر بالبصمة، ثم الالتزامات.
 *   --households --verify  ok: true شرط فتح الاستقبال في النشر؛ رمز الخروج 1 عند أي خلل.
 */
import "dotenv/config";
import mysql from "mysql2/promise";
import { drizzle } from "drizzle-orm/mysql2";
import { pinPoolToUtc } from "../../server/_core/databaseTime";
import {
  computeLegacyMappings,
  loadLegacyApplicationFacts,
  verifyLegacyAxes,
} from "../../server/workflow/legacyAxes";
import { AXIS_KEYS } from "../../shared/workflow/axes";
import {
  backfillHouseholds,
  countLegacyReopenedProposals,
  reportHouseholds,
  reportPolicyWindows,
  verifyHouseholds,
} from "./axesTools";

/** --households بأوامره الثلاثة (يُفحص قبل --report و--verify القديمين، لأنهما يرافقانه). */
async function households(url: string) {
  const pool = pinPoolToUtc(mysql.createPool({ uri: url, connectionLimit: 2 }));
  const db = drizzle(pool);
  try {
    if (process.argv.includes("--report")) {
      console.log(JSON.stringify(await reportHouseholds(db), null, 2));
      return;
    }
    if (process.argv.includes("--verify")) {
      const verification = await verifyHouseholds(db);
      console.log(JSON.stringify(verification, null, 2));
      process.exitCode = verification.ok ? 0 : 1;
      return;
    }
    const result = await backfillHouseholds(db, {
      dryRun: process.argv.includes("--dry-run"),
      log: message => console.error(`[households] ${message}`),
    });
    console.log(JSON.stringify(result, null, 2));
  } finally {
    await pool.end().catch(() => undefined);
  }
}

async function main() {
  const url = process.env.DATABASE_URL;
  if (process.argv.includes("--households")) {
    if (!url) {
      console.error(
        "الاستعمال: DATABASE_URL=... DATA_ENCRYPTION_KEY=... node dist/workflow-axes.js --households [--report | --verify | --dry-run]"
      );
      process.exit(2);
    }
    await households(url);
    return;
  }
  const mode = process.argv.find(arg => ["--report", "--verify"].includes(arg));
  if (!mode || !url) {
    console.error(
      "الاستعمال: DATABASE_URL=... node dist/workflow-axes.js --report | --verify | --households [--report | --verify | --dry-run]"
    );
    process.exit(2);
  }
  const pool = pinPoolToUtc(mysql.createPool({ uri: url, connectionLimit: 2 }));
  const db = drizzle(pool);
  try {
    if (mode === "--report") {
      // قراءة فقط، وتصلح قبل 0017: الربط في الذاكرة وعدد الصفوف لكل تركيبة (حالة قديمة ← محاور).
      const mappings = await computeLegacyMappings(db);
      const combinations = new Map<string, number>();
      let rewritten = 0;
      for (const mapping of Array.from(mappings.values())) {
        const key = `${mapping.state} ← ${AXIS_KEYS.map(axis => mapping.axes[axis]).join("/")}`;
        combinations.set(key, (combinations.get(key) ?? 0) + 1);
      }
      const facts = await loadLegacyApplicationFacts(db);
      for (const item of Array.from(facts.values()))
        if (item.facts.state === "exception_review" || item.facts.state === "committee_voting")
          rewritten += 1;
      const reopened = await countLegacyReopenedProposals(
        db,
        new Map(
          Array.from(mappings.entries()).map(([id, mapping]) => [id, mapping.currentDecisionId])
        )
      );
      const windows = await reportPolicyWindows(db);
      const policyWindows0019 = {
        correctedCount: windows.correctedIds.length,
        correctedIds: windows.correctedIds,
        retiredCount: windows.retiredIds.length,
        retiredIds: windows.retiredIds,
      };
      console.log(
        JSON.stringify(
          {
            mode: "report",
            applications: mappings.size,
            stateRewrittenBy0017: rewritten,
            legacyReopenedProposals: reopened,
            policyWindows0019,
            combinations: Object.fromEntries(combinations),
          },
          null,
          2
        )
      );
      return;
    }
    // --verify
    const verification = await verifyLegacyAxes(db);
    const ok =
      verification.mappingMismatches.length === 0 &&
      verification.legacyStateMismatches.length === 0 &&
      verification.invariantViolations.length === 0;
    console.log(
      JSON.stringify(
        {
          mode: "verify",
          ok,
          checked: verification.checked,
          mappingMismatches: verification.mappingMismatches,
          legacyStateMismatches: verification.legacyStateMismatches,
          invariantViolations: verification.invariantViolations,
          combinations: Object.fromEntries(verification.combinations),
        },
        null,
        2
      )
    );
    process.exitCode = ok ? 0 : 1;
  } finally {
    await pool.end().catch(() => undefined);
  }
}

main().catch(error => {
  console.error(error);
  process.exit(1);
});
