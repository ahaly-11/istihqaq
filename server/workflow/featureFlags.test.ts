import { afterEach, describe, expect, it } from "vitest";
import {
  TRANSITIONS,
  WORKFLOW_ACTIVE_FEATURES,
  activeEntryChecks,
  activeEntryChecksFor,
} from "@shared/workflow/transitions";
import { activeWorkflowFeatures, withWorkflowFeaturesForTest } from "./featureFlags";

describe("تجاوز ميزات المنفّذ في الاختبار", () => {
  const original = process.env.NODE_ENV;
  afterEach(() => {
    process.env.NODE_ENV = original;
  });

  it("الافتراضي WORKFLOW_ACTIVE_FEATURES («الأسرة والسقف» مفعّلة منذ)، والتجاوز يعطّلها داخل النداء وحده ثم يعود ولو رمى", async () => {
    expect(activeWorkflowFeatures()).toEqual(WORKFLOW_ACTIVE_FEATURES);
    expect(activeWorkflowFeatures()).toContain("household_caps");
    const inside = await withWorkflowFeaturesForTest([], async () =>
      activeEntryChecksFor(TRANSITIONS.propose_benefit, activeWorkflowFeatures())
    );
    expect(inside).toEqual([
      "legacy_benefit_guards",
      "amount_within_presented",
      "classification_amount_blocked",
    ]);
    expect(activeWorkflowFeatures()).toContain("household_caps");
    await expect(
      withWorkflowFeaturesForTest([], async () => {
        throw new Error("فشل داخلي");
      })
    ).rejects.toThrow("فشل داخلي");
    expect(activeWorkflowFeatures()).toContain("household_caps");
    // activeEntryChecks بالقيمة الثابتة لا تتغير بالتجاوز.
    await withWorkflowFeaturesForTest([], async () =>
      expect(activeEntryChecks(TRANSITIONS.resolve_appeal)).toEqual([
        "delegation_valid_for_exception",
        "cap_not_exceeded",
      ])
    );
    expect(activeEntryChecksFor(TRANSITIONS.resolve_appeal, [])).toEqual([
      "delegation_valid_for_exception",
    ]);
  });

  it("التجاوز لا يعمل خارج NODE_ENV=test", async () => {
    for (const env of ["production", "development", ""]) {
      process.env.NODE_ENV = env;
      await expect(withWorkflowFeaturesForTest([], async () => "x")).rejects.toThrow(
        /للاختبار وحده/
      );
      expect(activeWorkflowFeatures()).toEqual(WORKFLOW_ACTIVE_FEATURES);
    }
  });
});
