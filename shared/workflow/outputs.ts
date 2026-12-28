/**
 * اختيار مخرجات البطاقة بعد الخطوة (آثار المهل ثم الإشعارات، الخطوة 6 في server/workflow/executor.ts): أي إشعارات تُرسل، وأي آثار مهل تُطبق، وبأي مفتاح منع تكرار.
 * دوال نقية، يستدعيها المنفّذ بعد المعالج، فلا يحتاج مسار إلى تعديل البطاقات أو العقد لاختيار فرع. القواعد:
 * - القاعدة تُرسل إن طابق when المحاور بعد الخطوة، ولم تكن optional، ولم تشترط تغير عبارة المتقدم (أو تغيرت).
 * - HandlerResult.notify (أنواع) يحل محل الاختيار الافتراضي، ولا يتجاوز ما أعلنته البطاقة؛ و[] يُسكت الإشعارات كلها.
 * - HandlerResult.deadlines يحل محل آثار المهل الافتراضية، وكل أثر فيه يجب أن يطابق أثرًا معلنًا؛ والأثر optional لا يُطبق إلا بتسميته.
 * - متغيرات القوالب: المنفّذ يملأ EXECUTOR_TEMPLATE_VARIABLES وDEADLINE_TEMPLATE_VARIABLES (من المهلة المفتوحة بعد آثار الخطوة)،
 *   والمعالج يقدّم card.outputs.handlerValues (assertHandlerTemplateValues).
 * - HandlerResult.dedupe يجب أن يطابق card.outputs.dedupe (الافتراضي transition).
 */
import { axesMatch, type Axes } from "./axes";
import { deriveApplicantStatus, type ApplicantStatusContext } from "./applicantStatus";
import {
  NOTIFICATION_TEMPLATES,
  type NotificationDedupeScope,
  type NotificationKind,
  type TemplateValues,
  type TemplateVariable,
} from "./notificationTemplates";
import {
  isApplicantSideRecipient,
  recipientsMayOverlap,
  type DeadlineEffect,
  type DeadlineKind,
  type EntryCheckKey,
  type NotificationDedupeScheme,
  type NotificationRule,
  type TransitionCard,
} from "./transitions";

export class CardOutputError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "CardOutputError";
  }
}

export type NotificationSelectionInput = {
  axesAfter: Axes;
  /** نتيجة applicantStatusChanged (أو true إن لم تُحسب). تلزم البطاقات التي تحمل onlyIfApplicantStatusChanged. */
  applicantStatusChanged: boolean;
  /** HandlerResult.notify: undefined للاختيار الافتراضي. */
  handlerNotify?: readonly NotificationKind[];
};

/** هل تغيّرت عبارة المتقدم بين قبل الخطوة وبعدها، بالسياق نفسه (الرمز أو العنوان أو الإجراء التالي). */
export function applicantStatusChanged(
  before: Axes,
  after: Axes,
  context: ApplicantStatusContext
): boolean {
  const a = deriveApplicantStatus(before, context),
    b = deriveApplicantStatus(after, context);
  return (
    a.code !== b.code ||
    a.headlineAr !== b.headlineAr ||
    a.detailAr !== b.detailAr ||
    a.nextAction?.kind !== b.nextAction?.kind
  );
}

/** يتحقق أن قواعد مختارة لا تعطي مستخدمًا واحدًا نوعين لحدث واحد (مفتاح الانتقال يُسقط الثاني صامتًا). */
export function assertNoRecipientKindCollision(
  cardKey: string,
  rules: readonly NotificationRule[]
): void {
  for (let i = 0; i < rules.length; i += 1) {
    for (let j = i + 1; j < rules.length; j += 1) {
      if (
        rules[i].kind !== rules[j].kind &&
        recipientsMayOverlap(rules[i].recipients, rules[j].recipients)
      ) {
        throw new CardOutputError(
          `${cardKey}: قد يتلقى مستخدم واحد نوعين (${rules[i].kind} و${rules[j].kind}) لحدث واحد.`
        );
      }
    }
  }
}

/** القواعد التي يرسلها المنفّذ لهذه الخطوة، كل منها لمستلميها بعد تصفية فصل الواجبات. */
export function selectNotificationRules(
  card: TransitionCard,
  input: NotificationSelectionInput
): NotificationRule[] {
  const declared = card.outputs.notify;
  if (input.handlerNotify) {
    for (const kind of input.handlerNotify)
      if (!declared.some(rule => rule.kind === kind))
        throw new CardOutputError(`${card.key}: النوع ${kind} غير معلن في البطاقة.`);
  }
  const selected = declared.filter(rule => {
    if (input.handlerNotify ? !input.handlerNotify.includes(rule.kind) : rule.optional)
      return false;
    if (rule.when && !axesMatch(input.axesAfter, rule.when)) return false;
    if (rule.onlyIfApplicantStatusChanged && !input.applicantStatusChanged) return false;
    return true;
  });
  for (const rule of selected) {
    const audience = NOTIFICATION_TEMPLATES[rule.kind].audience;
    if ((audience === "applicant") !== isApplicantSideRecipient(rule.recipients))
      throw new CardOutputError(
        `${card.key}: القالب ${rule.kind} (${audience}) لا يناسب المستلم ${rule.recipients}.`
      );
  }
  assertNoRecipientKindCollision(card.key, selected);
  return selected;
}

const effectShape = (effect: DeadlineEffect) =>
  JSON.stringify({
    op: effect.op,
    kind: "kind" in effect ? effect.kind : null,
    kinds: "kinds" in effect ? [...effect.kinds].sort() : null,
    status: "status" in effect ? effect.status : null,
  });

/**
 * آثار المهل التي يطبقها server/workflow/deadlines.ts لهذه الخطوة (قبل الإشعارات). الافتراضي: المعلنة غير optional التي يطابق when فيها
 * المحاور بعد الخطوة. وHandlerResult.deadlines يحل محله كاملًا، وكل أثر فيه يطابق معلنًا (ومنه optional).
 */
export function selectDeadlineEffects(
  card: TransitionCard,
  input: { axesAfter: Axes; handlerDeadlines?: readonly DeadlineEffect[] }
): DeadlineEffect[] {
  const declared = card.outputs.deadlines ?? [];
  if (input.handlerDeadlines) {
    const picked: DeadlineEffect[] = [];
    for (const effect of input.handlerDeadlines) {
      const match = declared.find(item => effectShape(item) === effectShape(effect));
      if (!match)
        throw new CardOutputError(`${card.key}: أثر المهلة ${effect.op} غير معلن في البطاقة.`);
      picked.push(match);
    }
    return picked;
  }
  return declared.filter(
    effect => !effect.optional && (!effect.when || axesMatch(input.axesAfter, effect.when))
  );
}

// ── مصادر متغيرات القوالب ──

/** يملؤها المنفّذ لكل إشعار: رقم المرجع ومعرّف الطلب، والعبارة المشتقة بعد الخطوة (deriveApplicantStatus(after).headlineAr). */
export const EXECUTOR_TEMPLATE_VARIABLES = [
  "referenceLabel",
  "applicationId",
  "statusHeadlineAr",
] as const satisfies readonly TemplateVariable[];
/**
 * يملؤها المنفّذ من المهلة المفتوحة الحالية من النوع المذكور، يقرؤها بـ openKey='{applicationId}:{kind}' داخل المعاملة نفسها بعد تطبيق
 * آثار المهل للخطوة (فيرى الموعد الجديد بعد open وsupersede_and_open وextend)، بـ formatRiyadhDateTime(dueAt). بلا مهلة مفتوحة لا قيمة،
 * فيرفض renderNotification القالب (خطأ داخلي لا إشعار ناقص).
 */
export const DEADLINE_TEMPLATE_VARIABLES = {
  dueAtAr: "completion",
  appealDueAtAr: "appeal_window",
} as const satisfies Partial<Record<TemplateVariable, DeadlineKind>>;
/** فحوص دخول تضمن مهلة مفتوحة من النوع قبل الخطوة (T07 وT08 وT08x وT09 وT27). */
export const ENTRY_CHECKS_REQUIRING_OPEN_DEADLINE: Readonly<
  Partial<Record<EntryCheckKey, DeadlineKind>>
> = {
  deadline_belongs_to_application: "completion",
  reminder_due: "completion",
  reminder_late_over_24h: "completion",
  current_open_deadline_matches: "completion",
  completion_request_open_for_application: "completion",
  appeal_window_open: "appeal_window",
};

export type TemplateVariableSource = "executor" | "open_deadline" | "handler";
/**
 * من أين تأتي قيمة متغير قالب في بطاقة: المنفّذ، أو المهلة المفتوحة (إن ضمنتها البطاقة بأثر يفتحها أو يمددها، أو بفحص دخول)، أو المعالج
 * (card.outputs.handlerValues). null = لا مصدر (اختبار العقد يرفضه).
 */
export function templateVariableSource(
  card: TransitionCard,
  variable: TemplateVariable
): TemplateVariableSource | null {
  if ((EXECUTOR_TEMPLATE_VARIABLES as readonly string[]).includes(variable)) return "executor";
  if (card.outputs.handlerValues?.includes(variable)) return "handler";
  const kind = (DEADLINE_TEMPLATE_VARIABLES as Partial<Record<TemplateVariable, DeadlineKind>>)[
    variable
  ];
  if (kind) {
    const opens = (card.outputs.deadlines ?? []).some(
      effect =>
        (effect.op === "open" || effect.op === "supersede_and_open" || effect.op === "extend") &&
        effect.kind === kind
    );
    const guaranteed = card.entryChecks.some(
      check => ENTRY_CHECKS_REQUIRING_OPEN_DEADLINE[check] === kind
    );
    if (opens || guaranteed) return "open_deadline";
  }
  return null;
}

/** يتحقق المنفّذ بعد المعالج أن كل متغير في card.outputs.handlerValues تحتاجه القواعد المختارة موجود في notificationValues، وإلا CardOutputError. */
export function assertHandlerTemplateValues(
  card: TransitionCard,
  rules: readonly NotificationRule[],
  values: TemplateValues | undefined
): void {
  for (const rule of rules) {
    for (const variable of NOTIFICATION_TEMPLATES[rule.kind]
      .variables as readonly TemplateVariable[]) {
      if (!card.outputs.handlerValues?.includes(variable)) continue;
      const value = values?.[variable];
      if (value === undefined || value === null || String(value).trim() === "")
        throw new CardOutputError(`${card.key}: المعالج لم يقدّم ${variable} للقالب ${rule.kind}.`);
    }
  }
}

/** نطاق مفتاح منع التكرار للخطوة: transition افتراضيًا، وغيره يجب أن يقدمه المعالج بالصيغة المعلنة. */
export function resolveDedupeScope(
  card: TransitionCard,
  handlerDedupe: NotificationDedupeScope | undefined
): NotificationDedupeScope {
  const scheme: NotificationDedupeScheme = card.outputs.dedupe ?? "transition";
  if (scheme === "transition") {
    if (handlerDedupe && handlerDedupe.scheme !== "transition")
      throw new CardOutputError(`${card.key}: صيغة منع التكرار ${handlerDedupe.scheme} غير معلنة.`);
    return { scheme: "transition" };
  }
  if (!handlerDedupe || handlerDedupe.scheme !== scheme)
    throw new CardOutputError(`${card.key}: البطاقة تتطلب مفتاح ${scheme} من المعالج.`);
  return handlerDedupe;
}
