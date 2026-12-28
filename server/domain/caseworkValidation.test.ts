import { describe, expect, it } from "vitest";
import {
  factInputIssue,
  taskInputIssue,
  verificationAttemptInputIssue,
} from "./caseworkValidation";

describe("حواجز حقائق وأدلة دراسة الحالة", () => {
  it("يبقي التصريح والتحقق كسجلين منفصلين", () => {
    expect(
      factInputIssue({ valueKind: "declared", evidenceState: "verified", isPolicyValue: false })
    ).toContain("كسجل مستقل");
  });

  it("يرفض اعتماد تصريح غير متحقق منه كقيمة للسياسة", () => {
    expect(
      factInputIssue({
        valueKind: "declared",
        evidenceState: "declared",
        isPolicyValue: true,
        policyRationale: "قال المتقدم ذلك",
      })
    ).toContain("قيمة مصرحًا بها");
  });

  it("يقبل قيمة موثقة مع سبب اعتمادها", () => {
    expect(
      factInputIssue({
        valueKind: "verified",
        evidenceState: "verified",
        isPolicyValue: true,
        policyRationale: "طابق تعريف الراتب",
      })
    ).toBeNull();
  });

  it("يلزم نتيجة مكتوبة عند إكمال المهمة", () => {
    expect(taskInputIssue({ status: "completed" })).toContain("نتيجة العمل");
    expect(
      taskInputIssue({ status: "completed", resultNote: "تم طلب تعريف راتب محدث." })
    ).toBeNull();
  });

  it("محاولة تحقق متعذرة تلزم المعلومة التي تعذر التحقق منها والبديل المطلوب", () => {
    const now = new Date("2026-10-05T09:00:00Z");
    expect(
      verificationAttemptInputIssue(
        { outcome: "unavailable", alternativeRequested: "تعريف راتب" },
        now
      )
    ).toContain("المعلومة");
    expect(
      verificationAttemptInputIssue({ outcome: "unavailable", factKey: "monthlyIncome" }, now)
    ).toContain("البديل");
    expect(
      verificationAttemptInputIssue(
        { outcome: "unavailable", factKey: "monthlyIncome", alternativeRequested: "  " },
        now
      )
    ).toContain("البديل");
    expect(
      verificationAttemptInputIssue(
        {
          outcome: "unavailable",
          factKey: "monthlyIncome",
          alternativeRequested: "كشف حساب ثلاثة أشهر",
        },
        now
      )
    ).toBeNull();
  });

  it("عدم التطابق يلزم ملاحظة تشرح الفرق، والتأكيد والخطأ التقني لا يلزمان شيئًا إضافيًا", () => {
    const now = new Date("2026-10-05T09:00:00Z");
    expect(
      verificationAttemptInputIssue({ outcome: "mismatch", factKey: "monthlyIncome" }, now)
    ).toContain("الفرق");
    expect(
      verificationAttemptInputIssue(
        { outcome: "mismatch", factKey: "monthlyIncome", note: "الكشف يظهر 4,700 لا 3,400" },
        now
      )
    ).toBeNull();
    expect(verificationAttemptInputIssue({ outcome: "confirmed" }, now)).toBeNull();
    expect(verificationAttemptInputIssue({ outcome: "error" }, now)).toBeNull();
  });

  it("لا تُسجل محاولة بتاريخ في المستقبل", () => {
    const now = new Date("2026-10-05T09:00:00Z");
    expect(
      verificationAttemptInputIssue(
        { outcome: "confirmed", attemptedAt: new Date("2026-10-06T09:00:00Z") },
        now
      )
    ).toContain("المستقبل");
    expect(
      verificationAttemptInputIssue(
        { outcome: "confirmed", attemptedAt: new Date("2026-10-04T09:00:00Z") },
        now
      )
    ).toBeNull();
  });
});
