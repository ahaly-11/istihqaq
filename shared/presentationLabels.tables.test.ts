/**
 * نصوص العرض المعتمدة تمامًا: عبارة النظام لخارج مجال الجدول
 * ووصف قيم جدول الإيجار.
 */
import { describe, expect, it } from "vitest";
import { AMOUNT_OUT_OF_DOMAIN_LABELS_AR, RENT_SAVING_ROW_LABEL_AR } from "./presentationLabels";

describe("نصوص الجداول المعتمدة تمامًا", () => {
  it("خارج مجال الجدول في النسخة «قاعدة مالية غير محددة ضمن هذا الإصدار» كما يسجلها النظام", () => {
    expect(AMOUNT_OUT_OF_DOMAIN_LABELS_AR.undefined_in_version).toBe(
      "قاعدة مالية غير محددة ضمن هذا الإصدار"
    );
  });

  it("ووصف الوفر «الوفر الشهري، وليس مبلغ إعانة»", () => {
    expect(RENT_SAVING_ROW_LABEL_AR).toBe("الوفر الشهري، وليس مبلغ إعانة");
  });
});
