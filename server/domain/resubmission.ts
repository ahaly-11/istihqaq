/**
 * إعادة التقديم بعد الرفض بدليل جديد. الإجراء applications.resubmit يجري [T01 بـ resubmitDraftHandler، T02 بـ submitHandler(stored)] في معاملة واحدة
 * فيُنشأ طلب جديد مرتبط بالسابق (previousApplicationId) بنص «ما الجديد» (resubmissionStatement)، والسابق وقراره كما هما (لا محو).
 *
 * الأهلية (resubmissionEligibility): الطلب السابق محسوم وقراره الساري rejected أو ineligible، والفاعل طرف فيه بصفته (صاحبه، أو مدخله
 * بالنيابة لطلب أدخله وحده: بتصرفه الآمن)، ولا اعتراض مفتوح عليه، ولا إعادة تقديم سابقة غير مسحوبة منه. ويُقرأ الطلب السابق
 * FOR UPDATE داخل المعاملة، فإعادتا تقديم متزامنتان تتتابعان على قفله، والثانية ترى الأولى بقراءة مقفلة (لا لقطة المعاملة القديمة).
 * والنوع نفسه، والمستفيد نفسه، وصفة المدخل نفسها، ومستند جديد واحد على الأقل (new_evidence_required) يشترطها معالج T01 تحت القفل.
 * الرسائل للمتقدم عربية آمنة: بلا السبب الداخلي للقرار ولا هوية الموظف.
 */
import { and, eq, ne } from "drizzle-orm";
import { TRPCError } from "@trpc/server";
import {
  applicationAppeals,
  applicationDecisions,
  supportApplications,
  type SupportApplication,
} from "../../drizzle/schema";
import {
  RESUBMISSION_STATEMENT_MAX,
  RESUBMISSION_STATEMENT_MIN,
  appealOpenKey,
  isResubmittableDecisionResult,
} from "@shared/workflow/appeals";
import type { StopReasonCode } from "@shared/workflow/stopReasons";
import {
  WorkflowStopError,
  isSystemContext,
  type TransitionHandler,
  type Tx,
} from "../workflow/contract";
import { partyCapacityOf, saveDraftHandler, type PartyCapacity } from "./applicationLifecycle";

export type ResubmissionActor = { id: number; roles?: readonly string[] | null };
export type ResubmissionStop = "resubmission_not_allowed" | "appeal_open";
export type ResubmissionDecision = { id: number; result: string; decidedAt: Date };
export type ResubmissionEligibility =
  | {
      ok: true;
      previous: SupportApplication;
      capacity: PartyCapacity;
      decision: ResubmissionDecision;
    }
  | {
      ok: false;
      stop: ResubmissionStop;
      messageAr: string;
      previous: SupportApplication | null;
      decision: ResubmissionDecision | null;
    };

/**
 * إسقاط applications.resubmissionContext للمتقدم والمدخل بالنيابة (قائمة سماح): بلا السبب الداخلي ولا هوية موظف.
 * قائمة السماح التي تُضاف إلى READ_CONTRACT: [...RESUBMISSION_CONTEXT_KEYS,...fieldPaths("previous", RESUBMISSION_PREVIOUS_KEYS)].
 */
export type ResubmissionContextView = {
  eligible: boolean;
  stop: StopReasonCode | null;
  messageAr: string | null;
  previous: {
    applicationId: number;
    referenceCode: string;
    supportTypeId: number;
    supportTypeName: string;
    decisionResult: string | null;
    decidedAt: Date | null;
  };
};
export const RESUBMISSION_CONTEXT_KEYS = [
  "eligible",
  "stop",
  "messageAr",
  "previous",
] as const satisfies readonly (keyof ResubmissionContextView)[];
export const RESUBMISSION_PREVIOUS_KEYS = [
  "applicationId",
  "referenceCode",
  "supportTypeId",
  "supportTypeName",
  "decisionResult",
  "decidedAt",
] as const satisfies readonly (keyof ResubmissionContextView["previous"])[];

/** رسائل المتقدم (عربية، بلا سبب داخلي ولا هوية موظف). */
export const RESUBMISSION_MESSAGES_AR = {
  notFound: "الطلب السابق غير موجود.",
  notParty: "لا يُعاد التقديم إلا على طلب قدّمته بنفسك، أو أدخلته بالنيابة عن مستفيده.",
  notDecided: "لم يصدر قرار نهائي في هذا الطلب بعد، فلا يُعاد تقديمه. تابع حالته من صفحة طلباتك.",
  notResubmittable: "يُعاد التقديم على طلب صدر فيه قرار بالرفض أو بعدم الأهلية فقط.",
  alreadyResubmitted: "أُعيد تقديم هذا الطلب من قبل. تابع الطلب الجديد من صفحة طلباتك.",
  appealOpen: "اعتراضك على هذا الطلب قيد المراجعة، فلا يُعاد تقديمه قبل الفصل فيه.",
  otherSupportType: "إعادة التقديم بنوع الدعم نفسه للطلب السابق.",
  otherBeneficiary: "إعادة التقديم للمستفيد نفسه في الطلب السابق.",
  capacityMismatch: "إعادة التقديم بالصفة نفسها التي قُدّم بها الطلب السابق.",
  statementLength: `اكتب ما الجديد منذ القرار السابق في ${RESUBMISSION_STATEMENT_MIN} حرفًا على الأقل و${RESUBMISSION_STATEMENT_MAX} حرف على الأكثر.`,
  newEvidence: "أرفق مستندًا جديدًا يوضح ما تغيّر منذ القرار السابق، ثم أعد التقديم.",
} as const;

const refused = (
  stop: ResubmissionStop,
  messageAr: string,
  previous: SupportApplication | null,
  decision: ResubmissionDecision | null = null
): ResubmissionEligibility => ({ ok: false, stop, messageAr, previous, decision });

/**
 * أهلية إعادة التقديم من الطلب السابق لهذا الفاعل. lock = true (الافتراضي، معالج T01): الطلب السابق FOR UPDATE وقراءات الاعتراض وإعادة
 * التقديم السابقة مقفلة، فترى آخر ما التُزم به. lock = false للقراءة وحدها (applications.resubmissionContext والرفض المبكر في الموجّه).
 */
export async function resubmissionEligibility(
  tx: Tx,
  actor: ResubmissionActor,
  previousApplicationId: number,
  options: { lock?: boolean } = {}
): Promise<ResubmissionEligibility> {
  const lock = options.lock !== false;
  const query = tx
    .select()
    .from(supportApplications)
    .where(eq(supportApplications.id, previousApplicationId))
    .limit(1);
  const previous = (lock ? await query.for("update") : await query)[0] ?? null;
  if (!previous)
    return refused("resubmission_not_allowed", RESUBMISSION_MESSAGES_AR.notFound, null);
  const capacity = partyCapacityOf(actor, previous);
  if (!capacity)
    return refused("resubmission_not_allowed", RESUBMISSION_MESSAGES_AR.notParty, previous);
  const decisions = previous.currentDecisionId
    ? await tx
        .select({
          id: applicationDecisions.id,
          result: applicationDecisions.result,
          decidedAt: applicationDecisions.decidedAt,
        })
        .from(applicationDecisions)
        .where(
          and(
            eq(applicationDecisions.id, previous.currentDecisionId),
            eq(applicationDecisions.applicationId, previous.id)
          )
        )
        .limit(1)
    : [];
  const decision = decisions[0] ?? null;
  if (previous.requestStatus !== "decided" || !decision)
    return refused(
      "resubmission_not_allowed",
      RESUBMISSION_MESSAGES_AR.notDecided,
      previous,
      decision
    );
  if (!isResubmittableDecisionResult(decision.result))
    return refused(
      "resubmission_not_allowed",
      RESUBMISSION_MESSAGES_AR.notResubmittable,
      previous,
      decision
    );
  const appealQuery = tx
    .select({ id: applicationAppeals.id })
    .from(applicationAppeals)
    .where(eq(applicationAppeals.openKey, appealOpenKey(previous.id)))
    .limit(1);
  if ((lock ? await appealQuery.for("update") : await appealQuery).length)
    return refused("appeal_open", RESUBMISSION_MESSAGES_AR.appealOpen, previous, decision);
  const earlierQuery = tx
    .select({ id: supportApplications.id })
    .from(supportApplications)
    .where(
      and(
        eq(supportApplications.previousApplicationId, previous.id),
        ne(supportApplications.requestStatus, "withdrawn")
      )
    )
    .limit(1);
  if ((lock ? await earlierQuery.for("update") : await earlierQuery).length)
    return refused(
      "resubmission_not_allowed",
      RESUBMISSION_MESSAGES_AR.alreadyResubmitted,
      previous,
      decision
    );
  return { ok: true, previous, capacity, decision };
}

const stop = (stops: StopReasonCode[], message: string): never => {
  throw new WorkflowStopError(stops, { message });
};

/**
 * T01 لإعادة التقديم: يغلّف saveDraftHandler على طلب جديد وحده. يشترط input.resubmission، ثم resubmissionEligibility تحت القفل، ثم النوع
 * والمستفيد والصفة كما في الطلب السابق، ثم newDocumentCount ≥ 1 (وإلا new_evidence_required)، ثم يحفظ المسودة ويضيف applicationColumns
 * {previousApplicationId، resubmissionStatement} على الطلب الجديد وحده. لا يمس الطلب السابق.
 */
export const resubmitDraftHandler: TransitionHandler<"save_draft"> = async context => {
  const { tx, app, actor, input } = context;
  const fields = input.resubmission;
  if (!fields)
    throw new TRPCError({
      code: "INTERNAL_SERVER_ERROR",
      message: "خطوة إعادة التقديم بلا حقولها (الطلب السابق ونص ما الجديد وعدد المستندات).",
    });
  if (app)
    throw new TRPCError({
      code: "INTERNAL_SERVER_ERROR",
      message: "إعادة التقديم تنشئ طلبًا جديدًا، ولا تُجرى على مسودة قائمة.",
    });
  if (isSystemContext(actor) || !actor.user)
    throw new TRPCError({ code: "FORBIDDEN", message: "هذا الإجراء لا ينفذه النظام." });
  const eligibility = await resubmissionEligibility(tx, actor.user, fields.previousApplicationId);
  if (!eligibility.ok) return stop([eligibility.stop], eligibility.messageAr);
  const { previous, capacity } = eligibility;
  if (input.supportTypeId !== previous.supportTypeId)
    return stop(["resubmission_not_allowed"], RESUBMISSION_MESSAGES_AR.otherSupportType);
  if (input.applicantUserId !== previous.applicantUserId)
    return stop(["resubmission_not_allowed"], RESUBMISSION_MESSAGES_AR.otherBeneficiary);
  if ((capacity === "submitted") !== Boolean(input.proxy))
    return stop(["resubmission_not_allowed"], RESUBMISSION_MESSAGES_AR.capacityMismatch);
  const statement = fields.resubmissionStatement.trim();
  if (
    statement.length < RESUBMISSION_STATEMENT_MIN ||
    statement.length > RESUBMISSION_STATEMENT_MAX
  )
    throw new TRPCError({ code: "BAD_REQUEST", message: RESUBMISSION_MESSAGES_AR.statementLength });
  if (!Number.isInteger(fields.newDocumentCount) || fields.newDocumentCount < 1)
    return stop(["new_evidence_required"], RESUBMISSION_MESSAGES_AR.newEvidence);
  const saved = await saveDraftHandler(context);
  return {
    ...saved,
    applicationColumns: {
      ...(saved.applicationColumns ?? {}),
      previousApplicationId: previous.id,
      resubmissionStatement: statement,
    },
    event: {
      ...(saved.event ?? {}),
      message:
        capacity === "submitted"
          ? "حُفظت إعادة تقديم بالنيابة عن المستفيد بعد قرار الطلب السابق، بدليل جديد."
          : "حُفظت إعادة تقديم بعد قرار الطلب السابق، بدليل جديد.",
      metadata: {
        ...(saved.event?.metadata ?? {}),
        resubmission: {
          previousApplicationId: previous.id,
          previousDecisionId: eligibility.decision.id,
          newDocumentCount: fields.newDocumentCount,
        },
      },
    },
  };
};
