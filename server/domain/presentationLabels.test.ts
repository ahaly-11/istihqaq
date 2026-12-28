import { DECISION_CODE_IN_TEXT } from "@shared/decisionTitles";
import { describe, expect, it } from "vitest";
import {
  arabicSafeText,
  arabicSystemLabel,
  caseworkStatusLabel,
  tieVotePolicyMessage,
} from "@shared/presentationLabels";

describe("قاموس العرض العربي الآمن", () => {
  it("يترجم جميع الحالات التقنية المستخدمة في الدراسة إلى تسميات عربية", () => {
    expect(arabicSystemLabel("verified")).toBe("موثق بعد التحقق");
    expect(arabicSystemLabel("in_progress")).toBe("قيد العمل");
    expect(arabicSystemLabel("completed")).toBe("مكتملة وموثقة");
    expect(arabicSystemLabel("verify_fact")).toBe("تحقق من حقيقة");
    expect(arabicSystemLabel("high")).toBe("عالية");
    expect(arabicSystemLabel("healthy")).toBe("لا مانع صحي ظاهر");
    expect(Object.values(caseworkStatusLabel).join(" ")).not.toMatch(/[A-Za-z_]/);
  });

  it("يعرب الرسائل السابقة ويستبدل النص المختلط بتفصيل عربي آمن", () => {
    const converted = arabicSafeText("تغيرت المهمة إلى in_progress ثم completed بعد verified.");
    expect(converted).toContain("قيد العمل");
    expect(converted).toContain("مكتملة وموثقة");
    expect(converted).toContain("موثق بعد التحقق");
    expect(converted).not.toMatch(/in_progress|completed|verified|[A-Za-z_]/);
    expect(arabicSafeText("حالة مرفق «demo.pdf»: verified.")).toBe(
      "حالة مرفق «مرفق مسجل»: موثق بعد التحقق."
    );
    expect(arabicSafeText("Internal_task_42", "تفصيل عربي مسجل")).toBe("تفصيل عربي مسجل");
  });

  it("يصرح برسالة التعادل بحكم القرار المعتمد (إعادة العرض أو ترجيح الرئيس) دون نص تقني", () => {
    expect(tieVotePolicyMessage).toContain("القرار المعتمد");
    expect(tieVotePolicyMessage).not.toMatch(DECISION_CODE_IN_TEXT);
    expect(tieVotePolicyMessage).toContain("لا يستنتج منه أغلبية ولا أقلية");
    expect(tieVotePolicyMessage).toContain("يُعاد عرض الحالة");
    expect(tieVotePolicyMessage).not.toContain("معلّق");
    expect(tieVotePolicyMessage).not.toMatch(/[A-Za-z_]/);
  });
});

describe("تسميات (المداولة والإصدارات)", () => {
  it("كل قيمة في جداول 0018 و0019 لها تسمية عربية بلا نص لاتيني، وarabicSafeText لا يكشف القيم الخام المميزة", async () => {
    const labels = await import("@shared/presentationLabels");
    const deliberation = await import("@shared/workflow/deliberation");
    const versioning = await import("@shared/workflow/versioning");
    const pairs: Array<[readonly string[], Readonly<Record<string, string>>]> = [
      [deliberation.ROUND_STATUSES, labels.ROUND_STATUS_LABELS_AR],
      [deliberation.ROUND_RESULT_CATEGORIES, labels.ROUND_RESULT_LABELS_AR],
      [deliberation.ROUND_OUTCOMES, labels.ROUND_OUTCOME_LABELS_AR],
      [deliberation.ATTENDANCE_VALUES, labels.ATTENDANCE_LABELS_AR],
      [deliberation.RECUSAL_VALUES, labels.RECUSAL_LABELS_AR],
      [deliberation.VOTE_VALUES, labels.VOTE_VALUE_LABELS_AR],
      [deliberation.COMMITTEE_MEMBER_ROLES, labels.COMMITTEE_MEMBER_ROLE_LABELS_AR],
      [deliberation.DELEGATION_SCOPES, labels.DELEGATION_SCOPE_LABELS_AR],
      [deliberation.DECISION_BASIS_VALUES, labels.DECISION_BASIS_LABELS_AR],
      [versioning.VERSION_SELECTION_RULES_USED, labels.VERSION_SELECTION_RULE_LABELS_AR],
      [versioning.EXISTING_FILES_DISPOSITIONS, labels.EXISTING_FILES_DISPOSITION_LABELS_AR],
      [versioning.POLICY_FINDING_SEVERITIES, labels.POLICY_FINDING_SEVERITY_LABELS_AR],
    ];
    for (const [values, map] of pairs) {
      expect(Object.keys(map).sort()).toEqual([...values].sort());
      for (const value of values) expect(map[value]).not.toMatch(/[A-Za-z_]/);
    }
    expect(arabicSafeText("نتيجة الجولة quorum_not_met ثم unanimity_undetermined")).not.toMatch(
      /[A-Za-z_]/
    );
    // الكلمات القصيرة الشائعة لا تُضاف إلى قائمة الاستبدال: committee_member يبقى مستبدلًا بالنص الاحتياطي كما كان.
    expect(arabicSafeText("committee_member", "احتياطي")).toBe("احتياطي");
  });
});
