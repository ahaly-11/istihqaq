import { defineConfig } from "vitest/config";
import path from "path";

// توقيت الاختبارات UTC كالخادم (server/_core/processTimeZone.ts)، فلا تختلف النتيجة بتوقيت جهاز المطوّر. ترثه عمليات الاختبار من هنا.
// TEST_TZ يجرّب توقيتًا آخر (الواجهة تعمل بتوقيت الهاتف)؛ والفحص الآلي على Linux يشغّلها بتوقيت الرياض.
process.env.TZ = process.env.TEST_TZ || "UTC";

const projectRoot = path.resolve(import.meta.dirname);
const UI_TESTS = "client/src/**/*.ui.test.tsx";

export default defineConfig({
  root: projectRoot,
  resolve: {
    alias: {
      "@": path.resolve(projectRoot, "client", "src"),
      "@shared": path.resolve(projectRoot, "shared"),
    },
  },
  test: {
    // الجناح الكامل يشغّل عشرات الملفات معًا، منها اختبارات MySQL حقيقية (resetDb في beforeEach) وواجهات jsdom ثقيلة. على جهاز
    // مشغول أو قليل الذاكرة تجاوز بعضها 20 ثانية في تشغيلات الجناح الكامل دون أي خلل وظيفي، وكل منها ينجح منفردًا في نحو ثانية.
    // المهلة الأطول لا تخفي تعليقًا حقيقيًا: الاختبار المعلّق يفشل بعدها أيضًا.
    testTimeout: 60_000,
    hookTimeout: 120_000,
    // shared/**: اختبارات عقد سير العمل بجوار ملفاتها.
    // scripts/samples/**: حقول البرامج النموذجية ومنفّذ بنائها.
    // scripts/ops/**: أداة المحاور (scripts/ops/axes.ts) وأداة القوالب.
    setupFiles: ["client/src/test/orgSetup.ts"],
    // مشروعان: اختبارات الواجهة (*.ui.test.tsx) في jsdom، وبقية الاختبارات في Node.
    projects: [
      {
        extends: true,
        test: {
          name: "node",
          environment: "node",
          include: [
            "shared/**/*.test.ts",
            "server/**/*.test.ts",
            "server/**/*.spec.ts",
            "scripts/ops/**/*.test.ts",
            "scripts/samples/**/*.test.ts",
            "scripts/*.test.ts",
            "client/src/**/*.test.ts",
            "client/src/**/*.spec.ts",
            "client/src/**/*.test.tsx",
            "client/src/**/*.spec.tsx",
          ],
          exclude: ["**/node_modules/**", UI_TESTS],
        },
      },
      {
        extends: true,
        test: { name: "ui", environment: "jsdom", include: [UI_TESTS] },
      },
    ],
  },
});
