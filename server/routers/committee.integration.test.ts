/**
 * موجّه اللجنة على MySQL حقيقية والمنفّذ الحقيقي
 * الفتح بلقطة وتنحٍّ تلقائي، والحضور والإفصاح والتصويت والإغلاق بالاحتساب في الخادم، والترجيح، والإعادة للدراسة، وإعادة العرض،
 * والعضويات بالقاعدة 10، والقاعدة 12، وسرية الأصوات، وسجل الوصول الحساس، وIDOR لكل إجراء، والتزامن (أصوات متوازية وإغلاق متوازٍ).
 * فحوص الدخول وقواعد فصل الواجبات حقيقية كلها في هذا الملف، فما يُختبر هنا ضوابط المعالجات والموجّه نفسها.
 */
import { DECISION_CODE_IN_TEXT } from "@shared/decisionTitles";
import { createHash, randomUUID } from "node:crypto";
import { and, eq, inArray, isNull } from "drizzle-orm";
import { beforeEach, expect, it } from "vitest";
import {
  applicationDocuments,
  applicationEvents,
  committeeMemberships,
  committees,
  committeeVotes,
  completionRequests,
  criteriaPolicyVersions,
  deliberationPackages,
  deliberationParticipants,
  deliberationRoundEvents,
  deliberationRounds,
  sensitiveAccessLog,
  supportApplications,
  systemAuditEvents,
  userNotifications,
  userRoles,
  users,
} from "../../drizzle/schema";
import type { Role } from "@shared/permissions";
import { TRANSITIONS, activeEntryChecks, type TransitionKey } from "@shared/workflow/transitions";
import type { TrpcContext } from "../_core/context";
import { describeWithMysql, useTestDatabase, type MiniSeed } from "../test/db";
import { canonicalInputHash, workflowCauseOf } from "../workflow/contract";
import { isPhasePlaceholderCheck, SOD_CHECKS } from "../workflow/entryChecks";
import { committeeRouter, PREVIEW_LOCK_STOP } from "./committee";
import { caseworkRouter } from "./casework";
import { CASEWORK_EVENT_TYPES } from "../domain/separationOfDuties";
import { applicationsRouter } from "./applications";
import { createStorageProxyHandler, defaultStorageProxyDeps } from "../_core/storageProxy";
import { auditRouter } from "./audit";

const ctxFor = (id: number, roles: Role[]): TrpcContext => ({
  user: {
    id,
    openId: `c-${id}`,
    name: "اختبار",
    email: null,
    loginMethod: "test",
    role: roles.includes("applicant") ? "applicant" : "staff",
    roles,
    createdAt: new Date(),
    updatedAt: new Date(),
    lastSignedIn: new Date(),
  } as never,
  req: { headers: {} } as never,
  res: {} as never,
});
const COMMITTEE_CARDS: TransitionKey[] = [
  "open_voting",
  "cast_vote",
  "close_round",
  "cast_tiebreak",
  "return_to_research",
];
const key = () => randomUUID();
const stopsOf = (error: unknown) => workflowCauseOf(error)?.stops ?? [];
const failure = (promise: Promise<unknown>) =>
  promise.then(
    () => {
      throw new Error("كان متوقعًا أن يُرفض الإجراء.");
    },
    (error: unknown) => error as { code?: string; message?: string }
  );

describeWithMysql("موجّه اللجنة: الجولات والتصويت والعضويات على MySQL حقيقية", () => {
  const database = useTestDatabase();
  let seed: MiniSeed;
  let committeeId: number;
  let member2: number;

  const now = () => new Date(Math.floor(Date.now() / 1000) * 1000);
  const chair = () =>
    committeeRouter.createCaller(ctxFor(seed.users.committee_chair, ["committee_chair"]));
  const member = () =>
    committeeRouter.createCaller(ctxFor(seed.users.committee_member, ["committee_member"]));
  const chair2 = () => committeeRouter.createCaller(ctxFor(seed.users.chair2, ["committee_chair"]));
  const second = () => committeeRouter.createCaller(ctxFor(member2, ["committee_member"]));
  const authority = () =>
    committeeRouter.createCaller(ctxFor(seed.users.approval_authority, ["approval_authority"]));
  const voters = () => [chair(), member(), chair2(), second()];

  beforeEach(async () => {
    await database.reset();
    seed = await database.seed();
    committeeId = (
      await database.db
        .select({ id: committees.id })
        .from(committees)
        .where(eq(committees.code, "main"))
    )[0].id;
    const created = await database.db.insert(users).values({
      openId: `cm_member2_${randomUUID().slice(0, 8)}`,
      name: "عضو ثانٍ",
      role: "staff",
      loginMethod: "password",
    });
    member2 = Number(created[0].insertId);
    await database.db.insert(userRoles).values({
      userId: member2,
      role: "committee_member",
      grantedByUserId: seed.users.system_admin,
    });
    // اللجنة: الرئيس بعضوية رئاسة، وثلاثة أعضاء (chair2 يحمل دور الرئيس بعضوية عضو، فلا يدير الجولة: القاعدة 12).
    const at = new Date(now().getTime() - 60_000);
    await database.db.insert(committeeMemberships).values([
      {
        committeeId,
        userId: seed.users.committee_chair,
        memberRole: "chair",
        effectiveFrom: at,
        grantedByUserId: seed.users.approval_authority,
        grantedAt: at,
        activeKey: `${committeeId}:${seed.users.committee_chair}`,
      },
      {
        committeeId,
        userId: seed.users.committee_member,
        memberRole: "member",
        effectiveFrom: at,
        grantedByUserId: seed.users.approval_authority,
        grantedAt: at,
        activeKey: `${committeeId}:${seed.users.committee_member}`,
      },
      {
        committeeId,
        userId: seed.users.chair2,
        memberRole: "member",
        effectiveFrom: at,
        grantedByUserId: seed.users.approval_authority,
        grantedAt: at,
        activeKey: `${committeeId}:${seed.users.chair2}`,
      },
      {
        committeeId,
        userId: member2,
        memberRole: "member",
        effectiveFrom: at,
        grantedByUserId: seed.users.approval_authority,
        grantedAt: at,
        activeKey: `${committeeId}:${member2}`,
      },
    ]);
  });

  it("فحوص دخول بطاقات اللجنة وقواعد فصل واجباتها حقيقية كلها، فلا يُستبدل منها شيء في هذا الملف", () => {
    const placeholderSod = SOD_CHECKS.appeal_reviewer; // فحص مراجع الاعتراض (القاعدة 8): لا تحمله أي بطاقة من بطاقات اللجنة
    for (const card of COMMITTEE_CARDS) {
      expect(activeEntryChecks(TRANSITIONS[card]).filter(isPhasePlaceholderCheck), card).toEqual(
        []
      );
      expect(
        TRANSITIONS[card].sod.filter(rule => SOD_CHECKS[rule] === placeholderSod),
        card
      ).toEqual([]);
    }
  });

  /** طلب مقدَّم بتحقق مكتمل في in_preparation، بتقييم وحزمة مجمّدة ونسخة مثبتة. */
  async function prepared(
    options: { assignedCaseWorkerId?: number; applicantUserId?: number } = {}
  ) {
    const at = now();
    const created = await database.db.insert(supportApplications).values({
      referenceCode: `CMT-${randomUUID().slice(0, 8)}`,
      applicantUserId: options.applicantUserId ?? seed.users.applicant,
      supportTypeId: seed.supportTypeId,
      selectedPolicyVersionId: seed.policyVersionId,
      applicantData: { fullName: "متقدم", monthlyIncome: 1000 },
      verifiedData: { fullName: "متقدم", monthlyIncome: 1000 },
      requestStatus: "submitted",
      verificationStatus: "complete",
      eligibilityStatus: "meets",
      deliberationStatus: "in_preparation",
      state: "ready_for_committee",
      assignedCaseWorkerId: options.assignedCaseWorkerId ?? seed.users.researcher,
      submittedAt: at,
      versionPinnedAt: at,
      versionReferenceDate: at,
      versionSelectionRule: "submitted_at",
      stateVersion: 1,
    });
    const id = Number(created[0].insertId);
    const evaluation = await database.raw.query(
      "INSERT INTO application_evaluations (applicationId, policyVersionId, dataSnapshot, factorResults, totalScore, outcome, explanation, isPreliminary, dataRevision, changeKind) VALUES (?, ?, '{}', '[]', 70, 'eligible', 'تقييم', 0, 0, 'initial')",
      [id, seed.policyVersionId]
    );
    const evaluationId = Number((evaluation[0] as { insertId: number }).insertId);
    const packageId = await insertPackage(id, evaluationId);
    return { id, packageId, evaluationId };
  }
  async function insertPackage(applicationId: number, evaluationId: number, dataRevision = 0) {
    const pkg = await database.db.insert(deliberationPackages).values({
      applicationId,
      policyVersionId: seed.policyVersionId,
      evaluationId,
      dataRevision,
      factsSnapshot: [{ key: "monthlyIncome", value: 1000, evidenceState: "verified" }],
      evidenceSummary: [],
      documentSummary: [
        {
          id: 1,
          type: "other",
          verificationState: "verified",
          committeeViewable: false,
          storageUrl: "https://leak.example/x",
        },
      ],
      recommendationText: "توصية الباحث بعرض الطلب على اللجنة.",
      recommendedByUserId: seed.users.researcher,
      recommendedAmount: "1500",
      contentHash: createHash("sha256").update(randomUUID()).digest("hex"),
    });
    return Number(pkg[0].insertId);
  }
  const appRow = async (id: number) =>
    (await database.db.select().from(supportApplications).where(eq(supportApplications.id, id)))[0];
  const roundRow = async (id: number) =>
    (await database.db.select().from(deliberationRounds).where(eq(deliberationRounds.id, id)))[0];
  const roundEvents = async (roundId: number) =>
    (
      await database.db
        .select()
        .from(deliberationRoundEvents)
        .where(eq(deliberationRoundEvents.roundId, roundId))
    ).sort((a, b) => a.id - b.id);
  const activeVotes = async (roundId: number) =>
    database.db
      .select()
      .from(committeeVotes)
      .where(and(eq(committeeVotes.roundId, roundId), isNull(committeeVotes.invalidatedAt)));

  /** جولة مفتوحة بحضور الأربعة وإفصاحهم بلا تعارض. */
  async function readyRound() {
    const app = await prepared();
    const opened = await chair().openRound({
      applicationId: app.id,
      packageId: app.packageId,
      idempotencyKey: key(),
    });
    for (const userId of [
      seed.users.committee_chair,
      seed.users.committee_member,
      seed.users.chair2,
      member2,
    ])
      await chair().recordAttendance({
        roundId: opened.roundId,
        userId,
        attendance: "present",
        idempotencyKey: key(),
      });
    for (const caller of voters())
      await caller.disclose({ roundId: opened.roundId, conflict: false, idempotencyKey: key() });
    return { ...app, roundId: opened.roundId };
  }
  const voteAll = async (
    roundId: number,
    packageId: number,
    values: Array<"approve" | "reject" | "abstain">
  ) => {
    const callers = voters();
    for (let index = 0; index < values.length; index += 1)
      await callers[index].castVote({
        roundId,
        packageId,
        value: values[index],
        idempotencyKey: key(),
      });
  };

  it("T14: فتح الجولة بلقطة الأعضاء السارية وN وسياسة مجمّدة، وتنحٍّ تلقائي لمن درس الطلب، وإشعار الأعضاء غير المتنحين وحدهم", async () => {
    const app = await prepared({ assignedCaseWorkerId: member2 });
    const opened = await chair().openRound({
      applicationId: app.id,
      packageId: app.packageId,
      idempotencyKey: key(),
    });
    expect(opened).toMatchObject({ roundNumber: 1, axes: { deliberation: "awaiting_vote" } });
    const round = await roundRow(opened.roundId);
    expect(round).toMatchObject({
      status: "open",
      openKey: String(app.id),
      councilSize: 4,
      packageId: app.packageId,
      committeeId,
      openedByUserId: seed.users.committee_chair,
    });
    expect((round.memberSnapshot as Array<{ userId: number }>).map(item => item.userId)).toEqual(
      [seed.users.committee_chair, seed.users.committee_member, seed.users.chair2, member2].sort(
        (a, b) => a - b
      )
    );
    expect(round.votePolicySnapshot).toMatchObject({
      committeeCode: "main",
      chairCastingVote: false,
    });
    const participants = await database.db
      .select()
      .from(deliberationParticipants)
      .where(eq(deliberationParticipants.roundId, opened.roundId));
    expect(participants.find(row => row.userId === member2)?.recusal).toBe("auto");
    expect(participants.filter(row => row.recusal === "auto")).toHaveLength(1);
    expect(
      (await roundEvents(opened.roundId)).map(event => [event.kind, event.subjectUserId])
    ).toEqual([
      ["opened", null],
      ["auto_recused", member2],
    ]);
    const notes = await database.db
      .select()
      .from(userNotifications)
      .where(
        and(
          eq(userNotifications.applicationId, app.id),
          eq(userNotifications.kind, "voting_opened")
        )
      );
    expect(notes.map(note => note.recipientUserId).sort((a, b) => a - b)).toEqual(
      [seed.users.committee_member, seed.users.chair2].sort((a, b) => a - b)
    );
    expect(await appRow(app.id)).toMatchObject({
      deliberationStatus: "awaiting_vote",
      state: "committee_voting",
      stateVersion: 2,
    });
  });

  it("القاعدة 12: رئيس بالدور بلا عضوية رئاسة سارية لا يفتح ولا يغلق ولا يعاين ولا يسجل حضور غيره (FORBIDDEN not_session_manager)", async () => {
    const app = await prepared();
    const open = await failure(
      chair2().openRound({ applicationId: app.id, packageId: app.packageId, idempotencyKey: key() })
    );
    expect(open.code).toBe("FORBIDDEN");
    expect(stopsOf(open)).toContain("not_session_manager");
    expect(await appRow(app.id)).toMatchObject({
      deliberationStatus: "in_preparation",
      stateVersion: 1,
    });
    const { roundId } = await chair().openRound({
      applicationId: app.id,
      packageId: app.packageId,
      idempotencyKey: key(),
    });
    for (const attempt of [
      () => chair2().closeRound({ roundId, idempotencyKey: key() }),
      () => chair2().tallyPreview({ roundId }),
      () =>
        chair2().recordAttendance({
          roundId,
          userId: member2,
          attendance: "absent",
          idempotencyKey: key(),
        }),
    ]) {
      const error = await failure(attempt());
      expect(error.code).toBe("FORBIDDEN");
      expect(stopsOf(error)).toContain("not_session_manager");
    }
    // الرئيس الذي درس الطلب لا يدير جولته وإن حمل عضوية الرئاسة.
    const studied = await prepared({ assignedCaseWorkerId: seed.users.committee_chair });
    expect(
      stopsOf(
        await failure(
          chair().openRound({
            applicationId: studied.id,
            packageId: studied.packageId,
            idempotencyKey: key(),
          })
        )
      )
    ).toContain("not_session_manager");
  });

  it("IDOR وفحوص T14: حزمة طلب آخر FORBIDDEN، وحزمة منسوخة أو بمراجعة بيانات قديمة package_stale، ولا أعضاء committee_empty", async () => {
    const a = await prepared();
    const b = await prepared();
    expect(
      (
        await failure(
          chair().openRound({ applicationId: a.id, packageId: b.packageId, idempotencyKey: key() })
        )
      ).code
    ).toBe("FORBIDDEN");
    expect(
      (
        await failure(
          member().openRound({ applicationId: a.id, packageId: a.packageId, idempotencyKey: key() })
        )
      ).code
    ).toBe("FORBIDDEN");
    await database.db
      .update(supportApplications)
      .set({ dataRevision: 1 })
      .where(eq(supportApplications.id, a.id));
    expect(
      stopsOf(
        await failure(
          chair().openRound({ applicationId: a.id, packageId: a.packageId, idempotencyKey: key() })
        )
      )
    ).toContain("package_stale");
    const newer = await insertPackage(b.id, b.evaluationId);
    expect(
      stopsOf(
        await failure(
          chair().openRound({ applicationId: b.id, packageId: b.packageId, idempotencyKey: key() })
        )
      )
    ).toContain("package_stale");
    await database.db
      .update(committeeMemberships)
      .set({ effectiveTo: new Date(now().getTime() - 1000), activeKey: null })
      .where(eq(committeeMemberships.committeeId, committeeId));
    const error = await failure(
      chair().openRound({ applicationId: b.id, packageId: newer, idempotencyKey: key() })
    );
    expect(
      stopsOf(error).some(stop => stop === "committee_empty" || stop === "not_session_manager")
    ).toBe(true);
  });

  it("T15: التصويت يشترط اللقطة والحضور والإفصاح وحزمة الجولة، والتعديل يبطل السابق، والتكرار لا يكتب، ولا قيمة صوت في الحدث أو السجل أو البصمة", async () => {
    const app = await prepared();
    const { roundId } = await chair().openRound({
      applicationId: app.id,
      packageId: app.packageId,
      idempotencyKey: key(),
    });
    expect(
      stopsOf(
        await failure(
          member().castVote({
            roundId,
            packageId: app.packageId,
            value: "approve",
            idempotencyKey: key(),
          })
        )
      )
    ).toContain("voter_not_present");
    await member().recordAttendance({
      roundId,
      userId: seed.users.committee_member,
      attendance: "present",
      idempotencyKey: key(),
    });
    expect(
      stopsOf(
        await failure(
          member().castVote({
            roundId,
            packageId: app.packageId,
            value: "approve",
            idempotencyKey: key(),
          })
        )
      )
    ).toContain("disclosure_required");
    await member().disclose({ roundId, conflict: false, idempotencyKey: key() });
    const other = await prepared();
    const otherPackage = other.packageId;
    expect(
      stopsOf(
        await failure(
          member().castVote({
            roundId,
            packageId: otherPackage,
            value: "approve",
            idempotencyKey: key(),
          })
        )
      )
    ).toContain("package_stale");

    const voteKey = key();
    const first = await member().castVote({
      roundId,
      packageId: app.packageId,
      value: "approve",
      idempotencyKey: voteKey,
    });
    expect(
      await member().castVote({
        roundId,
        packageId: app.packageId,
        value: "approve",
        idempotencyKey: voteKey,
      })
    ).toEqual(first);
    expect(
      (
        await failure(
          member().castVote({
            roundId,
            packageId: app.packageId,
            value: "reject",
            idempotencyKey: voteKey,
          })
        )
      ).code
    ).toBe("CONFLICT");
    const same = await member().castVote({
      roundId,
      packageId: app.packageId,
      value: "approve",
      idempotencyKey: key(),
    });
    expect(same.voteId).toBe(first.voteId);
    const changed = await member().castVote({
      roundId,
      packageId: app.packageId,
      value: "reject",
      idempotencyKey: key(),
    });
    expect(changed.voteId).not.toBe(first.voteId);
    const all = await database.db
      .select()
      .from(committeeVotes)
      .where(eq(committeeVotes.roundId, roundId));
    expect(all.map(vote => [vote.value, vote.invalidationReason, vote.activeKey])).toEqual([
      ["approve", "changed_by_voter", null],
      ["reject", null, `${roundId}:${seed.users.committee_member}:0`],
    ]);

    const events = await database.db
      .select()
      .from(applicationEvents)
      .where(
        and(
          eq(applicationEvents.applicationId, app.id),
          eq(applicationEvents.transitionKey, "cast_vote")
        )
      );
    expect(events).toHaveLength(2);
    for (const event of events) {
      const text = JSON.stringify(event);
      expect(text).not.toMatch(/approve|reject|abstain/);
      for (const value of ["approve", "reject", "abstain"])
        expect(event.inputHash).not.toBe(
          canonicalInputHash(app.id, [
            { key: "cast_vote", input: { roundId, packageId: app.packageId, value } },
          ])
        );
    }
    expect(JSON.stringify(await roundEvents(roundId))).not.toMatch(/approve|reject|abstain/);
    expect(
      (await roundEvents(roundId))
        .filter(event => event.kind === "vote_cast" || event.kind === "vote_changed")
        .map(event => event.kind)
    ).toEqual(["vote_cast", "vote_changed"]);
  });

  it("السرية والإسقاط: لا يرى عضو ولا رئيس قيمة صوت غيره، وparticipants للرئيس المدير وحده بلا قيم، والحزمة بقائمة السماح، وكل قراءة في سجل الوصول", async () => {
    const { id, packageId, roundId } = await readyRound();
    await member().castVote({ roundId, packageId, value: "reject", idempotencyKey: key() });
    await chair().castVote({ roundId, packageId, value: "approve", idempotencyKey: key() });
    const mine = await second().package({ roundId });
    expect(mine.me).toMatchObject({
      memberRole: "member",
      attendance: "present",
      recusal: "none",
      myVote: null,
    });
    expect(mine.participants).toBeUndefined();
    expect(JSON.stringify(mine)).not.toMatch(/reject|approve/);
    expect(JSON.stringify(mine)).not.toMatch(
      /storageUrl|applicantData|verifiedData|leak\.example|recommendedByUserId/
    );
    expect(mine.package).toMatchObject({
      packageId,
      recommendedAmount: "1500.00",
      documents: [{ id: 1, type: "other", committeeViewable: false }],
    });
    expect(mine.round).toMatchObject({
      id: roundId,
      status: "open",
      scoreMapped: false,
      castingVoteEnabled: false,
    });
    expect(mine.round).not.toHaveProperty("resultCategory");
    const asMember = await member().package({ roundId });
    expect(asMember.me.myVote?.value).toBe("reject");
    const asChair = await chair().package({ roundId });
    expect(asChair.me.myVote?.value).toBe("approve");
    expect(
      asChair.participants
        ?.map(item => [item.userId, item.voted])
        .sort((a, b) => Number(a[0]) - Number(b[0]))
    ).toEqual(
      [
        [seed.users.committee_chair, true],
        [seed.users.committee_member, true],
        [seed.users.chair2, false],
        [member2, false],
      ].sort((a, b) => Number(a[0]) - Number(b[0]))
    );
    expect(JSON.stringify(asChair.participants)).not.toMatch(/reject|approve/);
    // chair2 بدور الرئيس وعضوية عضو: ليس مدير الجولة، فلا participants.
    expect((await chair2().package({ roundId })).participants).toBeUndefined();
    // غير العضو في اللقطة: FORBIDDEN not_round_member وصف رفض.
    const outsiderId = (
      await database.db.insert(users).values({
        openId: `cm_out_${randomUUID().slice(0, 8)}`,
        name: "خارج اللقطة",
        role: "staff",
        loginMethod: "password",
      })
    )[0].insertId;
    await database.db
      .insert(userRoles)
      .values({ userId: Number(outsiderId), role: "committee_member", grantedByUserId: null });
    const outsider = committeeRouter.createCaller(ctxFor(Number(outsiderId), ["committee_member"]));
    const denied = await failure(outsider.package({ roundId }));
    expect(denied.code).toBe("FORBIDDEN");
    expect(stopsOf(denied)).toContain("not_round_member");
    const log = await database.db
      .select()
      .from(sensitiveAccessLog)
      .where(eq(sensitiveAccessLog.applicationId, id));
    expect(log.filter(row => row.allowed === 1)).toHaveLength(4);
    expect(
      log
        .filter(row => row.allowed === 0)
        .map(row => [row.userId, row.resource, row.roundId, row.scope])
    ).toEqual([[Number(outsiderId), "package", roundId, "committee"]]);
  });

  it("الطرف في الطلب لا يصل إلى جولته وإن كان عضوًا في اللقطة (تنحٍّ تلقائي، والحزمة FORBIDDEN، ولا تظهر في جولاتي)", async () => {
    const app = await prepared({ applicantUserId: member2 });
    const { roundId } = await chair().openRound({
      applicationId: app.id,
      packageId: app.packageId,
      idempotencyKey: key(),
    });
    expect(
      (
        await database.db
          .select()
          .from(deliberationParticipants)
          .where(
            and(
              eq(deliberationParticipants.roundId, roundId),
              eq(deliberationParticipants.userId, member2)
            )
          )
      )[0].recusal
    ).toBe("auto");
    expect((await failure(second().package({ roundId }))).code).toBe("FORBIDDEN");
    expect(
      (
        await failure(
          second().castVote({
            roundId,
            packageId: app.packageId,
            value: "approve",
            idempotencyKey: key(),
          })
        )
      ).code
    ).toBe("FORBIDDEN");
    expect(await second().myRounds({ tab: "open" })).toEqual([]);
  });

  it("الحضور: لنفسه «حاضر» فقط، ولغيره المدير، وحضور من صوّت مقفل، والقيمة نفسها لا تكتب، والهدف خارج اللقطة مرفوض", async () => {
    const { roundId, packageId } = await readyRound();
    expect(
      stopsOf(
        await failure(
          member().recordAttendance({
            roundId,
            userId: seed.users.committee_member,
            attendance: "absent",
            idempotencyKey: key(),
          })
        )
      )
    ).toContain("not_session_manager");
    expect(
      stopsOf(
        await failure(
          member().recordAttendance({
            roundId,
            userId: member2,
            attendance: "present",
            idempotencyKey: key(),
          })
        )
      )
    ).toContain("not_session_manager");
    expect(
      stopsOf(
        await failure(
          chair().recordAttendance({
            roundId,
            userId: seed.users.researcher,
            attendance: "present",
            idempotencyKey: key(),
          })
        )
      )
    ).toContain("not_round_member");
    const before = (await roundEvents(roundId)).length;
    await chair().recordAttendance({
      roundId,
      userId: member2,
      attendance: "present",
      idempotencyKey: key(),
    });
    expect((await roundEvents(roundId)).length).toBe(before);
    await member().castVote({ roundId, packageId, value: "approve", idempotencyKey: key() });
    const locked = await failure(
      chair().recordAttendance({
        roundId,
        userId: seed.users.committee_member,
        attendance: "absent",
        idempotencyKey: key(),
      })
    );
    expect(stopsOf(locked)).toContain("attendance_locked_by_vote");
    await chair().recordAttendance({
      roundId,
      userId: member2,
      attendance: "excused",
      idempotencyKey: key(),
    });
    const set = (await roundEvents(roundId)).filter(
      event => event.kind === "attendance_set" && event.subjectUserId === member2
    );
    expect(set.map(event => event.detail)).toEqual([
      { attendance: "present", previous: null },
      { attendance: "excused", previous: "present" },
    ]);
  });

  it("الإفصاح مرة واحدة: تكراره نفسه لا يكتب، وتغييره disclosure_already_recorded، والتعارض بعد التصويت يبطل الصوت recused_after_vote", async () => {
    const app = await prepared();
    const { roundId } = await chair().openRound({
      applicationId: app.id,
      packageId: app.packageId,
      idempotencyKey: key(),
    });
    expect(
      (await failure(member().disclose({ roundId, conflict: true, idempotencyKey: key() }))).code
    ).toBe("BAD_REQUEST");
    await member().recordAttendance({
      roundId,
      userId: seed.users.committee_member,
      attendance: "present",
      idempotencyKey: key(),
    });
    expect(await member().disclose({ roundId, conflict: false, idempotencyKey: key() })).toEqual({
      recusal: "none",
    });
    expect(await member().disclose({ roundId, conflict: false, idempotencyKey: key() })).toEqual({
      recusal: "none",
    });
    expect(
      stopsOf(
        await failure(
          member().disclose({
            roundId,
            conflict: true,
            reason: "قريب المتقدم",
            idempotencyKey: key(),
          })
        )
      )
    ).toContain("disclosure_already_recorded");
    expect((await roundEvents(roundId)).filter(event => event.kind === "disclosed")).toHaveLength(
      1
    );

    await second().recordAttendance({
      roundId,
      userId: member2,
      attendance: "present",
      idempotencyKey: key(),
    });
    // member2 لم يفصح بعد؛ نسجل إفصاحًا بلا تعارض ثم صوتًا، ثم لا يُقبل إفصاح ثانٍ. الإبطال يُختبر بعضو يفصح بالتعارض بعد صوته:
    await database.db
      .update(deliberationParticipants)
      .set({ disclosedAt: now(), recusal: null })
      .where(
        and(
          eq(deliberationParticipants.roundId, roundId),
          eq(deliberationParticipants.userId, member2)
        )
      );
    await second().castVote({
      roundId,
      packageId: app.packageId,
      value: "approve",
      idempotencyKey: key(),
    });
    await database.db
      .update(deliberationParticipants)
      .set({ disclosedAt: null })
      .where(
        and(
          eq(deliberationParticipants.roundId, roundId),
          eq(deliberationParticipants.userId, member2)
        )
      );
    expect(
      await second().disclose({
        roundId,
        conflict: true,
        reason: "صلة قرابة بالمتقدم",
        idempotencyKey: key(),
      })
    ).toEqual({ recusal: "declared" });
    const votes = await database.db
      .select()
      .from(committeeVotes)
      .where(and(eq(committeeVotes.roundId, roundId), eq(committeeVotes.voterUserId, member2)));
    expect(votes.map(vote => [vote.invalidationReason, vote.activeKey])).toEqual([
      ["recused_after_vote", null],
    ]);
    expect(
      stopsOf(
        await failure(
          second().castVote({
            roundId,
            packageId: app.packageId,
            value: "approve",
            idempotencyKey: key(),
          })
        )
      )
    ).toContain("recused");
  });

  it("(القاعدة 7): عضو في لقطة جولة مفتوحة لا يدرس الطلب بعد صوته (FORBIDDEN recused) لا بكاتب دراسة ولا بانتقال دراسة؛ ومن صار دارسًا بغيرهما يُنحّى ويُبطل صوته قبل الاحتساب", async () => {
    const { id, packageId, roundId } = await readyRound();
    await voteAll(roundId, packageId, ["approve", "approve", "approve", "approve"]);
    const studying = caseworkRouter.createCaller(
      ctxFor(member2, ["committee_member", "researcher"])
    );
    const refused = await failure(
      studying.createTask({
        applicationId: id,
        taskType: "follow_up",
        title: "مهمة دراسة",
        instructions: "دراسة الحالة بعد التصويت.",
      })
    );
    expect(refused.code).toBe("FORBIDDEN");
    expect(stopsOf(refused)).toEqual(["recused"]);
    expect(refused.message).toContain("جولة تصويت مفتوحة");
    const transition = await failure(
      studying.applyPolicyFacts({
        applicationId: id,
        note: "إعادة قراءة السياسة أثناء التصويت.",
        idempotencyKey: key(),
      })
    );
    expect(transition.code).toBe("FORBIDDEN");
    expect(stopsOf(transition)).toContain("recused");
    expect(
      await database.db
        .select()
        .from(applicationEvents)
        .where(
          and(
            eq(applicationEvents.applicationId, id),
            eq(applicationEvents.actorUserId, member2),
            inArray(applicationEvents.eventType, [...CASEWORK_EVENT_TYPES])
          )
        )
    ).toEqual([]);
    // دفاع ثانٍ: عمل دراسة لم يمر بالحارس (مسار قديم مثلًا) يجعله دارسًا، فيُنحّى تلقائيًا ويُبطل صوته تحت القفل قبل الاحتساب.
    await database.db.insert(applicationEvents).values({
      applicationId: id,
      actorUserId: member2,
      eventType: "case_task_created",
      message: "مهمة دراسة من مسار قديم.",
      metadata: {},
    });
    await chair().closeRound({ roundId, idempotencyKey: key() });
    expect(await roundRow(roundId)).toMatchObject({
      status: "closed",
      approveCount: 3,
      eligibleVoterCount: 3,
      recusedCount: 1,
    });
    const votes = await database.db
      .select()
      .from(committeeVotes)
      .where(and(eq(committeeVotes.roundId, roundId), eq(committeeVotes.voterUserId, member2)));
    expect(votes.map(vote => [vote.invalidationReason, vote.activeKey])).toEqual([
      ["recused_after_vote", null],
    ]);
    expect(
      (
        await database.db
          .select()
          .from(deliberationParticipants)
          .where(
            and(
              eq(deliberationParticipants.roundId, roundId),
              eq(deliberationParticipants.userId, member2)
            )
          )
      )[0].recusal
    ).toBe("auto");
    const late = (await roundEvents(roundId)).filter(
      event =>
        event.subjectUserId === member2 &&
        (event.kind === "auto_recused" || event.kind === "vote_invalidated")
    );
    expect(late.map(event => [event.kind, (event.detail as { reason?: string }).reason])).toEqual([
      ["auto_recused", "caseworker"],
      ["vote_invalidated", "recused_after_vote"],
    ]);
  });

  it("(القاعدة 12 مع التنحي): الرئيس المفصح بتعارض في الجولة لا يعاينها ولا يديرها ولا يسجل قرارها ولا يعيدها للدراسة (FORBIDDEN recused)، ويديرها رئيس آخر", async () => {
    const app = await prepared();
    const { roundId } = await chair().openRound({
      applicationId: app.id,
      packageId: app.packageId,
      idempotencyKey: key(),
    });
    for (const userId of [
      seed.users.committee_chair,
      seed.users.committee_member,
      seed.users.chair2,
      member2,
    ])
      await chair().recordAttendance({
        roundId,
        userId,
        attendance: "present",
        idempotencyKey: key(),
      });
    expect(
      await chair().disclose({
        roundId,
        conflict: true,
        reason: "صلة قرابة بالمتقدم",
        idempotencyKey: key(),
      })
    ).toEqual({ recusal: "declared" });
    for (const caller of [member(), chair2(), second()])
      await caller.disclose({ roundId, conflict: false, idempotencyKey: key() });
    for (const caller of [member(), chair2(), second()])
      await caller.castVote({
        roundId,
        packageId: app.packageId,
        value: "approve",
        idempotencyKey: key(),
      });
    for (const attempt of [
      () => chair().tallyPreview({ roundId }),
      () => chair().closeRound({ roundId, idempotencyKey: key() }),
      () =>
        chair().recordAttendance({
          roundId,
          userId: member2,
          attendance: "absent",
          idempotencyKey: key(),
        }),
    ]) {
      const refused = await failure(attempt());
      expect(refused.code).toBe("FORBIDDEN");
      expect(stopsOf(refused)).toEqual(["recused"]);
      expect(refused.message).toContain("أفصحت بتعارض المصالح");
    }
    expect((await roundEvents(roundId)).filter(event => event.kind === "tally_previewed")).toEqual(
      []
    );
    // رئيس آخر بعضوية رئاسة سارية يدير الجولة ويغلقها.
    await database.db
      .update(committeeMemberships)
      .set({ memberRole: "chair" })
      .where(
        and(
          eq(committeeMemberships.committeeId, committeeId),
          eq(committeeMemberships.userId, seed.users.chair2)
        )
      );
    await chair2().closeRound({ roundId, idempotencyKey: key() });
    expect(await roundRow(roundId)).toMatchObject({
      status: "closed",
      closedByUserId: seed.users.chair2,
    });
    const decide = await failure(
      applicationsRouter
        .createCaller(ctxFor(seed.users.committee_chair, ["committee_chair"]))
        .decide({
          applicationId: app.id,
          roundId,
          result: "approved",
          decisionReason: "قرار على نتيجة الجولة.",
          applicantReasonAr: "تمت الموافقة على طلبك بعد دراسة اللجنة وفق المعيار.",
          idempotencyKey: key(),
        })
    );
    expect(decide.code).toBe("FORBIDDEN");
    expect(stopsOf(decide)).toContain("recused");
    const back = await failure(
      chair().returnToResearch({
        applicationId: app.id,
        reason: "يلزم استكمال الدراسة.",
        idempotencyKey: key(),
      })
    );
    expect(back.code).toBe("FORBIDDEN");
    expect(stopsOf(back)).toContain("recused");
  });

  it("T16: المعاينة تُسجَّل، والإغلاق دون نتيجة لجولة مكتملة مرفوض، والإغلاق يحسب الفئة في الخادم ويجمّدها ويضع القرار في الانتظار", async () => {
    const { id, packageId, roundId } = await readyRound();
    await voteAll(roundId, packageId, ["approve", "approve", "approve"]);
    const incomplete = await chair().tallyPreview({ roundId });
    // قبل اكتمال التصويت لا تُكشف أعداد القيم (تقدّم التصويت وحده)، فلا تُستنتج قيمة صوت من معاينة بعد كل صوت.
    expect(incomplete).toMatchObject({
      category: "incomplete",
      closeWithoutResultAllowed: true,
      eligibleVoterCount: 4,
      votedCount: 3,
      votesHidden: true,
      approveCount: 0,
      rejectCount: 0,
      abstainCount: 0,
    });
    expect(
      stopsOf(await failure(chair().closeRound({ roundId, idempotencyKey: key() })))
    ).toContain("vote_incomplete");
    await second().castVote({ roundId, packageId, value: "reject", idempotencyKey: key() });
    expect(await chair().tallyPreview({ roundId })).toMatchObject({
      category: "majority",
      approveCount: 3,
      rejectCount: 1,
      quorumMet: true,
      closeWithoutResultAllowed: false,
      votedCount: 4,
      votesHidden: false,
    });
    expect(
      (await roundEvents(roundId))
        .filter(event => event.kind === "tally_previewed")
        .map(event => (event.detail as { countsRevealed?: boolean }).countsRevealed)
    ).toEqual([false, true]);
    expect(
      stopsOf(
        await failure(
          chair().closeRound({
            roundId,
            closeWithoutResultReason: "لم تعجبنا النتيجة",
            idempotencyKey: key(),
          })
        )
      )
    ).toContain("close_without_result_refused");
    const closed = await chair().closeRound({ roundId, idempotencyKey: key() });
    expect(closed).toMatchObject({
      category: "majority",
      outcome: "decision_ready",
      axes: { deliberation: "awaiting_decision" },
    });
    expect(await roundRow(roundId)).toMatchObject({
      status: "closed",
      openKey: null,
      resultCategory: "majority",
      outcome: "decision_ready",
      approveCount: 3,
      rejectCount: 1,
      abstainCount: 0,
      presentCount: 4,
      eligibleVoterCount: 4,
      quorumMet: 1,
      closedByUserId: seed.users.committee_chair,
    });
    expect(
      (await roundEvents(roundId)).filter(event => event.kind === "tally_previewed")
    ).toHaveLength(2);
    expect((await roundEvents(roundId)).at(-1)).toMatchObject({
      kind: "closed",
      detail: { category: "majority", outcome: "decision_ready" },
    });
    expect(await appRow(id)).toMatchObject({
      deliberationStatus: "awaiting_decision",
      state: "committee_voting",
    });
    // بعد الإغلاق: الفئة تظهر، ولا تصويت ولا حضور.
    expect((await member().package({ roundId })).round).toMatchObject({
      status: "closed",
      resultCategory: "majority",
      outcome: "decision_ready",
    });
    expect(
      (
        await failure(
          member().castVote({ roundId, packageId, value: "reject", idempotencyKey: key() })
        )
      ).code
    ).toBe("BAD_REQUEST");
    expect(
      stopsOf(
        await failure(
          chair().recordAttendance({
            roundId,
            userId: member2,
            attendance: "absent",
            idempotencyKey: key(),
          })
        )
      )
    ).toContain("round_not_open");
  });

  it("أساس N يُجمَّد في لقطة الجولة عند T14 ويُقرأ منها في الاحتساب، فلا يتبدّل بضبط officialSize بعد الفتح", async () => {
    const { id, packageId, roundId } = await readyRound();
    expect((await roundRow(roundId)).votePolicySnapshot).toMatchObject({
      councilSizeBasis: "active_memberships",
    });
    // الحجم الرسمي يُضبط بعد الفتح بقيمة N نفسها: الاحتساب يبقى على أساس العضويات السارية المجمّد، فيبقى رمز.
    await database.db
      .update(committees)
      .set({ officialSize: 4 })
      .where(eq(committees.id, committeeId));
    await voteAll(roundId, packageId, ["approve", "approve", "approve", "reject"]);
    const closed = await chair().closeRound({ roundId, idempotencyKey: key() });
    expect(closed).toMatchObject({ category: "majority" });
    const [event] = await database.db
      .select()
      .from(applicationEvents)
      .where(
        and(
          eq(applicationEvents.applicationId, id),
          eq(applicationEvents.transitionKey, "close_round")
        )
      );
    expect((event.metadata as { decisionCodes?: string[] }).decisionCodes).toContain(
      "voting-council-size"
    );
  });

  it("من رأى أعداد القيم في المعاينة لا يصوّت ولا يغيّر صوته بعدها، والمعاينة المخفية قبل صوته لا تقفله، وغيره يغيّر صوته", async () => {
    const { packageId, roundId } = await readyRound();
    // الرئيس يعاين قبل صوته: الأعداد مخفية، فلا يُقفل صوته.
    await voteAll(roundId, packageId, ["approve"]);
    expect(await chair().tallyPreview({ roundId })).toMatchObject({
      category: "incomplete",
      votesHidden: true,
      votedCount: 1,
      approveCount: 0,
    });
    await second().castVote({ roundId, packageId, value: "reject", idempotencyKey: key() });
    await member().castVote({ roundId, packageId, value: "reject", idempotencyKey: key() });
    await chair2().castVote({ roundId, packageId, value: "approve", idempotencyKey: key() });
    // التصويت مكتمل (2 مقابل 2): المعاينة تكشف الأعداد، فيُقفل صوت الرئيس.
    const tie = await chair().tallyPreview({ roundId });
    expect(tie).toMatchObject({
      category: "tie",
      votesHidden: false,
      approveCount: 2,
      rejectCount: 2,
    });
    // الملخص يحمل decisionCodes كلها (الأخص أولًا = decisionCode، العام آخرها لأن officialSize فارغ).
    expect(tie.decisionCodes?.[0]).toBe(tie.decisionCode);
    expect(tie.decisionCodes?.at(-1)).toBe("voting-council-size");
    const locked = await failure(
      chair().castVote({ roundId, packageId, value: "reject", idempotencyKey: key() })
    );
    expect(stopsOf(locked)).toContain(PREVIEW_LOCK_STOP);
    // رمز خاص للقفل لا sod_violation العام، ومعلن في بطاقة T15.
    expect(PREVIEW_LOCK_STOP).toBe("vote_locked_after_preview");
    expect(TRANSITIONS.cast_vote.stopReasons).toContain("vote_locked_after_preview");
    // إعادة الصوت نفسه لا تكتب شيئًا ولا تُرفض (لا تغيير بعد الرؤية).
    const chairVotes = (await activeVotes(roundId)).filter(
      vote => vote.voterUserId === seed.users.committee_chair
    );
    expect(chairVotes.map(vote => vote.value)).toEqual(["approve"]);
    expect(
      (await chair().castVote({ roundId, packageId, value: "approve", idempotencyKey: key() }))
        .voteId
    ).toBe(chairVotes[0].id);
    // العضو الذي لم يعاين يغيّر صوته قبل الإغلاق.
    const before = (await activeVotes(roundId)).find(
      vote => vote.voterUserId === seed.users.committee_member
    )!;
    expect(
      (await member().castVote({ roundId, packageId, value: "approve", idempotencyKey: key() }))
        .voteId
    ).not.toBe(before.id);
    expect(await chair().closeRound({ roundId, idempotencyKey: key() })).toMatchObject({
      category: "majority",
    });
  });

  it("من كشفت له المعاينة الأعداد لا يغيّر حضور أحد بعدها، ومعاينة ثانية بعد تغيّر الأصوات أو الحضور لا تكشف الفرق", async () => {
    const { packageId, roundId } = await readyRound();
    await chair().castVote({ roundId, packageId, value: "approve", idempotencyKey: key() });
    await member().castVote({ roundId, packageId, value: "reject", idempotencyKey: key() });
    await chair2().castVote({ roundId, packageId, value: "approve", idempotencyKey: key() });
    expect(await chair().tallyPreview({ roundId })).toMatchObject({
      category: "incomplete",
      votesHidden: true,
      approveCount: 0,
    });
    // تسجيل غياب من لم يصوّت قبل أي كشف مسموح (غائب فعلًا)، فيكتمل التصويت وتُكشف الأعداد مرة.
    await chair().recordAttendance({
      roundId,
      userId: member2,
      attendance: "absent",
      idempotencyKey: key(),
    });
    expect(await chair().tallyPreview({ roundId })).toMatchObject({
      category: "majority",
      votesHidden: false,
      approveCount: 2,
      rejectCount: 1,
      eligibleVoterCount: 3,
    });
    // الحالة نفسها: إعادة المعاينة تعيد الأعداد نفسها (لا جديد يُكشف).
    expect(await chair().tallyPreview({ roundId })).toMatchObject({
      category: "majority",
      votesHidden: false,
      approveCount: 2,
      rejectCount: 1,
    });
    // (أ) من رأى الأعداد لا يغيّر حضور أحد في الجولة بعدها، ولا حضوره هو.
    for (const attendance of ["present", "excused"] as const)
      expect(
        stopsOf(
          await failure(
            chair().recordAttendance({
              roundId,
              userId: member2,
              attendance,
              idempotencyKey: key(),
            })
          )
        )
      ).toContain(PREVIEW_LOCK_STOP);
    const attendanceOf = async (userId: number) =>
      (
        await database.db
          .select()
          .from(deliberationParticipants)
          .where(
            and(
              eq(deliberationParticipants.roundId, roundId),
              eq(deliberationParticipants.userId, userId)
            )
          )
      )[0].attendance;
    expect(await attendanceOf(member2)).toBe("absent");
    // (ب) تغيّر صوت عضو بعد الكشف: المعاينة الكاشفة الثانية تُرفض ولا تُرجع أعدادًا.
    await member().castVote({ roundId, packageId, value: "approve", idempotencyKey: key() });
    const changed = await failure(chair().tallyPreview({ roundId }));
    expect(stopsOf(changed)).toContain(PREVIEW_LOCK_STOP);
    expect(changed).not.toHaveProperty("approveCount");
    // العضو يسجل حضوره بنفسه (مسموح)، فيصير التصويت غير مكتمل: المعاينة المخفية مسموحة ولا تحمل قيمًا.
    await second().recordAttendance({
      roundId,
      userId: member2,
      attendance: "present",
      idempotencyKey: key(),
    });
    expect(await chair().tallyPreview({ roundId })).toMatchObject({
      category: "incomplete",
      votesHidden: true,
      approveCount: 0,
      rejectCount: 0,
      abstainCount: 0,
      votedCount: 3,
    });
    // صوته يكمل التصويت بحالة غير التي كُشفت: لا كشف ثانٍ يعطي الفرق.
    await second().castVote({ roundId, packageId, value: "reject", idempotencyKey: key() });
    expect(stopsOf(await failure(chair().tallyPreview({ roundId })))).toContain(PREVIEW_LOCK_STOP);
    const previews = (await roundEvents(roundId))
      .filter(event => event.kind === "tally_previewed")
      .map(event => (event.detail as { countsRevealed?: boolean }).countsRevealed);
    expect(previews).toEqual([false, true, true, false]);
    // الإغلاق يحسب النتيجة ويكشفها للجميع بعده.
    expect(await chair().closeRound({ roundId, idempotencyKey: key() })).toMatchObject({
      category: "majority",
    });
  });

  it("تغيير غير جوهري بعد فتح الجولة (dataRevision يزيد بحدث package_minor_divergence) لا يمنع التصويت، والحزمة المنسوخة تمنعه", async () => {
    const { id, packageId, roundId } = await readyRound();
    await chair().castVote({ roundId, packageId, value: "approve", idempotencyKey: key() });
    // الحزمة هنا مصطنعة فيعدّها مقارن الحقيقي جوهرية، فيُحاكى أثر مسار minor في bumpDataRevision كما هو: dataRevision يزيد
    // وحدث package_minor_divergence، والحزمة غير منسوخة والمداولة awaiting_vote.
    await database.db
      .update(supportApplications)
      .set({ dataRevision: 1 })
      .where(eq(supportApplications.id, id));
    await database.db.insert(applicationEvents).values({
      applicationId: id,
      actorUserId: seed.users.researcher,
      actorRole: "system",
      eventType: "package_minor_divergence",
      message: "تغيير غير جوهري",
      visibility: "staff",
      metadata: { packageId, reasons: ["revision_only"] },
    });
    expect(await appRow(id)).toMatchObject({
      dataRevision: 1,
      deliberationStatus: "awaiting_vote",
    });
    expect(await roundRow(roundId)).toMatchObject({ status: "open" });
    for (const caller of [member(), chair2(), second()])
      await caller.castVote({ roundId, packageId, value: "approve", idempotencyKey: key() });
    expect(await activeVotes(roundId)).toHaveLength(4);
    // تغيير الصوت مسموح أيضًا، والحزمة المنسوخة (T18 أو T19) ترفض التصويت package_stale.
    await database.db
      .update(deliberationPackages)
      .set({ supersededAt: now(), supersededReason: "material_change" })
      .where(eq(deliberationPackages.id, packageId));
    expect(
      stopsOf(
        await failure(
          member().castVote({ roundId, packageId, value: "reject", idempotencyKey: key() })
        )
      )
    ).toContain("package_stale");
  });

  it("T16 دون نتيجة: لتصويت غير مكتمل يُقبل بسبب، فتُعاد الجولة (needs_represent) بحدث closed_without_result", async () => {
    const { id, packageId, roundId } = await readyRound();
    await voteAll(roundId, packageId, ["approve"]);
    const closed = await chair().closeRound({
      roundId,
      closeWithoutResultReason: "غادر عضوان الجلسة قبل التصويت",
      idempotencyKey: key(),
    });
    expect(closed).toMatchObject({
      category: "incomplete",
      outcome: "needs_represent",
      axes: { deliberation: "needs_represent" },
    });
    expect(await roundRow(roundId)).toMatchObject({
      status: "closed",
      resultCategory: "incomplete",
      outcome: "needs_represent",
      outcomeReason: "غادر عضوان الجلسة قبل التصويت",
    });
    expect((await roundEvents(roundId)).at(-1)?.kind).toBe("closed_without_result");
    expect(await appRow(id)).toMatchObject({ deliberationStatus: "needs_represent" });
    const notes = await database.db
      .select()
      .from(userNotifications)
      .where(
        and(
          eq(userNotifications.applicationId, id),
          eq(userNotifications.kind, "round_needs_represent")
        )
      );
    expect(notes.map(note => note.recipientUserId).sort((a, b) => a - b)).toEqual([
      seed.users.researcher,
    ]);
  });

  it("T17: التعادل مع ترجيح الرئيس في السياسة يُحسم بصوت ترجيح منفصل بسبب، ولا يرجّح غير الرئيس، ومن لقطة الجولة لا من النسخة الحالية", async () => {
    await database.db
      .update(criteriaPolicyVersions)
      .set({
        workflowSchema: {
          voting: {
            chairCastingVote: true,
            scoreMapping: { unanimous: 25, majority: 12, minority: 0 },
          },
        },
      })
      .where(eq(criteriaPolicyVersions.id, seed.policyVersionId));
    const { id, packageId, roundId } = await readyRound();
    await database.db
      .update(criteriaPolicyVersions)
      .set({ workflowSchema: null })
      .where(eq(criteriaPolicyVersions.id, seed.policyVersionId));
    expect((await member().package({ roundId })).round).toMatchObject({
      scoreMapped: true,
      castingVoteEnabled: true,
    });
    await voteAll(roundId, packageId, ["approve", "reject", "approve", "reject"]);
    expect(await chair().tallyPreview({ roundId })).toMatchObject({
      category: "tie",
      castingVoteAvailable: true,
    });
    expect(
      (
        await failure(
          chair2().castTiebreak({
            roundId,
            value: "approve",
            reason: "ترجيح من غير الرئيس",
            idempotencyKey: key(),
          })
        )
      ).code
    ).toBe("FORBIDDEN");
    const result = await chair().castTiebreak({
      roundId,
      value: "approve",
      reason: "الحالة أشد حاجة بحسب التقرير",
      idempotencyKey: key(),
    });
    expect(result).toEqual({ category: "majority" });
    expect(await roundRow(roundId)).toMatchObject({
      status: "closed",
      resultCategory: "majority",
      castingVoteUsed: 1,
      outcome: "decision_ready",
    });
    const casting = (await activeVotes(roundId)).filter(vote => vote.isCastingVote === 1);
    expect(casting.map(vote => [vote.voterUserId, vote.value, vote.activeKey])).toEqual([
      [seed.users.committee_chair, "approve", `${roundId}:${seed.users.committee_chair}:1`],
    ]);
    expect(await appRow(id)).toMatchObject({ deliberationStatus: "awaiting_decision" });
  });

  it("(voting-casting-vote، التصرف الآمن): الترجيح يرجّح جانب الرئيس وحده: رئيس صوّت رفضًا لا يرجّح موافقة، ورئيس ممتنع لا يرجّح فيُغلق tie ويُعاد العرض", async () => {
    await database.db
      .update(criteriaPolicyVersions)
      .set({ workflowSchema: { voting: { chairCastingVote: true } } })
      .where(eq(criteriaPolicyVersions.id, seed.policyVersionId));
    const opposite = await readyRound();
    await voteAll(opposite.roundId, opposite.packageId, ["reject", "approve", "approve", "reject"]);
    expect(await chair().tallyPreview({ roundId: opposite.roundId })).toMatchObject({
      category: "tie",
      castingVoteAvailable: true,
    });
    const flipped = await failure(
      chair().castTiebreak({
        roundId: opposite.roundId,
        value: "approve",
        reason: "ترجيح يخالف صوت الرئيس",
        idempotencyKey: key(),
      })
    );
    expect(stopsOf(flipped)).toEqual(["tie_no_casting"]);
    expect(flipped.message).toContain("الترجيح يرجّح الجانب");
    expect(flipped.message).not.toMatch(DECISION_CODE_IN_TEXT);
    expect((await activeVotes(opposite.roundId)).filter(vote => vote.isCastingVote === 1)).toEqual(
      []
    );
    expect(
      await chair().castTiebreak({
        roundId: opposite.roundId,
        value: "reject",
        reason: "ترجيح جانب الرئيس",
        idempotencyKey: key(),
      })
    ).toEqual({ category: "minority" });

    const abstained = await readyRound();
    await voteAll(abstained.roundId, abstained.packageId, [
      "abstain",
      "approve",
      "approve",
      "reject",
    ]);
    const preview = await chair().tallyPreview({ roundId: abstained.roundId });
    expect(preview).toMatchObject({ category: "tie", castingVoteAvailable: false });
    expect(preview.decisionCodes).toContain("voting-casting-vote");
    expect(
      stopsOf(
        await failure(
          chair().castTiebreak({
            roundId: abstained.roundId,
            value: "approve",
            reason: "ترجيح بعد الامتناع",
            idempotencyKey: key(),
          })
        )
      )
    ).toEqual(["tie_no_casting"]);
    expect(
      await chair().closeRound({ roundId: abstained.roundId, idempotencyKey: key() })
    ).toMatchObject({ category: "tie", outcome: "needs_represent" });
  });

  it(" تعادل والترجيح مفعّل لكن رئيس اللقطة انتهت عضويته أثناء الجولة: لا يُطلب ترجيحه، فيغلق رئيس سارٍ الجولة tie ولا يعلق الطلب", async () => {
    await database.db
      .update(criteriaPolicyVersions)
      .set({ workflowSchema: { voting: { chairCastingVote: true } } })
      .where(eq(criteriaPolicyVersions.id, seed.policyVersionId));
    const { id, packageId, roundId } = await readyRound();
    await voteAll(roundId, packageId, ["approve", "reject", "approve", "reject"]);
    // والرئيس قادر: الإغلاق بلا ترجيح مرفوض casting_vote_pending (كما هو).
    const pending = await failure(chair().closeRound({ roundId, idempotencyKey: key() }));
    expect(stopsOf(pending)).toEqual(["tie_no_casting"]);
    // الترجيح المعلّق ليس قرارًا مؤسسيًا مطلوبًا: لا رمز قرار يُرفق به.
    expect(workflowCauseOf(pending)?.decisionCode).toBeUndefined();
    // تنتهي عضوية رئيس اللقطة، ويصير chair2 (عضو في اللقطة) رئيسًا بعضوية سارية فيدير الجولة.
    const ended = now();
    await database.db
      .update(committeeMemberships)
      .set({
        effectiveTo: ended,
        endReason: "انتهاء التكليف",
        endedByUserId: seed.users.approval_authority,
        activeKey: null,
      })
      .where(
        and(
          eq(committeeMemberships.committeeId, committeeId),
          inArray(committeeMemberships.userId, [seed.users.committee_chair, seed.users.chair2])
        )
      );
    await database.db.insert(committeeMemberships).values({
      committeeId,
      userId: seed.users.chair2,
      memberRole: "chair",
      effectiveFrom: ended,
      grantedByUserId: seed.users.approval_authority,
      grantedAt: ended,
      activeKey: `${committeeId}:${seed.users.chair2}`,
    });
    // رئيس اللقطة لا يستطيع T17 الآن (القاعدة 12)، وchair2 ليس رئيسًا في اللقطة (القاعدة 9).
    expect(
      (
        await failure(
          chair().castTiebreak({
            roundId,
            value: "approve",
            reason: "ترجيح بعد انتهاء العضوية",
            idempotencyKey: key(),
          })
        )
      ).code
    ).toBe("FORBIDDEN");
    expect(
      (
        await failure(
          chair2().castTiebreak({
            roundId,
            value: "approve",
            reason: "ترجيح من غير رئيس اللقطة",
            idempotencyKey: key(),
          })
        )
      ).code
    ).toBe("FORBIDDEN");
    expect(await chair2().closeRound({ roundId, idempotencyKey: key() })).toMatchObject({
      category: "tie",
      outcome: "needs_represent",
      axes: { deliberation: "needs_represent" },
    });
    expect(await appRow(id)).toMatchObject({ deliberationStatus: "needs_represent" });
    expect(await roundRow(roundId)).toMatchObject({
      status: "closed",
      resultCategory: "tie",
      castingVoteUsed: 0,
    });
  });

  it("التعادل بلا ترجيح: الإغلاق tie يعيد العرض، والترجيح مرفوض tie_no_casting؛ ثم إعادة العرض بحزمة جديدة تفتح الجولة 2 بلقطة جديدة", async () => {
    const { id, evaluationId, packageId, roundId } = await readyRound();
    await voteAll(roundId, packageId, ["approve", "reject", "approve", "reject"]);
    expect(
      stopsOf(
        await failure(
          chair().castTiebreak({
            roundId,
            value: "approve",
            reason: "محاولة ترجيح",
            idempotencyKey: key(),
          })
        )
      )
    ).toContain("tie_no_casting");
    expect(await chair().closeRound({ roundId, idempotencyKey: key() })).toMatchObject({
      category: "tie",
      outcome: "needs_represent",
      axes: { deliberation: "needs_represent" },
    });
    // إعادة العرض: يُحيل الباحث من جديد (T13، يحاكيه الاختبار بحزمة جديدة ومداولة in_preparation)، ثم يفتح الرئيس جولة تالية.
    await database.db
      .update(deliberationPackages)
      .set({ supersededAt: now(), supersededReason: "re_referred" })
      .where(eq(deliberationPackages.id, packageId));
    const next = await insertPackage(id, evaluationId);
    await database.db
      .update(supportApplications)
      .set({ deliberationStatus: "in_preparation", state: "ready_for_committee" })
      .where(eq(supportApplications.id, id));
    await database.db
      .update(committeeMemberships)
      .set({
        effectiveTo: now(),
        endReason: "انتهاء",
        endedByUserId: seed.users.approval_authority,
        activeKey: null,
      })
      .where(
        and(
          eq(committeeMemberships.committeeId, committeeId),
          eq(committeeMemberships.userId, member2)
        )
      );
    const second2 = await chair().openRound({
      applicationId: id,
      packageId: next,
      idempotencyKey: key(),
    });
    expect(second2.roundNumber).toBe(2);
    expect((await roundRow(second2.roundId)).memberSnapshot).not.toContainEqual(
      expect.objectContaining({ userId: member2 })
    );
    expect((await roundRow(second2.roundId)).councilSize).toBe(3);
  });

  it("storageProxy يفتح للجنة مرفقًا مدرجًا بـ committeeViewable في حزمة جولة الفاعل وحدها، ويرفض عضوًا بالدور خارج اللقطة ومرفقًا خارج الحزمة، ويسجّل كل محاولة", async () => {
    const app = await prepared();
    const docRow = async (documentType: string) => {
      const storageKey = `support-applications/${app.id}/${randomUUID()}.pdf`;
      const created = await database.db.insert(applicationDocuments).values({
        applicationId: app.id,
        documentType,
        originalFilename: "doc.pdf",
        storageKey,
        storageUrl: `/files/${storageKey}`,
        mimeType: "application/pdf",
        sizeBytes: 100,
        uploadedByUserId: seed.users.applicant,
        visibility: "applicant",
      });
      return { id: Number(created[0].insertId), storageKey };
    };
    const inPackage = await docRow("bank_statement");
    const notInPackage = await docRow("bank_statement");
    await database.db
      .update(deliberationPackages)
      .set({
        documentSummary: [
          {
            id: inPackage.id,
            type: "bank_statement",
            verificationState: "verified",
            committeeViewable: true,
          },
          {
            id: notInPackage.id,
            type: "bank_statement",
            verificationState: "verified",
            committeeViewable: false,
          },
        ],
      })
      .where(eq(deliberationPackages.id, app.packageId));
    await chair().openRound({
      applicationId: app.id,
      packageId: app.packageId,
      idempotencyKey: key(),
    });
    const outsiderRow = await database.db.insert(users).values({
      openId: `cm_outsider_${randomUUID().slice(0, 8)}`,
      name: "عضو خارج اللقطة",
      role: "staff",
      loginMethod: "password",
    });
    const outsider = Number(outsiderRow[0].insertId);
    await database.db.insert(userRoles).values({
      userId: outsider,
      role: "committee_member",
      grantedByUserId: seed.users.system_admin,
    });
    const open = async (userId: number, storageKey: string) => {
      const res: Record<string, any> = { statusCode: 200, headersSent: false };
      res.set = () => res;
      res.status = (code: number) => {
        res.statusCode = code;
        return res;
      };
      res.send = () => res;
      res.redirect = (code: number) => {
        res.statusCode = code;
        return res;
      };
      const handler = createStorageProxyHandler({
        ...defaultStorageProxyDeps,
        authenticate: async () => ({ id: userId, roles: ["committee_member"] }),
        getObject: async () => ({ type: "redirect", url: "https://signed.test/object" }),
      });
      await handler({ params: { 0: storageKey }, headers: {} } as never, res as never);
      return res.statusCode;
    };
    expect(await open(seed.users.committee_member, inPackage.storageKey)).toBe(307);
    expect(await open(outsider, inPackage.storageKey)).toBe(403);
    expect(await open(seed.users.committee_member, notInPackage.storageKey)).toBe(403);
    const log = await database.db
      .select()
      .from(sensitiveAccessLog)
      .where(
        and(
          eq(sensitiveAccessLog.applicationId, app.id),
          eq(sensitiveAccessLog.resource, "document")
        )
      );
    expect(log.map(row => [row.userId, row.resourceId, row.scope, row.allowed])).toEqual([
      [seed.users.committee_member, inPackage.id, "committee", 1],
      [outsider, inPackage.id, "committee", 0],
      [seed.users.committee_member, notInPackage.id, "committee", 0],
    ]);
    // audit.accessLog المدقق يقرأ السجل الأحدث أولًا بمؤشر، وغيره FORBIDDEN.
    const auditor = auditRouter.createCaller(ctxFor(seed.users.auditor, ["auditor"]));
    const first = await auditor.accessLog({ applicationId: app.id, limit: 2 });
    expect(first.items.map(item => [item.userId, item.resource, item.allowed])).toEqual([
      [seed.users.committee_member, "document", false],
      [outsider, "document", false],
    ]);
    expect(first.nextCursor).toBe(first.items[1].id);
    const second = await auditor.accessLog({
      applicationId: app.id,
      limit: 2,
      cursor: first.nextCursor!,
    });
    expect(second.items.map(item => [item.userId, item.allowed])).toEqual([
      [seed.users.committee_member, true],
    ]);
    expect(second.nextCursor).toBeNull();
    expect((await auditor.accessLog({ userId: outsider })).items).toHaveLength(1);
    await expect(
      auditRouter
        .createCaller(ctxFor(seed.users.committee_chair, ["committee_chair"]))
        .accessLog({})
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
  });

  it("التزامن: ثلاثة أصوات متوازية تُسجَّل كلها، وصوتان متوازيان للعضو نفسه يتركان صوتًا ساريًا واحدًا، وإغلاقان متوازيان يغلقان مرة واحدة", async () => {
    const { id, packageId, roundId } = await readyRound();
    const [a, b, c] = [member(), chair2(), second()];
    const results = await Promise.all([
      a.castVote({ roundId, packageId, value: "approve", idempotencyKey: key() }),
      b.castVote({ roundId, packageId, value: "approve", idempotencyKey: key() }),
      c.castVote({ roundId, packageId, value: "reject", idempotencyKey: key() }),
    ]);
    expect(new Set(results.map(item => item.voteId)).size).toBe(3);
    const doubles = await Promise.allSettled([
      chair().castVote({ roundId, packageId, value: "approve", idempotencyKey: key() }),
      chair().castVote({ roundId, packageId, value: "reject", idempotencyKey: key() }),
    ]);
    expect(doubles.every(item => item.status === "fulfilled")).toBe(true);
    expect(
      (await activeVotes(roundId)).filter(
        vote => vote.voterUserId === seed.users.committee_chair && vote.isCastingVote === 0
      )
    ).toHaveLength(1);
    expect(await activeVotes(roundId)).toHaveLength(4);
    const closes = await Promise.allSettled([
      chair().closeRound({ roundId, idempotencyKey: key() }),
      chair().closeRound({ roundId, idempotencyKey: key() }),
    ]);
    expect(closes.filter(item => item.status === "fulfilled")).toHaveLength(1);
    const rejected = closes.find(item => item.status === "rejected") as PromiseRejectedResult;
    expect(["BAD_REQUEST", "CONFLICT"]).toContain((rejected.reason as { code: string }).code);
    expect((await roundEvents(roundId)).filter(event => event.kind === "closed")).toHaveLength(1);
    expect(
      await database.db
        .select()
        .from(applicationEvents)
        .where(
          and(
            eq(applicationEvents.applicationId, id),
            eq(applicationEvents.transitionKey, "close_round")
          )
        )
    ).toHaveLength(1);
  });

  it("T19: الإعادة للدراسة من انتظار القرار ببنود: needs_represent وتحقق ناقص وطلب استكمال committee_return والحزمة منسوخة والجولة لا يُبنى عليها قرار", async () => {
    const { id, packageId, roundId } = await readyRound();
    await voteAll(roundId, packageId, ["approve", "approve", "approve", "approve"]);
    await chair().closeRound({ roundId, idempotencyKey: key() });
    expect(
      (
        await failure(
          member().returnToResearch({
            applicationId: id,
            reason: "نقص في التقرير",
            idempotencyKey: key(),
          })
        )
      ).code
    ).toBe("FORBIDDEN");
    expect(
      stopsOf(
        await failure(
          chair2().returnToResearch({
            applicationId: id,
            reason: "نقص في التقرير",
            idempotencyKey: key(),
          })
        )
      )
    ).toContain("not_session_manager");
    const items = [
      {
        code: "identity",
        labelAr: "صورة الهوية",
        howToSubmitAr: "ارفعها من صفحة الطلب",
        documentType: "identity",
      },
    ];
    const result = await chair().returnToResearch({
      applicationId: id,
      reason: "يلزم تحديث صورة الهوية",
      completionItems: items,
      idempotencyKey: key(),
    });
    expect(result.axes).toMatchObject({
      deliberation: "needs_represent",
      verification: "incomplete",
    });
    const requests = await database.db
      .select()
      .from(completionRequests)
      .where(eq(completionRequests.applicationId, id));
    expect(requests.map(row => [row.source, row.status, row.requestedByUserId])).toEqual([
      ["committee_return", "open", null],
    ]);
    expect(
      (
        await database.db
          .select()
          .from(deliberationPackages)
          .where(eq(deliberationPackages.id, packageId))
      )[0]
    ).toMatchObject({ supersededReason: "returned_to_research" });
    expect(await roundRow(roundId)).toMatchObject({
      status: "closed",
      outcome: "returned_to_research",
    });
    expect(await appRow(id)).toMatchObject({
      deliberationStatus: "needs_represent",
      verificationStatus: "incomplete",
      stopReasonCode: "missing_documents",
    });
    expect(
      (
        await database.db
          .select()
          .from(userNotifications)
          .where(
            and(
              eq(userNotifications.applicationId, id),
              eq(userNotifications.kind, "completion_requested")
            )
          )
      ).map(note => note.recipientUserId)
    ).toEqual([seed.users.applicant]);
  });

  it("جولاتي وقيد الإعداد: التبويبات حسب صوتي وحالة الجولة، والفئة بعد الإغلاق فقط، والحزمة المنسوخة لا تظهر، والعضو لا يصل إلى قيد الإعداد", async () => {
    const waiting = await prepared();
    const queue = await chair().preparationQueue();
    expect(queue.map(row => row.applicationId)).toContain(waiting.id);
    expect(queue.find(row => row.applicationId === waiting.id)).toMatchObject({
      packageId: waiting.packageId,
      dataRevisionMatches: true,
    });
    expect(JSON.stringify(queue)).not.toMatch(/applicantData|monthlyIncome|phone/);
    expect((await failure(member().preparationQueue())).code).toBe("FORBIDDEN");
    const stale = await prepared();
    await database.db
      .update(deliberationPackages)
      .set({ supersededAt: now(), supersededReason: "material_change" })
      .where(eq(deliberationPackages.id, stale.packageId));
    expect((await chair().preparationQueue()).map(row => row.applicationId)).not.toContain(
      stale.id
    );

    const { roundId, packageId } = await readyRound();
    expect((await member().myRounds({ tab: "awaiting_my_vote" })).map(row => row.roundId)).toEqual([
      roundId,
    ]);
    await member().castVote({ roundId, packageId, value: "approve", idempotencyKey: key() });
    expect(await member().myRounds({ tab: "awaiting_my_vote" })).toEqual([]);
    const open = await member().myRounds({ tab: "open" });
    expect(open).toEqual([
      expect.objectContaining({
        roundId,
        roundNumber: 1,
        status: "open",
        packageId,
        me: { attendance: "present", recusal: "none", voted: true },
      }),
    ]);
    expect(open[0]).not.toHaveProperty("resultCategory");
    await voteAll(roundId, packageId, ["approve", "approve", "approve", "approve"]);
    await chair().closeRound({ roundId, idempotencyKey: key() });
    expect(await member().myRounds({ tab: "open" })).toEqual([]);
    // N من العضويات السارية (officialSize فارغ): في tally.ts الأساس لا يغيّر الفئة بل يوسمها، فـ A = D = N إجماع.
    expect((await member().myRounds({ tab: "closed" }))[0]).toMatchObject({
      roundId,
      status: "closed",
      resultCategory: "unanimous",
    });
    const outsider = committeeRouter.createCaller(
      ctxFor(seed.users.researcher2, ["committee_member"])
    );
    expect(await outsider.myRounds({ tab: "closed" })).toEqual([]);
  });

  it("العضويات (القاعدة 10): منح بشرط الدور ومن غير مانحه ولا للنفس، ومتساوي الأثر، ومُدقَّق ومُشعَر به؛ والإنهاء لا ينهيه مدير جولات اللجنة ولا يمس جولة مفتوحة", async () => {
    const candidateId = Number(
      (
        await database.db.insert(users).values({
          openId: `cm_cand_${randomUUID().slice(0, 8)}`,
          name: "مرشح",
          role: "staff",
          loginMethod: "password",
        })
      )[0].insertId
    );
    await database.db.insert(userRoles).values({
      userId: candidateId,
      role: "committee_member",
      grantedByUserId: seed.users.approval_authority,
    });
    const effectiveFrom = new Date(Date.now() + 60_000); // بعيد بما يكفي فلا يصير ساريًا قبل list على قاعدة بطيئة (كان +1s فيتذبذب)
    // مانح الدور لا يمنح العضوية.
    const sameGrantor = await failure(
      authority().memberships.grant({
        committeeId,
        userId: candidateId,
        memberRole: "member",
        effectiveFrom,
        idempotencyKey: key(),
      })
    );
    expect(sameGrantor.code).toBe("FORBIDDEN");
    const authority2 = committeeRouter.createCaller(
      ctxFor(seed.users.authority2, ["approval_authority"])
    );
    // بلا دور الرئيس لا عضوية رئاسة.
    expect(
      (
        await failure(
          authority2.memberships.grant({
            committeeId,
            userId: candidateId,
            memberRole: "chair",
            effectiveFrom,
            idempotencyKey: key(),
          })
        )
      ).code
    ).toBe("BAD_REQUEST");
    const grantKey = key();
    const granted = await authority2.memberships.grant({
      committeeId,
      userId: candidateId,
      memberRole: "member",
      effectiveFrom,
      idempotencyKey: grantKey,
    });
    expect(
      await authority2.memberships.grant({
        committeeId,
        userId: candidateId,
        memberRole: "member",
        effectiveFrom,
        idempotencyKey: key(),
      })
    ).toEqual(granted);
    expect(
      await database.db
        .select()
        .from(committeeMemberships)
        .where(eq(committeeMemberships.userId, candidateId))
    ).toHaveLength(1);
    const audits = await database.db
      .select()
      .from(systemAuditEvents)
      .where(eq(systemAuditEvents.eventType, "committee_membership_granted"));
    expect(audits).toHaveLength(1);
    const notes = await database.db
      .select()
      .from(userNotifications)
      .where(eq(userNotifications.kind, "committee_membership_changed"));
    expect(notes.map(note => [note.recipientUserId, note.dedupeKey])).toEqual([
      [seed.users.approval_authority, `gov:${audits[0].id}:${seed.users.approval_authority}`],
    ]);
    const list = await authority().memberships.list({ committeeId });
    expect(list.memberships.find(row => row.id === granted.membershipId)).toMatchObject({
      userId: candidateId,
      memberRole: "member",
      active: false,
    });
    expect(JSON.stringify(await authority().memberships.candidates())).not.toMatch(/email|phone/);
    expect((await failure(member().memberships.list())).code).toBe("FORBIDDEN");

    // جولة مفتوحة ثم إنهاء عضوية عضو فيها: يبقى صوته مقبولًا فيها (اللقطة).
    const { roundId, packageId } = await readyRound();
    const membership = (
      await database.db
        .select()
        .from(committeeMemberships)
        .where(
          and(
            eq(committeeMemberships.userId, member2),
            eq(committeeMemberships.committeeId, committeeId)
          )
        )
    )[0];
    // صاحب اعتماد يحمل رئاسة سارية في اللجنة لا ينهي العضوية.
    await database.db.insert(userRoles).values({
      userId: seed.users.authority2,
      role: "committee_chair",
      grantedByUserId: seed.users.system_admin,
    });
    await database.db.insert(committeeMemberships).values({
      committeeId,
      userId: seed.users.authority2,
      memberRole: "chair",
      effectiveFrom: new Date(now().getTime() - 1000),
      grantedByUserId: seed.users.approval_authority,
      grantedAt: now(),
      activeKey: `${committeeId}:${seed.users.authority2}`,
    });
    const managing = committeeRouter.createCaller(
      ctxFor(seed.users.authority2, ["approval_authority", "committee_chair"])
    );
    expect(
      (
        await failure(
          managing.memberships.end({
            membershipId: membership.id,
            effectiveTo: new Date(Date.now() + 1000),
            reason: "انتهاء التكليف",
            idempotencyKey: key(),
          })
        )
      ).code
    ).toBe("FORBIDDEN");
    expect(
      (
        await failure(
          authority().memberships.end({
            membershipId: membership.id,
            effectiveTo: new Date(Date.now() - 3_600_000),
            reason: "انتهاء التكليف",
            idempotencyKey: key(),
          })
        )
      ).code
    ).toBe("BAD_REQUEST");
    const endedAt = new Date(Date.now() + 1500);
    expect(
      await authority().memberships.end({
        membershipId: membership.id,
        effectiveTo: endedAt,
        reason: "انتهاء التكليف",
        idempotencyKey: key(),
      })
    ).toEqual({ ok: true });
    expect(
      await authority().memberships.end({
        membershipId: membership.id,
        effectiveTo: endedAt,
        reason: "انتهاء التكليف",
        idempotencyKey: key(),
      })
    ).toEqual({ ok: true });
    expect(
      (
        await database.db
          .select()
          .from(committeeMemberships)
          .where(eq(committeeMemberships.id, membership.id))
      )[0]
    ).toMatchObject({
      activeKey: null,
      endedByUserId: seed.users.approval_authority,
      endReason: "انتهاء التكليف",
    });
    expect(
      await database.db
        .select()
        .from(systemAuditEvents)
        .where(eq(systemAuditEvents.eventType, "committee_membership_ended"))
    ).toHaveLength(1);
    await new Promise(resolve => setTimeout(resolve, 2100));
    expect(
      await second().castVote({ roundId, packageId, value: "approve", idempotencyKey: key() })
    ).toHaveProperty("voteId");
    expect(
      (
        await failure(
          authority().memberships.end({
            membershipId: 999_999,
            effectiveTo: new Date(Date.now() + 1000),
            reason: "غير موجود",
            idempotencyKey: key(),
          })
        )
      ).code
    ).toBe("NOT_FOUND");

    // الإنهاء الفوري بلا effectiveTo يحسبه الخادم بثانيته هو، فلا تبقى العضوية سارية بعد التأكيد ولا تضم العضو جولة تُفتح بعده.
    const chair2Membership = (
      await database.db
        .select()
        .from(committeeMemberships)
        .where(
          and(
            eq(committeeMemberships.userId, seed.users.chair2),
            eq(committeeMemberships.committeeId, committeeId)
          )
        )
    )[0];
    const before = Math.floor(Date.now() / 1000) * 1000;
    expect(
      await authority().memberships.end({
        membershipId: chair2Membership.id,
        reason: "إنهاء فوري للتكليف",
        idempotencyKey: key(),
      })
    ).toEqual({ ok: true });
    const ended = (
      await database.db
        .select()
        .from(committeeMemberships)
        .where(eq(committeeMemberships.id, chair2Membership.id))
    )[0];
    expect(ended).toMatchObject({ activeKey: null, endReason: "إنهاء فوري للتكليف" });
    expect(ended.effectiveTo!.getTime()).toBeGreaterThanOrEqual(before);
    expect(ended.effectiveTo!.getTime()).toBeLessThanOrEqual(Date.now());
    expect(ended.effectiveTo!.getTime() % 1000).toBe(0);
    const next = await prepared();
    const { roundId: nextRound } = await chair().openRound({
      applicationId: next.id,
      packageId: next.packageId,
      idempotencyKey: key(),
    });
    expect(
      ((await roundRow(nextRound)).memberSnapshot as Array<{ userId: number }>).map(
        entry => entry.userId
      )
    ).not.toContain(seed.users.chair2);
  });

  it("IDOR لكل إجراء على جولة: معرّف جولة غير موجود NOT_FOUND، وجولة طلب لست في لقطتها FORBIDDEN، وطلب في المدخل يخالف المشتق FORBIDDEN", async () => {
    const { id, roundId, packageId } = await readyRound();
    const outsiderId = Number(
      (
        await database.db.insert(users).values({
          openId: `cm_idor_${randomUUID().slice(0, 8)}`,
          name: "عضو آخر",
          role: "staff",
          loginMethod: "password",
        })
      )[0].insertId
    );
    await database.db
      .insert(userRoles)
      .values([{ userId: outsiderId, role: "committee_member", grantedByUserId: null }]);
    const outsider = committeeRouter.createCaller(ctxFor(outsiderId, ["committee_member"]));
    for (const attempt of [
      () => outsider.package({ roundId }),
      () => outsider.castVote({ roundId, packageId, value: "approve", idempotencyKey: key() }),
      () => outsider.disclose({ roundId, conflict: false, idempotencyKey: key() }),
      () =>
        outsider.recordAttendance({
          roundId,
          userId: outsiderId,
          attendance: "present",
          idempotencyKey: key(),
        }),
    ]) {
      const error = await failure(attempt());
      expect(error.code).toBe("FORBIDDEN");
      expect(stopsOf(error)).toContain("not_round_member");
    }
    for (const attempt of [
      () => member().package({ roundId: 987_654 }),
      () => chair().closeRound({ roundId: 987_654, idempotencyKey: key() }),
      () => chair().tallyPreview({ roundId: 987_654 }),
      () =>
        chair().castTiebreak({
          roundId: 987_654,
          value: "approve",
          reason: "سبب الترجيح",
          idempotencyKey: key(),
        }),
    ])
      expect((await failure(attempt())).code).toBe("NOT_FOUND");
    const other = await prepared();
    expect(
      (
        await failure(
          chair().openRound({ applicationId: other.id, packageId, idempotencyKey: key() })
        )
      ).code
    ).toBe("FORBIDDEN");
    expect(
      (
        await failure(
          chair().returnToResearch({
            applicationId: 987_654,
            reason: "طلب غير موجود",
            idempotencyKey: key(),
          })
        )
      ).code
    ).toBe("NOT_FOUND");
    // المتقدم لا يصل إلى أي إجراء في اللجنة (بوابة الصلاحية).
    const applicant = committeeRouter.createCaller(ctxFor(seed.users.applicant, ["applicant"]));
    expect((await failure(applicant.package({ roundId }))).code).toBe("FORBIDDEN");
    expect((await failure(applicant.myRounds({ tab: "open" }))).code).toBe("FORBIDDEN");
    expect(await appRow(id)).toMatchObject({ deliberationStatus: "awaiting_vote" });
  });
});
