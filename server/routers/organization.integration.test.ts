/**
 * اختبار تكاملي على MySQL حقيقية: مصطلحات المؤسسة طبقة قاعدة بيانات فوق config/organization.json.
 *  - organization.updateTerms بـ organization.manage وحدها (مسؤول السياسة افتراضيًا)، بمفتاح منع تكرار وتدقيق.
 *  - organization.profile يعكس التحديث فورًا بلا إعادة تشغيل، والصفحة المحقونة (serveStatic بالمصدر الافتراضي) كذلك.
 *  - مصطلحات غير صالحة (لاتينية، دور مجهول، حقل زائد) تُرفض، وصف DB فاسد يُتجاهل فلا يكسر الهوية.
 */
import express from "express";
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { afterEach, beforeEach, expect, it } from "vitest";
import type { Role } from "@shared/permissions";
import { organizationSettings, systemAuditEvents } from "../../drizzle/schema";
import type { TrpcContext } from "../_core/context";
import {
  getEffectiveOrganizationProfile,
  getOrganizationProfile,
  invalidateOrganizationTermsCache,
} from "../_core/organization";
import { serveStatic } from "../_core/vite";
import { describeWithMysql, useTestDatabase, type MiniSeed } from "../test/db";
import { organizationRouter } from "./organization";

const context = (id: number | null, roles: Role[]): TrpcContext => ({
  user:
    id === null
      ? null
      : {
          id,
          openId: `org-${id}`,
          name: `مستخدم ${id}`,
          email: null,
          loginMethod: "test",
          role: "staff",
          roles,
          createdAt: new Date(),
          updatedAt: new Date(),
          lastSignedIn: new Date(),
        },
  req: { protocol: "https", headers: {} } as TrpcContext["req"],
  res: { clearCookie: () => undefined } as unknown as TrpcContext["res"],
});
const root = path.resolve(import.meta.dirname, "../..");
let httpServer: Server | null = null;

describeWithMysql("مصطلحات المؤسسة", () => {
  const database = useTestDatabase();
  let seed: MiniSeed;
  const as = (role: Role, id: number) => organizationRouter.createCaller(context(id, [role]));
  const officer = () => as("policy_officer", seed.users.policy_officer);
  const guest = () => organizationRouter.createCaller(context(null, []));
  const rows = () => database.db.select().from(organizationSettings);
  const auditRows = () =>
    database.db
      .select()
      .from(systemAuditEvents)
      .where(eq(systemAuditEvents.eventType, "organization_terms_updated"));

  beforeEach(async () => {
    await database.reset();
    seed = await database.seed();
    invalidateOrganizationTermsCache();
  });
  afterEach(async () => {
    await new Promise<void>(resolve =>
      httpServer ? httpServer.close(() => resolve()) : resolve()
    );
    httpServer = null;
  });

  it("بلا صف في القاعدة: الهوية من الملف كما هي وبلا terms", async () => {
    const profile = await guest().profile();
    expect(profile.nameAr).toBe(getOrganizationProfile().nameAr);
    expect("terms" in profile).toBe(false);
  });

  it("الصلاحية: مسؤول السياسة يحدّث، وغيره (باحث، مدقق، مدير نظام، صاحب اعتماد، زائر) ممنوع", async () => {
    const input = { terms: { committeeAr: "المجلس" }, idempotencyKey: randomUUID() };
    for (const role of ["researcher", "auditor", "system_admin", "approval_authority"] as const) {
      await expect(
        as(role, seed.users[role]).updateTerms({ ...input, idempotencyKey: randomUUID() }),
        role
      ).rejects.toMatchObject({ code: "FORBIDDEN" });
    }
    await expect(guest().updateTerms(input)).rejects.toMatchObject({ code: "UNAUTHORIZED" });
    expect(await rows()).toHaveLength(0);
    await officer().updateTerms(input);
    expect(await rows()).toHaveLength(1);
  });

  it("التحديث يظهر في organization.profile فورًا (بلا إعادة تشغيل) ويُدمج فوق الملف، ويُسجَّل في التدقيق", async () => {
    await guest().profile(); // يسخّن الذاكرة المؤقتة قبل التحديث
    const result = await officer().updateTerms({
      terms: { roles: { committee_member: "عضو المجلس" }, committeeAr: "المجلس" },
      idempotencyKey: randomUUID(),
    });
    expect(result.terms).toEqual({
      roles: { committee_member: "عضو المجلس" },
      committeeAr: "المجلس",
    });
    const profile = await guest().profile();
    expect(profile.terms).toEqual(result.terms);
    expect(profile.nameAr).toBe(getOrganizationProfile().nameAr);
    const [row] = await rows();
    expect(row.id).toBe(1);
    expect(row.updatedByUserId).toBe(seed.users.policy_officer);
    const events = await auditRows();
    expect(events).toHaveLength(1);
    expect(events[0].actorUserId).toBe(seed.users.policy_officer);
    expect(events[0].message).not.toMatch(/[A-Za-z]/);
    // تحديث ثانٍ بمفتاح جديد يستبدل الصف نفسه (id=1) لا يضيف صفًا
    await officer().updateTerms({ terms: { committeeAr: "الهيئة" }, idempotencyKey: randomUUID() });
    expect(await rows()).toHaveLength(1);
    expect((await guest().profile()).terms).toEqual({ committeeAr: "الهيئة" });
  });

  it("تكرار المفتاح بالمدخل نفسه يعيد النتيجة بلا كتابة ثانية، وبمدخل مختلف CONFLICT", async () => {
    const key = randomUUID();
    const first = await officer().updateTerms({
      terms: { committeeAr: "المجلس" },
      idempotencyKey: key,
    });
    const again = await officer().updateTerms({
      terms: { committeeAr: "المجلس" },
      idempotencyKey: key,
    });
    expect(again).toMatchObject({ terms: first.terms, replayed: true });
    expect(await auditRows()).toHaveLength(1);
    await expect(
      officer().updateTerms({ terms: { committeeAr: "لجنة أخرى" }, idempotencyKey: key })
    ).rejects.toMatchObject({ code: "CONFLICT" });
  });

  it("تعديلان متزامنان بالمفتاح والمدخل نفسيهما يتسلسلان بلا جمود: واحد يُطبَّق والآخر إعادة، وحدث تدقيق واحد للطلب (مع التهيئة اثنان)", async () => {
    await officer().updateTerms({
      terms: { committeeAr: "لجنة أولى" },
      idempotencyKey: randomUUID(),
    }); // الصف موجود فيصطدم الإدراج بمفتاح مكرر
    const input = { terms: { committeeAr: "المجلس" }, idempotencyKey: randomUUID() };
    const results = await Promise.all([officer().updateTerms(input), officer().updateTerms(input)]);
    expect(results.filter(r => "replayed" in r && r.replayed)).toHaveLength(1);
    expect(results.every(r => r.terms.committeeAr === "المجلس")).toBe(true);
    expect(await auditRows()).toHaveLength(2);
    expect(await rows()).toHaveLength(1);
  });

  it("تعديلان متزامنان بمفتاحين مختلفين ينجحان معًا وبحدثي تدقيق بعد التهيئة", async () => {
    await officer().updateTerms({
      terms: { committeeAr: "لجنة أولى" },
      idempotencyKey: randomUUID(),
    });
    await Promise.all([
      officer().updateTerms({ terms: { committeeAr: "المجلس" }, idempotencyKey: randomUUID() }),
      officer().updateTerms({ terms: { committeeAr: "الهيئة" }, idempotencyKey: randomUUID() }),
    ]);
    expect(await auditRows()).toHaveLength(3);
    expect(await rows()).toHaveLength(1);
  });

  it("المدخلات غير الصالحة تُرفض: لاتينية، دور مجهول، حقل زائد، تسمية التصويت الملغاة، مفتاح ليس uuid", async () => {
    const attempts: unknown[] = [
      { terms: { committeeAr: "Board" }, idempotencyKey: randomUUID() },
      // أُلغيت «تسمية التصويت» فلا تُقبل ولو بالعربية.
      { terms: { voteAr: "تصويت المجلس" }, idempotencyKey: randomUUID() },
      { terms: { roles: { ceo: "المدير" } }, idempotencyKey: randomUUID() },
      { terms: { nameAr: "اسم" }, idempotencyKey: randomUUID() },
      { terms: { committeeAr: "المجلس" }, idempotencyKey: "not-a-uuid" },
    ];
    for (const attempt of attempts)
      await expect(
        officer().updateTerms(attempt as Parameters<ReturnType<typeof officer>["updateTerms"]>[0])
      ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect(await rows()).toHaveLength(0);
  });

  it("صف فاسد في القاعدة (كُتب خارج الخادم) يُتجاهل فتبقى الهوية من الملف ولا ينكسر شيء", async () => {
    await database.db
      .insert(organizationSettings)
      .values({ id: 1, terms: { committeeAr: "Latin text" } });
    invalidateOrganizationTermsCache();
    const profile = await getEffectiveOrganizationProfile();
    expect(profile.nameAr).toBe(getOrganizationProfile().nameAr);
    expect(profile.terms).toBeUndefined();
  });

  it("صف حُفظ قبل إلغاء «تسمية التصويت» يبقى صالحًا: يُتجاهل voteAr ويظهر اسم اللجنة", async () => {
    await database.db
      .insert(organizationSettings)
      .values({ id: 1, terms: { committeeAr: "المجلس", voteAr: "تصويت المجلس" } });
    invalidateOrganizationTermsCache();
    expect((await guest().profile()).terms).toEqual({ committeeAr: "المجلس" });
  });

  it("الصفحة المحقونة (المصدر الافتراضي لـ serveStatic) تعكس التحديث بلا إعادة تشغيل", async () => {
    const dist = mkdtempSync(path.join(tmpdir(), "dist-org-terms-"));
    mkdirSync(path.join(dist, "assets"));
    writeFileSync(
      path.join(dist, "index.html"),
      readFileSync(path.join(root, "client/index.html"), "utf8"),
      "utf8"
    );
    writeFileSync(
      path.join(dist, "manifest.webmanifest"),
      readFileSync(path.join(root, "client/public/manifest.webmanifest"), "utf8"),
      "utf8"
    );
    const app = express();
    serveStatic(app, dist);
    httpServer = createServer(app);
    await new Promise<void>(resolve => httpServer!.listen(0, "127.0.0.1", resolve));
    const base = `http://127.0.0.1:${(httpServer.address() as AddressInfo).port}`;
    const injected = async () => {
      const html = await (await fetch(`${base}/`)).text();
      return JSON.parse(
        /<script id="org-profile" type="application\/json">([\s\S]*?)<\/script>/.exec(html)![1]
      ) as { terms?: { committeeAr?: string } };
    };
    expect((await injected()).terms).toBeUndefined();
    await officer().updateTerms({ terms: { committeeAr: "المجلس" }, idempotencyKey: randomUUID() });
    expect((await injected()).terms).toEqual({ committeeAr: "المجلس" });
  });
});
