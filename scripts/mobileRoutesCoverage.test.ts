/**
 * تغطية قياس الجوال: لا خطوة بلا مسار قياس. لكل برنامج من البرامج النموذجية الستة: كل خطوة متقدم (أقسام حقول البرنامج بإجابات
 * التجربة الكاملة) لها مسار في scripts/mobile-routes.json بعدد نقرات «التالي» الصحيح وتحقق من عنوان الخطوة وmaxScreens 2.5،
 * وكل خطوة من خطوات محرر المعايير الست لها مسار بتحقق من data-step وmaxScreens 3. فالقياس (measureMobileLayout.mjs)
 * يفشل إن لم تُبلغ خطوة (stepsReached وexpect)، وهذا الاختبار يفشل إن غابت خطوة عن المسارات.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  formFromApplicantData,
  stepsOf,
  visibleFieldsOf,
  type FieldDefinition,
} from "../client/src/lib/policyChoices";
import { EDITOR_STEPS } from "../client/src/lib/programEditor";
import { completeSampleAnswers } from "./samples/sampleDemoAnswers";
import { SAMPLE_PRODUCTS, sampleFieldSchema, type SampleProduct } from "./samples/samplePrograms";

type Step = { click?: string; scope?: string; within?: string; contains?: boolean };
type Route = {
  path: string;
  as: string;
  label?: string;
  steps?: Step[];
  expect?: { selector?: string; text?: string; dialog?: string };
  maxScreens?: number;
};
const routes = (
  JSON.parse(readFileSync(new URL("./mobile-routes.json", import.meta.url), "utf8")) as {
    routes: Route[];
  }
).routes;

/** هاتف مسودة كل برنامج في seed-local (PROGRAM_DRAFT_PRODUCTS: 0500000017 + ترتيب البرنامج). */
const PHONES: Record<SampleProduct, string> = {
  nafaqa: "0500000017",
  rent: "0500000018",
  debts: "0500000019",
  renovation: "0500000020",
  health: "0500000021",
  emergency: "0500000022",
};
const POLICY_CLICK: Record<SampleProduct, string> = {
  nafaqa: "معيار النفقة",
  rent: "معيار الإيجار",
  debts: "معيار سداد الديون",
  renovation: "معيار ترميم المنزل",
  health: "معيار المساعدة العلاجية",
  emergency: "معيار الإعانة الطارئة",
};

/** عناوين خطوات المتقدم: أقسام حزمة البرنامج الظاهرة بإجاباته الكاملة. */
function applicantStepTitles(product: SampleProduct): string[] {
  const all = (sampleFieldSchema(product).fields as unknown as FieldDefinition[]).filter(
    field => (field.stage ?? "applicant") === "applicant"
  );
  const form = formFromApplicantData(all, [], completeSampleAnswers(product));
  return stepsOf(all, visibleFieldsOf(all, [], form)).map(step => step.titleAr);
}

describe("مسار قياس لكل خطوة (متقدم ومحرر) لكل برنامج من الستة", () => {
  for (const product of SAMPLE_PRODUCTS) {
    const titles = applicantStepTitles(product);
    it(`${product}: كل خطوة متقدم (${titles.length}) لها مسار بعدد نقرات «التالي» وعنوانها وmaxScreens 2.5`, () => {
      expect(titles.length).toBeGreaterThan(0);
      titles.forEach((title, index) => {
        const found = routes.filter(
          route =>
            route.as === `applicant:${PHONES[product]}` &&
            route.path === `/apply?draft={app:${PHONES[product]}}` &&
            route.expect?.selector === "#apply-step-heading" &&
            route.expect.text === title
        );
        expect(found, `خطوة المتقدم «${title}» (${index + 1}) في ${product}`).toHaveLength(1);
        const steps = found[0].steps ?? [];
        expect(steps).toHaveLength(index);
        for (const step of steps)
          expect(step).toEqual({ click: "التالي", scope: "[data-testid=action-bar]" });
        expect(found[0].maxScreens).toBe(2.5);
      });
      // لا مسار متقدم زائد لهذا البرنامج عن خطواته (خطوة اختفت من الحزمة ولم يُحذف مسارها).
      expect(routes.filter(route => route.as === `applicant:${PHONES[product]}`)).toHaveLength(
        titles.length
      );
    });
    it(`${product}: كل خطوة من خطوات المحرر الست لها مسار بتحقق data-step وmaxScreens 3`, () => {
      EDITOR_STEPS.forEach((step, index) => {
        const found = routes.filter(
          route =>
            route.path === "/admin?tab=criteria" &&
            route.expect?.selector === `[data-testid=editor-step][data-step=${step.key}]` &&
            route.steps?.[0]?.click === POLICY_CLICK[product]
        );
        expect(found, `خطوة المحرر «${step.label}» في ${product}`).toHaveLength(1);
        const steps = found[0].steps ?? [];
        expect(steps[1]).toMatchObject({ click: "تعديل", within: "مسودة المراجعة السنوية" });
        if (index === 0) expect(steps).toHaveLength(2);
        else
          expect(steps[2]).toEqual({
            click: String(index + 1),
            scope: "[data-testid=program-editor] nav",
          });
        expect(found[0].expect?.dialog).toBe("محرر مسودة المعيار");
        expect(found[0].maxScreens).toBe(3);
      });
    });
  }
});
