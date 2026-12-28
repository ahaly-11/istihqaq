import { describe, expect, it } from "vitest";
import { caseworkStatusLabel, statusMeta } from "./support";

describe("قاموس الحالات العربية", () => {
  it("يحوّل حالات الطلب والمهام والأدلة التقنية إلى مسميات عربية", () => {
    expect(statusMeta.under_review.label).toBe("قيد الدراسة");
    expect(caseworkStatusLabel.completed).toBe("مكتملة وموثقة");
    expect(caseworkStatusLabel.verified).toBe("موثق بعد التحقق");
  });
});
