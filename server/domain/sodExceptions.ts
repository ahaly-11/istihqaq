/**
 * الاستثناءات المسماة من فصل الواجبات لفريق الإطلاق الصغير.
 * الاستثناء تلقائي احتياطي بلا إعلان ولا مفتاح: الرموز الأحد عشر قائمة مغلقة في separationOfDuties.ts، ويُستعمل الرمز فقط إذا لم يوجد
 * شخص مستقل متاح يستطيع الإجراء نفسه، فيعود الفصل صارمًا تلقائيًا حين يكبر الفريق. وكل استعمال يُكتب في
 * systemAuditEvents (sod_exception_used، رسالة عربية بلا حرف لاتيني) ويُشعَر به أصحاب الاعتماد والمدقق إن وُجدوا، ولا يُرفض الإجراء
 * لعدم وجود مستلم (المدير الوحيد مقبول بنص). القواعد الصلبة لا تمر من هنا أبدًا: الدالة النقية ترفضها ولو مع كل الرموز.
 *
 * ومعه ضابط أول: إشعار sensitive_role_granted عند منح دور حساس (sensitiveRolesAdded من ROLE_PERMISSIONS).
 */
import { and, eq, inArray, isNotNull, isNull, ne } from "drizzle-orm";
import { systemAuditEvents, userNotifications, userRoles, users } from "../../drizzle/schema";
import {
  ROLE_LABELS_AR,
  ROLE_PERMISSIONS,
  STAFF_ROLES,
  isRole,
  type Permission,
  type StaffRole,
} from "@shared/permissions";
import { decisionTitleAr } from "@shared/decisionTitles";
import { dedupeKeys, renderNotification } from "@shared/workflow/notificationTemplates";
import type { DbOrTx } from "../db";
import {
  DECLARABLE_SOD_EXCEPTIONS,
  SOD_EXCEPTION_LABELS_AR,
  sodExceptionScope,
  type ApplicationParties,
  type SodExceptionKey,
  type SodExceptionScope,
} from "./separationOfDuties";

/** رموز مرتبطة بطلب: يُشعَر بها قارئو كل الطلبات غير الأطراف، ولا يُشعَر مدير النظام. والبقية رموز الحسابات والحوكمة. */
export const APPLICATION_SOD_EXCEPTIONS: readonly SodExceptionKey[] = [
  "reopen_by_decision_party",
  "benefit_approver_reviewed",
  "benefit_approver_in_decision",
  "appeal_reviewer_extended",
  "escalation_self_answer",
];
export const isApplicationSodException = (key: SodExceptionKey): boolean =>
  APPLICATION_SOD_EXCEPTIONS.includes(key);

/**
 * صلاحية «المستقل المتاح» لكل رمز  null: لا مستقل داخل المنصة (admin_unenrolled_credential_reset، المستقل مشغّل
 * الخادم)، وشروطه الثلاثة تحصره.
 */
export const SOD_EXCEPTION_INDEPENDENT_PERMISSION: Readonly<
  Record<SodExceptionKey, Permission | null>
> = {
  reopen_by_decision_party: "decision.reopen",
  benefit_approver_reviewed: "benefit.approve",
  benefit_approver_in_decision: "benefit.approve",
  policy_publish_by_editor: "policy.publish",
  register_resolve_by_editor: "governance.approve",
  admin_self_roles: "users.manage",
  admin_unenrolled_credential_reset: null,
  appeal_reviewer_extended: "appeal.review",
  committee_membership_single_manager: "committee.membership.manage",
  delegation_self_record: "governance.approve",
  escalation_self_answer: "policy.edit",
};

const rolesWith = (permissions: readonly Permission[]): StaffRole[] =>
  STAFF_ROLES.filter(role =>
    ROLE_PERMISSIONS[role].some(permission => permissions.includes(permission))
  );
const isParty = (userId: number, parties: ApplicationParties | null | undefined) =>
  Boolean(parties) &&
  (userId === parties!.applicantUserId ||
    (parties!.submittedByUserId !== null &&
      parties!.submittedByUserId !== undefined &&
      userId === parties!.submittedByUserId));
const unique = (ids: readonly number[]) => Array.from(new Set(ids)).sort((a, b) => a - b);

/** فحص الدالة الصارمة لفاعل ما (بلا scope)، أو مع scope لتخفيف شقوقها القابلة. */
export type SodCheck = (
  actorUserId: number,
  scope?: SodExceptionScope
) => string | null | Promise<string | null>;
export type IndependenceContext = {
  actorUserId: number;
  parties?: ApplicationParties | null;
  passesStrict: (candidateUserId: number) => boolean | Promise<boolean>;
};

/**
 * «المستقل المتاح»: حامل صلاحية الرمز، نشط غير معطّل، سجّل تطبيق المصادقة، ليس الفاعل ولا طرفًا في الطلب، ويجتاز القاعدة
 * الصارمة نفسها. يعيد أول مستقل بدوره العربي، أو null.
 */
export async function independentHolderAvailable(
  tx: DbOrTx,
  key: SodExceptionKey,
  context: IndependenceContext
): Promise<{ userId: number; roleLabelAr: string } | null> {
  const permission = SOD_EXCEPTION_INDEPENDENT_PERMISSION[key];
  if (!permission) return null;
  const roles = rolesWith([permission]);
  const rows = await tx
    .select({ id: users.id, role: userRoles.role })
    .from(users)
    .innerJoin(userRoles, eq(userRoles.userId, users.id))
    .where(
      and(
        inArray(userRoles.role, roles),
        eq(users.role, "staff"),
        isNull(users.disabledAt),
        isNotNull(users.totpEnabledAt),
        ne(users.id, context.actorUserId)
      )
    )
    .orderBy(users.id);
  const seen = new Set<number>();
  for (const row of rows) {
    if (seen.has(row.id) || isParty(row.id, context.parties)) continue;
    seen.add(row.id);
    if (await context.passesStrict(row.id))
      return { userId: row.id, roleLabelAr: isRole(row.role) ? ROLE_LABELS_AR[row.role] : "موظف" };
  }
  return null;
}

export const independentAvailableMessage = (roleLabelAr: string) =>
  `ويوجد مستقل متاح لهذا الإجراء بدور «${roleLabelAr}»، فيتولاه هو؛ لا يُستعمل الاستثناء المعلن مع وجوده.`;

export type SodOutcome = { error: string | null; used: SodExceptionKey[] };
/**
 * الفحص بالاحتياطي: الصارم أولًا؛ فإن رفض، تُجرى الدالة بكل الرموز (أو allowed). رفضها حينئذ شق صلب يبقى. وإن مرت برموز، يُرفض الإجراء إن وُجد
 * لأي رمز مستقل متاح (برسالة الصارم مع الدور المتاح)، وإلا يُقبل بالرموز المستعملة ليسجلها المستدعي بـ recordSodExceptions.
 */
export async function sodWithFallback(
  tx: DbOrTx,
  input: {
    check: SodCheck;
    actorUserId: number;
    parties?: ApplicationParties | null;
    allowed?: readonly SodExceptionKey[];
  }
): Promise<SodOutcome> {
  const strict = await input.check(input.actorUserId);
  if (!strict) return { error: null, used: [] };
  const scope = sodExceptionScope(input.allowed ?? DECLARABLE_SOD_EXCEPTIONS);
  const relaxed = await input.check(input.actorUserId, scope);
  if (relaxed || !scope.used.length) return { error: relaxed ?? strict, used: [] };
  for (const key of scope.used) {
    const holder = await independentHolderAvailable(tx, key, {
      actorUserId: input.actorUserId,
      parties: input.parties,
      passesStrict: async id => (await input.check(id)) === null,
    });
    if (holder)
      return { error: `${strict} ${independentAvailableMessage(holder.roleLabelAr)}`, used: [] };
  }
  return { error: null, used: [...scope.used] };
}

/**
 * المستلمون بحسب فئة الرمز: رموز الطلبات لحاملي application.read.all النشطين غير الأطراف (صاحب الاعتماد والمدقق)؛ ورموز الحسابات
 * والحوكمة لصاحب الاعتماد والمدقق ومدير النظام النشطين. والفاعل والحساب المستهدف خارج الفئتين دائمًا. مدير النظام لا يتلقى رمز طلب أبدًا.
 */
export async function sodExceptionRecipients(
  tx: DbOrTx,
  keys: readonly SodExceptionKey[],
  context: {
    actorUserId: number | null;
    targetUserId?: number | null;
    app?: ApplicationParties | null;
  }
): Promise<{ applicationClass: boolean; recipients: number[] }> {
  const applicationClass = keys.length > 0 && keys.every(isApplicationSodException);
  const roles = applicationClass
    ? rolesWith(["application.read.all"])
    : (["approval_authority", "auditor", "system_admin"] as StaffRole[]);
  const rows = await tx
    .selectDistinct({ id: users.id })
    .from(users)
    .innerJoin(userRoles, eq(userRoles.userId, users.id))
    .where(and(inArray(userRoles.role, roles), eq(users.role, "staff"), isNull(users.disabledAt)));
  const recipients = rows
    .map(row => row.id)
    .filter(
      id => id !== context.actorUserId && id !== context.targetUserId && !isParty(id, context.app)
    );
  return { applicationClass, recipients: unique(recipients) };
}

/** رسالة التدقيق: عربية بلا حرف لاتيني، فتعرضها arabicSafeText كما هي. ورقم الطلب أرقام فقط. */
export function sodExceptionMessage(
  keys: readonly SodExceptionKey[],
  applicationId?: number | null
): string {
  const names = keys.map(key => `«${SOD_EXCEPTION_LABELS_AR[key]}»`).join(" و");
  return `استُعمل الاستثناء المعلن ${names} وفق بند «${decisionTitleAr("sensitive-role-grants")}» في سجل القرارات، إذ لم يوجد صاحب صلاحية مستقل متاح.${applicationId ? ` الطلب رقم ${applicationId}.` : ""}`;
}

export type SodExceptionRecord = {
  keys: readonly SodExceptionKey[];
  actorUserId: number;
  entityType: string;
  entityId: number | null;
  applicationId?: number | null;
  referenceCode?: string | null;
  transitionKey?: string | null;
  targetUserId?: number | null;
  app?: ApplicationParties | null;
  now: Date;
};

/**
 * يكتب استعمال الاستثناء مرة واحدة للإجراء: systemAuditEvents (sod_exception_used، metadata = {keys، applicationId؟، transitionKey؟})، ثم
 * الإشعار بفئته (INSERT IGNORE بمفتاح يحمل معرّف صف التدقيق والمستلم). لا يرفض شيئًا: الرفض للمستقل المتاح في sodWithFallback، وغياب المستلم
 * لا يمنع (يكفي السجل). يعيد معرّف صف التدقيق أو null بلا رموز.
 */
export async function recordSodExceptions(
  tx: DbOrTx,
  record: SodExceptionRecord
): Promise<{ auditEventId: number; notified: number } | null> {
  const keys = Array.from(new Set(record.keys));
  if (!keys.length) return null;
  const metadata: Record<string, unknown> = { keys };
  if (record.applicationId) metadata.applicationId = record.applicationId;
  if (record.transitionKey) metadata.transitionKey = record.transitionKey;
  const created = await tx.insert(systemAuditEvents).values({
    actorUserId: record.actorUserId,
    eventType: "sod_exception_used",
    entityType: record.entityType,
    entityId: record.entityId,
    message: sodExceptionMessage(keys, record.applicationId),
    metadata,
    createdAt: record.now,
  });
  const auditEventId = Number((created as unknown as Array<{ insertId: number }>)[0].insertId);
  const { applicationClass, recipients } = await sodExceptionRecipients(tx, keys, {
    actorUserId: record.actorUserId,
    targetUserId: record.targetUserId,
    app: record.app,
  });
  if (!recipients.length) return { auditEventId, notified: 0 };
  const ruleLabelAr = keys.map(key => SOD_EXCEPTION_LABELS_AR[key]).join("، ");
  const withApplication = applicationClass && record.applicationId && record.referenceCode;
  const rendered = withApplication
    ? renderNotification("sod_exception_used_application", {
        ruleLabelAr,
        referenceLabel: record.referenceCode!,
        applicationId: record.applicationId!,
      })
    : renderNotification("sod_exception_used", { ruleLabelAr });
  await tx
    .insert(userNotifications)
    .ignore()
    .values(
      recipients.map(recipientUserId => ({
        recipientUserId,
        applicationId: withApplication ? record.applicationId! : null,
        title: rendered.title,
        body: rendered.body,
        kind: rendered.kind,
        audience: rendered.audience,
        actionPath: rendered.actionPath,
        sentAt: record.now,
        createdAt: record.now,
        dedupeKey: dedupeKeys.sodException(auditEventId, recipientUserId),
      }))
    );
  return { auditEventId, notified: recipients.length };
}

/**
 * الضابط 1: إشعار sensitive_role_granted لأصحاب الاعتماد والمدقق النشطين عدا الفاعل والحساب المستهدف، بمفتاح يحمل معرّف صف التدقيق
 * الذي سجّل المنح (user_staff_created أو user_roles_changed أو user_staff_provisioned_cli). rolesAr أسماء الأدوار من ROLE_LABELS_AR.
 */
export async function notifySensitiveRoleGranted(
  tx: DbOrTx,
  input: {
    auditEventId: number;
    actorUserId: number | null;
    targetUserId: number;
    roles: readonly string[];
    now: Date;
  }
): Promise<number> {
  const labels = input.roles.filter(isRole).map(role => ROLE_LABELS_AR[role]);
  if (!labels.length) return 0;
  const rows = await tx
    .selectDistinct({ id: users.id })
    .from(users)
    .innerJoin(userRoles, eq(userRoles.userId, users.id))
    .where(
      and(
        inArray(userRoles.role, ["approval_authority", "auditor"]),
        eq(users.role, "staff"),
        isNull(users.disabledAt)
      )
    );
  const recipients = unique(
    rows.map(row => row.id).filter(id => id !== input.actorUserId && id !== input.targetUserId)
  );
  if (!recipients.length) return 0;
  const rendered = renderNotification("sensitive_role_granted", { rolesAr: labels.join("، ") });
  await tx
    .insert(userNotifications)
    .ignore()
    .values(
      recipients.map(recipientUserId => ({
        recipientUserId,
        applicationId: null,
        title: rendered.title,
        body: rendered.body,
        kind: rendered.kind,
        audience: rendered.audience,
        actionPath: rendered.actionPath,
        sentAt: input.now,
        createdAt: input.now,
        dedupeKey: dedupeKeys.sensitiveRole(input.auditEventId, recipientUserId),
      }))
    );
  return recipients.length;
}
