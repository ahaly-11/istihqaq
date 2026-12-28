/**
 * المطالبات المكررة. هذا الملف الكاتب الوحيد لجدولي claim_fingerprints وclaim_links (appendOnly.contract.test.ts).
 *  - المدخل مرجع الفاتورة الذي يدخله الباحث (المورّد والرقم والمبلغ والتاريخ)، يُطبَّع ثم يُبصم بـ HMAC بمفتاح HKDF المشتق
 *    (deriveSubkey(CLAIM_FP_HMAC_INFO)). ونوع المستند خارج البصمة، فالفاتورة وعرض السعر بالمرجع نفسه يتطابقان. لا بصمة لمحتوى الملفات.
 *  - التطابق مع طلب آخر رابط flagged واحد لكل زوج (applicationIdA < applicationIdB) وتنبيه. **ربط وتنبيه فقط: لا خصم ولا حظر ولا أثر على مبلغ
 * أو حالة**، ولا dataRevision (المطالبات خارج الحزمة).
 *  - المراجعة مرة واحدة من flagged، والتكرار بقيمة أخرى CONFLICT، والفاعل ليس طرفًا في أي من الطلبين (القاعدة 1).
 */
import { TRPCError } from "@trpc/server";
import { and, asc, eq, inArray, or } from "drizzle-orm";
import {
  applicationItems,
  claimFingerprints,
  claimLinks,
  supportApplications,
} from "../../drizzle/schema";
import {
  HASH_KEY_VERSION,
  type ClaimKind,
  type ClaimLinkStatus,
  type ClaimReviewOutcome,
} from "@shared/workflow/household";
import { CLAIM_FP_HMAC_INFO, deriveSubkey, hmacSha256Hex } from "../auth/crypto";
import type { LockedApplication, Tx } from "../workflow/contract";
import { applicationPartyConflictError } from "./separationOfDuties";
import { calendarKey, latinDigits } from "./household";

export type ClaimReference = {
  supplier: string;
  invoiceNumber: string;
  amount: number;
  invoiceDate: Date;
};

/** التشكيل (الفتحة إلى السكون والشدة والألف الخنجرية وغيرها) والتطويل. */
const DIACRITICS = /[ؐ-ًؚ-ٰٟۖ-ۭـ]/g;

/**
 * المورّد: حذف التشكيل والتطويل، وتوحيد أشكال الألف (أ إ آ ٱ) إلى ا، والياء المقصورة إلى ي، والتاء المربوطة إلى ه، والهمزة على الواو
 * والياء إلى حرفيهما (لتتطابق «مؤسسة» و«موسسه»)، واللاتيني بحالة صغيرة، والأرقام لاتينية، وضغط المسافات.
 */
export function normalizeSupplier(supplier: string): string {
  return latinDigits(supplier.normalize("NFC"))
    .replace(DIACRITICS, "")
    .replace(/[أإآٱ]/g, "ا")
    .replace(/ى/g, "ي")
    .replace(/ة/g, "ه")
    .replace(/ؤ/g, "و")
    .replace(/ئ/g, "ي")
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim();
}
/** الرقم: حذف المسافات و- و/ و_، والحروف بحالة كبيرة، والأرقام لاتينية. */
export const normalizeInvoiceNumber = (invoiceNumber: string): string =>
  latinDigits(invoiceNumber)
    .replace(/[\s\-/_‐-―−]/g, "")
    .toUpperCase();

/** "v1|مورد مطبّع|رقم مطبّع|المبلغ بخانتين|سنة-شهر-يوم". kind خارج البصمة، فالفاتورة وعرض السعر لها نفسها يتطابقان. */
export function normalizeClaimReference(input: ClaimReference): string {
  return [
    HASH_KEY_VERSION,
    normalizeSupplier(input.supplier),
    normalizeInvoiceNumber(input.invoiceNumber),
    (Math.round(input.amount * 100) / 100).toFixed(2),
    calendarKey(input.invoiceDate),
  ].join("|");
}

/** HMAC بمفتاح deriveSubkey(CLAIM_FP_HMAC_INFO) على المرجع المطبّع. */
export function claimFingerprint(
  input: ClaimReference,
  env: Record<string, string | undefined> = process.env
): { hash: string; keyVersion: "v1" } {
  return {
    hash: hmacSha256Hex(deriveSubkey(CLAIM_FP_HMAC_INFO, env), normalizeClaimReference(input)),
    keyVersion: HASH_KEY_VERSION,
  };
}

const forbidden = (message: string) => new TRPCError({ code: "FORBIDDEN", message });
const affected = (result: unknown): number =>
  Number(
    ((Array.isArray(result) ? result[0] : result) as { affectedRows?: number } | undefined)
      ?.affectedRows ?? 0
  );
export const CLAIM_LINK_FORBIDDEN_MESSAGE = "رابط المطالبة لا يخص هذا الطلب.";

/** روابط هذا الطلب بالبصمة (أو كلها)، ومعها رقم مرجع الطلب الآخر وحده. */
async function linksOf(tx: Tx, applicationId: number, fingerprintHash?: string) {
  const involves = or(
    eq(claimLinks.applicationIdA, applicationId),
    eq(claimLinks.applicationIdB, applicationId)
  );
  const rows = await tx
    .select({
      id: claimLinks.id,
      a: claimLinks.applicationIdA,
      b: claimLinks.applicationIdB,
      status: claimLinks.status,
      createdAt: claimLinks.createdAt,
      reviewedAt: claimLinks.reviewedAt,
      note: claimLinks.note,
    })
    .from(claimLinks)
    .where(
      fingerprintHash ? and(eq(claimLinks.fingerprintHash, fingerprintHash), involves) : involves
    )
    .orderBy(asc(claimLinks.id));
  const otherIds = Array.from(new Set(rows.map(row => (row.a === applicationId ? row.b : row.a))));
  const references = otherIds.length
    ? await tx
        .select({ id: supportApplications.id, referenceCode: supportApplications.referenceCode })
        .from(supportApplications)
        .where(inArray(supportApplications.id, otherIds))
    : [];
  const codeOf = new Map(references.map(row => [row.id, row.referenceCode]));
  return rows.map(row => ({
    ...row,
    otherReferenceCode: codeOf.get(row.a === applicationId ? row.b : row.a) ?? "",
  }));
}

/**
 * casework.registerClaim: itemId من طلب آخر FORBIDDEN. البصمة مرة واحدة لكل طلب (التكرار يعيد القائمة، UNIQUE(applicationId,
 * fingerprintHash))، ثم رابط flagged لكل طلب آخر بالبصمة نفسها (INSERT IGNORE، A < B). duplicate = في طلب آخر.
 */
export async function registerClaim(
  tx: Tx,
  app: LockedApplication,
  input: ClaimReference & { kind: ClaimKind; itemId?: number; actorUserId: number; now: Date }
): Promise<{
  fingerprintId: number;
  duplicate: boolean;
  links: Array<{ id: number; otherReferenceCode: string }>;
}> {
  if (input.itemId !== undefined) {
    const [item] = await tx
      .select({ applicationId: applicationItems.applicationId })
      .from(applicationItems)
      .where(eq(applicationItems.id, input.itemId))
      .limit(1);
    if (!item || item.applicationId !== app.id) throw forbidden("البند لا يخص هذا الطلب.");
  }
  const { hash, keyVersion } = claimFingerprint(input);
  // قراءة مقفلة على claim_fingerprints_hash_idx قبل الإدراج، فتتسلسل تسجيلات البصمة الواحدة عبر الطلبات. والقراءة العادية لا ترى
  // إدراج معاملة متزامنة لم تلتزم، فيمر التسجيلان بلا رابط. وتعارض الإدراج بعد قفل الفجوة deadlock تعيده casework.registerClaim مرة
  // (retryOnDeadlock)، فترى الخاسرة بصمة الفائزة الملتزمة وتكتب الرابط الواحد.
  const prior = await tx
    .select({ id: claimFingerprints.id, applicationId: claimFingerprints.applicationId })
    .from(claimFingerprints)
    .where(eq(claimFingerprints.fingerprintHash, hash))
    .for("update");
  const existing = prior.find(row => row.applicationId === app.id);
  const fingerprintId =
    existing?.id ??
    Number(
      (
        await tx.insert(claimFingerprints).values({
          applicationId: app.id,
          itemId: input.itemId ?? null,
          kind: input.kind,
          fingerprintHash: hash,
          hashKeyVersion: keyVersion,
          createdByUserId: input.actorUserId,
          createdAt: input.now,
        })
      )[0].insertId
    );
  const otherIds = Array.from(
    new Set(prior.filter(row => row.applicationId !== app.id).map(row => row.applicationId))
  ).sort((a, b) => a - b);
  if (otherIds.length)
    await tx
      .insert(claimLinks)
      .ignore()
      .values(
        otherIds.map(otherId => ({
          fingerprintHash: hash,
          applicationIdA: Math.min(app.id, otherId),
          applicationIdB: Math.max(app.id, otherId),
          status: "flagged" as const,
          createdAt: input.now,
        }))
      );
  const links = await linksOf(tx, app.id, hash);
  return {
    fingerprintId,
    duplicate: otherIds.length > 0,
    links: links.map(link => ({ id: link.id, otherReferenceCode: link.otherReferenceCode })),
  };
}

/**
 * casework.reviewClaim: الرابط يخص الطلب (A أو B) وإلا FORBIDDEN، والفاعل ليس طرفًا في الطلب الآخر (القاعدة 1؛ والطلب المقفل يفحصه
 * caseworkGuard). مرة واحدة من flagged؛ القيمة نفسها بعد المراجعة تعيد النتيجة بلا كتابة، وغيرها CONFLICT. بلا أثر على مبلغ أو حالة.
 */
export async function reviewClaimLink(
  tx: Tx,
  app: LockedApplication,
  input: {
    claimLinkId: number;
    status: ClaimReviewOutcome;
    note: string;
    actorUserId: number;
    now: Date;
  }
): Promise<{ claimLinkId: number; status: ClaimReviewOutcome; reviewedNow: boolean }> {
  const [link] = await tx
    .select()
    .from(claimLinks)
    .where(eq(claimLinks.id, input.claimLinkId))
    .limit(1)
    .for("update");
  if (!link || (link.applicationIdA !== app.id && link.applicationIdB !== app.id))
    throw forbidden(CLAIM_LINK_FORBIDDEN_MESSAGE);
  const otherId = link.applicationIdA === app.id ? link.applicationIdB : link.applicationIdA;
  const [other] = await tx
    .select({
      applicantUserId: supportApplications.applicantUserId,
      submittedByUserId: supportApplications.submittedByUserId,
    })
    .from(supportApplications)
    .where(eq(supportApplications.id, otherId))
    .limit(1);
  const conflict = other ? applicationPartyConflictError(input.actorUserId, other) : null;
  if (conflict) throw forbidden(conflict);
  if (link.status !== "flagged") {
    if (link.status === input.status)
      return { claimLinkId: link.id, status: input.status, reviewedNow: false };
    throw new TRPCError({ code: "CONFLICT", message: "رُوجع هذا الرابط من قبل بنتيجة أخرى." });
  }
  const result = await tx
    .update(claimLinks)
    .set({
      status: input.status,
      reviewedByUserId: input.actorUserId,
      reviewedAt: input.now,
      note: input.note,
    })
    .where(and(eq(claimLinks.id, link.id), eq(claimLinks.status, "flagged")));
  if (affected(result) !== 1)
    throw new TRPCError({ code: "CONFLICT", message: "رُوجع هذا الرابط من قبل بنتيجة أخرى." });
  return { claimLinkId: link.id, status: input.status, reviewedNow: true };
}

export type ClaimsView = {
  fingerprints: Array<{ id: number; itemId: number | null; kind: ClaimKind; createdAt: Date }>;
  links: Array<{
    id: number;
    status: ClaimLinkStatus;
    otherReferenceCode: string;
    createdAt: Date;
    reviewedAt: Date | null;
    note: string | null;
  }>;
};
/** casework.claims: بلا مورّد ولا رقم ولا بصمة ولا بيانات الطلب الآخر عدا رقم مرجعه. */
export async function claimsView(tx: Tx, applicationId: number): Promise<ClaimsView> {
  const fingerprints = await tx
    .select({
      id: claimFingerprints.id,
      itemId: claimFingerprints.itemId,
      kind: claimFingerprints.kind,
      createdAt: claimFingerprints.createdAt,
    })
    .from(claimFingerprints)
    .where(eq(claimFingerprints.applicationId, applicationId))
    .orderBy(asc(claimFingerprints.id));
  const links = await linksOf(tx, applicationId);
  return {
    fingerprints,
    links: links.map(link => ({
      id: link.id,
      status: link.status,
      otherReferenceCode: link.otherReferenceCode,
      createdAt: link.createdAt,
      reviewedAt: link.reviewedAt,
      note: link.note,
    })),
  };
}
