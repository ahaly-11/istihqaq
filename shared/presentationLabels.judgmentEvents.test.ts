import { describe, expect, it } from "vitest";
import { arabicSafeText, arabicSystemLabel, JUDGMENT_EVENT_LABELS_AR } from "./presentationLabels";

describe("تسميات أحداث الأحكام التي ليست مخرج بطاقة", () => {
  it("judgment_recorded وescalation_answered لهما تسمية عربية بلا نص لاتيني، ويستبدلهما arabicSafeText", () => {
    expect(Object.keys(JUDGMENT_EVENT_LABELS_AR).sort()).toEqual([
      "escalation_answered",
      "judgment_recorded",
    ]);
    for (const [key, label] of Object.entries(JUDGMENT_EVENT_LABELS_AR)) {
      expect(label, key).not.toMatch(/[A-Za-z_]/);
      expect(arabicSystemLabel(key)).toBe(label);
    }
    const text = arabicSafeText("حدث escalation_answered بعد judgment_recorded");
    expect(text).toContain(JUDGMENT_EVENT_LABELS_AR.escalation_answered);
    expect(text).toContain(JUDGMENT_EVENT_LABELS_AR.judgment_recorded);
    expect(text).not.toMatch(/[A-Za-z_]/);
  });
});
