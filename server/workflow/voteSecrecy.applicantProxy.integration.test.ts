/**
 * سرية الأصوات (اختبار تكامل): جولة حقيقية بثلاثة أعضاء بأسماء مميزة وأصوات فعلية، ثم كل إجراء قراءة
 * يصل إليه المتقدم والمدخل بالنيابة على طلبه: أثناء الجولة المفتوحة، وبعد الإغلاق، وبعد القرار. لا تظهر فيه قيمة صوت
 * (approve/reject/abstain) ولا اسم مصوّت ولا معرّفه في أي حقل معرّف مستخدم، ولا مفتاح أصوات أو مشاركين أو لقطة أعضاء.
 * بالإجراءات الحقيقية كلها على MySQL حقيقية (لا محاكاة لفحص ولا لمعالج).
 */
import { randomUUID } from "node:crypto";
import { eq, inArray } from "drizzle-orm";
import { beforeEach, expect, it, vi } from "vitest";
import type { Role } from "@shared/permissions";
import { DEFAULT_VOTE_POLICY, VOTE_SCORE_MAPPING } from "@shared/workflow/votePolicy";
import {
  committeeMemberships,
  committees,
  criteriaPolicyVersions,
  supportApplications,
  users,
} from "../../drizzle/schema";
import type { TrpcContext } from "../_core/context";
import { appRouter } from "../routers";
import { policyTemplatesV2 } from "../rulesEngine";
import { describeWithMysql, useTestDatabase, type MiniSeed } from "../test/db";

vi.setConfig({ testTimeout: 90_000 });

type Caller = Record<string, Record<string, (input?: unknown) => Promise<any>>>;
const context = (id: number, roles: Role[], role: "staff" | "applicant" = "staff"): TrpcContext => {
  const now = new Date();
  return {
    user: {
      id,
      openId: `secrecy-${id}`,
      name: "حساب",
      email: null,
      phone: null,
      loginMethod: role === "staff" ? "password" : "otp",
      role,
      roles,
      createdAt: now,
      updatedAt: now,
      lastSignedIn: now,
    },
    req: { headers: {} } as TrpcContext["req"],
    res: { clearCookie: () => undefined, cookie: () => undefined } as unknown as TrpcContext["res"],
  } as TrpcContext;
};
// 20 + 10 + 10 + 10 (إيجار) + 4 = 54 قبل التصويت، وبالأغلبية 66 (54 + 12) ≥ 65.
const AT_54 = {
  fullName: "متقدم",
  monthlyIncome: 2500,
  dependents: 4,
  age: 65,
  housingOwnership: "rent",
  healthStatus: "chronic",
};
const VOTE_VALUES = new Set(["approve", "reject", "abstain"]);
const FORBIDDEN_KEY =
  /vote|voter|participant|memberSnapshot|attendance|recus|disclos|castBy|tally|roundEvent/i;
const USER_ID_KEY = /(userId|ById|UserId)$/;

/** كل المسارات (مفتاح، قيمة) في الحمولة. */
function walk(value: unknown, path: string, out: Array<[string, string, unknown]>) {
  if (Array.isArray(value)) value.forEach((item, index) => walk(item, `${path}[${index}]`, out));
  else if (value && typeof value === "object" && !(value instanceof Date))
    for (const [key, item] of Object.entries(value)) {
      out.push([`${path}.${key}`, key, item]);
      walk(item, `${path}.${key}`, out);
    }
}

describeWithMysql(
  "سرية الأصوات: المتقدم والمدخل بالنيابة لا يرون صوتًا ولا هوية مصوّت في أي إجراء قراءة (جولة حقيقية)",
  () => {
    const database = useTestDatabase();
    let seed: MiniSeed;
    let researcher: Caller;
    let chair: Caller;
    let voters: Array<[Caller, number]>;
    let applicant: Caller;
    let proxy: Caller;
    const voterNames = [
      `مصوّت_سري_أ_${randomUUID().slice(0, 6)}`,
      `مصوّت_سري_ب_${randomUUID().slice(0, 6)}`,
      `مصوّت_سري_ج_${randomUUID().slice(0, 6)}`,
    ];

    beforeEach(async () => {
      await database.reset();
      seed = await database.seed();
      await database.db
        .update(criteriaPolicyVersions)
        .set({
          ruleSchema: policyTemplatesV2.nafaqa,
          workflowSchema: {
            presentationGate: { mode: "score_reachable", maxVoteScore: 25, finalThreshold: 65 },
            voting: { ...DEFAULT_VOTE_POLICY, scoreMapping: { ...VOTE_SCORE_MAPPING } },
          },
        })
        .where(eq(criteriaPolicyVersions.id, seed.policyVersionId));
      const committeeId = (
        await database.db
          .select({ id: committees.id })
          .from(committees)
          .where(eq(committees.code, "main"))
      )[0].id;
      const since = new Date(Date.now() - 60_000);
      const members = [
        [seed.users.committee_chair, "chair"],
        [seed.users.committee_member, "member"],
        [seed.users.chair2, "member"],
      ] as const;
      await database.db.insert(committeeMemberships).values(
        members.map(([userId, memberRole]) => ({
          committeeId,
          userId,
          memberRole,
          effectiveFrom: since,
          grantedByUserId: seed.users.approval_authority,
          grantedAt: since,
          activeKey: `${committeeId}:${userId}`,
        }))
      );
      for (let index = 0; index < members.length; index += 1)
        await database.db
          .update(users)
          .set({ name: voterNames[index] })
          .where(eq(users.id, members[index][0]));
      const callerOf = (userId: number, roles: Role[], role: "staff" | "applicant" = "staff") =>
        appRouter.createCaller(context(userId, roles, role)) as unknown as Caller;
      researcher = callerOf(seed.users.researcher, ["researcher"]);
      chair = callerOf(seed.users.committee_chair, ["committee_chair"]);
      voters = [
        [chair, seed.users.committee_chair],
        [callerOf(seed.users.committee_member, ["committee_member"]), seed.users.committee_member],
        [callerOf(seed.users.chair2, ["committee_chair"]), seed.users.chair2],
      ];
      applicant = callerOf(seed.users.applicant, ["applicant"], "applicant");
      proxy = callerOf(seed.users.proxy_applicant, ["proxy_applicant"]);
    });

    /** كل قراءة يصل إليها المتقدم والمدخل بالنيابة على الطلب. */
    async function partyReads(id: number) {
      const reads: Array<[string, Caller, string, unknown]> = [];
      for (const [who, caller] of [
        ["المتقدم", applicant],
        ["المدخل بالنيابة", proxy],
      ] as const) {
        reads.push(
          [who, caller, "applications.details", { applicationId: id }],
          [who, caller, "workflow.timeline", { applicationId: id }],
          [who, caller, "workflow.available", { applicationId: id }],
          [who, caller, "workflow.deadlines", { applicationId: id }],
          [who, caller, "notifications.mine", undefined],
          [who, caller, "notifications.page", { limit: 30 }]
        );
      }
      reads.push(
        ["المتقدم", applicant, "applications.mine", undefined],
        ["المدخل بالنيابة", proxy, "applications.submittedByMe", undefined]
      );
      const failures: string[] = [];
      let calls = 0;
      for (const [who, caller, path, input] of reads) {
        const [group, name] = path.split(".");
        const value = await caller[group][name](input);
        calls += 1;
        const entries: Array<[string, string, unknown]> = [];
        walk(value, path, entries);
        const text = JSON.stringify(value);
        for (const voterName of voterNames)
          if (text.includes(voterName)) failures.push(`${who} ${path}: اسم مصوّت ${voterName}`);
        for (const [where, key, item] of entries) {
          if (FORBIDDEN_KEY.test(key)) failures.push(`${who} ${where}: مفتاح أصوات أو مشاركين`);
          if (typeof item === "string" && VOTE_VALUES.has(item))
            failures.push(`${who} ${where}: قيمة صوت ${item}`);
          if (USER_ID_KEY.test(key) && voters.some(([, userId]) => userId === item))
            failures.push(`${who} ${where}: معرّف مصوّت ${item}`);
        }
      }
      return { failures, calls };
    }

    it("أثناء الجولة المفتوحة وبعد إغلاقها وبعد القرار: لا قيمة صوت ولا اسم مصوّت ولا معرّفه للمتقدم والمدخل بالنيابة", async () => {
      const since = new Date(Math.floor(Date.now() / 1000) * 1000 - 60_000);
      const created = await database.db.insert(supportApplications).values({
        referenceCode: `SEC-${randomUUID().slice(0, 8)}`,
        applicantUserId: seed.users.applicant,
        submittedByUserId: seed.users.proxy_applicant,
        supportTypeId: seed.supportTypeId,
        selectedPolicyVersionId: seed.policyVersionId,
        applicantData: AT_54,
        requestStatus: "submitted",
        verificationStatus: "in_progress",
        state: "under_review",
        submittedAt: since,
        versionPinnedAt: since,
        versionReferenceDate: since,
        versionSelectionRule: "submitted_at",
      });
      const id = Number(created[0].insertId);
      await researcher.casework.applyPolicyFacts({
        applicationId: id,
        note: "رأي الباحث بعد قراءة السياسة.",
        idempotencyKey: randomUUID(),
      });
      const referred = await researcher.casework.referToCommittee({
        applicationId: id,
        recommendationText: "توصية الباحث: درست الحالة وأوصي بعرضها على اللجنة.",
        recommendedAmount: 1500,
        idempotencyKey: randomUUID(),
      });
      const opened = await chair.committee.openRound({
        applicationId: id,
        packageId: referred.packageId,
        idempotencyKey: randomUUID(),
      });
      for (const [, userId] of voters)
        await chair.committee.recordAttendance({
          roundId: opened.roundId,
          userId,
          attendance: "present",
          idempotencyKey: randomUUID(),
        });
      for (const [caller] of voters)
        await caller.committee.disclose({
          roundId: opened.roundId,
          conflict: false,
          idempotencyKey: randomUUID(),
        });
      const values = ["approve", "approve", "reject"] as const;
      await Promise.all(
        voters.map(([caller], index) =>
          caller.committee.castVote({
            roundId: opened.roundId,
            packageId: referred.packageId,
            value: values[index],
            idempotencyKey: randomUUID(),
          })
        )
      );

      const duringOpen = await partyReads(id);
      expect(duringOpen.failures, "أثناء الجولة المفتوحة").toEqual([]);

      const closed = await chair.committee.closeRound({
        roundId: opened.roundId,
        idempotencyKey: randomUUID(),
      });
      expect(closed.category).toBe("majority");
      const afterClose = await partyReads(id);
      expect(afterClose.failures, "بعد الإغلاق").toEqual([]);

      await chair.applications.decide({
        applicationId: id,
        roundId: opened.roundId,
        result: "approved",
        decisionReason: "قرار الرئيس بحسب نتيجة الجولة.",
        applicantReasonAr: "استوفت الحالة معيار النفقة بعد الدراسة وتصويت اللجنة.",
        idempotencyKey: randomUUID(),
      });
      const afterDecision = await partyReads(id);
      expect(afterDecision.failures, "بعد القرار").toEqual([]);
      expect(afterDecision.calls).toBe(14);
      // الطلب وصل الطرفين فعلًا (لا نجاح فارغ): التفاصيل تعيد الطلب والقرار للمتقدم والمدخل.
      for (const caller of [applicant, proxy]) {
        const details = await caller.applications.details({ applicationId: id });
        expect(details.application.id).toBe(id);
        expect(details.decisions?.length ?? 0).toBeGreaterThan(0);
      }
      const voterRows = await database.db
        .select({ id: users.id })
        .from(users)
        .where(
          inArray(
            users.id,
            voters.map(([, userId]) => userId)
          )
        );
      expect(voterRows).toHaveLength(3);
    });
  }
);
