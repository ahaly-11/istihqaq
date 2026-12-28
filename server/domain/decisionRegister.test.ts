import { describe, expect, it } from "vitest";
import { institutionalDecisions } from "../../drizzle/schema";
import { describeWithMysql, useTestDatabase } from "../test/db";
import type { Tx } from "../workflow/contract";
import { CLASSIFICATION_DECISION_CODES, decisionCodeStatus } from "./benefitApproval";
import { policyTemplatesV2 } from "../rulesEngine";
import { TALLY_DECISION_CODE_ORDER } from "./deliberation/tally";
import { conditionProgramTemplates } from "@shared/fixtures/programs/conditionPrograms";
import {
  FINAL_THRESHOLD,
  INCOME_POINTS,
  NAFAQA_MINIMUM_AMOUNT,
} from "@shared/fixtures/programs/scoringPrograms";
import {
  CALENDAR_DECISION_CODE,
  REFERENCE_DATE_DECISION_CODE,
  STRENGTH_SPECIALS_DECISION_CODE,
} from "@shared/rules/conditionsV2";
import {
  DICTIONARY_CONCEPT_DECISION_CODES,
  DICTIONARY_DECISION_CODE,
} from "@shared/rules/dictionaryV2";
import { DECISION_CODE_IN_TEXT, DECISION_TITLES_AR } from "@shared/decisionTitles";
import {
  AFFECTED_AREA_PATTERN,
  DECISION_CODE_PATTERN,
  DECISION_REGISTER_SEEDS,
  DEFAULT_APPROVAL_DATE,
  compareDecisionCodes,
  decisionBlocksAutomation,
  loadDecisionCodeStatuses,
  registerDiff,
  registerEditError,
  registerSnapshot,
  registerStatusActionError,
  resolveEffectiveFromError,
  seedRowValues,
} from "./decisionRegister";

const byCode = new Map(DECISION_REGISTER_SEEDS.map(seed => [seed.code, seed]));

describe("بذور سجل القرارات", () => {
  it("بند واحد لكل عنوان في DECISION_TITLES_AR، بلا تكرار ولا نقص، وكل عنوان فريد", () => {
    expect(DECISION_REGISTER_SEEDS.map(seed => seed.code)).toEqual(Object.keys(DECISION_TITLES_AR));
    expect(byCode.size).toBe(DECISION_REGISTER_SEEDS.length);
    expect(new Set(DECISION_REGISTER_SEEDS.map(seed => seed.titleAr)).size).toBe(
      DECISION_REGISTER_SEEDS.length
    );
  });

  it("كل رمز يقرؤه المحرك أو مسار الاعتماد أو التصويت له بند في السجل", () => {
    for (const code of [
      CALENDAR_DECISION_CODE,
      REFERENCE_DATE_DECISION_CODE,
      STRENGTH_SPECIALS_DECISION_CODE,
      DICTIONARY_DECISION_CODE,
      ...Object.values(DICTIONARY_CONCEPT_DECISION_CODES),
      ...CLASSIFICATION_DECISION_CODES,
      ...TALLY_DECISION_CODE_ORDER,
      ...Object.values(policyTemplatesV2).flatMap(rule =>
        (rule.pendingDecisions ?? []).map(item => item.code)
      ),
      ...Object.values(conditionProgramTemplates).flatMap(rule =>
        rule.pendingDecisions.map(item => item.code)
      ),
    ])
      expect(byCode.has(code), code).toBe(true);
  });

  it("الحالات: دعم الحكومة بانتظار التأكيد ويحجب، ومبلغ النفقة والإيجار محسومان بقيمة مبدئية من المنصة لا تحجب", () => {
    for (const code of [
      "nafaqa-minimum-amount",
      "nafaqa-multiplier",
      "rent-presentation-gate",
      "rent-cap",
      "rent-half-order",
      "acceptance-threshold",
      "voting-rules",
      "band-boundaries",
      "condition-reference-date",
      "completion-and-appeal-terms",
      "privacy-and-retention",
    ]) {
      expect(byCode.get(code), code).toMatchObject({
        status: "resolved",
        blocksAutomation: 0,
        resolvedValue: { platformDefault: true, setOn: "2026-01-01" },
      });
      expect(seedRowValues(byCode.get(code)!), code).toMatchObject({
        approvedAt: DEFAULT_APPROVAL_DATE,
        effectiveFrom: DEFAULT_APPROVAL_DATE,
      });
    }
    expect(byCode.get("income-government-support")).toMatchObject({
      status: "pending_confirmation",
      blocksAutomation: 1,
    });
    for (const code of ["below-gate-handling", "evidence-conflicts"])
      expect(byCode.get(code)!.status, code).toBe("pending_confirmation");
    for (const code of [
      "voting-more-info-tie",
      "voting-unanimity-basis",
      "voting-approval-link",
      "deadline-extension",
      "age-calendar",
      "health-wait-duration",
    ])
      expect(byCode.get(code), code).toMatchObject({ status: "open", blocksAutomation: 1 });
    expect(byCode.get("sensitive-role-grants")).toMatchObject({
      status: "open",
      blocksAutomation: 0,
    });
  });

  it("نص الحسم يطابق الأرقام التي تطبقها القوالب: النقاط المطلوبة وأقل نفقة وأعلى شريحة دخل", () => {
    const arabicNumber = (value: number) => value.toLocaleString("en-US");
    expect(byCode.get("acceptance-threshold")!.resolutionAr).toContain(String(FINAL_THRESHOLD));
    expect(byCode.get("rent-presentation-gate")!.resolutionAr).toContain(String(FINAL_THRESHOLD));
    expect(byCode.get("nafaqa-minimum-amount")!.resolutionAr).toContain(
      arabicNumber(NAFAQA_MINIMUM_AMOUNT)
    );
    expect(byCode.get("band-income-ceiling")!.questionAr).toContain(
      arabicNumber(INCOME_POINTS[INCOME_POINTS.length - 1].moreThan!)
    );
    expect(byCode.get("entitlement-duration")!.resolutionAr).toContain("12 شهرًا");
    expect(byCode.get("completion-and-appeal-terms")!.resolutionAr).toContain("30 يومًا");
    // المدة تُقاس إلى تاريخ التقديم، ويُستثنى البرنامج الذي تُختار نسخته عند اكتمال التحقق.
    expect(byCode.get("condition-reference-date")!.resolutionAr).toContain("تاريخ تقديم الطلب");
    expect(byCode.get("condition-reference-date")!.resolutionAr).toContain("عند اكتمال التحقق");
    expect(byCode.get("sensitive-role-grants")!.safeConductAr).toContain(
      "لا يمنح أحد عضوية اللجنة لنفسه"
    );
  });

  it("كل بذرة صالحة للأعمدة: رمز ≤ 32، وعنوان ≤ 240، ومصدر ≤ 160، ومالك ≤ 180 دور لا اسم شخص، وسؤال وتصرف آمن غير فارغين، ومناطق بمفاتيح أعلام", () => {
    for (const seed of DECISION_REGISTER_SEEDS) {
      expect(seed.code, seed.code).toMatch(DECISION_CODE_PATTERN);
      expect(seed.titleAr.length, seed.code).toBeLessThanOrEqual(240);
      expect(seed.sourceRef.length, seed.code).toBeLessThanOrEqual(160);
      expect(seed.ownerLabel.length, seed.code).toBeLessThanOrEqual(180);
      // المنصة عامة لجهات كثيرة، فمالك السياسة «صاحب السياسة في الجهة» لا «في جهة بعينها».
      expect(["صاحب السياسة في الجهة", "إدارة المشروع"]).toContain(seed.ownerLabel);
      expect(seed.questionAr.trim().length, seed.code).toBeGreaterThan(5);
      expect(seed.safeConductAr.trim().length, seed.code).toBeGreaterThan(2);
      expect(seed.affectedAreas.length, seed.code).toBeGreaterThan(0);
      for (const area of seed.affectedAreas) expect(area, seed.code).toMatch(AFFECTED_AREA_PATTERN);
      if (seed.status === "resolved") expect(seed.resolutionAr, seed.code).toBeTruthy();
    }
  });

  // ما يراه غير المدقق من البذور بلا رمز بند ولا رقم سطر ولا قسم ولا رقم مرحلة ولا مفتاح إعداد.
  it("نصوص البذور الظاهرة (السؤال والتصرف الآمن والحسم وسببه) بلا رموز داخلية ولا مفاتيح إعداد", () => {
    const CODE = /W:\s?\d|P:\s?\d|§|المرحلة\s?\d|\bT\d{1,2}\b|\bD\d{1,2}\b|القاعدة\s?\d/;
    const CONFIG_KEY = /[a-z][A-Za-z]*_[a-z]|[a-z]+[A-Z][A-Za-z]*|[A-Za-z_]\s?=|\bv2\b/;
    for (const seed of DECISION_REGISTER_SEEDS) {
      const reason = (seed.resolvedValue as { reasonAr?: string } | undefined)?.reasonAr;
      for (const [field, text] of Object.entries({
        questionAr: seed.questionAr,
        safeConductAr: seed.safeConductAr,
        resolutionAr: seed.resolutionAr,
        reasonAr: reason,
      })) {
        if (!text) continue;
        expect(text, `${seed.code} ${field}`).not.toMatch(CODE);
        expect(text, `${seed.code} ${field}`).not.toMatch(DECISION_CODE_IN_TEXT);
        expect(text, `${seed.code} ${field}`).not.toMatch(/[A-Za-z]/);
        expect(text, `${seed.code} ${field}`).not.toMatch(CONFIG_KEY);
      }
    }
  });

  it("صف الإدراج: المحسوم بتاريخ الاعتماد الافتراضي وبلا معتمد في المنصة، وغيره بلا تاريخ ولا يحمل منشئًا ولا محررًا", () => {
    const resolved = seedRowValues(byCode.get("completion-and-appeal-terms")!);
    expect(resolved.approvedAt?.toISOString()).toBe("2025-12-31T21:00:00.000Z");
    expect(resolved.effectiveFrom?.toISOString()).toBe("2025-12-31T21:00:00.000Z");
    expect(resolved).not.toHaveProperty("approvedByUserId");
    expect(resolved).not.toHaveProperty("createdByUserId");
    expect(resolved).not.toHaveProperty("updatedByUserId");
    expect(seedRowValues(byCode.get("voting-more-info-tie")!)).toMatchObject({
      approvedAt: null,
      effectiveFrom: null,
      resolutionAr: null,
      resolvedValue: null,
    });
  });

  it("الترتيب: بترتيب الموضوعات، ثم ما أضافته الجهة بالحروف والأرقام", () => {
    const codes = DECISION_REGISTER_SEEDS.map(seed => seed.code);
    expect([...codes].reverse().sort(compareDecisionCodes)).toEqual(codes);
    expect(compareDecisionCodes("voting-rules", "voting-unanimity-basis")).toBeLessThan(0);
    // بند مضاف بعد البذور يأتي بعدها كلها، والأرقام داخله تُرتب عددًا لا حرفًا.
    expect(compareDecisionCodes("added-1", codes[codes.length - 1])).toBeGreaterThan(0);
    expect(compareDecisionCodes("added-9", "added-10")).toBeLessThan(0);
  });
});

describe("قواعد سجل القرارات", () => {
  it("الحجب: المفتوح وبانتظار التأكيد يحجبان إن كان العلم مرفوعًا، والمحسوم والمستبدل لا يحجبان", () => {
    expect(decisionBlocksAutomation({ status: "open", blocksAutomation: 1 })).toBe(true);
    expect(decisionBlocksAutomation({ status: "pending_confirmation", blocksAutomation: 1 })).toBe(
      true
    );
    expect(decisionBlocksAutomation({ status: "open", blocksAutomation: 0 })).toBe(false);
    expect(decisionBlocksAutomation({ status: "resolved", blocksAutomation: 1 })).toBe(false);
    expect(decisionBlocksAutomation({ status: "superseded", blocksAutomation: 1 })).toBe(false);
  });

  it("الحسم لا يسري قبل effectiveFrom: المحسوم بتاريخ لاحق يبقى حاجبًا إلى موعده (تصرف آمن)", () => {
    const now = new Date("2026-10-05T10:00:00Z");
    expect(
      decisionBlocksAutomation(
        {
          status: "resolved",
          blocksAutomation: 0,
          effectiveFrom: new Date("2026-10-06T00:00:00Z"),
        },
        now
      )
    ).toBe(true);
    expect(
      decisionBlocksAutomation(
        { status: "resolved", blocksAutomation: 0, effectiveFrom: "2026-10-06T00:00:00Z" },
        now
      )
    ).toBe(true);
    expect(
      decisionBlocksAutomation(
        {
          status: "resolved",
          blocksAutomation: 0,
          effectiveFrom: new Date("2026-10-05T10:00:00Z"),
        },
        now
      )
    ).toBe(false);
    expect(
      decisionBlocksAutomation(
        { status: "resolved", blocksAutomation: 0, effectiveFrom: null },
        now
      )
    ).toBe(false);
    expect(
      decisionBlocksAutomation(
        {
          status: "superseded",
          blocksAutomation: 0,
          effectiveFrom: new Date("2027-01-01T00:00:00Z"),
        },
        now
      )
    ).toBe(false);
  });

  it("لا يُحرر المحسوم ولا المستبدل، ولا يُحسمان ولا يتغير حجبهما", () => {
    expect(registerEditError({ status: "resolved" })).toContain("بندًا جديدًا");
    expect(registerEditError({ status: "superseded" })).toContain("مستبدل");
    expect(registerEditError({ status: "open" })).toBeNull();
    expect(registerEditError(null)).toBeNull();
    expect(registerStatusActionError({ status: "resolved" }, "resolve")).toContain("محسوم");
    expect(registerStatusActionError({ status: "superseded" }, "setBlocking")).toContain("مستبدل");
    expect(registerStatusActionError({ status: "pending_confirmation" }, "resolve")).toBeNull();
  });

  it("الحسم يسري من لحظة حفظه: لا أثر رجعي ولا سريان مؤجل، مع سماح خمس دقائق", () => {
    const now = new Date("2026-10-05T10:00:00Z");
    expect(resolveEffectiveFromError(new Date("2026-10-05T09:56:00Z"), now)).toBeNull();
    expect(resolveEffectiveFromError(new Date("2026-10-04T10:00:00Z"), now)).toContain("أثر رجعي");
    expect(resolveEffectiveFromError(new Date("2026-10-05T10:04:00Z"), now)).toBeNull();
    expect(resolveEffectiveFromError(new Date("2026-10-06T10:00:00Z"), now)).toContain("مؤجل");
    expect(resolveEffectiveFromError(new Date("2027-01-01T00:00:00Z"), now)).toContain("مؤجل");
    expect(resolveEffectiveFromError(new Date("invalid"), now)).toContain("غير صالح");
  });

  it("اللقطة قائمة سماح، والفرق يحمل الحقول المتغيرة وحدها", () => {
    expect(
      registerSnapshot({
        titleAr: "عنوان",
        createdByUserId: 5,
        effectiveFrom: new Date("2026-10-05T00:00:00Z"),
      } as never)
    ).toEqual({ titleAr: "عنوان", effectiveFrom: "2026-10-05T00:00:00.000Z" });
    const diff = registerDiff(
      { titleAr: "أ", questionAr: "س", affectedAreas: ["a.b"] },
      { titleAr: "ب", questionAr: "س", affectedAreas: ["a.b"] }
    );
    expect(diff).toEqual({
      before: { titleAr: "أ" },
      after: { titleAr: "ب" },
      changed: ["titleAr"],
    });
    expect(registerDiff({ affectedAreas: ["a"] }, { affectedAreas: ["a"] }).changed).toEqual([]);
  });
});

describeWithMysql("loadDecisionCodeStatuses على MySQL", () => {
  const database = useTestDatabase({ bindAppDatabase: false });
  /** قاعدة تعدّ استعلامات select، فيُثبت «استعلام واحد». */
  const counting = () => {
    const counter = { selects: 0 };
    const db = new Proxy(database.db, {
      get(target, key, receiver) {
        if (key === "select") counter.selects += 1;
        const value = Reflect.get(target, key, receiver);
        return typeof value === "function" ? value.bind(target) : value;
      },
    });
    return { db: db as typeof database.db, counter };
  };

  it("loadDecisionCodeStatuses باستعلام واحد: ثلاثة رموز بحالاتها الثلاث، ويطابق كلٌّ decisionCodeStatus له، والغائب blocking، والقائمة الفارغة بلا استعلام", async () => {
    await database.reset();
    const now = new Date();
    const row = (code: string, status: "open" | "resolved", blocksAutomation: 0 | 1) => ({
      code,
      titleAr: `بند ${code}`,
      questionAr: "سؤال",
      safeConductAr: "تصرف آمن",
      status,
      blocksAutomation,
      ownerLabel: "مسؤول السياسة",
      sourceRef: "اختبار",
      affectedAreas: ["nafaqa.amount"],
      ...(status === "resolved"
        ? {
            resolutionAr: "حُسم",
            effectiveFrom: new Date(now.getTime() - 60_000),
            approvedAt: new Date(now.getTime() - 60_000),
          }
        : {}),
    });
    await database.db
      .insert(institutionalDecisions)
      .values([row("ت-حاجب", "open", 1), row("ت-مفرج", "open", 0), row("ت-محسوم", "resolved", 0)]);
    const codes = ["ت-حاجب", "ت-مفرج", "ت-محسوم", "ت-غائب"];
    const { db, counter } = counting();
    const statuses = await loadDecisionCodeStatuses(db, codes, now);
    expect(counter.selects).toBe(1);
    expect(Object.fromEntries(statuses)).toEqual({
      "ت-حاجب": "blocking",
      "ت-مفرج": "released",
      "ت-محسوم": "resolved",
      "ت-غائب": "blocking",
    });
    for (const code of codes)
      expect(statuses.get(code), code).toBe(
        await decisionCodeStatus(database.db as unknown as Tx, code, now)
      );
    const empty = counting();
    expect((await loadDecisionCodeStatuses(empty.db, [], now)).size).toBe(0);
    expect(empty.counter.selects).toBe(0);
  });
});
