/**
 * مرفقات ملف الطلب. مرفق الاعتراض (application_documents.appealId، T27) لمراجع
 * الاعتراض وحده: لا يدخل ملف الطلب ولا التقييم ولا حواجب القرار ولا الحزمة ما دام الاعتراض لم يُقبل (received أو under_review أو rejected
 * أو withdrawn). بقبوله (T29 accepted ثم T22 في معاملة واحدة) يدخل الملف كما هو، مرسلًا غير متحقق منه، فيراجعه الباحث كأي مرفق.
 *
 * كل قارئ «للملف» يضيف inApplicationFile() إلى شرطه: evidence_validity (evidenceValidity.ts)، وحواجب القرار النهائي
 * (decisionWorkflow.finalDecisionGuardError)، وجسم الحزمة (packageHash.loadPackageBody)، ومرفقات T11 (applicationLifecycle.fileDocuments)،
 * ونظرة الدراسة وربط الدليل ومراجعة المرفق (casework.ts)، وتفاصيل الطلب لنطاقي الموظف واللجنة (applications.details، ومنها يبني
 * StaffApplicationView قائمة documentChecks لـ T11)، والمستندات المطلوبة (entryChecks.validateAgainstPolicy وapplications.submitDraft).
 * أما appeals.detail فيقرأ مرفقات الاعتراض بـ appealId صراحة، وتفاصيل المتقدم والمدخل تعرض ما رفعاه كما كانت. وstorageProxy.ts
 * تحكّم وصول للملف بعينه لا قراءة «للملف»، فلا يمر بهذا الشرط (وصول مراجع الاعتراض إلى مرفقاته يضبطه مسار الاعتراضات نفسه).
 * المرحلي (uploadState = staged) يبقى خارج الملف بشرطه القائم في كل قارئ؛ هذا الشرط مستقل عنه.
 */
import { and, eq, isNull, or, sql, type SQL } from "drizzle-orm";
import { applicationAppeals, applicationDocuments } from "../../drizzle/schema";

/** المرفق في ملف الطلب: ليس مرفق اعتراض، أو مرفق اعتراض مقبول. */
export const inApplicationFile = (): SQL =>
  or(
    isNull(applicationDocuments.appealId),
    sql`exists (select 1 from ${applicationAppeals} where ${applicationAppeals.id} = ${applicationDocuments.appealId} and ${applicationAppeals.status} = 'accepted')`
  ) as SQL;

/** مرفقات ملف طلب بعينه (applicationId مع inApplicationFile). */
export const fileDocumentsWhere = (applicationId: number): SQL =>
  and(eq(applicationDocuments.applicationId, applicationId), inApplicationFile()) as SQL;
