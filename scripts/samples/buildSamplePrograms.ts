/**
 * منفّذ بناء البرامج النموذجية الستة عبر المسار نفسه الذي تمر به الواجهة (إجراءات tRPC الحقيقية: supportTypes.create ثم
 * policyCatalog.createField ثم criteria.createDraft ثم criteria.publish)، لا كتابة مباشرة في القاعدة. المحتوى:
 *  - الحقول: حقول البرامج النموذجية (scripts/samples/samplePrograms.ts)، ومفاهيمها في القاموس بالبطاقات الصريحة.
 *  - القواعد: قوالب المنصة العامة (policyTemplatesV2 للنفقة والإيجار، وconditionProgramTemplates للديون والترميم والعلاج والطوارئ)
 *    مع مصادرها وقاعدة منفعتها من scripts/ops/templateData.ts.
 *
 * فصل الواجبات: يكتب المسودة حساب المحرر (policy.edit) وينشرها حساب ثانٍ حقيقي (policy.publish) غير المحرر. لا يُختلق حساب:
 * يُقرأ من القاعدة بالبريد ودوره. وإن لم يوجد الثاني لم يُنشر شيء إلا بإقرار صريح (--declared-exception).
 *
 * محلي فقط: assertLocalDatabase يرفض أي DATABASE_URL مضيفه غير 127.0.0.1 وlocalhost أو اسم قاعدته لا يطابق ^support_(local|e2e).
 *
 * الاستعمال (على قاعدة محلية مهاجَرة وفيها حسابا موظف، والبيئة DATABASE_URL):
 *   pnpm exec tsx scripts/samples/buildSamplePrograms.ts [--only nafaqa,rent] [--editor-email policy@local.test] [--publisher-email authority1@local.test] [--declared-exception]
 * ويُستعمل من seed-local عبر نقل HTTP (SampleTransport) بدل القاعدة المباشرة.
 */
import { pathToFileURL } from "node:url";
import { policyTemplatesV2, policyTemplateWorkflowsV2 } from "../../server/rulesEngine";
import {
  conditionProgramBenefitRules,
  conditionProgramTemplateWorkflows,
  conditionProgramTemplates,
} from "../../shared/fixtures/programs/conditionPrograms";
import { benefitRules, scoringProgramSources, conditionProgramSources } from "../ops/templateData";
import {
  SAMPLE_ALL_CONCEPT_KEYS,
  SAMPLE_PRODUCTS,
  SAMPLE_RULE_ONLY_CONCEPTS,
  sampleConceptKeysOf,
  sampleCreateFieldInput,
  sampleFieldSchema,
  type SampleConceptKey,
  type SampleProduct,
} from "./samplePrograms";

/** رفض عربي صريح: بيئة غير محلية، أو حساب غير موجود. */
export class SampleBuildRefusal extends Error {}

export type SampleActor = "editor" | "publisher";
/** نقل الاستدعاءات: يرمي خطأً عربيًا (مع code إن وُجد) عند الفشل، ويعيد البيانات عند النجاح. */
export type SampleTransport = {
  call: (
    actor: SampleActor,
    kind: "query" | "mutation",
    path: string,
    input?: unknown
  ) => Promise<any>;
};
export const errorCodeOf = (error: unknown): string | undefined =>
  error && typeof error === "object" && typeof (error as { code?: unknown }).code === "string"
    ? (error as { code: string }).code
    : undefined;

/** سقف البرنامج بالريال من قاعدة منفعته نفسها (لا رقم يُكتب مرة ثانية). */
const capAr = (product: "debts" | "renovation" | "health" | "emergency") =>
  conditionProgramBenefitRules[product].capAmount.toLocaleString("en-US");
const STUDY_BY_CONDITIONS_AR = "وتدرس اللجنة الطلب بشروطه وضوابطه وتقرر المبلغ.";

/**
 * أنواع الدعم الستة بأسمائها، ووصف مختصر لكل نوع: لمن البرنامج وماذا يدفع. السقف والمستلم من قاعدة المنفعة نفسها.
 * أسماء الأربعة الأخيرة تطابق أسماء البرامج في scripts/ops/templateData.ts.
 */
export const SAMPLE_SUPPORT_TYPES: Readonly<
  Record<SampleProduct, { name: string; description: string }>
> = {
  nafaqa: {
    name: "نفقة شهرية",
    description:
      "دعم شهري للأسرة محدودة الدخل التي تعول أفرادًا. يُحسب المبلغ من جدول يجمع عدد المعالين وشريحة الدخل، وتصوّت اللجنة على الطلب بعد دراسته.",
  },
  rent: {
    name: "سداد إيجار",
    description:
      "مساعدة الأسرة المستأجرة في إيجار سكنها. يُدفع للمؤجر الإيجار السنوي المثبت في العقد كاملًا أو نصفه بحسب شريحة الدخل وعدد المعالين، ويُرفق بالطلب عقد الإيجار.",
  },
  debts: {
    name: "سداد الديون",
    description: `سداد دين قائم على المتقدم، مرة واحدة وبما لا يتجاوز ${capAr("debts")} ريال، ويُدفع للدائن مباشرة إذا أمكن. ${STUDY_BY_CONDITIONS_AR}`,
  },
  renovation: {
    name: "ترميم المنزل وتجهيزه",
    description: `إصلاح منزل المتقدم أو توفير أثاث وأجهزة منزلية له، مرة واحدة وبما لا يتجاوز ${capAr("renovation")} ريال، ويُدفع لمنفّذ العمل مباشرة إذا أمكن. ${STUDY_BY_CONDITIONS_AR}`,
  },
  health: {
    name: "المساعدة العلاجية",
    description: `المساعدة في تكاليف علاج حالة مرضية، مرة واحدة وبما لا يتجاوز ${capAr("health")} ريال، ويُدفع للجهة المنفذة للعلاج مباشرة إذا أمكن. ${STUDY_BY_CONDITIONS_AR}`,
  },
  emergency: {
    name: "إعانة طارئة",
    description: `إعانة لمن تعرّض لطارئ أو حادث، مرة واحدة وبما لا يتجاوز ${capAr("emergency")} ريال، وتُدفع للمستفيد مباشرة إذا أمكن. ${STUDY_BY_CONDITIONS_AR}`,
  },
};

/** اسم المعيار مفتاح الاستئناف: يستعمله المنفّذ وseed-local للتعرف على البرنامج القائم. */
export const SAMPLE_POLICY_NAMES: Readonly<Record<SampleProduct, string>> = {
  nafaqa: "معيار النفقة",
  rent: "معيار الإيجار",
  debts: "معيار سداد الديون",
  renovation: "معيار ترميم المنزل وتجهيزه",
  health: "معيار المساعدة العلاجية",
  emergency: "معيار الإعانة الطارئة",
};

const EXPLANATION = {
  mode: "safe-public-summary",
  publicDisclaimer: "قراءة أولية فقط، والقرار النهائي بعد دراسة الحالة وقرار اللجنة وصاحب القرار.",
} as const;
const isScoringProgram = (product: SampleProduct): product is "nafaqa" | "rent" =>
  product === "nafaqa" || product === "rent";

// ── حراسة البيئة ──────────────────────────────────────────────────────────────────────────────────────────────────

const LOCAL_HOSTS = new Set(["127.0.0.1", "localhost"]);
const LOCAL_DATABASE_NAME = /^support_(local|e2e)/;

/** يرفض كل قاعدة ليست محلية بيّنًا: المضيف 127.0.0.1 أو localhost، والاسم يبدأ بـ support_local أو support_e2e. يعيد المضيف والاسم. */
export function assertLocalDatabase(databaseUrl: string | undefined): {
  host: string;
  name: string;
} {
  if (!databaseUrl)
    throw new SampleBuildRefusal("لا يعمل المنفّذ بلا DATABASE_URL: اضبطه على قاعدة محلية.");
  let parsed: URL;
  try {
    parsed = new URL(databaseUrl);
  } catch {
    throw new SampleBuildRefusal("DATABASE_URL غير صالح، فلا يُعرف مضيفه ولا اسم قاعدته.");
  }
  const host = parsed.hostname.toLowerCase();
  const name = decodeURIComponent(parsed.pathname.replace(/^\//, ""));
  if (!LOCAL_HOSTS.has(host))
    throw new SampleBuildRefusal(
      `رُفض التشغيل: المضيف «${host}» ليس محليًا (127.0.0.1 أو localhost). منفّذ بناء البرامج لقاعدة التجربة المحلية وحدها.`
    );
  if (!LOCAL_DATABASE_NAME.test(name))
    throw new SampleBuildRefusal(
      `رُفض التشغيل: اسم القاعدة «${name}» لا يبدأ بـ support_local أو support_e2e.`
    );
  return { host, name };
}

// ── المحتوى ──────────────────────────────────────────────────────────────────────────────────────────────────────

/** مدخل criteria.createDraft لبرنامج: حقول البرنامج وقواعد القالب القائم ومصادره وقاعدة منفعته. */
export function sampleProgramPayload(
  product: SampleProduct,
  supportTypeId: number,
  overrides: { name?: string; changeSummary?: string; policyId?: number } = {}
) {
  const rule = isScoringProgram(product)
    ? policyTemplatesV2[product]
    : conditionProgramTemplates[product];
  const workflow = isScoringProgram(product)
    ? policyTemplateWorkflowsV2[product]
    : conditionProgramTemplateWorkflows[product];
  return {
    supportTypeId,
    ...(overrides.policyId ? { policyId: overrides.policyId } : {}),
    name: overrides.name ?? SAMPLE_POLICY_NAMES[product],
    // الوصف يقول لمن البرنامج وماذا يدفع، وملخص التغيير يقول ما الإصدار.
    description: SAMPLE_SUPPORT_TYPES[product].description,
    changeSummary:
      overrides.changeSummary ??
      `إصدار برنامج «${SAMPLE_SUPPORT_TYPES[product].name}»: أسئلة الطلب، وطريقة دراسته، وقاعدة المبلغ.`,
    fieldSchema: sampleFieldSchema(product),
    ruleSchema: rule,
    workflowSchema: workflow,
    explanationSchema: EXPLANATION,
    sources: isScoringProgram(product)
      ? scoringProgramSources(product)
      : conditionProgramSources(product),
    benefitRule: benefitRules[product],
  };
}

// ── الخطوات ──────────────────────────────────────────────────────────────────────────────────────────────────────

type Log = (message: string) => void;
const silent: Log = () => undefined;

/** أنواع الدعم أولًا: الموجود بالاسم يُعاد استعماله، والناقص يُنشأ. يعيد المعرّفات. */
export async function ensureSampleSupportTypes(
  transport: SampleTransport,
  products: readonly SampleProduct[] = SAMPLE_PRODUCTS,
  log: Log = silent
): Promise<Record<SampleProduct, number>> {
  const listed = (await transport.call("editor", "query", "supportTypes.list")) as Array<{
    id: number;
    name: string;
  }>;
  const ids = {} as Record<SampleProduct, number>;
  for (const product of products) {
    const wanted = SAMPLE_SUPPORT_TYPES[product];
    const found = listed.find(item => item.name === wanted.name);
    if (found) {
      ids[product] = found.id;
      log(`نوع الدعم «${wanted.name}» موجود (${found.id})`);
      continue;
    }
    const created = (await transport.call("editor", "mutation", "supportTypes.create", {
      name: wanted.name,
      description: wanted.description,
    })) as { id: number };
    ids[product] = created.id;
    log(`أُنشئ نوع الدعم «${wanted.name}» (${created.id})`);
  }
  return ids;
}

/** مفاهيم القاموس التي تحتاجها البرامج: الناقص يُنشأ بـ policyCatalog.createField، والموجود (ومنه المبدئي) يبقى كما هو. */
export async function ensureSampleDictionary(
  transport: SampleTransport,
  products: readonly SampleProduct[] = SAMPLE_PRODUCTS,
  log: Log = silent
): Promise<{ created: string[]; existing: string[] }> {
  const existingFields = (await transport.call(
    "editor",
    "query",
    "policyCatalog.listFields"
  )) as Array<{ key: string }>;
  const have = new Set(existingFields.map(item => item.key));
  const wanted = Array.from(
    new Set(products.flatMap(product => sampleConceptKeysOf(product)))
  ) as SampleConceptKey[];
  const created: string[] = [];
  const existing: string[] = [];
  for (const key of wanted) {
    if (have.has(key)) {
      existing.push(key);
      continue;
    }
    try {
      await transport.call(
        "editor",
        "mutation",
        "policyCatalog.createField",
        sampleCreateFieldInput(key)
      );
      created.push(key);
    } catch (error) {
      if (errorCodeOf(error) !== "CONFLICT") throw error;
      existing.push(key);
    }
  }
  for (const concept of SAMPLE_RULE_ONLY_CONCEPTS) {
    if (!concept.products.some(product => products.includes(product))) continue;
    if (have.has(concept.key)) {
      existing.push(concept.key);
      continue;
    }
    try {
      await transport.call("editor", "mutation", "policyCatalog.createField", {
        key: concept.key,
        name: concept.name,
        description: concept.description,
        kind: concept.kind,
        defaultStage: concept.defaultStage,
        card: concept.card,
      });
      created.push(concept.key);
    } catch (error) {
      if (errorCodeOf(error) !== "CONFLICT") throw error;
      existing.push(concept.key);
    }
  }
  log(`القاموس: أُنشئ ${created.length} مفهومًا، وبقي ${existing.length} موجودًا`);
  return { created, existing };
}

export type SampleProgramResult = {
  product: SampleProduct;
  supportTypeId: number;
  policyId: number | null;
  versionId: number | null;
  status: "published" | "drafted" | "exists";
};
export type BuildProgramOptions = {
  supportTypeId?: number;
  policyId?: number;
  policyName?: string;
  changeSummary?: string;
  /** لا نشر: المسودة وحدها. */ draftOnly?: boolean;
  log?: Log;
};

type PolicyRow = {
  policy: { id: number; name: string; supportTypeId: number };
  activeVersionId: number | null;
};

/**
 * برنامج واحد: يكتب المسودة بحساب المحرر ثم ينشرها بحساب الناشر. يُستأنف من حيث وقف: برنامج بنسخة سارية = exists، وببقية مسودة = تُنشر.
 * الاسم هو مفتاح الاستئناف، فيُمرَّر policyName (اسم المعيار القائم) حين يُبنى البرنامج على معيار موجود.
 */
export async function buildSampleProgram(
  transport: SampleTransport,
  product: SampleProduct,
  options: BuildProgramOptions = {}
): Promise<SampleProgramResult> {
  const log = options.log ?? silent;
  const supportTypeId =
    options.supportTypeId ?? (await ensureSampleSupportTypes(transport, [product], log))[product];
  const name = options.policyName ?? SAMPLE_POLICY_NAMES[product];
  const policies = (await transport.call("editor", "query", "criteria.list")) as PolicyRow[];
  const same = policies.find(
    row => row.policy.name === name && row.policy.supportTypeId === supportTypeId
  );
  if (same?.activeVersionId && !options.policyId) {
    log(`معيار «${name}» سارٍ مسبقًا`);
    return {
      product,
      supportTypeId,
      policyId: same.policy.id,
      versionId: same.activeVersionId,
      status: "exists",
    };
  }
  let policyId = options.policyId ?? same?.policy.id ?? null;
  let versionId: number | null = null;
  if (same && !options.policyId) {
    const versions = (await transport.call("editor", "query", "criteria.listVersions", {
      policyId: same.policy.id,
    })) as Array<{ id: number; status: string }>;
    versionId = versions.find(item => item.status === "draft")?.id ?? null;
  }
  if (!versionId) {
    const draft = (await transport.call(
      "editor",
      "mutation",
      "criteria.createDraft",
      sampleProgramPayload(product, supportTypeId, {
        name,
        changeSummary: options.changeSummary,
        ...(policyId ? { policyId } : {}),
      })
    )) as { policyId: number; versionId: number };
    policyId = draft.policyId;
    versionId = draft.versionId;
    log(`كتب المحرر مسودة «${name}» (النسخة ${versionId})`);
  } else log(`استُؤنفت مسودة «${name}» العالقة (النسخة ${versionId})`);
  if (options.draftOnly) return { product, supportTypeId, policyId, versionId, status: "drafted" };
  await transport.call("publisher", "mutation", "criteria.publish", { versionId });
  log(`نشر الناشر «${name}» (النسخة ${versionId})`);
  return { product, supportTypeId, policyId, versionId, status: "published" };
}

export type BuildOptions = { products?: readonly SampleProduct[]; draftOnly?: boolean; log?: Log };

/** الستة بالترتيب: أنواع الدعم، فالقاموس، فالبرامج. */
export async function buildSamplePrograms(
  transport: SampleTransport,
  options: BuildOptions = {}
): Promise<{
  supportTypes: Record<SampleProduct, number>;
  dictionary: { created: string[]; existing: string[] };
  programs: SampleProgramResult[];
}> {
  const products = options.products ?? SAMPLE_PRODUCTS;
  const log = options.log ?? silent;
  const supportTypes = await ensureSampleSupportTypes(transport, products, log);
  const dictionary = await ensureSampleDictionary(transport, products, log);
  const programs: SampleProgramResult[] = [];
  for (const product of products)
    programs.push(
      await buildSampleProgram(transport, product, {
        supportTypeId: supportTypes[product],
        draftOnly: options.draftOnly,
        log,
      })
    );
  return { supportTypes, dictionary, programs };
}

/** كل مفاهيم البرامج (للاختبارات والتحقق من القاموس). */
export const SAMPLE_DICTIONARY_KEYS: readonly SampleConceptKey[] = SAMPLE_ALL_CONCEPT_KEYS;

// ── سطر الأوامر (قاعدة محلية مباشرة، بنداء الإجراءات في العملية نفسها) ────────────────────────────────────────────────

type CliArgs = {
  only: SampleProduct[] | null;
  editorEmail: string;
  publisherEmail: string;
  declaredException: boolean;
};

function parseCli(argv: readonly string[]): CliArgs {
  const args: CliArgs = {
    only: null,
    editorEmail: "policy@local.test",
    publisherEmail: "authority1@local.test",
    declaredException: false,
  };
  for (let index = 0; index < argv.length; index += 1) {
    const flag = argv[index];
    const value = () => {
      const next = argv[index + 1];
      if (!next || next.startsWith("--"))
        throw new SampleBuildRefusal(`الخيار ${flag} يحتاج قيمة.`);
      index += 1;
      return next;
    };
    if (flag === "--only") {
      const wanted = value()
        .split(",")
        .map(item => item.trim());
      const unknown = wanted.filter(item => !(SAMPLE_PRODUCTS as readonly string[]).includes(item));
      if (unknown.length)
        throw new SampleBuildRefusal(
          `برنامج غير معروف: ${unknown.join("، ")}. المتاح: ${SAMPLE_PRODUCTS.join("، ")}.`
        );
      args.only = wanted as SampleProduct[];
    } else if (flag === "--editor-email") args.editorEmail = value();
    else if (flag === "--publisher-email") args.publisherEmail = value();
    else if (flag === "--declared-exception") args.declaredException = true;
    else throw new SampleBuildRefusal(`خيار غير معروف: ${flag}.`);
  }
  return args;
}

async function main(argv: readonly string[]): Promise<number> {
  const args = parseCli(argv);
  const local = assertLocalDatabase(process.env.DATABASE_URL);
  console.log(`[sample] قاعدة محلية: ${local.name} على ${local.host}`);
  const { buildInProcessTransport, loadSessionUser, closeDatabase } =
    await import("./inProcessTransport");
  const { seedDecisionRegister } = await import("../seed-decision-register");
  const { getDb } = await import("../../server/db");
  const db = await getDb();
  if (!db) throw new SampleBuildRefusal("تعذر الاتصال بالقاعدة المحلية.");
  try {
    const editor = await loadSessionUser(db, args.editorEmail, "policy_officer");
    const publisher = args.declaredException
      ? editor
      : await loadSessionUser(db, args.publisherEmail, "approval_authority");
    if (publisher.id === editor.id && !args.declaredException)
      throw new SampleBuildRefusal(
        "الناشر هو المحرر نفسه: فصل الواجبات يمنع. استعمل حسابًا ثانيًا حقيقيًا."
      );
    const seeded = await seedDecisionRegister(db as never);
    if (seeded.inserted.length)
      console.log(`[sample] بُذر سجل القرارات: ${seeded.inserted.length} بندًا ناقصًا`);
    const transport = buildInProcessTransport(editor, publisher);
    const built = await buildSamplePrograms(transport, {
      products: args.only ?? SAMPLE_PRODUCTS,
      log: message => console.log(`[sample] ${message}`),
    });
    for (const program of built.programs)
      console.log(`[sample] ${program.product}: ${program.status} (النسخة ${program.versionId})`);
    return 0;
  } finally {
    await closeDatabase(db);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main(process.argv.slice(2)).then(
    code => process.exit(code),
    error => {
      console.error(error instanceof Error ? error.message : error);
      process.exit(error instanceof SampleBuildRefusal ? 2 : 1);
    }
  );
}
