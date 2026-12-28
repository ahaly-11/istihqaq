/**
 * الأسرة: يستدعيها casework.ts
 * (linkHousehold وupsertHouseholdMember وendHouseholdMember وhousehold) داخل caseworkWrite، وأداة workflow-axes --households للتعبئة.
 *  - البصمة: رقم الهوية يُطبَّع (normalizeNationalId) ثم HMAC-SHA256 بمفتاح HKDF المشتق (deriveSubkey(HOUSEHOLD_NID_HMAC_INFO))، لا بمفتاح
 *    التشفير نفسه، ولا يُخزَّن الرقم ولا يغادر الخادم هو ولا بصمته.
 *  - الربط: أقدم أسرة (أصغر id) فيها فرد بصمته = بصمة رأس الطلب، وإلا أسرة جديدة ورأس ببصمته (أو بلا بصمة إن تعذرت). وهوية أسرة صريحة
 *    تُقبل بمطابقة فقط (IDOR). ولا تُغيَّر أسرة طلب له اقتراح نشط.
 *  - الأفراد: تحت قفل الأسرة (SELECT ... FOR UPDATE، القفل نفسه في capCheck): رأس ساري واحد، ولا صف آخر بالبصمة نفسها متداخل العضوية في
 *    الأسرة نفسها، فيعود الفرد المنتهي بصف جديد. والفرد الذي بصمته في أسرة أخرى تنبيه لا دمج.
 *  - لا محو: effectiveTo يُكتب مرة واحدة، والتحديث بأعمدة المحتوى المسماة وحدها (appendOnly.contract.test.ts).
 * القراءات المتأخرة بعد القفل قراءات مقفلة (FOR UPDATE)، لأن لقطة المعاملة (REPEATABLE READ) قد تسبق التزام معاملة كانت تحمل القفل.
 */
import { TRPCError } from "@trpc/server";
import { and, asc, eq, gte, inArray, isNull, ne, or, sql } from "drizzle-orm";
import {
  householdMembers,
  households,
  supportApplications,
  type SupportApplication,
} from "../../drizzle/schema";
import {
  HASH_KEY_VERSION,
  MAX_MEMBERS_PER_HOUSEHOLD,
  type HealthCondition,
  type HouseholdCounts,
  type HouseholdRelation,
} from "@shared/workflow/household";
import { RIYADH_UTC_OFFSET_MS } from "@shared/workflow/workflowConfig";
import { HOUSEHOLD_NID_HMAC_INFO, deriveSubkey, hmacSha256Hex } from "../auth/crypto";
import { loadHouseholdContext } from "../workflow/householdContext";
import type { LockedApplication, Tx } from "../workflow/contract";

// ── التطبيع والبصمة ──

/** الأرقام العربية الهندية (٠-٩) والفارسية (۰-۹) لاتينية. */
export const latinDigits = (text: string): string =>
  text
    .replace(/[٠-٩]/g, digit => String(digit.charCodeAt(0) - 0x0660))
    .replace(/[۰-۹]/g, digit => String(digit.charCodeAt(0) - 0x06f0));
/** المسافات والشرطات وعلامات الاتجاه غير المرئية. */
const ID_SEPARATORS = /[\s\-‐-―−‎‏‪-‮⁦-⁩]/g;

/** أرقام عربية-هندية وفارسية → لاتينية، وحذف المسافات والشرطات؛ عشرة أرقام تبدأ بـ 1 أو 2، وإلا null. */
export function normalizeNationalId(raw: unknown): string | null {
  if (typeof raw !== "string" && !(typeof raw === "number" && Number.isInteger(raw))) return null;
  const text = latinDigits(String(raw)).replace(ID_SEPARATORS, "");
  return /^[12]\d{9}$/.test(text) ? text : null;
}

/** HMAC بمفتاح deriveSubkey(HOUSEHOLD_NID_HMAC_INFO). يُطبَّع الرقم أولًا، والرقم غير الصالح لا يُبصم (يرمي). */
export function nationalIdFingerprint(
  nationalId: string,
  env: Record<string, string | undefined> = process.env
): { hash: string; keyVersion: "v1" } {
  const normalized = normalizeNationalId(nationalId);
  if (!normalized) throw new Error("رقم الهوية غير صالح للبصمة.");
  return {
    hash: hmacSha256Hex(deriveSubkey(HOUSEHOLD_NID_HMAC_INFO, env), normalized),
    keyVersion: HASH_KEY_VERSION,
  };
}

const record = (value: unknown): Record<string, unknown> =>
  value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
/** رقم هوية رأس الطلب المطبّع: verifiedData ثم applicantData، أو null. */
export function headNationalIdOf(
  app: Pick<SupportApplication, "verifiedData" | "applicantData">
): string | null {
  return (
    normalizeNationalId(record(app.verifiedData).nationalId) ??
    normalizeNationalId(record(app.applicantData).nationalId)
  );
}
const headHashOf = (
  app: Pick<SupportApplication, "verifiedData" | "applicantData">,
  env?: Record<string, string | undefined>
): string | null => {
  const nationalId = headNationalIdOf(app);
  return nationalId ? nationalIdFingerprint(nationalId, env).hash : null;
};

// ── التواريخ (التاريخ التقويمي Date محلية منتصف الليل، ويوم الرياض للحظة) ──

export const calendarKey = (date: Date): string =>
  `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
/** يوم الرياض للحظة تاريخًا تقويميًا (Date محلية منتصف الليل)، كما riyadhCalendarDate في periodic.ts. */
export function riyadhDay(instant: Date): Date {
  const riyadh = new Date(instant.getTime() + RIYADH_UTC_OFFSET_MS);
  return new Date(riyadh.getUTCFullYear(), riyadh.getUTCMonth(), riyadh.getUTCDate());
}

// ── أخطاء ورسائل (عربية بلا حرف لاتيني) ──

export const ACTIVE_PROPOSAL_HOUSEHOLD_MESSAGE =
  "لا تُغيَّر أسرة طلب له اقتراح منفعة نشط؛ يُعاد الاقتراح أولًا.";
export const DUPLICATE_MEMBER_MESSAGE = "هذا الفرد مسجّل في الأسرة نفسها بعضوية سارية.";
export const HOUSEHOLD_NOT_LINKED_MESSAGE = "اربط الطلب بأسرة قبل تسجيل أفرادها.";
const badRequest = (message: string) => new TRPCError({ code: "BAD_REQUEST", message });
const forbidden = (message: string) => new TRPCError({ code: "FORBIDDEN", message });
const affected = (result: unknown): number =>
  Number(
    ((Array.isArray(result) ? result[0] : result) as { affectedRows?: number } | undefined)
      ?.affectedRows ?? 0
  );
/** المنحة بهذه القيم = اقتراح نشط. */
const ACTIVE_GRANT_STATUSES: readonly string[] = ["proposed", "under_approval", "approved"];

// ── قراءات مشتركة ──

/** قفل الأسرة (القفل نفسه في capCheck): يسلسل كتّاب أفرادها والسقف. */
export async function lockHousehold(tx: Tx, householdId: number): Promise<void> {
  const rows = await tx
    .select({ id: households.id })
    .from(households)
    .where(eq(households.id, householdId))
    .limit(1)
    .for("update");
  if (!rows[0])
    throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "أسرة الطلب غير موجودة." });
}

/** أرقام مرجع الطلبات المربوطة بهذه الأسر (عدا الطلب نفسه)، بترتيب المعرّف. رقم المرجع وحده. */
async function referenceCodesOf(
  tx: Tx,
  householdIds: readonly number[],
  exceptApplicationId: number
): Promise<string[]> {
  if (!householdIds.length) return [];
  const rows = await tx
    .select({ referenceCode: supportApplications.referenceCode })
    .from(supportApplications)
    .where(
      and(
        inArray(supportApplications.householdId, [...householdIds]),
        ne(supportApplications.id, exceptApplicationId)
      )
    )
    .orderBy(asc(supportApplications.id));
  return rows.map(row => row.referenceCode);
}

async function setApplicationHousehold(
  tx: Tx,
  applicationId: number,
  householdId: number
): Promise<void> {
  await tx
    .update(supportApplications)
    .set({ householdId })
    .where(eq(supportApplications.id, applicationId));
}

/**
 * أقدم أسرة يطابق فرد فيها البصمة، أو أسرة جديدة ورأس ببصمته (أو بلا بصمة). يكتب householdId للطلب. يستعمله الربط وتعبئة --households، فلا
 * تختلف القاعدة بينهما. matched = وُجدت أسرة بالبصمة.
 */
export async function attachHouseholdByHeadHash(
  tx: Tx,
  input: {
    applicationId: number;
    headHash: string | null;
    actorUserId: number | null;
    effectiveFrom: Date;
  }
): Promise<{ householdId: number; created: boolean; matched: boolean }> {
  if (input.headHash) {
    const [found] = await tx
      .select({ householdId: householdMembers.householdId })
      .from(householdMembers)
      .where(eq(householdMembers.nationalIdHash, input.headHash))
      .orderBy(asc(householdMembers.householdId))
      .limit(1)
      .for("update");
    if (found) {
      await setApplicationHousehold(tx, input.applicationId, found.householdId);
      return { householdId: found.householdId, created: false, matched: true };
    }
  }
  const created = await tx.insert(households).values({ createdByUserId: input.actorUserId });
  const householdId = Number(created[0].insertId);
  await tx.insert(householdMembers).values({
    householdId,
    nationalIdHash: input.headHash,
    hashKeyVersion: HASH_KEY_VERSION,
    relation: "head",
    isDependent: 0,
    isChild: 0,
    healthCondition: "unknown",
    effectiveFrom: input.effectiveFrom,
    recordedByUserId: input.actorUserId,
  });
  await setApplicationHousehold(tx, input.applicationId, householdId);
  return { householdId, created: true, matched: false };
}

// ── الربط ──

/**
 * casework.linkHousehold:
 *  - بلا householdId: أقدم أسرة فيها فرد بصمته = بصمة رأس الطلب (matchedBy = head_national_id). وإلا يبقى الطلب على أسرته إن كانت له، وإلا
 *    أسرة جديدة ورأس ببصمته أو بلا بصمة (created).
 *  - بـ householdId: يُقبل فقط إن كان في تلك الأسرة فرد بصمته = بصمة رأس الطلب أو بصمة فرد في أسرة الطلب الحالية، وإلا FORBIDDEN.
 *  - للطلب اقتراح نشط: BAD_REQUEST.
 * changed = تغيّرت أسرة الطلب (يزيد dataRevision في الكاتب عندها وحدها).
 */
export async function linkApplicationHousehold(
  tx: Tx,
  app: LockedApplication,
  input: { householdId?: number; actorUserId: number; now: Date }
): Promise<{
  householdId: number;
  created: boolean;
  matchedBy: "head_national_id" | "explicit" | null;
  otherReferenceCodes: string[];
  changed?: boolean;
}> {
  if (ACTIVE_GRANT_STATUSES.includes(app.axes.grant))
    throw badRequest(ACTIVE_PROPOSAL_HOUSEHOLD_MESSAGE);
  const headHash = headHashOf(app);
  const done = async (
    householdId: number,
    created: boolean,
    matchedBy: "head_national_id" | "explicit" | null
  ) => {
    const changed = app.householdId !== householdId;
    return {
      householdId,
      created,
      matchedBy,
      otherReferenceCodes: await referenceCodesOf(tx, [householdId], app.id),
      changed,
    };
  };
  if (input.householdId !== undefined) {
    if (input.householdId === app.householdId) return done(input.householdId, false, "explicit");
    const candidates = new Set<string>(headHash ? [headHash] : []);
    if (app.householdId !== null && app.householdId !== undefined) {
      const own = await tx
        .select({ hash: householdMembers.nationalIdHash })
        .from(householdMembers)
        .where(eq(householdMembers.householdId, app.householdId));
      for (const row of own) if (row.hash) candidates.add(row.hash);
    }
    const match = candidates.size
      ? await tx
          .select({ id: householdMembers.id })
          .from(householdMembers)
          .where(
            and(
              eq(householdMembers.householdId, input.householdId),
              inArray(householdMembers.nationalIdHash, Array.from(candidates))
            )
          )
          .limit(1)
      : [];
    if (!match[0])
      throw forbidden(
        "هذه الأسرة لا تخص الطلب: لا يطابق أحد أفرادها رب الأسرة في الطلب ولا فردًا في أسرته."
      );
    await setApplicationHousehold(tx, app.id, input.householdId);
    return done(input.householdId, false, "explicit");
  }
  if (headHash) {
    const [found] = await tx
      .select({ householdId: householdMembers.householdId })
      .from(householdMembers)
      .where(eq(householdMembers.nationalIdHash, headHash))
      .orderBy(asc(householdMembers.householdId))
      .limit(1)
      .for("update");
    if (found) {
      if (found.householdId !== app.householdId)
        await setApplicationHousehold(tx, app.id, found.householdId);
      return done(found.householdId, false, "head_national_id");
    }
  }
  if (app.householdId !== null && app.householdId !== undefined)
    return done(app.householdId, false, null);
  const attached = await attachHouseholdByHeadHash(tx, {
    applicationId: app.id,
    headHash,
    actorUserId: input.actorUserId,
    effectiveFrom: riyadhDay(input.now),
  });
  return done(attached.householdId, true, null);
}

// ── الأفراد ──

export type MemberInput = {
  memberId?: number;
  relation: HouseholdRelation;
  isDependent: boolean;
  isChild: boolean;
  birthDate?: Date | null;
  healthCondition: HealthCondition;
  /** يُطبَّع ويُبصم ولا يُخزَّن. غيابه عند التعديل يبقي البصمة القائمة. */
  nationalId?: string;
  effectiveFrom: Date;
};

/** صف آخر في الأسرة نفسها (غير memberId) بعضوية متداخلة مع بداية جديدة: effectiveTo IS NULL أو effectiveTo ≥ البداية. قراءة مقفلة. */
async function overlappingMember(
  tx: Tx,
  householdId: number,
  where: ReturnType<typeof eq>,
  exceptId: number | undefined,
  effectiveFrom: Date
) {
  const conditions = [
    eq(householdMembers.householdId, householdId),
    where,
    or(isNull(householdMembers.effectiveTo), gte(householdMembers.effectiveTo, effectiveFrom)),
  ];
  if (exceptId !== undefined) conditions.push(ne(householdMembers.id, exceptId));
  const rows = await tx
    .select({ id: householdMembers.id })
    .from(householdMembers)
    .where(and(...conditions))
    .limit(1)
    .for("update");
  return rows[0] ?? null;
}

/**
 * casework.upsertHouseholdMember: تحت قفل الأسرة. memberId من أسرة أخرى FORBIDDEN، ورأس ساري ثانٍ BAD_REQUEST، والبصمة
 * المكررة السارية في الأسرة BAD_REQUEST، والحد MAX_MEMBERS_PER_HOUSEHOLD للساريين. الفرد الذي بصمته في أسرة أخرى لا يُدمج: يُعاد
 * matchedOtherHousehold ومراجع طلبات تلك الأسر.
 */
export async function upsertHouseholdMember(
  tx: Tx,
  app: LockedApplication,
  input: MemberInput & { actorUserId: number; now: Date }
): Promise<{ memberId: number; matchedOtherHousehold: boolean; otherReferenceCodes: string[] }> {
  if (app.householdId === null || app.householdId === undefined)
    throw badRequest(HOUSEHOLD_NOT_LINKED_MESSAGE);
  const householdId = app.householdId;
  await lockHousehold(tx, householdId);
  const existing =
    input.memberId !== undefined
      ? (
          await tx
            .select()
            .from(householdMembers)
            .where(eq(householdMembers.id, input.memberId))
            .limit(1)
            .for("update")
        )[0]
      : undefined;
  if (input.memberId !== undefined && (!existing || existing.householdId !== householdId))
    throw forbidden("هذا الفرد لا يخص أسرة الطلب.");
  let hash = existing?.nationalIdHash ?? null;
  if (input.nationalId !== undefined && input.nationalId.trim() !== "") {
    if (!normalizeNationalId(input.nationalId))
      throw badRequest("رقم الهوية عشرة أرقام تبدأ بالرقم 1 أو 2.");
    hash = nationalIdFingerprint(input.nationalId).hash;
  }
  if (existing?.effectiveTo && calendarKey(input.effectiveFrom) > calendarKey(existing.effectiveTo))
    throw badRequest("بداية العضوية بعد نهايتها المسجلة.");
  if (
    input.relation === "head" &&
    (await overlappingMember(
      tx,
      householdId,
      eq(householdMembers.relation, "head"),
      input.memberId,
      input.effectiveFrom
    ))
  )
    throw badRequest("للأسرة رب أسرة بعضوية سارية؛ أنهِ عضويته أو عدّله بدل إضافة رب ثانٍ.");
  if (
    hash &&
    (await overlappingMember(
      tx,
      householdId,
      eq(householdMembers.nationalIdHash, hash),
      input.memberId,
      input.effectiveFrom
    ))
  )
    throw badRequest(DUPLICATE_MEMBER_MESSAGE);
  let memberId: number;
  if (existing) {
    memberId = existing.id;
    await tx
      .update(householdMembers)
      .set({
        relation: input.relation,
        isDependent: input.isDependent ? 1 : 0,
        isChild: input.isChild ? 1 : 0,
        birthDate: input.birthDate ?? null,
        healthCondition: input.healthCondition,
        nationalIdHash: hash,
        hashKeyVersion: HASH_KEY_VERSION,
        effectiveFrom: input.effectiveFrom,
        recordedByUserId: input.actorUserId,
      })
      .where(
        and(eq(householdMembers.id, existing.id), eq(householdMembers.householdId, householdId))
      );
  } else {
    const [active] = await tx
      .select({ count: sql<number>`COUNT(*)` })
      .from(householdMembers)
      .where(
        and(eq(householdMembers.householdId, householdId), isNull(householdMembers.effectiveTo))
      )
      .for("update");
    if (Number(active?.count ?? 0) >= MAX_MEMBERS_PER_HOUSEHOLD)
      throw badRequest(`لا تتسع الأسرة لأكثر من ${MAX_MEMBERS_PER_HOUSEHOLD} فردًا بعضوية سارية.`);
    const created = await tx.insert(householdMembers).values({
      householdId,
      nationalIdHash: hash,
      hashKeyVersion: HASH_KEY_VERSION,
      relation: input.relation,
      isDependent: input.isDependent ? 1 : 0,
      isChild: input.isChild ? 1 : 0,
      birthDate: input.birthDate ?? null,
      healthCondition: input.healthCondition,
      effectiveFrom: input.effectiveFrom,
      recordedByUserId: input.actorUserId,
    });
    memberId = Number(created[0].insertId);
  }
  if (!hash) return { memberId, matchedOtherHousehold: false, otherReferenceCodes: [] };
  const others = await tx
    .selectDistinct({ householdId: householdMembers.householdId })
    .from(householdMembers)
    .where(
      and(eq(householdMembers.nationalIdHash, hash), ne(householdMembers.householdId, householdId))
    );
  const otherIds = others.map(row => row.householdId).sort((a, b) => a - b);
  return {
    memberId,
    matchedOtherHousehold: otherIds.length > 0,
    otherReferenceCodes: await referenceCodesOf(tx, otherIds, app.id),
  };
}

/** casework.endHouseholdMember: effectiveTo مرة واحدة (CONFLICT بعدها)، ولا يسبق effectiveFrom، والفرد من أسرة الطلب وإلا FORBIDDEN. */
export async function endHouseholdMember(
  tx: Tx,
  app: LockedApplication,
  input: { memberId: number; effectiveTo: Date }
): Promise<{ memberId: number }> {
  if (app.householdId === null || app.householdId === undefined)
    throw forbidden("هذا الفرد لا يخص أسرة الطلب.");
  await lockHousehold(tx, app.householdId);
  const [member] = await tx
    .select()
    .from(householdMembers)
    .where(eq(householdMembers.id, input.memberId))
    .limit(1)
    .for("update");
  if (!member || member.householdId !== app.householdId)
    throw forbidden("هذا الفرد لا يخص أسرة الطلب.");
  if (member.effectiveTo !== null)
    throw new TRPCError({ code: "CONFLICT", message: "انتهت عضوية هذا الفرد من قبل." });
  if (calendarKey(input.effectiveTo) < calendarKey(member.effectiveFrom))
    throw badRequest("نهاية العضوية قبل بدايتها.");
  const result = await tx
    .update(householdMembers)
    .set({ effectiveTo: input.effectiveTo })
    .where(and(eq(householdMembers.id, member.id), isNull(householdMembers.effectiveTo)));
  if (affected(result) !== 1)
    throw new TRPCError({ code: "CONFLICT", message: "انتهت عضوية هذا الفرد من قبل." });
  return { memberId: member.id };
}

// ── القراءة ──

export type HouseholdMemberView = {
  id: number;
  relation: HouseholdRelation;
  isDependent: boolean;
  isChild: boolean;
  birthDate: string | null;
  healthCondition: HealthCondition;
  effectiveFrom: string;
  effectiveTo: string | null;
  hasNationalId: boolean;
};
export type HouseholdView = {
  householdId: number | null;
  members: HouseholdMemberView[];
  counts: HouseholdCounts;
  healthTop: "disability" | "chronic" | "healthy" | null;
  dependentsFact: number | null;
  dependentsMismatch: boolean;
  otherApplications: Array<{ referenceCode: string }>;
};

/**
 * casework.household (نطاق الباحث وحده؛ الإجراء محروس بـ application.read.casework أو all): الأفراد بلا البصمة (hasNationalId وحده)،
 * والأعداد الثلاثة وأشد صحة من الأفراد الساريين اليوم (loadHouseholdContext)، ومعالو الحقيقة واختلافهم عن الأسرة، وأرقام مرجع
 * الطلبات الأخرى للأسرة نفسها وحدها.
 */
export async function householdView(
  tx: Tx,
  app: Pick<SupportApplication, "id" | "householdId" | "verifiedData" | "applicantData">,
  now: Date
): Promise<HouseholdView> {
  const rawDependents = record(app.verifiedData).dependents ?? record(app.applicantData).dependents;
  const dependentsNumber =
    typeof rawDependents === "number"
      ? rawDependents
      : typeof rawDependents === "string" && rawDependents.trim() !== ""
        ? Number(latinDigits(rawDependents))
        : NaN;
  const dependentsFact = Number.isFinite(dependentsNumber) ? dependentsNumber : null;
  if (app.householdId === null || app.householdId === undefined)
    return {
      householdId: null,
      members: [],
      counts: { membersCount: 0, dependentsCount: 0, childrenCount: 0 },
      healthTop: null,
      dependentsFact,
      dependentsMismatch: false,
      otherApplications: [],
    };
  const rows = await tx
    .select()
    .from(householdMembers)
    .where(eq(householdMembers.householdId, app.householdId))
    .orderBy(asc(householdMembers.id));
  const context = await loadHouseholdContext(
    tx,
    { id: app.id, householdId: app.householdId },
    { evaluationDate: now }
  );
  const counts: HouseholdCounts = context
    ? {
        membersCount: context.engine.membersCount,
        dependentsCount: context.engine.dependentsCount,
        childrenCount: context.engine.childrenCount,
      }
    : { membersCount: 0, dependentsCount: 0, childrenCount: 0 };
  return {
    householdId: app.householdId,
    members: rows.map(row => ({
      id: row.id,
      relation: row.relation,
      isDependent: row.isDependent === 1,
      isChild: row.isChild === 1,
      birthDate: row.birthDate ? calendarKey(row.birthDate) : null,
      healthCondition: row.healthCondition,
      effectiveFrom: calendarKey(row.effectiveFrom),
      effectiveTo: row.effectiveTo ? calendarKey(row.effectiveTo) : null,
      hasNationalId: row.nationalIdHash !== null,
    })),
    counts,
    healthTop: context?.engine.healthStatus ?? null,
    dependentsFact,
    dependentsMismatch: dependentsFact !== null && dependentsFact !== counts.dependentsCount,
    otherApplications: (await referenceCodesOf(tx, [app.householdId], app.id)).map(
      referenceCode => ({ referenceCode })
    ),
  };
}
