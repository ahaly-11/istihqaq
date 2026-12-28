/**
 * قيم الأسرة والبنود والالتزامات والمطالبات المشتركة. يستوردها drizzle/schema.ts لأعمدة enum (الهجرة 0021_household_items_caps)
 * والخادم والواجهة للأنواع والحدود، فلا تتكرر القوائم في ملفات المسارات.
 */

export const HOUSEHOLD_RELATIONS = [
  "head",
  "spouse",
  "child",
  "parent",
  "sibling",
  "other",
] as const;
export type HouseholdRelation = (typeof HOUSEHOLD_RELATIONS)[number];
export const HEALTH_CONDITIONS = ["healthy", "chronic", "disabled", "unknown"] as const;
export type HealthCondition = (typeof HEALTH_CONDITIONS)[number];
/** ربط حالة الفرد بخيار حقل القالب healthStatus. unknown لا يقابله خيار (null). الأشد: disability ثم chronic ثم healthy. */
export const HEALTH_CONDITION_TO_TEMPLATE: Readonly<
  Record<HealthCondition, "disability" | "chronic" | "healthy" | null>
> = { disabled: "disability", chronic: "chronic", healthy: "healthy", unknown: null };
export const HEALTH_SEVERITY_ORDER = ["healthy", "chronic", "disability"] as const;
export type HealthSeverity = (typeof HEALTH_SEVERITY_ORDER)[number];
export const ITEM_TYPES = [
  "debt",
  "renovation",
  "furniture",
  "appliance",
  "medical_service",
  "incident_loss",
  "other",
] as const;
export type ItemType = (typeof ITEM_TYPES)[number];
export const ITEM_DECISIONS = ["pending", "approved", "rejected", "deferred"] as const;
export type ItemDecision = (typeof ITEM_DECISIONS)[number];
/** مدخل committee.decideItems. */
export const ITEM_DECIDABLE = ["approved", "rejected", "deferred"] as const;
export type ItemDecidable = (typeof ITEM_DECIDABLE)[number];
export const COMMITMENT_STATUSES = ["pending_approval", "approved", "released"] as const;
export type CommitmentStatus = (typeof COMMITMENT_STATUSES)[number];
export const COMMITMENT_SOURCES = ["workflow", "backfill"] as const;
export type CommitmentSource = (typeof COMMITMENT_SOURCES)[number];
export const COMMITMENT_RELEASE_REASONS = [
  "review_rejected",
  "proposal_returned",
  "proposal_rejected",
  "decision_reopened",
] as const;
export type CommitmentReleaseReason = (typeof COMMITMENT_RELEASE_REASONS)[number];
export const CLAIM_KINDS = ["invoice", "quote", "contract"] as const;
export type ClaimKind = (typeof CLAIM_KINDS)[number];
export const CLAIM_LINK_STATUSES = ["flagged", "confirmed_duplicate", "dismissed"] as const;
export type ClaimLinkStatus = (typeof CLAIM_LINK_STATUSES)[number];
export const CLAIM_REVIEW_OUTCOMES = ["confirmed_duplicate", "dismissed"] as const;
export type ClaimReviewOutcome = (typeof CLAIM_REVIEW_OUTCOMES)[number];
/** نسخة مفتاح البصمة (household_members.hashKeyVersion وclaim_fingerprints.hashKeyVersion). تدوير المفتاح غير منفّذ، والعمود جاهز له. */
export const HASH_KEY_VERSION = "v1" as const;
/** النافذة 12 شهرًا من تاريخ الاعتماد، وحاجة واحدة لكل منتج. كلاهما غير حاجب في السجل. */
export const COMMITMENT_WINDOW_MONTHS = 12;
/** حاجة واحدة لكل منتج افتراضًا معتمدًا مؤقتًا، فمفتاح الحاجة رمز المنتج. */
export const needKeyFor = (supportTypeCode: string): string => supportTypeCode;
/** حدّا إدخال لا قيمة سياسة: يمنعان إغراق الطلب أو الأسرة بصفوف. */
export const MAX_ITEMS_PER_APPLICATION = 50;
export const MAX_MEMBERS_PER_HOUSEHOLD = 30;

export type HouseholdCounts = {
  membersCount: number;
  dependentsCount: number;
  childrenCount: number;
};
export type HouseholdSnapshotV1 = {
  version: 1;
  members: Array<{
    memberId: number;
    relation: HouseholdRelation;
    isDependent: boolean;
    isChild: boolean;
    healthCondition: HealthCondition;
    birthDate: string | null;
  }>;
};
/** شكل البند في الحزمة المجمّدة (بلا أعمدة القرار، فقرار البند لا يغيّر البصمة). */
export type PackageItemSummary = {
  id: number;
  itemType: ItemType;
  description: string;
  quantity: number | null;
  estimatedAmount: string | null;
  quotedAmount: string | null;
  provenAmount: string | null;
  insuranceCompensation: string | null;
  debtBalance: string | null;
  debtSettlementAmount: string | null;
  counterpartyName: string | null;
};
export type PackageHouseholdSummary = HouseholdCounts;

const amountOf = (value: string | null | undefined): number | null => {
  if (value === null || value === undefined || String(value).trim() === "") return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
};

/**
 * سقف المبلغ المعتمد للبند. أول قيمة موجودة بالترتيب التالي:
 * - الدين: debtSettlementAmount (التسوية الموثقة) ثم provenAmount ثم quotedAmount ثم estimatedAmount، ولا يتجاوز debtBalance إن عُرف.
 * - غيره: provenAmount ثم quotedAmount ثم estimatedAmount (مثلًا عرض سعر 11,900 يسبق تقدير 16,400).
 * - خسارة الحادث بتعويض تأمين معروف: الفارق غير المغطى max(0، الأول − التعويض)، فيُموَّل الفارق غير المغطى فقط
 * ولا تمويل مزدوج. والتعويض المجهول لا يُفترض، فيبقى الأول.
 * null = لا مبلغ موثق للبند، فلا يُعتمد بمبلغ (committee.decideItems يرفضه بـ missing_data).
 */
export function itemAmountCeiling(
  item: Pick<
    PackageItemSummary,
    | "itemType"
    | "provenAmount"
    | "quotedAmount"
    | "estimatedAmount"
    | "debtBalance"
    | "debtSettlementAmount"
    | "insuranceCompensation"
  >
): number | null {
  const order =
    item.itemType === "debt"
      ? [item.debtSettlementAmount, item.provenAmount, item.quotedAmount, item.estimatedAmount]
      : [item.provenAmount, item.quotedAmount, item.estimatedAmount];
  const first = order.map(amountOf).find((value): value is number => value !== null) ?? null;
  if (first === null) return null;
  const compensation =
    item.itemType === "incident_loss" ? amountOf(item.insuranceCompensation) : null;
  if (compensation !== null) return Math.max(0, Math.round((first - compensation) * 100) / 100);
  const balance = item.itemType === "debt" ? amountOf(item.debtBalance) : null;
  return balance !== null && balance < first ? balance : first;
}
