import { describe, expect, it } from "vitest";
import { policyTemplatesV2 } from "../rulesEngine";
import { scoringProgramIncomeBands } from "../rules/v2/bands";
import { policyContentHash, windowContains, windowsOverlap } from "./policyVersioning";

const at = (iso: string) => new Date(iso);
const published = () => ({
  fieldSchema: { fields: [{ id: "monthlyIncome" }] },
  ruleSchema: JSON.parse(JSON.stringify(policyTemplatesV2.nafaqa)),
  explanationSchema: { summary: "نسخة" },
  workflowSchema: null,
});

describe("بصمة محتوى النسخة المنشورة", () => {
  it("المكوّن المشترك منسوخ داخل ruleSchema عند الحفظ، فتعديل المكوّن بعدها لا يغيّر بصمة نسخة منشورة", () => {
    const version = published();
    const before = policyContentHash(version);
    const shared = scoringProgramIncomeBands("nafaqa");
    shared[0].effects = [{ type: "score", points: 99 }];
    expect(policyContentHash(version)).toBe(before);
    expect(before).toMatch(/^[0-9a-f]{64}$/);
  });

  it("ترتيب المفاتيح لا يغيّر البصمة، وأي تغيير في المحتوى المنشور يغيّرها، وworkflowSchema الفارغ صريح", () => {
    const version = published();
    const reordered = {
      workflowSchema: null,
      explanationSchema: { summary: "نسخة" },
      ruleSchema: Object.fromEntries(Object.entries(version.ruleSchema).reverse()),
      fieldSchema: version.fieldSchema,
    };
    expect(policyContentHash(reordered)).toBe(policyContentHash(version));
    const changed = published();
    changed.ruleSchema.factors[0].bands[0].effects[0].points = 26;
    expect(policyContentHash(changed)).not.toBe(policyContentHash(version));
    expect(policyContentHash({ ...version, workflowSchema: {} })).not.toBe(
      policyContentHash(version)
    );
    expect(policyContentHash({ ...version, workflowSchema: undefined })).toBe(
      policyContentHash(version)
    );
  });
});

describe("نوافذ السريان نصف المفتوحة [effectiveFrom, effectiveTo)", () => {
  const first = {
    effectiveFrom: at("2026-09-01T00:00:00.000Z"),
    effectiveTo: at("2026-10-01T00:00:00.000Z"),
  };
  it("التعاقب ليس تداخلًا، والتداخل الجزئي والمفتوح تداخل، والنافذة الصفرية لا تتداخل", () => {
    expect(
      windowsOverlap(first, { effectiveFrom: at("2026-10-01T00:00:00.000Z"), effectiveTo: null })
    ).toBe(false);
    expect(
      windowsOverlap(first, { effectiveFrom: at("2026-09-30T23:59:59.999Z"), effectiveTo: null })
    ).toBe(true);
    expect(
      windowsOverlap({ effectiveFrom: at("2026-08-01T00:00:00.000Z"), effectiveTo: null }, first)
    ).toBe(true);
    expect(
      windowsOverlap(first, {
        effectiveFrom: at("2026-09-15T00:00:00.000Z"),
        effectiveTo: at("2026-09-15T00:00:00.000Z"),
      })
    ).toBe(false);
  });

  it("30/9 في الأولى و1/10 في الثانية، والحد بالمللي ثانية", () => {
    expect(windowContains(first, at("2026-09-30T12:00:00.000Z"))).toBe(true);
    expect(windowContains(first, at("2026-10-01T00:00:00.000Z"))).toBe(false);
    expect(
      windowContains(
        { effectiveFrom: at("2026-10-01T00:00:00.000Z"), effectiveTo: null },
        at("2026-10-01T00:00:00.000Z")
      )
    ).toBe(true);
  });
});
