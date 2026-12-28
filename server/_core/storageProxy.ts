import type { Express, Request, Response } from "express";
import { eq } from "drizzle-orm";
import { applicationDocuments, supportApplications } from "../../drizzle/schema";
import { isStaffRole, type Role } from "@shared/permissions";
import { getDb } from "../db";
import {
  applicationReadScopesFor,
  canReadApplication,
  canReadDocument,
  isStaffReadScope,
  type DocumentAccessTarget,
} from "../domain/applicationAccess";
import { loadCommitteeDocumentVisible } from "../domain/deliberation/packageView";
import { logSensitiveAccess } from "../domain/deliberation/roundEvents";
import { sdk } from "./sdk";
import { isCrossSiteRequest } from "./crossSite";
import { safeErrorText } from "./safeError";
import {
  contentDisposition,
  getStorageDriver,
  isSafeStorageKey,
  StorageError,
  type StoredObject,
} from "./storage";

export { isSafeStorageKey } from "./storage";

/** المسار الوحيد لتقديم الملفات المخزّنة. */
export const STORAGE_PROXY_ROUTES = ["/files/*"] as const;

type StorageUser = { id: number; roles: readonly Role[] };
/**
 * صاحب الوثيقة هو طلبها: المتقدم ومن أدخله بالنيابة وحالته (حزمة اللجنة لا ترى إلا الحالات الجاهزة للقرار والنهائية)، ومعه صفات
 * المرفق نفسه: رؤيته، وحالة رفعه، ونوعه، ورافعه، ومعرّفاه (الطلب والمرفق). committeeDocumentVisible يحسبه المعالج لنطاق اللجنة
 * وحده: المرفق مدرج بـ committeeViewable = true في حزمة جولة غير ملغاة للطلب الفاعل في memberSnapshot لها.
 */
type DocumentOwner = {
  applicationId?: number;
  documentId?: number;
  applicantUserId: number;
  submittedByUserId?: number | null;
  state: string;
  deliberationStatus?: string | null;
  currentDecisionId?: number | null;
  requestStatus?: string | null;
  verificationStatus?: string | null;
  document?: DocumentAccessTarget;
  committeeDocumentVisible?: boolean;
};
export type StorageAccessDecision =
  { allowed: true } | { allowed: false; status: 400 | 401 | 403 | 404 | 503; message: string };

/**
 * قرار وصول نقي برفض افتراضي: لا يُقدَّم أي مفتاح إلا إذا طابق تمامًا صف وثيقة مسجلة في applicationDocuments،
 * ثم يصل إليه من يجوز له قراءة الطلب نفسه (canReadApplication: صاحبه، ومن أدخله بالنيابة، والباحث، واللجنة في الحالات الجاهزة
 * للقرار والنهائية، وصاحب الاعتماد والمدقق) وبإسقاط نطاقه على المرفق (canReadDocument): اللجنة لا تفتح إلا مرفقًا في حزمة
 * جولة هي عضو في لقطتها وبـ committeeViewable = true (document.committeeDocumentVisible)، والمرحلي لا يراه إلا رافعه، ومرفق الموظف لا يعود للمتقدم. مدير النظام والمالية لا نطاق قراءة لهما (الحد الأدنى اللازم). لا استثناء بالبادئة: على نظام ملفات لا يميّز حالة الأحرف
 * كان "Support-Applications/..." يتخطى فحص البادئة ويقرأ وثيقة متقدم آخر. لا توجد ملفات عامة في التخزين (الخطوط مضمّنة في الحزمة).
 */
export function canAccessStorageKey(input: {
  key: string | undefined;
  user: StorageUser | null;
  document?: DocumentOwner | null;
  documentLookupAvailable?: boolean;
}): StorageAccessDecision {
  if (!isSafeStorageKey(input.key))
    return { allowed: false, status: 400, message: "Invalid storage key" };
  if (!input.user) return { allowed: false, status: 401, message: "Authentication required" };
  if (input.documentLookupAvailable === false)
    return { allowed: false, status: 503, message: "Document access check unavailable" };
  if (!input.document) return { allowed: false, status: 404, message: "Document not found" };
  if (!canReadApplication(input.user, input.document))
    return { allowed: false, status: 403, message: "Forbidden" };
  if (
    canReadDocument(input.user, input.document, input.document.document ?? {}, {
      committeeDocumentVisible: input.document.committeeDocumentVisible === true,
    })
  )
    return { allowed: true };
  return { allowed: false, status: 403, message: "Forbidden" };
}

export type StorageProxyDeps = {
  authenticate: (req: Request) => Promise<StorageUser | null>;
  /** مطابقة تامة لـstorageKey (حالة الأحرف والمحارف). undefined = قاعدة البيانات غير متاحة، null = لا يوجد صف للوثيقة. */
  findDocumentOwner: (storageKey: string) => Promise<DocumentOwner | null | undefined>;
  /** يصف الكائن من محرك التخزين المُعدّ: ملف يُبث (local) أو رابط موقّع قصير العمر (s3)، وnull إن لم يوجد. */
  getObject: (key: string) => Promise<StoredObject | null>;
  /** نطاق اللجنة: هل المرفق في حزمة جولة غير ملغاة الفاعل في لقطتها وبـ committeeViewable؟ غيابه = لا يُفتح للجنة شيء. */
  committeeDocumentVisible?: (input: {
    applicationId: number;
    documentId: number;
    userId: number;
  }) => Promise<boolean>;
  /** كل محاولة بنطاق اللجنة صف في sensitive_access_log بالسماح أو الرفض. */
  logStaffAccess?: (input: {
    applicationId: number;
    documentId: number;
    userId: number;
    scope: string;
    allowed: boolean;
  }) => Promise<void>;
};

async function defaultFindDocumentOwner(
  storageKey: string
): Promise<DocumentOwner | null | undefined> {
  const db = await getDb();
  if (!db) return undefined;
  const rows = await db
    .select({
      documentId: applicationDocuments.id,
      applicationId: applicationDocuments.applicationId,
      applicantUserId: supportApplications.applicantUserId,
      submittedByUserId: supportApplications.submittedByUserId,
      state: supportApplications.state,
      deliberationStatus: supportApplications.deliberationStatus,
      currentDecisionId: supportApplications.currentDecisionId,
      requestStatus: supportApplications.requestStatus,
      verificationStatus: supportApplications.verificationStatus,
      storageKey: applicationDocuments.storageKey,
      visibility: applicationDocuments.visibility,
      uploadState: applicationDocuments.uploadState,
      documentType: applicationDocuments.documentType,
      uploadedByUserId: applicationDocuments.uploadedByUserId,
    })
    .from(applicationDocuments)
    .innerJoin(supportApplications, eq(applicationDocuments.applicationId, supportApplications.id))
    .where(eq(applicationDocuments.storageKey, storageKey));
  // ترتيب MySQL الافتراضي (utf8mb4_0900_ai_ci) لا يميّز حالة الأحرف ولا التشكيل، فالمطابقة التامة تُفرض هنا.
  const exact = rows.find(row => row.storageKey === storageKey);
  if (!exact) return null;
  return {
    applicationId: exact.applicationId,
    documentId: exact.documentId,
    applicantUserId: exact.applicantUserId,
    submittedByUserId: exact.submittedByUserId,
    state: exact.state,
    deliberationStatus: exact.deliberationStatus,
    currentDecisionId: exact.currentDecisionId,
    requestStatus: exact.requestStatus,
    verificationStatus: exact.verificationStatus,
    document: {
      visibility: exact.visibility,
      uploadState: exact.uploadState,
      documentType: exact.documentType,
      uploadedByUserId: exact.uploadedByUserId,
    },
  };
}

export const defaultStorageProxyDeps: StorageProxyDeps = {
  authenticate: async req => {
    try {
      return await sdk.authenticateRequest(req);
    } catch {
      return null;
    }
  },
  findDocumentOwner: defaultFindDocumentOwner,
  getObject: key => getStorageDriver().get(key),
  committeeDocumentVisible: async input => {
    const db = await getDb();
    return db ? loadCommitteeDocumentVisible(db, input) : false;
  },
  logStaffAccess: async input => {
    const db = await getDb();
    if (db)
      await logSensitiveAccess(db, {
        userId: input.userId,
        applicationId: input.applicationId,
        resource: "document",
        resourceId: input.documentId,
        scope: input.scope,
        allowed: input.allowed,
      });
  },
};

/** الرابط يُفتح في لسان جديد على الجوال، فتُعاد صفحة عربية قصيرة بدل نص إنجليزي خام (401/403/404). */
export const STORAGE_DENIAL_MESSAGES_AR: Readonly<Partial<Record<number, string>>> = {
  401: "انتهت جلستك أو لم تسجّل الدخول. سجّل الدخول ثم افتح المرفق من صفحة الطلب.",
  403: "لا تملك صلاحية فتح هذا المرفق.",
  404: "المرفق غير موجود أو أُزيل.",
};
export const STORAGE_CROSS_SITE_MESSAGE_AR =
  "هذا الرابط جاء من موقع آخر. افتح المرفق من صفحة الطلب في المنصة.";

export function accessDeniedPage(status: number, message: string): string {
  const bodyStyle =
    "font-family:system-ui,sans-serif;margin:0;padding:24px 16px;line-height:1.8;color:#1f2937;background:#fff";
  const linkStyle =
    "display:inline-flex;min-height:44px;align-items:center;padding:0 16px;border-radius:8px;background:#0f766e;color:#fff;text-decoration:none";
  return [
    '<!doctype html><html lang="ar" dir="rtl"><head><meta charset="utf-8">',
    '<meta name="viewport" content="width=device-width,initial-scale=1">',
    "<title>تعذر فتح المرفق</title></head>",
    `<body style="${bodyStyle}">`,
    '<h1 style="font-size:1.25rem;margin:0 0 8px">تعذر فتح المرفق</h1>',
    `<p style="margin:0 0 16px">${message}</p>`,
    `<a href="/" style="${linkStyle}">العودة إلى المنصة</a>`,
    `<p style="margin-top:16px;color:#6b7280;font-size:.875rem">رمز الخطأ: ${status}</p>`,
    "</body></html>",
  ].join("");
}

function sendAccessDenied(
  res: Response,
  decision: Extract<StorageAccessDecision, { allowed: false }>
) {
  const arabic = STORAGE_DENIAL_MESSAGES_AR[decision.status];
  if (!arabic) {
    res.status(decision.status).send(decision.message);
    return;
  }
  res
    .status(decision.status)
    .set({ "Content-Type": "text/html; charset=utf-8", "X-Content-Type-Options": "nosniff" })
    .send(accessDeniedPage(decision.status, arabic));
}

const STORAGE_ERROR_STATUS = { invalid_key: 400, not_configured: 500, backend: 502 } as const;

/** يبث الملف المحلي بترويسات تمنع التخمين والتخزين المؤقت وتعرض اسمه العربي (RFC 5987). */
function sendStoredFile(
  key: string,
  object: Extract<StoredObject, { type: "file" }>,
  res: Response
): Promise<void> {
  return new Promise(resolve => {
    const stream = object.open();
    // ينتهي الطلب (اكتمالًا أو انقطاعًا من العميل): يُغلق الملف فلا يبقى مقبضه مفتوحًا.
    res.once("close", () => {
      stream.destroy();
      resolve();
    });
    stream.once("error", err => {
      console.error("[StorageProxy] stream failed:", err);
      if (res.headersSent) {
        res.destroy(err);
        return;
      }
      for (const name of ["Content-Type", "Content-Length", "Content-Disposition"])
        res.removeHeader(name);
      res.status(502).send("تعذر قراءة الملف من التخزين");
    });
    res.status(200).set({
      "Content-Type": object.contentType,
      "Content-Length": String(object.size),
      "Content-Disposition": contentDisposition(key, object.contentType),
      "X-Content-Type-Options": "nosniff",
    });
    stream.pipe(res);
  });
}

export function createStorageProxyHandler(deps: StorageProxyDeps = defaultStorageProxyDeps) {
  return async (req: Request, res: Response) => {
    // Express decodes req.params, so the key matches the raw key stored by storagePut (normalizeKey + appendHashSuffix).
    const key = (req.params as Record<string, string>)[0];
    res.set("Cache-Control", "no-store");
    // رابط من موقع آخر لا يفتح مرفقًا ولا يكتب صف وصول باسم الموظف (crossSite.ts).
    if (isCrossSiteRequest(req)) {
      res
        .status(403)
        .set({ "Content-Type": "text/html; charset=utf-8", "X-Content-Type-Options": "nosniff" })
        .send(accessDeniedPage(403, STORAGE_CROSS_SITE_MESSAGE_AR));
      return;
    }
    if (!key) {
      res.status(400).send("Missing storage key");
      return;
    }
    try {
      const preCheck = canAccessStorageKey({ key, user: null });
      if (!preCheck.allowed && preCheck.status === 400) {
        res.status(400).send(preCheck.message);
        return;
      }
      const user = await deps.authenticate(req);
      const found = user ? await deps.findDocumentOwner(key) : null;
      // كل محاولة موظف لفتح مرفق في طلب ليس طرفًا فيه تُسجَّل بالسماح أو الرفض، ومعها نطاق قراءته ("none" لمن لا نطاق له).
      const scopes = user && found ? applicationReadScopesFor(user, found) : [];
      const isParty = Boolean(
        user && found && [found.applicantUserId, found.submittedByUserId].includes(user.id)
      );
      const staffAttempt = Boolean(
        user &&
        found &&
        found.applicationId &&
        found.documentId &&
        !isParty &&
        user.roles.some(isStaffRole)
      );
      // نطاق اللجنة: الفتح بحزمة جولة الفاعل وحدها.
      const committeeAttempt = staffAttempt && scopes.includes("committee");
      const document =
        committeeAttempt && found
          ? {
              ...found,
              committeeDocumentVisible:
                (await deps.committeeDocumentVisible?.({
                  applicationId: found.applicationId!,
                  documentId: found.documentId!,
                  userId: user!.id,
                })) === true,
            }
          : found;
      const decision = canAccessStorageKey({
        key,
        user,
        document,
        documentLookupAvailable: document !== undefined,
      });
      if (staffAttempt && found)
        await deps.logStaffAccess?.({
          applicationId: found.applicationId!,
          documentId: found.documentId!,
          userId: user!.id,
          scope: committeeAttempt ? "committee" : (scopes.find(isStaffReadScope) ?? "none"),
          allowed: decision.allowed,
        });
      if (!decision.allowed) {
        sendAccessDenied(res, decision);
        return;
      }
      const object = await deps.getObject(key);
      if (!object) {
        res.status(404).send("الملف غير موجود في التخزين");
        return;
      }
      if (object.type === "redirect") {
        res.redirect(307, object.url);
        return;
      }
      await sendStoredFile(key, object, res);
    } catch (err) {
      const status = err instanceof StorageError ? STORAGE_ERROR_STATUS[err.code] : 502;
      if (status !== 400) console.error("[StorageProxy] failed:", safeErrorText(err));
      if (res.headersSent) return;
      res.status(status).send(err instanceof StorageError ? err.message : "Storage proxy error");
    }
  };
}

export function registerStorageProxy(
  app: Express,
  deps: StorageProxyDeps = defaultStorageProxyDeps
) {
  const handler = createStorageProxyHandler(deps);
  for (const route of STORAGE_PROXY_ROUTES) app.get(route, handler);
}
