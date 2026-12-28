import { describe, expect, it } from "vitest";
import {
  DISBURSEMENT_BLOCKER_MESSAGES_AR,
  DISBURSEMENT_ENABLED,
  disbursementGateBlockers,
} from "./disbursementGate";

describe("بوابة الصرف نقطة امتداد لوحدة الصرف المعطّلة وحدها (benefits.gateStatus)", () => {
  it("disbursement_disabled أولًا ودائمًا في الإصدار الحالي، ولو كان الطلب محسومًا بمنحة معتمدة", () => {
    expect(DISBURSEMENT_ENABLED).toBe(false);
    expect(disbursementGateBlockers()).toEqual(["disbursement_disabled"]);
    expect(
      disbursementGateBlockers({
        request: "decided",
        grant: "approved",
        funding: "unallocated",
        payment: "not_created",
      })
    ).toEqual(["disbursement_disabled"]);
  });

  it("الطلب غير المحسوم أو المنحة غير المعتمدة تضيف invalid_from_state، فتعرف الواجهة ما سيبقى حاجبًا بعد التفعيل", () => {
    for (const [request, grant] of [
      ["decided", "under_approval"],
      ["decided", "cancelled"],
      ["submitted", "approved"],
      ["closed", "approved"],
    ] as const)
      expect(
        disbursementGateBlockers({
          request,
          grant,
          funding: "unallocated",
          payment: "not_created",
        } as never)
      ).toEqual(["disbursement_disabled", "invalid_from_state"]);
  });

  it("لكل حاجب رسالة عربية، ولا تَعِد أي منها بصرف أو تحويل", () => {
    for (const message of Object.values(DISBURSEMENT_BLOCKER_MESSAGES_AR))
      expect(message).toMatch(/[؀-ۿ]/);
    expect(DISBURSEMENT_BLOCKER_MESSAGES_AR.disbursement_disabled).toContain("لا ينشئ أمر صرف");
  });
});
