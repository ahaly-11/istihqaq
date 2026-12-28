/**
 * الكاتب المقفل المشترك للكتّاب غير الانتقاليين، يعيش هنا بدل server/routers/casework.ts ليتشاركه أكثر من مسار، فيستعمله casework.ts (caseworkWrite بحارس الدراسة، وanswerEscalation بلا حارسها) وقرار البنود
 * (committee.decideItems بحارس مدير الجولة، bumpsData: false).
 */
import { createHash } from "node:crypto";
import { TRPCError } from "@trpc/server";
import { and, eq } from "drizzle-orm";
import { applicationEvents } from "../../drizzle/schema";
import { roleForPermission, type Permission } from "@shared/permissions";
import type { TrpcContext } from "../_core/context";
import { getDb } from "../db";
import type { CaseworkEventType } from "../domain/separationOfDuties";
import {
  canonicalJson,
  idempotencyActorFor,
  workflowError,
  type LockedApplication,
  type Tx,
} from "./contract";
import { bumpDataRevision, lockApplication } from "./executor";

/** سياق موظف مسجّل (الإجراء محروس بصلاحية، فالمستخدم موجود). */
export type StaffContext = TrpcContext & { user: NonNullable<TrpcContext["user"]> };

/**
 * أحداث الكتّاب غير الانتقاليين: أحداث الدراسة، ومعها جواب التصعيد (escalation_answered) الذي ليس دراسة (المجيب لا يصير «دارسًا»)، وقرار
 * البنود في اللجنة (items_decided) الذي ليس دراسة أيضًا.
 */
export type LockedWriteEventType = CaseworkEventType | "escalation_answered" | "items_decided";

export type LockedWrite<R, E extends LockedWriteEventType = CaseworkEventType> = {
  applicationId: number;
  /** الصلاحية التي يمر بها الإجراء، لـ actorRole في الحدث. */
  permission: Permission;
  action: string;
  input: Record<string, unknown> & { idempotencyKey?: string };
  /**
   * هل الكتابة تغيير في بيانات الحزمة (عمود dataRevision: الحقائق والأدلة والمرفقات)؟ true يمر بـ bumpDataRevision فيُقدَّر
   * وللمهام (createTask/updateTask) false: تقفل الطلب وتكتب حدثها، ولا تُقادم الحزمة ولا تمس dataRevision. ودالة النتيجة لكاتب
   * لا يغيّر البيانات إلا في بعض فروعه (recordVerificationAttempt حين يكتب حقيقة «متعذرة التحقق»).
   */
  bumpsData: boolean | ((result: R) => boolean);
  write: (
    tx: Tx,
    locked: LockedApplication
  ) => Promise<{
    event: { eventType: E; message: string; metadata: Record<string, unknown> };
    result: R;
  }>;
};

async function dbOrFail() {
  const db = await getDb();
  if (!db)
    throw new TRPCError({
      code: "INTERNAL_SERVER_ERROR",
      message: "قاعدة بيانات دراسة الحالة غير متاحة حاليًا.",
    });
  return db;
}

export const isDuplicateIdempotencyKey = (error: unknown) => {
  const chain = [error, (error as { cause?: unknown })?.cause];
  return chain.some(
    item =>
      (item as { code?: string } | undefined)?.code === "ER_DUP_ENTRY" &&
      String((item as { message?: string }).message ?? "").includes(
        "application_events_idempotency_uq"
      )
  );
};

/** بصمة مدخل الكاتب غير الانتقالي (بلا المفتاح نفسه)، كما في canonicalInputHash للبطاقات. */
export const writeInputHash = (
  applicationId: number,
  action: string,
  input: Record<string, unknown>
) => {
  const { idempotencyKey: _ignored, ...rest } = input;
  return createHash("sha256")
    .update(canonicalJson({ applicationId, action, input: rest }))
    .digest("hex");
};

/**
 * الكاتب غير الانتقالي (bumpDataRevision) بحارس يختاره المستدعي: معاملة واحدة، lockApplication، ثم guard، ثم منع التكرار (المفتاح نفسه
 * بالمدخل نفسه يعيد النتيجة المحفوظة في metadata.result دون كتابة، وغيره CONFLICT idempotency_conflict)، ثم الكتابة والحدث (visibility
 * الافتراضية staff)، ثم bumpDataRevision بمعرّف الحدث لكاتب بيانات الحزمة وحده (bumpsData).
 */
export async function lockedApplicationWrite<R, E extends LockedWriteEventType>(
  ctx: StaffContext,
  args: LockedWrite<R, E>,
  guard: (tx: Tx, locked: LockedApplication) => Promise<void>
): Promise<R> {
  const db = await dbOrFail();
  const key = args.input.idempotencyKey;
  const idempotencyActor = idempotencyActorFor(ctx);
  const inputHash = writeInputHash(args.applicationId, args.action, args.input);
  const replay = async (reader: Tx): Promise<R | undefined> => {
    if (!key) return undefined;
    const prior = await reader
      .select({
        applicationId: applicationEvents.applicationId,
        inputHash: applicationEvents.inputHash,
        metadata: applicationEvents.metadata,
      })
      .from(applicationEvents)
      .where(
        and(
          eq(applicationEvents.idempotencyActor, idempotencyActor),
          eq(applicationEvents.idempotencyKey, key)
        )
      )
      .limit(1);
    if (!prior[0]) return undefined;
    if (prior[0].applicationId !== args.applicationId || prior[0].inputHash !== inputHash)
      throw workflowError("CONFLICT", ["idempotency_conflict"]);
    return (prior[0].metadata as { result?: R } | null)?.result as R;
  };
  try {
    return await db.transaction(async tx => {
      const locked = await lockApplication(tx, args.applicationId);
      await guard(tx, locked);
      const saved = await replay(tx);
      if (saved !== undefined) return saved;
      const { event, result } = await args.write(tx, locked);
      const created = await tx.insert(applicationEvents).values({
        applicationId: locked.id,
        actorUserId: ctx.user.id,
        actorRole: roleForPermission(ctx.user.roles, args.permission),
        eventType: event.eventType,
        message: event.message,
        metadata: { ...event.metadata, result },
        ...(key ? { idempotencyActor, idempotencyKey: key, inputHash } : {}),
      });
      const bumps = typeof args.bumpsData === "function" ? args.bumpsData(result) : args.bumpsData;
      if (bumps) await bumpDataRevision(tx, locked, ctx, { eventId: Number(created[0].insertId) });
      return result;
    });
  } catch (error) {
    // ضغطتان متزامنتان بالمفتاح نفسه على طلبين مختلفين: يفوز الأول، ويُقرأ حدثه.
    if (key && isDuplicateIdempotencyKey(error)) {
      const saved = await replay(db as unknown as Tx);
      if (saved !== undefined) return saved;
      throw workflowError("CONFLICT", ["idempotency_conflict"]);
    }
    throw error;
  }
}
