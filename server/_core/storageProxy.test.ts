import { createReadStream } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import type { Role } from "@shared/permissions";
import express, { type Request, type Response } from "express";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";

vi.mock("../db", () => ({ getDb: vi.fn() }));
vi.mock("./sdk", () => ({ sdk: { authenticateRequest: vi.fn() } }));

import { getDb } from "../db";
import { createLocalStorageDriver, StorageError } from "./storage";
import {
  canAccessStorageKey,
  createStorageProxyHandler,
  defaultStorageProxyDeps,
  registerStorageProxy,
  STORAGE_PROXY_ROUTES,
  type StorageProxyDeps,
} from "./storageProxy";

const docKey = "support-applications/12/1700000000000-هوية_ab12cd34.pdf";
/** المفتاح نفسه ببادئة مكبّرة: على نظام ملفات لا يميّز حالة الأحرف يشير إلى الملف ذاته. */
const upperPrefixKey = docKey.replace("support-applications/", "Support-Applications/");
const fontKey = "NotoNaskhArabic-Regular_6df7dd6c.ttf";
type TestUser = { id: number; roles: Role[] };
type TestOwner = {
  applicationId?: number;
  documentId?: number;
  applicantUserId: number;
  submittedByUserId?: number | null;
  state: string;
  deliberationStatus?: string | null;
  currentDecisionId?: number | null;
  document?: {
    visibility?: "staff" | "applicant";
    uploadState?: "staged" | "submitted" | null;
    documentType?: string;
    uploadedByUserId?: number;
  };
};
const applicant: TestUser = { id: 5, roles: ["applicant"] };
const otherApplicant: TestUser = { id: 9, roles: ["applicant"] };
const staff = (id: number, ...roles: Role[]): TestUser => ({ id, roles });
const researcher = staff(77, "researcher");
/** صفات مرفق رفعه المتقدم (5) نفسه: ما يعيده findDocumentOwner لكل صف حقيقي. */
const applicantUpload = {
  visibility: "applicant" as const,
  uploadState: null,
  documentType: "identity",
  uploadedByUserId: 5,
};

function harness(
  key: string,
  user: TestUser | null,
  ...ownerArg: [owner?: TestOwner | null | undefined, inPackage?: boolean]
) {
  const owner = ownerArg.length
    ? ownerArg[0]
    : {
        applicantUserId: 5,
        submittedByUserId: null,
        state: "submitted",
        document: applicantUpload,
      };
  const inPackage = ownerArg.length > 1 ? ownerArg[1] === true : false;
  const deps = {
    authenticate: vi.fn().mockResolvedValue(user),
    findDocumentOwner: vi.fn().mockResolvedValue(owner),
    getObject: vi.fn().mockResolvedValue({ type: "redirect", url: "https://signed.test/object" }),
    committeeDocumentVisible: vi.fn().mockResolvedValue(inPackage),
    logStaffAccess: vi.fn().mockResolvedValue(undefined),
  } satisfies StorageProxyDeps;
  const res = {
    statusCode: 200,
    headers: {} as Record<string, string>,
    body: undefined as unknown,
    redirectedTo: undefined as string | undefined,
    headersSent: false,
  } as Record<string, any>;
  res.set = vi.fn((name: string, value: string) => {
    res.headers[name] = value;
    return res;
  });
  res.status = vi.fn((code: number) => {
    res.statusCode = code;
    return res;
  });
  res.send = vi.fn((body: unknown) => {
    res.body = body;
    return res;
  });
  res.redirect = vi.fn((code: number, url: string) => {
    res.statusCode = code;
    res.redirectedTo = url;
    return res;
  });
  const req = { params: { 0: key }, headers: {} } as unknown as Request;
  return { deps, res, run: () => createStorageProxyHandler(deps)(req, res as unknown as Response) };
}

afterEach(() => vi.restoreAllMocks());

describe("وكيل التخزين وضبط الوصول إلى الوثائق", () => {
  it("يرفض غير الموثّق بـ401 دون طلب الكائن من التخزين", async () => {
    const h = harness(docKey, null);
    await h.run();
    expect(h.res.statusCode).toBe(401);
    expect(h.deps.getObject).not.toHaveBeenCalled();
    expect(h.deps.findDocumentOwner).not.toHaveBeenCalled();
  });

  it("يسمح لصاحب الطلب بوثيقته مع تحويل 307 وعدم التخزين المؤقت", async () => {
    const h = harness(docKey, applicant);
    await h.run();
    expect(h.deps.findDocumentOwner).toHaveBeenCalledWith(docKey);
    expect(h.deps.getObject).toHaveBeenCalledWith(docKey);
    expect(h.res.statusCode).toBe(307);
    expect(h.res.redirectedTo).toBe("https://signed.test/object");
    expect(h.res.headers["Cache-Control"]).toBe("no-store");
  });

  it("يمنع متقدمًا آخر من وثيقة ليست له بـ403", async () => {
    const h = harness(docKey, otherApplicant);
    await h.run();
    expect(h.res.statusCode).toBe(403);
    expect(h.deps.getObject).not.toHaveBeenCalled();
  });

  it("يتبع نطاق قراءة الطلب: الباحث وصاحب الاعتماد والمدقق ومن أدخله بالنيابة يفتحون المرفق، ومدير النظام والمالية لا (privacy-and-retention)", async () => {
    const submitted = {
      applicantUserId: 5,
      submittedByUserId: 40,
      state: "submitted",
      document: applicantUpload,
    };
    const allowed: Array<[string, TestUser]> = [
      ["researcher", researcher],
      ["approval_authority", staff(78, "approval_authority")],
      ["auditor", staff(79, "auditor")],
      ["proxy", staff(40, "proxy_applicant")],
    ];
    for (const [label, user] of allowed) {
      const h = harness(docKey, user, { applicationId: 12, documentId: 34, ...submitted });
      await h.run();
      expect([label, h.res.statusCode]).toEqual([label, 307]);
      // فتح الموظف يُسجَّل بنطاقه، وطرف الطلب (المدخل بالنيابة هنا) يفتح ما يخصه بلا سجل.
      if (label === "proxy") expect(h.deps.logStaffAccess).not.toHaveBeenCalled();
      else
        expect(h.deps.logStaffAccess).toHaveBeenCalledWith({
          applicationId: 12,
          documentId: 34,
          userId: user.id,
          scope: label === "researcher" ? "casework" : "all",
          allowed: true,
        });
    }
    const denied: Array<[string, TestUser]> = [
      ["system_admin", staff(80, "system_admin")],
      ["finance", staff(81, "finance")],
      ["proxy آخر", staff(41, "proxy_applicant")],
      ["system_admin + finance", staff(82, "system_admin", "finance")],
    ];
    for (const [label, user] of denied) {
      const h = harness(docKey, user, { applicationId: 12, documentId: 34, ...submitted });
      await h.run();
      expect([label, h.res.statusCode]).toEqual([label, 403]);
      expect(h.deps.getObject).not.toHaveBeenCalled();
      expect(h.deps.logStaffAccess).toHaveBeenCalledWith(
        expect.objectContaining({ userId: user.id, scope: "none", allowed: false })
      );
    }
  });

  it("عضو اللجنة ورئيسها لا يفتحان إلا مرفقًا في حزمة جولة هما في لقطتها (committeeDocumentVisible)، وفيما أُحيل إليها أو قُرر فيه فقط، وكل محاولة تُسجَّل", async () => {
    for (const role of ["committee_member", "committee_chair"] as Role[]) {
      // نطاق اللجنة بالمحاور لا بالحالة: المداولة ≠ not_required أو قرار حالي.
      for (const [deliberationStatus, currentDecisionId, inPackage, status] of [
        ["in_preparation", null, false, 403],
        ["concluded", null, false, 403],
        ["not_required", null, true, 403],
        ["in_preparation", null, true, 307],
        ["awaiting_vote", null, true, 307],
        ["needs_represent", null, true, 307],
        ["concluded", null, true, 307],
        ["not_required", 41, true, 307],
      ] as const) {
        const state = `${deliberationStatus}/${currentDecisionId ?? "-"}`;
        const h = harness(
          docKey,
          staff(83, role),
          {
            applicationId: 12,
            documentId: 34,
            applicantUserId: 5,
            submittedByUserId: null,
            state: "ready_for_committee",
            deliberationStatus,
            currentDecisionId,
            document: {
              documentType: "identity",
              visibility: "applicant",
              uploadState: null,
              uploadedByUserId: 5,
            },
          },
          inPackage
        );
        await h.run();
        expect([role, state, inPackage, h.res.statusCode]).toEqual([
          role,
          state,
          inPackage,
          status,
        ]);
        // قبل الإحالة وبلا قرار لا نطاق لجنة أصلًا: لا سؤال عن الحزمة، ومحاولة الفتح تُسجَّل مرفوضة بلا نطاق.
        const committeeScope = deliberationStatus !== "not_required" || currentDecisionId !== null;
        expect(h.deps.committeeDocumentVisible).toHaveBeenCalledTimes(committeeScope ? 1 : 0);
        if (committeeScope) {
          expect(h.deps.committeeDocumentVisible).toHaveBeenCalledWith({
            applicationId: 12,
            documentId: 34,
            userId: 83,
          });
        }
        expect(h.deps.logStaffAccess).toHaveBeenCalledWith({
          applicationId: 12,
          documentId: 34,
          userId: 83,
          scope: committeeScope ? "committee" : "none",
          allowed: status === 307,
        });
      }
    }
    // نوع المرفق وحده لا يفتح شيئًا: خارج الحزمة يُرفض ولو كان من نوع تعلنه النسخة.
    const outside = harness(
      docKey,
      staff(83, "committee_member"),
      {
        applicationId: 12,
        documentId: 34,
        applicantUserId: 5,
        state: "approved",
        deliberationStatus: "concluded",
        document: { documentType: "identity" },
      },
      false
    );
    await outside.run();
    expect(outside.res.statusCode).toBe(403);
    expect(outside.deps.getObject).not.toHaveBeenCalled();
    // الباحث لا يمر بنطاق اللجنة: لا سؤال ولا سجل.
    const studied = harness(
      docKey,
      researcher,
      {
        applicationId: 12,
        documentId: 34,
        applicantUserId: 5,
        state: "approved",
        document: { documentType: "identity" },
      },
      false
    );
    await studied.run();
    expect(studied.res.statusCode).toBe(307);
    expect(studied.deps.committeeDocumentVisible).not.toHaveBeenCalled();
  });

  it("مرفق الموظف لا يعود للمتقدم، والمرحلي لا يفتحه الموظف ويفتحه رافعه", async () => {
    const staffDoc = harness(docKey, applicant, {
      applicantUserId: 5,
      state: "submitted",
      document: { visibility: "staff", documentType: "identity", uploadedByUserId: 77 },
    });
    await staffDoc.run();
    expect(staffDoc.res.statusCode).toBe(403);
    const researcherSees = harness(docKey, researcher, {
      applicantUserId: 5,
      state: "submitted",
      document: { visibility: "staff", documentType: "identity", uploadedByUserId: 77 },
    });
    await researcherSees.run();
    expect(researcherSees.res.statusCode).toBe(307);
    const staged = {
      applicantUserId: 5,
      state: "awaiting_documents",
      document: {
        visibility: "applicant" as const,
        uploadState: "staged" as const,
        documentType: "identity",
        uploadedByUserId: 5,
      },
    };
    const stagedResearcher = harness(docKey, researcher, staged);
    await stagedResearcher.run();
    expect(stagedResearcher.res.statusCode).toBe(403);
    const stagedOwner = harness(docKey, applicant, staged);
    await stagedOwner.run();
    expect(stagedOwner.res.statusCode).toBe(307);
  });

  it("مرفق رفعه الباحث قبل مرحلة الدراسة بالرؤية الافتراضية applicant يرد 403 للمتقدم وللمدخل، وكذلك مرفق بلا رافع، ويفتحه الباحث", async () => {
    const legacy = {
      applicantUserId: 5,
      submittedByUserId: 40,
      state: "submitted",
      document: { ...applicantUpload, uploadedByUserId: 77 },
    };
    for (const [label, user, status] of [
      ["applicant", applicant, 403],
      ["proxy", staff(40, "proxy_applicant"), 403],
      ["researcher", researcher, 307],
    ] as const) {
      const h = harness(docKey, user, legacy);
      await h.run();
      expect([label, h.res.statusCode]).toEqual([label, status]);
      if (status === 403) expect(h.deps.getObject).not.toHaveBeenCalled();
    }
    const noUploader = harness(docKey, applicant, {
      applicantUserId: 5,
      state: "submitted",
      document: { visibility: "applicant", uploadState: null, documentType: "identity" },
    });
    await noUploader.run();
    expect(noUploader.res.statusCode).toBe(403);
    const proxyOwnUpload = harness(docKey, staff(40, "proxy_applicant"), {
      ...legacy,
      document: { ...applicantUpload, uploadedByUserId: 40 },
    });
    await proxyOwnUpload.run();
    expect(proxyOwnUpload.res.statusCode).toBe(307);
  });

  it("يعيد صفحة عربية قصيرة لـ403 لأن الرابط يُفتح في لسان جديد على الجوال", async () => {
    const h = harness(docKey, staff(80, "system_admin"));
    await h.run();
    expect(h.res.statusCode).toBe(403);
    expect(String(h.res.body)).toContain("لا تملك صلاحية فتح هذا المرفق");
    expect(String(h.res.body)).toContain('dir="rtl"');
    expect(String(h.res.body)).not.toContain("Forbidden");
  });

  it("يعيد 404 لمفتاح وثيقة لا يقابله صف في قاعدة البيانات", async () => {
    const h = harness("support-applications/99/unknown_00000000.pdf", researcher, null);
    await h.run();
    expect(h.res.statusCode).toBe(404);
    expect(h.deps.getObject).not.toHaveBeenCalled();
  });

  it("يغلق الوصول لوثائق الطلبات عند تعذر قاعدة البيانات", async () => {
    const h = harness(docKey, researcher, undefined);
    await h.run();
    expect(h.res.statusCode).toBe(503);
    expect(h.deps.getObject).not.toHaveBeenCalled();
  });

  it("يرفض افتراضيًا أي مفتاح لا يقابله صف وثيقة (ومنه خط PDF القديم) بـ404 حتى للموظف", async () => {
    for (const user of [otherApplicant, applicant, researcher]) {
      const h = harness(fontKey, user, null);
      await h.run();
      expect([user.id, h.res.statusCode]).toEqual([user.id, 404]);
      expect(h.deps.findDocumentOwner).toHaveBeenCalledWith(fontKey);
      expect(h.deps.getObject).not.toHaveBeenCalled();
    }
  });

  it("لا تتخطى البادئة المكبّرة (Support-Applications/) فحص الملكية: البحث بالمفتاح كما هو و404", async () => {
    for (const user of [otherApplicant, applicant]) {
      const h = harness(upperPrefixKey, user, null);
      await h.run();
      expect(h.deps.findDocumentOwner).toHaveBeenCalledWith(upperPrefixKey);
      expect([user.id, h.res.statusCode]).toEqual([user.id, 404]);
      expect(h.deps.getObject).not.toHaveBeenCalled();
    }
  });

  it("يرفض مفاتيح اجتياز المسار والمفاتيح المطلقة بـ400", async () => {
    for (const key of [
      "support-applications/../secrets.txt",
      "../etc/passwd",
      "/etc/passwd",
      "a/./b",
      String.raw`a\..\b`,
    ]) {
      const h = harness(key, researcher);
      await h.run();
      expect([key, h.res.statusCode]).toEqual([key, 400]);
      expect(h.deps.getObject).not.toHaveBeenCalled();
    }
  });

  it("قرار الوصول النقي يطابق القواعد", () => {
    expect(canAccessStorageKey({ key: docKey, user: null })).toMatchObject({
      allowed: false,
      status: 401,
    });
    expect(
      canAccessStorageKey({
        key: docKey,
        user: applicant,
        document: { applicantUserId: 5, state: "submitted", document: applicantUpload },
      })
    ).toEqual({ allowed: true });
    // صف بلا صفات المرفق (لا رافع ولا رؤية) يُرفض للمتقدم: الافتراض رفض.
    expect(
      canAccessStorageKey({
        key: docKey,
        user: applicant,
        document: { applicantUserId: 5, state: "submitted" },
      })
    ).toMatchObject({ allowed: false, status: 403 });
    expect(
      canAccessStorageKey({
        key: docKey,
        user: otherApplicant,
        document: { applicantUserId: 5, state: "submitted" },
      })
    ).toMatchObject({ status: 403 });
    expect(canAccessStorageKey({ key: docKey, user: applicant, document: null })).toMatchObject({
      status: 404,
    });
    expect(canAccessStorageKey({ key: fontKey, user: otherApplicant })).toMatchObject({
      allowed: false,
      status: 404,
    });
    expect(
      canAccessStorageKey({ key: upperPrefixKey, user: otherApplicant, document: null })
    ).toMatchObject({ allowed: false, status: 404 });
    expect(
      canAccessStorageKey({ key: fontKey, user: otherApplicant, documentLookupAvailable: false })
    ).toMatchObject({ status: 503 });
    expect(canAccessStorageKey({ key: "x/../y", user: null })).toMatchObject({ status: 400 });
    expect(canAccessStorageKey({ key: "x/../y", user: applicant })).toMatchObject({ status: 400 });
  });

  it("يعيد 404 حين يُسمح بالوصول لكن الكائن غير موجود في التخزين", async () => {
    const h = harness(docKey, applicant);
    h.deps.getObject.mockResolvedValue(null);
    await h.run();
    expect(h.res.statusCode).toBe(404);
  });

  it("يحوّل أخطاء المحرك إلى رموز واضحة: إعداد ناقص 500، وفشل الخدمة 502، ومفتاح خارج المجلد 400", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    for (const [error, status] of [
      [new StorageError("إعداد S3 ناقص", "not_configured"), 500],
      [new StorageError("تعذر", "backend"), 502],
      [new StorageError("خارج المجلد", "invalid_key"), 400],
      [new Error("boom"), 502],
    ] as const) {
      const h = harness(docKey, applicant);
      h.deps.getObject.mockRejectedValue(error);
      await h.run();
      expect([error.message, h.res.statusCode]).toEqual([error.message, status]);
    }
  });

  it("يسجّل مسار /files/* وحده بالمعالج", () => {
    const routes: Array<[string, unknown]> = [];
    registerStorageProxy(
      { get: (route: string, handler: unknown) => routes.push([route, handler]) } as never,
      harness(fontKey, applicant).deps
    );
    expect(routes.map(([route]) => route)).toEqual(["/files/*"]);
    expect(STORAGE_PROXY_ROUTES).toEqual(["/files/*"]);
  });

  it("بحث الوثيقة الافتراضي يفرض المطابقة التامة رغم ترتيب MySQL غير المميّز لحالة الأحرف، ويحمل صفات المرفق ومعرّفيه", async () => {
    const row = (patch: Record<string, unknown>) => ({
      documentId: 1,
      applicationId: 2,
      applicantUserId: 9,
      submittedByUserId: null,
      state: "submitted",
      storageKey: upperPrefixKey,
      visibility: "applicant",
      uploadState: null,
      documentType: "identity",
      uploadedByUserId: 9,
      ...patch,
    });
    const rows = [
      row({}),
      row({
        documentId: 7,
        applicationId: 8,
        applicantUserId: 5,
        submittedByUserId: 40,
        state: "ready_for_committee",
        storageKey: docKey,
        uploadedByUserId: 40,
      }),
    ];
    const query = {
      from: () => query,
      innerJoin: () => query,
      leftJoin: () => query,
      where: async () => rows,
    };
    vi.mocked(getDb).mockResolvedValue({ select: () => query } as never);
    expect(await defaultStorageProxyDeps.findDocumentOwner(docKey)).toEqual({
      applicationId: 8,
      documentId: 7,
      applicantUserId: 5,
      submittedByUserId: 40,
      state: "ready_for_committee",
      document: {
        visibility: "applicant",
        uploadState: null,
        documentType: "identity",
        uploadedByUserId: 40,
      },
    });
    expect(await defaultStorageProxyDeps.findDocumentOwner(upperPrefixKey)).toMatchObject({
      applicationId: 2,
      documentId: 1,
      applicantUserId: 9,
      submittedByUserId: null,
      state: "submitted",
    });
    rows.splice(0, 1);
    expect(await defaultStorageProxyDeps.findDocumentOwner(upperPrefixKey)).toBeNull();
    vi.mocked(getDb).mockResolvedValue(undefined as never);
    expect(await defaultStorageProxyDeps.findDocumentOwner(docKey)).toBeUndefined();
  });
});

describe("وكيل التخزين مع المحرك المحلي عبر خادم HTTP حقيقي", () => {
  let root: string;
  let server: Server;
  let base: string;
  let driver: ReturnType<typeof createLocalStorageDriver>;
  const user = { current: applicant as TestUser | null };
  const owners = new Map<string, TestOwner>();

  beforeAll(async () => {
    root = await mkdtemp(path.join(tmpdir(), "storage-proxy-"));
    driver = createLocalStorageDriver(root);
    const app = express();
    registerStorageProxy(app, {
      authenticate: async () => user.current,
      findDocumentOwner: async key => owners.get(key) ?? null,
      getObject: key => driver.get(key),
    });
    server = createServer(app);
    await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    await driver.put(docKey, Buffer.from("%PDF-1.4 وثيقة"), "application/pdf");
    owners.set(docKey, {
      applicantUserId: applicant.id,
      state: "submitted",
      document: applicantUpload,
    });
    await driver.put(
      "generated/page_ab12cd34.html",
      Buffer.from("<script>alert(1)</script>"),
      "text/html"
    );
    await driver.put(fontKey, Buffer.from("ttf"), "font/ttf");
    // صفوف وثائق مسجلة لاختبار ما يفعله المحرك نفسه بعد اجتياز فحص الوصول.
    for (const key of ["generated/page_ab12cd34.html", "generated/page_ab12cd34.html.meta.json"])
      owners.set(key, {
        applicantUserId: applicant.id,
        state: "submitted",
        document: applicantUpload,
      });
  });

  afterAll(async () => {
    await new Promise(resolve => server.close(resolve));
    await rm(root, { recursive: true, force: true });
  });

  it("يبث الملف المخزّن بنوعه وطوله واسمه العربي ودون تخزين مؤقت، عبر /files", async () => {
    user.current = applicant;
    const response = await fetch(`${base}/files/${encodeURI(docKey)}`, { redirect: "manual" });
    expect(response.status).toBe(200);
    const body = Buffer.from(await response.arrayBuffer());
    expect(body.toString("utf8")).toBe("%PDF-1.4 وثيقة");
    expect(response.headers.get("content-type")).toBe("application/pdf");
    expect(response.headers.get("content-length")).toBe(String(body.length));
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(response.headers.get("x-content-type-options")).toBe("nosniff");
    const disposition = response.headers.get("content-disposition") ?? "";
    expect(disposition.startsWith("inline;")).toBe(true);
    expect(disposition).toContain(
      `filename*=UTF-8''${encodeURIComponent("1700000000000-هوية_ab12cd34.pdf")}`
    );
  });

  it("يطبّق قواعد الوصول نفسها قبل قراءة الملف المحلي", async () => {
    user.current = otherApplicant;
    expect((await fetch(`${base}/files/${encodeURI(docKey)}`)).status).toBe(403);
    user.current = null;
    expect((await fetch(`${base}/files/${encodeURI(docKey)}`)).status).toBe(401);
    user.current = applicant;
    expect((await fetch(`${base}/files/support-applications/..%2F..%2Fetc`)).status).toBe(400);
    expect((await fetch(`${base}/files/notes/missing_00000000.txt`)).status).toBe(404);
  });

  it("يرد 404 على البادئة المكبّرة حتى حين يقرأ نظام الملفات المفتاح نفسه، وعلى أي ملف بلا صف وثيقة", async () => {
    // على ويندوز وmacOS يجد المحرك الملف بالمفتاح المكبّر (شرط الهجوم)؛ على لينكس لا يجده، والنتيجة المطلوبة 404 في الحالتين.
    if (process.platform === "win32")
      expect(await driver.get(upperPrefixKey)).toMatchObject({ type: "file" });
    for (const current of [otherApplicant, applicant, researcher]) {
      user.current = current;
      const response = await fetch(`${base}/files/${encodeURI(upperPrefixKey)}`);
      expect([current.id, response.status]).toEqual([current.id, 404]);
      expect(await response.text()).not.toContain("%PDF");
      expect((await fetch(`${base}/files/${fontKey}`)).status).toBe(404);
    }
  });

  it("لا يقدّم ملف البيانات الوصفية ولا ينفّذ HTML على أصل المنصة", async () => {
    user.current = applicant;
    expect((await fetch(`${base}/files/generated/page_ab12cd34.html.meta.json`)).status).toBe(404);
    const html = await fetch(`${base}/files/generated/page_ab12cd34.html`);
    expect(html.status).toBe(200);
    expect(html.headers.get("content-type")).toContain("text/html");
    expect(html.headers.get("content-disposition")?.startsWith("attachment;")).toBe(true);
    expect(html.headers.get("x-content-type-options")).toBe("nosniff");
  });

  it("يرد 502 دون إسقاط الاتصال إن تعذّر فتح الملف بعد السماح", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    const app = express();
    registerStorageProxy(app, {
      authenticate: async () => applicant,
      findDocumentOwner: async () => ({
        applicantUserId: applicant.id,
        state: "submitted",
        document: applicantUpload,
      }),
      getObject: async () => ({
        type: "file",
        contentType: "application/pdf",
        size: 10,
        open: () => createReadStream(path.join(root, "vanished.pdf")),
      }),
    });
    const local = createServer(app);
    await new Promise<void>(resolve => local.listen(0, "127.0.0.1", resolve));
    try {
      const response = await fetch(
        `http://127.0.0.1:${(local.address() as AddressInfo).port}/files/notes/vanished_00000000.pdf`
      );
      expect(response.status).toBe(502);
      expect(response.headers.get("content-disposition")).toBeNull();
    } finally {
      await new Promise(resolve => local.close(resolve));
    }
  });
});
