import React from "react";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import {
  AuditChip,
  AuditRef,
  AuditViewerContext,
  DecisionCode,
  decisionLabel,
} from "@/components/DecisionCode";
import { calendarDisagreementText } from "@/components/JudgmentCard";
import { GOVERNMENT_SUPPORT_HELP_AR } from "@shared/presentationLabels";
import { DECISION_TITLES_AR, DECISION_CODE_IN_TEXT } from "@shared/decisionTitles";

afterEach(cleanup);
const withAudit = (audit: boolean, node: React.ReactNode) => (
  <AuditViewerContext.Provider value={audit}>{node}</AuditViewerContext.Provider>
);

describe("DecisionCode: العنوان لكل مستخدم والرمز للمدقق وحده", () => {
  it("غير المدقق يرى العنوان العربي ولا يرى الرمز", () => {
    render(
      withAudit(
        false,
        <p data-testid="row">
          <DecisionCode code="nafaqa-minimum-amount" /> و<AuditRef code="acceptance-threshold" />
          <AuditChip code="voting-rules" />
        </p>
      )
    );
    const text = screen.getByTestId("row").textContent ?? "";
    expect(text).toContain(DECISION_TITLES_AR["nafaqa-minimum-amount"]);
    expect(text).not.toMatch(DECISION_CODE_IN_TEXT);
    expect(screen.queryByTestId("decision-code-chip")).toBeNull();
  });

  it("بلا مزوّد الأصل الآمن إخفاء الرمز", () => {
    render(
      <p data-testid="row">
        <DecisionCode code="voting-more-info-tie" />
      </p>
    );
    expect(screen.getByTestId("row").textContent).toContain(
      DECISION_TITLES_AR["voting-more-info-tie"]
    );
    expect(screen.getByTestId("row").textContent).not.toContain("voting-more-info-tie");
  });

  it("المدقق (audit.read) يرى العنوان والرمز معًا", () => {
    render(
      withAudit(
        true,
        <p data-testid="row">
          <DecisionCode code="nafaqa-minimum-amount" />
          <AuditRef code="acceptance-threshold" />
        </p>
      )
    );
    const text = screen.getByTestId("row").textContent ?? "";
    expect(text).toContain(DECISION_TITLES_AR["nafaqa-minimum-amount"]);
    expect(text).toContain("nafaqa-minimum-amount");
    expect(text).toContain("acceptance-threshold");
    expect(screen.getAllByTestId("decision-code-chip")).toHaveLength(2);
  });

  it("رمز غير معروف يعطي عبارة عامة بلا رمز لغير المدقق", () => {
    render(
      withAudit(
        false,
        <p data-testid="row">
          <DecisionCode code="probe-99" />
        </p>
      )
    );
    expect(screen.getByTestId("row").textContent).toContain("بند في سجل القرارات");
    expect(screen.getByTestId("row").textContent).not.toContain("99");
  });

  it("النص المجرد (decisionLabel وملاحظة التقويم) يتبع المشاهد", () => {
    expect(decisionLabel("nafaqa-minimum-amount", false)).not.toMatch(DECISION_CODE_IN_TEXT);
    expect(decisionLabel("nafaqa-minimum-amount", true)).toContain("nafaqa-minimum-amount");
    const calendar = { gregorian: false, hijri: true } as Parameters<
      typeof calendarDisagreementText
    >[0];
    expect(calendarDisagreementText(calendar, "age-calendar", false)).not.toMatch(
      DECISION_CODE_IN_TEXT
    );
    expect(calendarDisagreementText(calendar, "age-calendar", true)).toContain("age-calendar");
  });
});

describe("نص المتقدم", () => {
  it("مساعدة حقل الدخل (GOVERNMENT_SUPPORT_HELP_AR) بلا رمز داخلي", () => {
    expect(GOVERNMENT_SUPPORT_HELP_AR).not.toMatch(DECISION_CODE_IN_TEXT);
    expect(GOVERNMENT_SUPPORT_HELP_AR).not.toMatch(/W:|P:|§|المرحلة \d/);
    expect(GOVERNMENT_SUPPORT_HELP_AR).toContain("الدعم الحكومي المنتظم");
  });
});
