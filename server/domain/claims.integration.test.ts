/**
 * المطالبات المكررة على MySQL 8 حقيقية عبر casework
 *  - registerClaim: بصمة مرجع الفاتورة لكل طلب مرة واحدة، ورابط flagged واحد (A < B) لكل طلب آخر بالبصمة نفسها. ربط وتنبيه فقط:
 *    لا خصم ولا حظر ولا تغيير مبلغ أو حالة، ولا dataRevision.
 *  - reviewClaim: مرة واحدة من flagged، والتكرار بقيمة أخرى CONFLICT، والرابط يخص الطلب (IDOR)، والفاعل ليس طرفًا في أي من الطلبين.
 *  - casework.claims: بلا مورّد ولا رقم ولا بيانات الطلب الآخر عدا رقم مرجعه.
 */
import { randomBytes, randomUUID } from "node:crypto";
import { and, asc, eq, or } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, expect, it, vi } from "vitest";
import {
  activeSupportTypePolicies,
  applicationBenefitProposals,
  applicationEvents,
  claimFingerprints,
  claimLinks,
  criteriaPolicies,
  criteriaPolicyVersions,
  supportApplications,
  supportTypes,
} from "../../drizzle/schema";
import type { Role } from "@shared/permissions";
import { CLAIM_DUPLICATE_NOTICE_AR } from "@shared/presentationLabels";
import { describeWithMysql, useTestDatabase, type MiniSeed } from "../test/db";
import { contextFor } from "../routers/applicationFlow.contexts.support";
import { appRouter } from "../routers";
import { workflowCauseOf } from "../workflow/contract";

const storage = vi.hoisted(() => ({
  storagePut: vi.fn(async (relKey: string) => ({ key: relKey, url: `/files/${relKey}` })),
}));
vi.mock("../storage", () => storage);
vi.setConfig({ testTimeout: 120_000 });

const key = () => randomUUID();
const NOTE = "راجعت الفاتورتين وتبيّن أنهما المرجع نفسه.";

describeWithMysql(
  "المطالبات المكررة ربط وتنبيه فقط (income-government-support) على MySQL حقيقية",
  () => {
    const t = useTestDatabase();
    let seed: MiniSeed;
    const casework = (id: number, roles: Role[]) =>
      appRouter.createCaller(contextFor(id, roles)).casework;
    const researcher = () => casework(seed.users.researcher, ["researcher"]);
    const researcher2 = () => casework(seed.users.researcher2, ["researcher"]);

    beforeAll(() => {
      if (!process.env.DATA_ENCRYPTION_KEY)
        vi.stubEnv("DATA_ENCRYPTION_KEY", randomBytes(32).toString("base64"));
    });
    afterAll(() => vi.unstubAllEnvs());
    beforeEach(async () => {
      await t.reset();
      seed = await t.seed();
    });

    /** منتج ثانٍ بنسخة منشورة نشطة (نسخة البذرة نفسها)، فطلبان «لمنتجين». */
    async function secondProduct(name: string) {
      const tag = randomUUID().slice(0, 6);
      const typeId = Number(
        (
          await t.db
            .insert(supportTypes)
            .values({ code: `w4_${tag}`, name, description: "منتج اختبار ثانٍ" })
        )[0].insertId
      );
      const policyId = Number(
        (
          await t.db
            .insert(criteriaPolicies)
            .values({ supportTypeId: typeId, name: `سياسة ${name}` })
        )[0].insertId
      );
      const [base] = await t.db
        .select()
        .from(criteriaPolicyVersions)
        .where(eq(criteriaPolicyVersions.id, seed.policyVersionId));
      const {
        id: _id,
        policyId: _policy,
        createdAt: _created,
        updatedAt: _updated,
        ...copy
      } = base;
      const versionId = Number(
        (await t.db.insert(criteriaPolicyVersions).values({ ...copy, policyId }))[0].insertId
      );
      await t.db.insert(activeSupportTypePolicies).values({
        supportTypeId: typeId,
        policyVersionId: versionId,
        activatedByUserId: seed.users.approval_authority,
      });
      return { typeId, versionId };
    }
    async function studiedApp(
      product: { typeId: number; versionId: number } | null = null,
      overrides: Partial<typeof supportApplications.$inferInsert> = {}
    ) {
      const since = new Date(Date.now() - 60_000);
      const created = await t.db.insert(supportApplications).values({
        referenceCode: `CL-${randomUUID().slice(0, 8)}`,
        applicantUserId: seed.users.applicant,
        supportTypeId: product?.typeId ?? seed.supportTypeId,
        selectedPolicyVersionId: product?.versionId ?? seed.policyVersionId,
        applicantData: { fullName: "متقدم", monthlyIncome: 2500 },
        requestStatus: "submitted",
        verificationStatus: "in_progress",
        state: "under_review",
        submittedAt: since,
        ...overrides,
      });
      return Number(created[0].insertId);
    }
    const appRow = async (id: number) =>
      (await t.db.select().from(supportApplications).where(eq(supportApplications.id, id)))[0];
    const linksOf = (id: number) =>
      t.db
        .select()
        .from(claimLinks)
        .where(or(eq(claimLinks.applicationIdA, id), eq(claimLinks.applicationIdB, id)))
        .orderBy(asc(claimLinks.id));
    const register = (
      applicationId: number,
      values: Record<string, unknown> = {},
      caller = researcher()
    ) =>
      caller.registerClaim({
        applicationId,
        kind: "invoice",
        supplier: "مؤسسة الأمل",
        invoiceNumber: "INV-0012",
        amount: 1500,
        invoiceDate: "2026-09-01",
        idempotencyKey: key(),
        ...values,
      } as never);
    const failure = async (promise: Promise<unknown>) => {
      const error = await promise.then(
        () => null,
        caught => caught
      );
      expect(error, "يُتوقع رفض").not.toBeNull();
      return {
        code: (error as { code?: string }).code,
        message: (error as Error).message,
        stops: workflowCauseOf(error)?.stops,
      };
    };
    /** ما لا يجوز أن يغيّره تسجيل المطالبة أو مراجعتها: الحالة والمحاور وdataRevision والاقتراحات. */
    const untouched = async (id: number) => {
      const row = await appRow(id);
      const proposals = await t.db
        .select({ id: applicationBenefitProposals.id })
        .from(applicationBenefitProposals)
        .where(eq(applicationBenefitProposals.applicationId, id));
      return {
        state: row.state,
        stateVersion: row.stateVersion,
        dataRevision: row.dataRevision,
        grantStatus: row.grantStatus,
        requestStatus: row.requestStatus,
        proposals: proposals.length,
      };
    };

    it("الفاتورة نفسها في طلبين لمنتجين: رابط flagged واحد (A < B)، وتنبيه في الطلبين برقم المرجع وحده، ولا تتغير حالة ولا dataRevision", async () => {
      const product = await secondProduct("ترميم");
      const a = await studiedApp();
      const b = await studiedApp(product);
      const before = { a: await untouched(a), b: await untouched(b) };
      const first = await register(a);
      expect(first).toEqual({ fingerprintId: expect.any(Number), duplicate: false, links: [] });
      // المورّد والرقم بشكل آخر (التطبيع)، والمرجع نفسه.
      const second = await register(b, { supplier: "موسسه الامل", invoiceNumber: "inv 0012" });
      const links = await linksOf(a);
      expect(links).toHaveLength(1);
      expect(links[0]).toMatchObject({
        applicationIdA: Math.min(a, b),
        applicationIdB: Math.max(a, b),
        status: "flagged",
        reviewedByUserId: null,
      });
      expect(second).toEqual({
        fingerprintId: expect.any(Number),
        duplicate: true,
        links: [{ id: links[0].id, otherReferenceCode: (await appRow(a)).referenceCode }],
      });
      // تكرار التسجيل في الطلب نفسه يعيد البصمة القائمة، ولا رابط ثانٍ.
      expect(await register(b)).toMatchObject({
        fingerprintId: second.fingerprintId,
        duplicate: true,
      });
      expect(await linksOf(b)).toHaveLength(1);
      expect(
        await t.db.select().from(claimFingerprints).where(eq(claimFingerprints.applicationId, b))
      ).toHaveLength(1);
      // التنبيه في الطلبين برقم مرجع الآخر وحده، وبلا مورّد ولا رقم ولا بصمة.
      for (const [id, other] of [
        [a, b],
        [b, a],
      ]) {
        const view = await researcher().claims({ applicationId: id });
        expect(view.links).toEqual([
          {
            id: links[0].id,
            status: "flagged",
            otherReferenceCode: (await appRow(other)).referenceCode,
            createdAt: expect.any(Date),
            reviewedAt: null,
            note: null,
          },
        ]);
        expect(view.fingerprints).toEqual([
          { id: expect.any(Number), itemId: null, kind: "invoice", createdAt: expect.any(Date) },
        ]);
        for (const secret of [
          "الامل",
          "الأمل",
          "0012",
          "fingerprintHash",
          links[0].fingerprintHash,
        ])
          expect(JSON.stringify(view)).not.toContain(secret);
      }
      // لا أثر مالي ولا حالة، وحدث claim_registered بلا مورّد ولا رقم، ونص التنبيه المعتمد.
      expect({ a: await untouched(a), b: await untouched(b) }).toEqual(before);
      const events = await t.db
        .select()
        .from(applicationEvents)
        .where(
          and(
            eq(applicationEvents.applicationId, b),
            eq(applicationEvents.eventType, "claim_registered")
          )
        );
      expect(events[0].message).toContain(CLAIM_DUPLICATE_NOTICE_AR);
      for (const event of events) {
        expect(event.message).not.toMatch(/[A-Za-z]/);
        for (const secret of ["الامل", "0012", links[0].fingerprintHash])
          expect(JSON.stringify(event)).not.toContain(secret);
      }
    });

    it("بالتزامن: باحثان يسجلان المرجع نفسه في طلبين في اللحظة نفسها: رابط flagged واحد، ونتيجة واحدة بتطابق، في كل جولة", async () => {
      for (let round = 0; round < 4; round += 1) {
        const a = await studiedApp();
        const b = await studiedApp();
        const values = { invoiceNumber: `INV-R${round}` };
        const results = await Promise.all([
          register(a, values),
          register(b, values, researcher2()),
        ]);
        const links = await linksOf(a);
        expect(links, `الجولة ${round}`).toHaveLength(1);
        expect(links[0]).toMatchObject({
          applicationIdA: Math.min(a, b),
          applicationIdB: Math.max(a, b),
          status: "flagged",
        });
        expect(
          results.filter(result => result.duplicate),
          `الجولة ${round}`
        ).toHaveLength(1);
        expect(
          await t.db
            .select({ id: claimFingerprints.id })
            .from(claimFingerprints)
            .where(
              or(eq(claimFingerprints.applicationId, a), eq(claimFingerprints.applicationId, b))
            )
        ).toHaveLength(2);
      }
    });

    it("فاتورة في طلب علاج وعرض سعر بالمرجع نفسه في طلب دين: رابط، ثم reviewClaim(confirmed_duplicate) مرة واحدة بلا خصم", async () => {
      const debtProduct = await secondProduct("ديون");
      const medical = await studiedApp();
      const debt = await studiedApp(debtProduct);
      await register(medical, { kind: "invoice" });
      const registered = await register(debt, { kind: "quote" });
      expect(registered.duplicate).toBe(true);
      const [link] = registered.links;
      const before = { medical: await untouched(medical), debt: await untouched(debt) };
      const reviewed = await researcher2().reviewClaim({
        applicationId: debt,
        claimLinkId: link.id,
        status: "confirmed_duplicate",
        note: NOTE,
        idempotencyKey: key(),
      });
      expect(reviewed).toEqual({ claimLinkId: link.id, status: "confirmed_duplicate" });
      expect((await linksOf(debt))[0]).toMatchObject({
        status: "confirmed_duplicate",
        reviewedByUserId: seed.users.researcher2,
        note: NOTE,
        reviewedAt: expect.any(Date),
      });
      expect({ medical: await untouched(medical), debt: await untouched(debt) }).toEqual(before);
      // مرة واحدة: القيمة نفسها تعيد النتيجة، وغيرها CONFLICT (ولو من الطلب الآخر).
      expect(
        await researcher2().reviewClaim({
          applicationId: medical,
          claimLinkId: link.id,
          status: "confirmed_duplicate",
          note: NOTE,
          idempotencyKey: key(),
        })
      ).toEqual(reviewed);
      expect(
        await failure(
          researcher().reviewClaim({
            applicationId: medical,
            claimLinkId: link.id,
            status: "dismissed",
            note: "ليست الفاتورة نفسها بعد المراجعة.",
            idempotencyKey: key(),
          })
        )
      ).toMatchObject({ code: "CONFLICT" });
      expect((await researcher().claims({ applicationId: medical })).links[0]).toMatchObject({
        status: "confirmed_duplicate",
        note: NOTE,
      });
    });

    it("IDOR وفصل الواجبات: رابط لا يخص الطلب FORBIDDEN، وبند طلب آخر FORBIDDEN، والطرف في الطلب الآخر لا يراجع، ومنع التكرار", async () => {
      const a = await studiedApp();
      const b = await studiedApp(null, { submittedByUserId: seed.users.researcher2 });
      const c = await studiedApp();
      await register(a);
      const { links } = await register(b);
      expect(
        await failure(
          researcher().reviewClaim({
            applicationId: c,
            claimLinkId: links[0].id,
            status: "dismissed",
            note: NOTE,
            idempotencyKey: key(),
          })
        )
      ).toMatchObject({ code: "FORBIDDEN" });
      expect(
        await failure(
          researcher().reviewClaim({
            applicationId: a,
            claimLinkId: 99_999_999,
            status: "dismissed",
            note: NOTE,
            idempotencyKey: key(),
          })
        )
      ).toMatchObject({ code: "FORBIDDEN" });
      // researcher2 أدخل الطلب b بالنيابة: طرف فيه، فلا يراجع رابطه ولو من الطلب a (القاعدة 1).
      expect(
        await failure(
          researcher2().reviewClaim({
            applicationId: a,
            claimLinkId: links[0].id,
            status: "dismissed",
            note: NOTE,
            idempotencyKey: key(),
          })
        )
      ).toMatchObject({ code: "FORBIDDEN" });
      const item = await researcher().upsertItem({
        applicationId: c,
        itemType: "medical_service",
        description: "جلسات علاج طبيعي",
        quotedAmount: 4000,
        idempotencyKey: key(),
      });
      expect(
        await failure(register(a, { itemId: item.itemId, invoiceNumber: "X-2" }))
      ).toMatchObject({ code: "FORBIDDEN" });
      const own = await register(c, { itemId: item.itemId, invoiceNumber: "X-3" });
      expect((await researcher().claims({ applicationId: c })).fingerprints).toEqual([
        {
          id: own.fingerprintId,
          itemId: item.itemId,
          kind: "invoice",
          createdAt: expect.any(Date),
        },
      ]);
      // منع التكرار: المفتاح نفسه بالمدخل نفسه نتيجة محفوظة، وبمدخل آخر CONFLICT.
      const idempotencyKey = key();
      const once = await register(c, { invoiceNumber: "X-4", idempotencyKey });
      expect(await register(c, { invoiceNumber: "X-4", idempotencyKey })).toEqual(once);
      expect(await failure(register(c, { invoiceNumber: "X-5", idempotencyKey }))).toMatchObject({
        code: "CONFLICT",
        stops: ["idempotency_conflict"],
      });
      // عضو اللجنة لا يسجل ولا يراجع.
      expect(
        await failure(register(a, {}, casework(seed.users.committee_member, ["committee_member"])))
      ).toMatchObject({ code: "FORBIDDEN" });
    });
  }
);
