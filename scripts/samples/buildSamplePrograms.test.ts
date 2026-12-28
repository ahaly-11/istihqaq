/**
 * حراسة منفّذ بناء البرامج (بلا قاعدة بيانات): يرفض كل بيئة غير محلية، ويفصل الأدوار، ويبني مدخل createDraft من قوالب المنصة.
 * اختبار البناء الكامل على MySQL يشغّله مطوّر المنصة محليًا عند الحاجة.
 */
import { spawnSync } from "node:child_process";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { policyTemplatesV2 } from "../../server/rulesEngine";
import { conditionProgramTemplates } from "../../shared/fixtures/programs/conditionPrograms";
import {
  SAMPLE_POLICY_NAMES,
  SAMPLE_SUPPORT_TYPES,
  SampleBuildRefusal,
  assertLocalDatabase,
  buildSampleProgram,
  ensureSampleDictionary,
  ensureSampleSupportTypes,
  sampleProgramPayload,
  type SampleActor,
  type SampleTransport,
} from "./buildSamplePrograms";
import { normalizeAnswers, type ProgramFieldSchema } from "../../shared/rules/programFields";
import { SAMPLE_DEMO_ANSWERS, completeSampleAnswers } from "./sampleDemoAnswers";
import { SAMPLE_ALL_CONCEPT_KEYS, SAMPLE_PRODUCTS, sampleFieldSchema } from "./samplePrograms";

const ROOT = path.resolve(import.meta.dirname, "..", "..");

describe("assertLocalDatabase", () => {
  it("يقبل القاعدة المحلية بمضيف 127.0.0.1 أو localhost واسم support_local أو support_e2e", () => {
    expect(assertLocalDatabase("mysql://root:root@127.0.0.1:33320/support_local")).toEqual({
      host: "127.0.0.1",
      name: "support_local",
    });
    expect(assertLocalDatabase("mysql://u:p@localhost:3306/support_e2e_run1?ssl=false")).toEqual({
      host: "localhost",
      name: "support_e2e_run1",
    });
  });

  it("يرفض المضيف غير المحلي ولو كان الاسم صحيحًا، وكل شكل يخادع المطابقة", () => {
    for (const url of [
      "mysql://u:p@db.example.com:3306/support_local",
      "mysql://u:p@10.0.0.5:3306/support_local",
      "mysql://u:p@127.0.0.1.evil.com:3306/support_local",
      "mysql://u:p@localhost.evil.com/support_e2e",
      "mysql://u:p@0.0.0.0/support_local",
      "mysql://127.0.0.1:p@evil.com/support_local",
    ])
      expect(() => assertLocalDatabase(url), url).toThrow(SampleBuildRefusal);
  });

  it("يرفض اسم القاعدة الذي لا يطابق ^support_(local|e2e)، وغياب DATABASE_URL أو فساده", () => {
    for (const url of [
      "mysql://u:p@127.0.0.1/support",
      "mysql://u:p@127.0.0.1/prod",
      "mysql://u:p@127.0.0.1/mysupport_local",
      "mysql://u:p@127.0.0.1/Support_Local",
      "mysql://u:p@127.0.0.1/",
      "mysql://u:p@localhost/test_support_e2e",
    ])
      expect(() => assertLocalDatabase(url), url).toThrow(SampleBuildRefusal);
    expect(() => assertLocalDatabase(undefined)).toThrow(SampleBuildRefusal);
    expect(() => assertLocalDatabase("not a url")).toThrow(SampleBuildRefusal);
  });

  it("سطر الأوامر يخرج برمز 2 وبرسالة عربية قبل أي اتصال حين تكون القاعدة غير محلية", () => {
    const run = (url: string | undefined) =>
      spawnSync(process.execPath, ["--import", "tsx", "scripts/samples/buildSamplePrograms.ts"], {
        cwd: ROOT,
        encoding: "utf8",
        env: {
          ...process.env,
          ...(url === undefined ? { DATABASE_URL: "" } : { DATABASE_URL: url }),
        },
      });
    const remote = run("mysql://u:p@db.example.com:3306/support_local");
    expect(remote.status).toBe(2);
    expect(remote.stderr).toContain("ليس محليًا");
    const wrongName = run("mysql://u:p@127.0.0.1:3306/prod");
    expect(wrongName.status).toBe(2);
    expect(wrongName.stderr).toContain("support_local");
    expect(run(undefined).status).toBe(2);
  }, 60_000);
});

describe("مدخل البرنامج من المحتوى القائم", () => {
  it("القواعد تمامًا من قوالب المنصة: v2 النفقة والإيجار بجداولهما، وقوالب الشروط والضوابط للأربعة، ونموذج الحقول من البرنامج", () => {
    for (const product of SAMPLE_PRODUCTS) {
      const payload = sampleProgramPayload(product, 7);
      expect(payload.supportTypeId).toBe(7);
      expect(payload.name).toBe(SAMPLE_POLICY_NAMES[product]);
      expect(payload.fieldSchema).toEqual(sampleFieldSchema(product));
      expect(payload.ruleSchema).toBe(
        product === "nafaqa" || product === "rent"
          ? policyTemplatesV2[product]
          : conditionProgramTemplates[product]
      );
      // الاسم والوصف وملخص الإصدار بلغة العمل، بلا حروف لاتينية ولا رموز داخلية.
      expect(payload.description).toBe(SAMPLE_SUPPORT_TYPES[product].description);
      expect(payload.changeSummary).toContain(SAMPLE_SUPPORT_TYPES[product].name);
      for (const text of [
        payload.name,
        payload.description,
        payload.changeSummary,
        SAMPLE_SUPPORT_TYPES[product].name,
        SAMPLE_SUPPORT_TYPES[product].description,
      ])
        expect(text, product).not.toMatch(/[A-Za-z]|§|W:/);
      // الوصف يذكر سقف قاعدة المنفعة نفسه في برامج الشروط والضوابط.
      const cap = (payload.benefitRule as { capAmount?: number } | null)?.capAmount;
      if (cap !== undefined)
        expect(SAMPLE_SUPPORT_TYPES[product].description, product).toContain(
          `${cap.toLocaleString("en-US")} ريال`
        );
      expect(payload.sources.length).toBeGreaterThan(0);
    }
    // الإيجار: قيمة العقد السنوي الموثق كاملة أو نصفها للمؤجر، بلا سقف.
    expect(sampleProgramPayload("rent", 1).benefitRule).toMatchObject({
      benefitType: "classification_conditional",
      sourceFieldKey: "annualContractRent",
      recipientType: "landlord",
    });
    expect(sampleProgramPayload("nafaqa", 1).benefitRule).toMatchObject({
      benefitType: "table_lookup",
      period: "monthly",
    });
    expect(
      [
        sampleProgramPayload("debts", 1),
        sampleProgramPayload("renovation", 1),
        sampleProgramPayload("health", 1),
        sampleProgramPayload("emergency", 1),
      ].map(item => (item.benefitRule as { capAmount: number }).capAmount)
    ).toEqual([35000, 15000, 25000, 10000]);
  });
});

describe("أداة طباعة حزمة البرامج وإجابات التجربة للبذور", () => {
  it("إجابات التجربة تجتاز تطبيع الخادم على نموذج كل برنامج بلا أي خلل، وبيانات الحالة تغلب", () => {
    for (const [index, product] of SAMPLE_PRODUCTS.entries()) {
      // رقم الهوية إلزامي ولا قيمة ثابتة له في إجابات التجربة: يمرر كل طلب رقمًا فريدًا.
      const normalized = normalizeAnswers(
        sampleFieldSchema(product) as unknown as ProgramFieldSchema,
        completeSampleAnswers(product, { nationalId: `10000000${10 + index}` }),
        new Date()
      );
      expect(normalized.issues, product).toEqual([]);
      expect(completeSampleAnswers(product, { monthlyIncome: 123 }).monthlyIncome).toBe(123);
    }
    // لا رقم هوية مشترك بين طلبات التجربة: يجمعها ربط الأسرة في أسرة واحدة.
    for (const product of SAMPLE_PRODUCTS)
      expect(Object.keys(SAMPLE_DEMO_ANSWERS[product]), product).not.toContain("nationalId");
  });

  it("dist/sample-pack.js (المصدر scripts/samples/samplePack.ts) يطبع JSON بالنماذج الستة ومفاهيم القاموس وإجابات التجربة، مطابقة لما في الوحدات", () => {
    const run = spawnSync(process.execPath, ["--import", "tsx", "scripts/samples/samplePack.ts"], {
      cwd: ROOT,
      encoding: "utf8",
    });
    expect(run.status, run.stderr).toBe(0);
    const pack = JSON.parse(run.stdout.slice(run.stdout.indexOf("{")));
    expect(Object.keys(pack).sort()).toEqual(["conceptInputs", "demoAnswers", "fieldSchemas"]);
    expect(Object.keys(pack.fieldSchemas)).toEqual([...SAMPLE_PRODUCTS]);
    for (const product of SAMPLE_PRODUCTS)
      expect(pack.fieldSchemas[product]).toEqual(
        JSON.parse(JSON.stringify(sampleFieldSchema(product)))
      );
    expect(pack.conceptInputs.map((input: { key: string }) => input.key)).toEqual([
      ...SAMPLE_ALL_CONCEPT_KEYS,
      "committeeVote",
    ]);
    expect(pack.demoAnswers).toEqual(JSON.parse(JSON.stringify(SAMPLE_DEMO_ANSWERS)));
  }, 60_000);
});

/** نقل وهمي يسجل الاستدعاءات بترتيبها مع صاحبها. */
function recorder(handlers: Record<string, (input: unknown) => unknown> = {}) {
  const calls: Array<{ actor: SampleActor; path: string; input: unknown }> = [];
  const transport: SampleTransport = {
    call: async (actor, _kind, route, input) => {
      calls.push({ actor, path: route, input });
      const handler = handlers[route];
      if (handler) return handler(input);
      throw new Error(`غير متوقع: ${route}`);
    },
  };
  return { calls, transport };
}

describe("ترتيب الخطوات وفصل الأدوار", () => {
  it("أنواع الدعم تُنشأ أولًا بالمحرر، والموجود بالاسم يُعاد استعماله", async () => {
    let next = 100;
    const { calls, transport } = recorder({
      "supportTypes.list": () => [
        { id: 1, name: SAMPLE_SUPPORT_TYPES.nafaqa.name },
        { id: 2, name: SAMPLE_SUPPORT_TYPES.rent.name },
      ],
      "supportTypes.create": () => ({ id: next++ }),
    });
    const ids = await ensureSampleSupportTypes(transport);
    expect(ids).toMatchObject({
      nafaqa: 1,
      rent: 2,
      debts: 100,
      renovation: 101,
      health: 102,
      emergency: 103,
    });
    expect(calls.map(call => call.actor)).toEqual(Array(calls.length).fill("editor"));
    expect(calls.filter(call => call.path === "supportTypes.create").length).toBe(4);
  });

  it("القاموس: الناقص يُنشأ بـ createField بالبطاقة الصريحة، والموجود يبقى، وCONFLICT موجود", async () => {
    const created: Array<{ key: string; card?: { sensitivity?: string; prefillable?: boolean } }> =
      [];
    const { transport } = recorder({
      "policyCatalog.listFields": () => [{ key: "monthlyIncome" }, { key: "committeeVote" }],
      "policyCatalog.createField": input => {
        const field = input as {
          key: string;
          card?: { sensitivity?: string; prefillable?: boolean };
        };
        if (field.key === "age") throw Object.assign(new Error("موجود"), { code: "CONFLICT" });
        created.push(field);
        return { id: created.length };
      },
    });
    const result = await ensureSampleDictionary(transport, ["nafaqa", "debts"]);
    expect(result.existing).toEqual(
      expect.arrayContaining(["monthlyIncome", "age", "committeeVote"])
    );
    expect(result.created).not.toContain("monthlyIncome");
    expect(created.length).toBe(result.created.length);
    for (const field of created)
      expect(field.card, field.key).toMatchObject({
        sensitivity: expect.any(String),
        prefillable: expect.any(Boolean),
      });
  });

  it("المحرر يكتب المسودة، والناشر وحده ينشر، ولا نشر مع draftOnly", async () => {
    const { calls, transport } = recorder({
      "criteria.list": () => [],
      "criteria.createDraft": () => ({ policyId: 5, versionId: 9, versionNumber: 1 }),
      "criteria.publish": () => ({ success: true }),
    });
    const result = await buildSampleProgram(transport, "emergency", { supportTypeId: 3 });
    expect(result).toMatchObject({ status: "published", policyId: 5, versionId: 9 });
    expect(calls.map(call => [call.actor, call.path])).toEqual([
      ["editor", "criteria.list"],
      ["editor", "criteria.createDraft"],
      ["publisher", "criteria.publish"],
    ]);
    const draftOnly = recorder({
      "criteria.list": () => [],
      "criteria.createDraft": () => ({ policyId: 5, versionId: 9, versionNumber: 1 }),
    });
    expect(
      (
        await buildSampleProgram(draftOnly.transport, "emergency", {
          supportTypeId: 3,
          draftOnly: true,
        })
      ).status
    ).toBe("drafted");
    expect(draftOnly.calls.some(call => call.path === "criteria.publish")).toBe(false);
  });

  it("برنامج سارٍ لا يُعاد، ومسودة عالقة تُنشر بدل مسودة ثانية", async () => {
    const live = recorder({
      "criteria.list": () => [
        {
          policy: { id: 5, name: SAMPLE_POLICY_NAMES.debts, supportTypeId: 3 },
          activeVersionId: 11,
        },
      ],
    });
    expect(await buildSampleProgram(live.transport, "debts", { supportTypeId: 3 })).toMatchObject({
      status: "exists",
      versionId: 11,
    });
    expect(live.calls.map(call => call.path)).toEqual(["criteria.list"]);
    const stuck = recorder({
      "criteria.list": () => [
        {
          policy: { id: 5, name: SAMPLE_POLICY_NAMES.debts, supportTypeId: 3 },
          activeVersionId: null,
        },
      ],
      "criteria.listVersions": () => [
        { id: 12, status: "draft" },
        { id: 8, status: "retired" },
      ],
      "criteria.publish": () => ({ success: true }),
    });
    expect(await buildSampleProgram(stuck.transport, "debts", { supportTypeId: 3 })).toMatchObject({
      status: "published",
      versionId: 12,
    });
    expect(stuck.calls.some(call => call.path === "criteria.createDraft")).toBe(false);
  });
});
