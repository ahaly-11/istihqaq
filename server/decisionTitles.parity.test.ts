import { describe, expect, it } from "vitest";
import {
  DECISION_TITLES_AR,
  decisionTitleAr,
  UNKNOWN_DECISION_TITLE_AR,
  DECISION_CODE_IN_TEXT,
} from "@shared/decisionTitles";
import { DECISION_REGISTER_SEEDS } from "./domain/decisionRegister";

describe("عناوين القرارات المشتركة تطابق بذور السجل", () => {
  it("كل بذرة لها العنوان نفسه ولا زيادة في الخريطة", () => {
    for (const seed of DECISION_REGISTER_SEEDS)
      expect(DECISION_TITLES_AR[seed.code], seed.code).toBe(seed.titleAr);
    expect(Object.keys(DECISION_TITLES_AR).sort()).toEqual(
      DECISION_REGISTER_SEEDS.map(seed => seed.code).sort()
    );
  });
  it("لا عنوان يحوي رمزًا داخليًا (يراه غير المدقق)", () => {
    for (const [code, title] of Object.entries(DECISION_TITLES_AR)) {
      expect(title, code).not.toMatch(DECISION_CODE_IN_TEXT);
      expect(title, code).not.toMatch(/W:\d|P:\d|§/);
    }
  });
  it("رمز غير معروف يعطي عبارة عامة بلا رمز", () => {
    expect(decisionTitleAr("probe-99")).toBe(UNKNOWN_DECISION_TITLE_AR);
    expect(UNKNOWN_DECISION_TITLE_AR).not.toMatch(DECISION_CODE_IN_TEXT);
  });
});
