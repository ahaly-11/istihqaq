/**
 * سجل القرارات المؤسسية داخل المنصة («decisionRegister»).
 *   list({status?}) وget({code}) وhistory({code})                               any(policy.read, governance.read)
 *   upsert({code, titleAr, questionAr, safeConductAr, affectedAreas, ownerLabel, sourceRef, supersedesCode?, basedOnEventId?})
 *                                                                                 any(decisionRegister.edit): بلا blocksAutomation ولا حالة، ولا يعدّل بندًا
 *                                                                                 محسومًا أو مستبدلًا (بند جديد يحل محله)، ويكتب updatedByUserId
 *   setBlocking({code, blocksAutomation, reason})                                 any(governance.approve) + decisionRegisterResolveError + systemAuditEvents
 *   resolve({code, resolutionAr, resolvedValue?, effectiveFrom})                  any(governance.approve) + decisionRegisterResolveError + systemAuditEvents
 *                                                                                 + إشعار register_resolved لمسؤولي السياسة وبقية أصحاب الاعتماد
 * institutional_decision_events للإضافة فقط (لا update ولا delete). كل كتابة في معاملة بقفل صف البند (FOR UPDATE)،
 * وكل كتابة متساوية الأثر بالمحتوى: تكرار الطلب نفسه لا يكتب حدثًا ثانيًا.
 * upsert بلا basedOnEventId نيةُ إنشاء: رمز موجود بمحتوى مختلف يُرفض (CONFLICT) فلا يكتب نموذج «بند جديد» فوق بند قائم.
 * وتحرير بند موجود يلزمه basedOnEventId (آخر حدث في لقطة البند التي رآها المحرر، latestEventId في list وget)، فلا يُكتب فوق تعديل أحدث.
 * ثابت اللقطة: latestEventId يُقرأ في جملة SELECT نفسها التي تقرأ محتوى البند (استعلام فرعي مترابط، registerRows)، وجملة
 * InnoDB الواحدة تقرأ لقطة متسقة واحدة في أي مستوى عزل، فلا يجتمع محتوى قديم مع حدث أحدث منه.
 * الحسم يسري من لحظة حفظه (لا أثر رجعي ولا سريان مؤجل، resolveEffectiveFromError).
 * الإرجاع إسقاط بقائمة سماح (registerView)، لا صفوف خام.
 */
import { decisionTitleAr } from "@shared/decisionTitles";
import { TRPCError } from "@trpc/server";
import { and, asc, desc, eq, getTableColumns, inArray, isNull, ne, sql } from "drizzle-orm";
import { z } from "zod";
import {
  type Permission,
  STAFF_ROLES,
  ROLE_PERMISSIONS,
  hasPermission,
  roleForPermission,
} from "@shared/permissions";
import {
  NOTIFICATION_TEMPLATES,
  dedupeKeys,
  renderNotification,
} from "@shared/workflow/notificationTemplates";
import {
  type InstitutionalDecision,
  institutionalDecisionEvents,
  institutionalDecisions,
  systemAuditEvents,
  userNotifications,
  userRoles,
  users,
} from "../../drizzle/schema";
import { permissionProcedure, router } from "../_core/trpc";
import { type DbOrTx, getDb } from "../db";
import {
  AFFECTED_AREA_PATTERN,
  DECISION_CODE_PATTERN,
  DECISION_REGISTER_STATUSES,
  DECISION_REGISTER_STATUS_LABELS_AR,
  type DecisionRegisterStatus,
  compareDecisionCodes,
  decisionBlocksAutomation,
  registerDiff,
  registerEditError,
  registerSnapshot,
  registerStatusActionError,
  resolveEffectiveFromError,
} from "../domain/decisionRegister";
import { decisionRegisterResolveError } from "../domain/separationOfDuties";
import { recordSodExceptions, sodWithFallback } from "../domain/sodExceptions";

const READ: [Permission, ...Permission[]] = ["policy.read", "governance.read"];
const readProcedure = () => permissionProcedure(...READ);
const editProcedure = () => permissionProcedure("decisionRegister.edit");
const approveProcedure = () => permissionProcedure("governance.approve");

/** مستلمو register_resolved: مسؤولو السياسة وبقية أصحاب الاعتماد، أي من يحمل التحرير أو الحسم. */
export const REGISTER_RESOLVED_RECIPIENT_PERMISSIONS: readonly Permission[] = [
  "decisionRegister.edit",
  "governance.approve",
];
export const REGISTER_RESOLVED_RECIPIENT_ROLES = STAFF_ROLES.filter(role =>
  ROLE_PERMISSIONS[role].some(permission =>
    REGISTER_RESOLVED_RECIPIENT_PERMISSIONS.includes(permission)
  )
);
/** مستلمو register_blocking_released: مسؤولو السياسة وأصحاب الاعتماد والمدقق، عدا الفاعل. */
export const REGISTER_RELEASED_RECIPIENT_PERMISSIONS: readonly Permission[] = [
  "decisionRegister.edit",
  "governance.approve",
  "audit.read",
];
export const REGISTER_RELEASED_RECIPIENT_ROLES = STAFF_ROLES.filter(role =>
  ROLE_PERMISSIONS[role].some(permission =>
    REGISTER_RELEASED_RECIPIENT_PERMISSIONS.includes(permission)
  )
);

/**
 * register_resolve_by_editor: محرر البند (والبند الذي يحل محله) يحسمه أو يغيّر حجبه احتياطًا حين لا يوجد صاحب
 * اعتماد مستقل متاح، فيُسجَّل ويُشعَر به. يعيد الرموز المستعملة أو يرمي FORBIDDEN برسالة الصارم (ومعها الدور المتاح إن وُجد).
 */
async function registerSod(
  tx: DbOrTx,
  actor: number,
  items: ReadonlyArray<Pick<InstitutionalDecision, "createdByUserId" | "updatedByUserId">>
) {
  const sod = await sodWithFallback(tx, {
    actorUserId: actor,
    allowed: ["register_resolve_by_editor"],
    check: (userId, scope) =>
      items.map(item => decisionRegisterResolveError(userId, item, scope)).find(Boolean) ?? null,
  });
  if (sod.error) throw new TRPCError({ code: "FORBIDDEN", message: sod.error });
  return sod.used;
}

export const DECISION_EVENT_ACTION_LABELS_AR = {
  created: "إنشاء البند",
  edited: "تحرير البند",
  status_changed: "تغيّر الحالة أو الحجب",
} as const;

const codeInput = z
  .string()
  .trim()
  .min(2, "رمز البند قصير جدًا.")
  .max(32, "رمز البند أطول من 32 حرفًا.")
  .regex(
    DECISION_CODE_PATTERN,
    "رمز البند حروف إنجليزية صغيرة وأرقام وشرطات، ويبدأ بحرف، مثل nafaqa-minimum-amount."
  );
const jsonObject = z
  .record(z.string(), z.unknown())
  .refine(
    value => JSON.stringify(value).length <= 10_000,
    "المعامِلات الآلية أكبر من الحد المسموح."
  );

const upsertInput = z.strictObject({
  code: codeInput,
  titleAr: z.string().trim().min(3, "العنوان قصير جدًا.").max(240),
  questionAr: z.string().trim().min(5, "اكتب السؤال المطلوب حسمه.").max(4000),
  safeConductAr: z.string().trim().min(2, "اكتب التصرف الآمن المطبق إلى الحسم.").max(4000),
  affectedAreas: z
    .array(
      z
        .string()
        .trim()
        .regex(
          AFFECTED_AREA_PATTERN,
          "مفتاح المنطقة المتأثرة حروف لاتينية وأرقام ونقاط، مثل nafaqa.amount.approvalTier."
        )
    )
    .min(1, "حدد منطقة متأثرة واحدة على الأقل.")
    .max(30),
  ownerLabel: z.string().trim().min(2).max(180),
  sourceRef: z
    .string()
    .trim()
    .min(2, "اذكر مرجع البند، مثل رقم المادة في لائحتكم أو رقم القرار.")
    .max(160),
  /** عند الإنشاء فقط: البند المحسوم الذي يحل هذا البند محله؛ يصير مستبدلًا عند حسم الجديد. */
  supersedesCode: codeInput.optional(),
  /** آخر حدث رآه المحرر (latestEventId للبند، و0 لبند بلا أحداث). لازم لتحرير بند موجود، وغيابه يعني إنشاء بند جديد فقط. */
  basedOnEventId: z.number().int().nonnegative().optional(),
});

const setBlockingInput = z.strictObject({
  code: codeInput,
  blocksAutomation: z.boolean(),
  reason: z.string().trim().min(5, "اكتب سبب تغيير الحجب.").max(1000),
});
const resolveInput = z.strictObject({
  code: codeInput,
  resolutionAr: z.string().trim().min(5, "اكتب نص الحسم ومبرره.").max(6000),
  resolvedValue: jsonObject.optional(),
  effectiveFrom: z.coerce.date(),
});

async function database() {
  const db = await getDb();
  if (!db)
    throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "سجل القرارات غير متاح حاليًا." });
  return db;
}

const nowSeconds = () => new Date(Math.floor(Date.now() / 1000) * 1000);
const notFound = () =>
  new TRPCError({ code: "NOT_FOUND", message: "هذا البند غير موجود في سجل القرارات." });

async function lockItem(tx: DbOrTx, code: string): Promise<InstitutionalDecision | null> {
  const rows = await tx
    .select()
    .from(institutionalDecisions)
    .where(eq(institutionalDecisions.code, code))
    .limit(1)
    .for("update");
  return (rows[0] as InstitutionalDecision | undefined) ?? null;
}

async function latestEventId(tx: DbOrTx, decisionId: number): Promise<number | null> {
  const rows = await tx
    .select({ id: institutionalDecisionEvents.id })
    .from(institutionalDecisionEvents)
    .where(eq(institutionalDecisionEvents.decisionId, decisionId))
    .orderBy(desc(institutionalDecisionEvents.id))
    .limit(1);
  return rows[0]?.id ?? null;
}

/**
 * آخر حدث لكل بند في جملة قراءة البند نفسها (استعلام فرعي مترابط)، فيحمل كل بند أساس التحرير المطابق لمحتواه.
 * لا تُقرأ الأحداث في جملة لاحقة: كل جملة InnoDB خارج معاملة لقطةٌ مستقلة، وتحرير زميل يقع بين جملتين كان سيجمع
 * محتوى قديمًا مع حدثه الأحدث، فيمر basedOnEventId ويُكتب فوق تعديله. الأسماء مكتوبة صراحة لأن drizzle يحذف اسم
 * الجدول من أعمدة SQL في استعلام الجدول الواحد، فيصير `id` داخل الاستعلام الفرعي عمودَ جدول الأحداث.
 */
const latestEventIdSql = sql.raw(
  "(select max(`ide_latest`.`id`) from `institutional_decision_events` `ide_latest` where `ide_latest`.`decisionId` = `institutional_decisions`.`id`)"
);

type RegisterRow = { row: InstitutionalDecision; latestEventId: number | null };
/** كل بنود السجل (وهي قليلة) مع latestEventId لكل بند، في جملة SELECT واحدة. */
async function registerRows(db: DbOrTx): Promise<RegisterRow[]> {
  const rows = await db
    .select({ ...getTableColumns(institutionalDecisions), latestEventId: latestEventIdSql })
    .from(institutionalDecisions)
    .orderBy(asc(institutionalDecisions.code));
  return rows.map(({ latestEventId, ...row }) => ({
    row: row as InstitutionalDecision,
    latestEventId:
      latestEventId === null || latestEventId === undefined ? null : Number(latestEventId),
  }));
}

async function insertEvent(
  tx: DbOrTx,
  values: typeof institutionalDecisionEvents.$inferInsert
): Promise<number> {
  const result = await tx.insert(institutionalDecisionEvents).values(values);
  return Number((result as unknown as [{ insertId: number }])[0].insertId);
}

/** روابط الاستبدال من أحداث الإنشاء (after.supersedesCode): البند → ما يحل محله. */
async function supersessionLinks(
  db: DbOrTx,
  decisionIds: readonly number[]
): Promise<Map<number, string>> {
  if (!decisionIds.length) return new Map();
  const rows = await db
    .select({
      decisionId: institutionalDecisionEvents.decisionId,
      after: institutionalDecisionEvents.after,
    })
    .from(institutionalDecisionEvents)
    .where(
      and(
        inArray(institutionalDecisionEvents.decisionId, [...decisionIds]),
        eq(institutionalDecisionEvents.action, "created")
      )
    );
  const links = new Map<number, string>();
  for (const row of rows) {
    const code = (row.after as { supersedesCode?: unknown } | null)?.supersedesCode;
    if (typeof code === "string" && code) links.set(row.decisionId, code);
  }
  return links;
}

async function userNames(
  db: DbOrTx,
  ids: Iterable<number | null | undefined>
): Promise<Map<number, string>> {
  const unique = Array.from(
    new Set(Array.from(ids).filter((id): id is number => typeof id === "number"))
  );
  if (!unique.length) return new Map();
  const rows = await db
    .select({ id: users.id, name: users.name })
    .from(users)
    .where(inArray(users.id, unique));
  return new Map(rows.map(row => [row.id, row.name?.trim() || `موظف رقم ${row.id}`]));
}

type Viewer = { id: number; roles?: readonly string[] | null };

/** تنبيه عرض للاحتياطي (register_resolve_by_editor): المحرر يحسم ويغيّر الحجب إن لم يوجد صاحب اعتماد مستقل متاح، ويُسجَّل استثناءً معلنًا. */
export const REGISTER_SOD_FALLBACK_NOTE =
  "ولا يوجد الآن صاحب اعتماد مستقل متاح، فيجوز لك الحسم وتغيير الحجب ويُسجَّل استثناءً معلنًا يُشعَر به أصحاب الاعتماد والمدقق.";
export type RegisterApprovalSod = { error: string | null; note: string | null };
/**
 * قراءة جافة للاحتياطي في العرض: الخادم وحده يقرر، فلا يُخفى الحسم والإفراج عن المحرر إلا لشق صلب أو لمستقل متاح (برسالة تسمّي
 * دوره)؛ وبلا مستقل يُعرض التنبيه والأزرار متاحة. لا تكتب شيئًا، وتُجرى فقط حيث يرفض الصارم المشاهد.
 */
async function registerApprovalSod(
  db: DbOrTx,
  row: InstitutionalDecision,
  viewer: Viewer
): Promise<RegisterApprovalSod | undefined> {
  if (!hasPermission(viewer, "governance.approve") || registerStatusActionError(row, "resolve"))
    return undefined;
  const strict = decisionRegisterResolveError(viewer.id, row);
  if (!strict) return undefined;
  const outcome = await sodWithFallback(db, {
    actorUserId: viewer.id,
    allowed: ["register_resolve_by_editor"],
    check: (userId, scope) => decisionRegisterResolveError(userId, row, scope),
  });
  return outcome.error
    ? { error: outcome.error, note: null }
    : { error: null, note: `${strict} ${REGISTER_SOD_FALLBACK_NOTE}` };
}

/**
 * الإسقاط المعروض لكل قارئ (قائمة سماح). approvalBlockedReason لصاحب الاعتماد فقط: لماذا لا يحسم هذا البند أو يغيّر حجبه (شق صلب أو مستقل متاح).
 * وapprovalSodNote تنبيه الاحتياطي حين يجوز له ذلك باستثناء معلن. approvalSod من registerApprovalSod؛ وغيابه = الصارم.
 */
export function registerView(
  row: InstitutionalDecision,
  context: {
    names: Map<number, string>;
    viewer: Viewer;
    supersedesCode?: string | null;
    supersededByCode?: string | null;
    latestEventId?: number | null;
    now?: Date;
    approvalSod?: RegisterApprovalSod;
  }
) {
  const person = (id: number | null) =>
    id === null ? null : { id, name: context.names.get(id) ?? `موظف رقم ${id}` };
  const status = row.status as DecisionRegisterStatus;
  const canApprove = hasPermission(context.viewer, "governance.approve");
  return {
    id: row.id,
    code: row.code,
    titleAr: row.titleAr,
    questionAr: row.questionAr,
    safeConductAr: row.safeConductAr,
    status,
    statusLabelAr: DECISION_REGISTER_STATUS_LABELS_AR[status],
    blocksAutomation: row.blocksAutomation === 1,
    blocking: decisionBlocksAutomation(row, context.now),
    ownerLabel: row.ownerLabel,
    sourceRef: row.sourceRef,
    affectedAreas: Array.isArray(row.affectedAreas) ? row.affectedAreas : [],
    resolutionAr: row.resolutionAr,
    resolvedValue: (row.resolvedValue ?? null) as Record<string, unknown> | null,
    effectiveFrom: row.effectiveFrom,
    approvedAt: row.approvedAt,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    /** أول محرر (NULL للبذور) وآخر محرر وصاحب الحسم. */
    createdBy: person(row.createdByUserId),
    updatedBy: person(row.updatedByUserId),
    approvedBy: person(row.approvedByUserId),
    supersedesCode: context.supersedesCode ?? null,
    supersededByCode: context.supersededByCode ?? null,
    /** آخر حدث في هذه اللقطة؛ يرسله المحرر basedOnEventId مع الحقول نفسها. */
    latestEventId: context.latestEventId ?? null,
    editBlockedReason: registerEditError(row),
    approvalBlockedReason: canApprove
      ? (registerStatusActionError(row, "resolve") ??
        (context.approvalSod
          ? context.approvalSod.error
          : decisionRegisterResolveError(context.viewer.id, row)))
      : null,
    approvalSodNote: canApprove ? (context.approvalSod?.note ?? null) : null,
  };
}
export type DecisionRegisterItem = ReturnType<typeof registerView>;

/** latestEventId يأتي من registerRows مع المحتوى في جملة واحدة؛ الأسماء وروابط الاستبدال للعرض فقط ولا تدخل في أساس التحرير. */
async function viewsFor(
  db: DbOrTx,
  entries: RegisterRow[],
  viewer: Viewer
): Promise<DecisionRegisterItem[]> {
  const rows = entries.map(entry => entry.row);
  const latest = new Map(entries.map(entry => [entry.row.id, entry.latestEventId]));
  const [names, links] = await Promise.all([
    userNames(
      db,
      rows.flatMap(row => [row.createdByUserId, row.updatedByUserId, row.approvedByUserId])
    ),
    supersessionLinks(
      db,
      rows.map(row => row.id)
    ),
  ]);
  const now = new Date();
  const supersededBy = new Map<string, string>();
  for (const row of rows) {
    const old = links.get(row.id);
    if (old && row.status === "resolved") supersededBy.set(old, row.code);
  }
  const sod = new Map<number, RegisterApprovalSod | undefined>();
  for (const row of rows) sod.set(row.id, await registerApprovalSod(db, row, viewer));
  return rows
    .map(row =>
      registerView(row, {
        names,
        viewer,
        supersedesCode: links.get(row.id) ?? null,
        supersededByCode: supersededBy.get(row.code) ?? null,
        latestEventId: latest.get(row.id) ?? null,
        now,
        approvalSod: sod.get(row.id),
      })
    )
    .sort((a, b) => compareDecisionCodes(a.code, b.code));
}

function auditValues(
  actorUserId: number,
  eventType: string,
  item: Pick<InstitutionalDecision, "id" | "code">,
  message: string,
  metadata: Record<string, unknown>
) {
  return {
    actorUserId,
    eventType,
    entityType: "institutional_decision",
    entityId: item.id,
    message,
    metadata: { code: item.code, ...metadata },
  };
}

/** register_resolved لكل حامل تحرير أو حسم نشط غير الفاعل، بمفتاح منع تكرار يحمل المستلم (INSERT IGNORE). */
async function notifyResolved(
  tx: DbOrTx,
  item: Pick<InstitutionalDecision, "code" | "titleAr">,
  eventId: number,
  actorUserId: number,
  now: Date
): Promise<number> {
  const recipients = await tx
    .selectDistinct({ id: users.id })
    .from(userRoles)
    .innerJoin(users, eq(users.id, userRoles.userId))
    .where(
      and(
        inArray(userRoles.role, [...REGISTER_RESOLVED_RECIPIENT_ROLES]),
        eq(users.role, "staff"),
        isNull(users.disabledAt),
        ne(users.id, actorUserId)
      )
    );
  if (!recipients.length) return 0;
  const rendered = renderNotification("register_resolved", {
    decisionCode: `«${item.titleAr?.trim() || decisionTitleAr(item.code)}»`,
  });
  await tx
    .insert(userNotifications)
    .ignore()
    .values(
      recipients.map(recipient => ({
        recipientUserId: recipient.id,
        applicationId: null,
        title: rendered.title,
        body: rendered.body,
        kind: rendered.kind,
        audience: NOTIFICATION_TEMPLATES.register_resolved.audience,
        sentAt: now,
        createdAt: now,
        dedupeKey: dedupeKeys.register(item.code, eventId, recipient.id),
        actionPath: rendered.actionPath,
      }))
    );
  return recipients.length;
}

/** register_blocking_released: إشعار الإفراج عند next = 0، بنمط notifyResolved ومفتاح منع تكرار على eventId والمستلم. */
async function notifyReleased(
  tx: DbOrTx,
  item: Pick<InstitutionalDecision, "code" | "titleAr">,
  eventId: number,
  actorUserId: number,
  now: Date
): Promise<number> {
  const recipients = await tx
    .selectDistinct({ id: users.id })
    .from(userRoles)
    .innerJoin(users, eq(users.id, userRoles.userId))
    .where(
      and(
        inArray(userRoles.role, [...REGISTER_RELEASED_RECIPIENT_ROLES]),
        eq(users.role, "staff"),
        isNull(users.disabledAt),
        ne(users.id, actorUserId)
      )
    );
  if (!recipients.length) return 0;
  const rendered = renderNotification("register_blocking_released", {
    decisionCode: `«${item.titleAr?.trim() || decisionTitleAr(item.code)}»`,
  });
  await tx
    .insert(userNotifications)
    .ignore()
    .values(
      recipients.map(recipient => ({
        recipientUserId: recipient.id,
        applicationId: null,
        title: rendered.title,
        body: rendered.body,
        kind: rendered.kind,
        audience: NOTIFICATION_TEMPLATES.register_blocking_released.audience,
        sentAt: now,
        createdAt: now,
        dedupeKey: dedupeKeys.register(item.code, eventId, recipient.id),
        actionPath: rendered.actionPath,
      }))
    );
  return recipients.length;
}

export const decisionRegisterRouter = router({
  list: readProcedure()
    .input(z.object({ status: z.enum(DECISION_REGISTER_STATUSES).optional() }).optional())
    .query(async ({ ctx, input }) => {
      const db = await database();
      const entries = await registerRows(db);
      const rows = entries.map(entry => entry.row);
      const counts = Object.fromEntries(
        DECISION_REGISTER_STATUSES.map(status => [
          status,
          rows.filter(row => row.status === status).length,
        ])
      ) as Record<DecisionRegisterStatus, number>;
      const selected = input?.status
        ? entries.filter(entry => entry.row.status === input.status)
        : entries;
      return {
        items: await viewsFor(db, selected, ctx.user),
        counts: {
          ...counts,
          total: rows.length,
          blocking: rows.filter(row => decisionBlocksAutomation(row)).length,
        },
        viewer: {
          canEdit: hasPermission(ctx.user, "decisionRegister.edit"),
          canApprove: hasPermission(ctx.user, "governance.approve"),
        },
      };
    }),

  get: readProcedure()
    .input(z.object({ code: codeInput }))
    .query(async ({ ctx, input }) => {
      const db = await database();
      // جملة واحدة للسجل كله (البنود قليلة): محتوى البند وlatestEventId من لقطة واحدة، ومنها supersededByCode
      // (البند المحسوم الذي يحل محل هذا البند)، بلا قراءة ثانية للبند قد تختلف لقطتها.
      const all = await registerRows(db);
      if (!all.some(entry => entry.row.code === input.code)) throw notFound();
      const views = await viewsFor(db, all, ctx.user);
      const item = views.find(view => view.code === input.code)!;
      return { item, latestEventId: item.latestEventId };
    }),

  history: readProcedure()
    .input(z.object({ code: codeInput }))
    .query(async ({ input }) => {
      const db = await database();
      const rows = await db
        .select({ id: institutionalDecisions.id })
        .from(institutionalDecisions)
        .where(eq(institutionalDecisions.code, input.code))
        .limit(1);
      if (!rows[0]) throw notFound();
      const events = await db
        .select({
          id: institutionalDecisionEvents.id,
          action: institutionalDecisionEvents.action,
          actorUserId: institutionalDecisionEvents.actorUserId,
          before: institutionalDecisionEvents.before,
          after: institutionalDecisionEvents.after,
          createdAt: institutionalDecisionEvents.createdAt,
        })
        .from(institutionalDecisionEvents)
        .where(eq(institutionalDecisionEvents.decisionId, rows[0].id))
        .orderBy(asc(institutionalDecisionEvents.id));
      const names = await userNames(
        db,
        events.map(event => event.actorUserId)
      );
      return {
        code: input.code,
        events: events.map(event => ({
          id: event.id,
          action: event.action,
          actionLabelAr: DECISION_EVENT_ACTION_LABELS_AR[event.action],
          actorName:
            event.actorUserId === null
              ? "البذور الأولية للسجل"
              : (names.get(event.actorUserId) ?? `موظف رقم ${event.actorUserId}`),
          createdAt: event.createdAt,
          before: (event.before ?? null) as Record<string, unknown> | null,
          after: (event.after ?? null) as Record<string, unknown> | null,
        })),
      };
    }),

  upsert: editProcedure()
    .input(upsertInput)
    .mutation(async ({ ctx, input }) => {
      const db = await database();
      const actor = ctx.user.id;
      const fields = {
        titleAr: input.titleAr,
        questionAr: input.questionAr,
        safeConductAr: input.safeConductAr,
        affectedAreas: Array.from(new Set(input.affectedAreas)),
        ownerLabel: input.ownerLabel,
        sourceRef: input.sourceRef,
      };
      return db.transaction(async tx => {
        const existing = await lockItem(tx, input.code);
        if (!existing) {
          if (input.basedOnEventId !== undefined) throw notFound();
          if (input.supersedesCode !== undefined) {
            if (input.supersedesCode === input.code)
              throw new TRPCError({ code: "BAD_REQUEST", message: "لا يحل البند محل نفسه." });
            const old = await lockItem(tx, input.supersedesCode);
            if (!old) throw notFound();
            if (old.status !== "resolved")
              throw new TRPCError({
                code: "PRECONDITION_FAILED",
                message: `يحل البند الجديد محل بند محسوم فقط. البند «${old.titleAr}» ${DECISION_REGISTER_STATUS_LABELS_AR[old.status as DecisionRegisterStatus]}، فحرّره مباشرة.`,
              });
          }
          const values = {
            code: input.code,
            ...fields,
            status: "open" as const,
            blocksAutomation: 1,
            createdByUserId: actor,
            updatedByUserId: actor,
          };
          const created = await tx.insert(institutionalDecisions).values(values);
          const id = Number((created as unknown as [{ insertId: number }])[0].insertId);
          const eventId = await insertEvent(tx, {
            decisionId: id,
            actorUserId: actor,
            action: "created",
            before: null,
            after: {
              ...registerSnapshot(values),
              ...(input.supersedesCode ? { supersedesCode: input.supersedesCode } : {}),
            },
          });
          return { code: input.code, created: true, changed: true, eventId };
        }
        const editError = registerEditError(existing);
        if (editError) throw new TRPCError({ code: "PRECONDITION_FAILED", message: editError });
        if (
          input.supersedesCode !== undefined &&
          (await supersessionLinks(tx, [existing.id])).get(existing.id) !== input.supersedesCode
        )
          throw new TRPCError({
            code: "BAD_REQUEST",
            message: "يُحدَّد البند المستبدل عند إنشاء البند الجديد فقط.",
          });
        const diff = registerDiff(existing, fields);
        // المحتوى نفسه (تكرار ضغطة الإنشاء أو الحفظ): لا كتابة ولا حدث.
        if (!diff.changed.length)
          return { code: input.code, created: false, changed: false, eventId: null };
        if (input.basedOnEventId === undefined)
          throw new TRPCError({
            code: "CONFLICT",
            message: `هذا الرمز مستعمل لبند «${existing.titleAr}» في السجل (${DECISION_REGISTER_STATUS_LABELS_AR[existing.status as DecisionRegisterStatus]}). لتعديله افتحه من بطاقته واضغط «تحرير»، أو اختر رمزًا آخر للبند الجديد.`,
          });
        if (((await latestEventId(tx, existing.id)) ?? 0) !== input.basedOnEventId)
          throw new TRPCError({
            code: "CONFLICT",
            message: "عُدِّل هذا البند بعد أن فتحته. حدّث الصفحة وراجع التعديل الأحدث قبل الحفظ.",
          });
        await tx
          .update(institutionalDecisions)
          .set({ ...fields, updatedByUserId: actor })
          .where(eq(institutionalDecisions.id, existing.id));
        const eventId = await insertEvent(tx, {
          decisionId: existing.id,
          actorUserId: actor,
          action: "edited",
          before: diff.before,
          after: diff.after,
        });
        return { code: input.code, created: false, changed: true, eventId };
      });
    }),

  setBlocking: approveProcedure()
    .input(setBlockingInput)
    .mutation(async ({ ctx, input }) => {
      const db = await database();
      const actor = ctx.user.id;
      return db.transaction(async tx => {
        const existing = await lockItem(tx, input.code);
        if (!existing) throw notFound();
        const statusError = registerStatusActionError(existing, "setBlocking");
        if (statusError) throw new TRPCError({ code: "PRECONDITION_FAILED", message: statusError });
        const next = input.blocksAutomation ? 1 : 0;
        const sodUsed = await registerSod(tx, actor, [existing]);
        if (existing.blocksAutomation === next)
          return { code: input.code, changed: false, eventId: null, notified: 0 };
        await tx
          .update(institutionalDecisions)
          .set({ blocksAutomation: next })
          .where(eq(institutionalDecisions.id, existing.id));
        const eventId = await insertEvent(tx, {
          decisionId: existing.id,
          actorUserId: actor,
          action: "status_changed",
          before: { blocksAutomation: existing.blocksAutomation },
          after: { blocksAutomation: next, reason: input.reason },
        });
        await tx.insert(systemAuditEvents).values(
          auditValues(
            actor,
            "institutional_decision_blocking_changed",
            existing,
            `غيّر صاحب الاعتماد حجب البند «${existing.titleAr}» في سجل القرارات: ${next ? "يحجب الأتمتة" : "لا يحجب الأتمتة"}.`,
            {
              blocksAutomation: next === 1,
              reason: input.reason,
              eventId,
              actorRole: roleForPermission(ctx.user.roles, "governance.approve"),
              ...(sodUsed.length ? { sodException: sodUsed } : {}),
            }
          )
        );
        await recordSodExceptions(tx, {
          keys: sodUsed,
          actorUserId: actor,
          entityType: "institutional_decision",
          entityId: existing.id,
          now: nowSeconds(),
        });
        // الإفراج (next = 0) أداة معلنة: يُشعَر به مسؤولو السياسة وأصحاب الاعتماد والمدقق عدا الفاعل.
        const notified =
          next === 0 ? await notifyReleased(tx, existing, eventId, actor, nowSeconds()) : 0;
        return { code: input.code, changed: true, eventId, notified };
      });
    }),

  resolve: approveProcedure()
    .input(resolveInput)
    .mutation(async ({ ctx, input }) => {
      const db = await database();
      const actor = ctx.user.id;
      const now = nowSeconds();
      return db.transaction(async tx => {
        const existing = await lockItem(tx, input.code);
        if (!existing) throw notFound();
        // تكرار الطلب نفسه من الفاعل نفسه (ضغطتان): لا حدث ثانٍ ولا إشعار ثانٍ.
        if (
          existing.status === "resolved" &&
          existing.approvedByUserId === actor &&
          existing.resolutionAr === input.resolutionAr
        )
          return {
            code: input.code,
            recorded: false,
            eventId: null,
            supersededCode: null,
            notified: 0,
          };
        const statusError = registerStatusActionError(existing, "resolve");
        if (statusError)
          throw new TRPCError({
            code: existing.status === "resolved" ? "CONFLICT" : "PRECONDITION_FAILED",
            message: statusError,
          });
        const sodUsed = await registerSod(tx, actor, [existing]);
        const dateError = resolveEffectiveFromError(input.effectiveFrom, now);
        if (dateError) throw new TRPCError({ code: "BAD_REQUEST", message: dateError });
        const supersedesCode =
          (await supersessionLinks(tx, [existing.id])).get(existing.id) ?? null;
        const old = supersedesCode ? await lockItem(tx, supersedesCode) : null;
        if (supersedesCode) {
          if (!old || old.status !== "resolved")
            throw new TRPCError({
              code: "CONFLICT",
              message: `البند${old ? ` «${old.titleAr}»` : ""} الذي يحل هذا البند محله لم يعد محسومًا (ربما استُبدل ببند آخر). راجع البندين قبل الحسم.`,
            });
        }
        // فصل الواجبات على البند الذي يحل محله أيضًا؛ والرموز المستعملة تُسجَّل مرة واحدة للحسم.
        if (old)
          for (const key of await registerSod(tx, actor, [old]))
            if (!sodUsed.includes(key)) sodUsed.push(key);
        const effectiveFrom = new Date(Math.floor(input.effectiveFrom.getTime() / 1000) * 1000);
        const change = {
          status: "resolved" as const,
          blocksAutomation: 0,
          resolutionAr: input.resolutionAr,
          resolvedValue: input.resolvedValue ?? null,
          effectiveFrom,
        };
        await tx
          .update(institutionalDecisions)
          .set({ ...change, approvedByUserId: actor, approvedAt: now })
          .where(eq(institutionalDecisions.id, existing.id));
        const eventId = await insertEvent(tx, {
          decisionId: existing.id,
          actorUserId: actor,
          action: "status_changed",
          before: registerSnapshot(existing, [
            "status",
            "blocksAutomation",
            "resolutionAr",
            "resolvedValue",
            "effectiveFrom",
          ]),
          after: registerSnapshot(change),
        });
        const actorRole = roleForPermission(ctx.user.roles, "governance.approve");
        await tx.insert(systemAuditEvents).values(
          auditValues(
            actor,
            "institutional_decision_resolved",
            existing,
            `حسم صاحب الاعتماد البند «${existing.titleAr}» في سجل القرارات، ويسري من ${effectiveFrom.toISOString().slice(0, 10)}.`,
            {
              eventId,
              effectiveFrom: effectiveFrom.toISOString(),
              supersedesCode,
              actorRole,
              ...(sodUsed.length ? { sodException: sodUsed } : {}),
            }
          )
        );
        await recordSodExceptions(tx, {
          keys: sodUsed,
          actorUserId: actor,
          entityType: "institutional_decision",
          entityId: existing.id,
          now,
        });
        if (old) {
          await tx
            .update(institutionalDecisions)
            .set({ status: "superseded" })
            .where(eq(institutionalDecisions.id, old.id));
          const oldEventId = await insertEvent(tx, {
            decisionId: old.id,
            actorUserId: actor,
            action: "status_changed",
            before: { status: old.status },
            after: { status: "superseded", supersededByCode: existing.code },
          });
          await tx
            .insert(systemAuditEvents)
            .values(
              auditValues(
                actor,
                "institutional_decision_superseded",
                old,
                `صار البند «${old.titleAr}» مستبدلًا بالبند «${existing.titleAr}» عند حسمه.`,
                { eventId: oldEventId, supersededByCode: existing.code, actorRole }
              )
            );
        }
        const notified = await notifyResolved(tx, existing, eventId, actor, now);
        return {
          code: input.code,
          recorded: true,
          eventId,
          supersededCode: old?.code ?? null,
          notified,
        };
      });
    }),
});
