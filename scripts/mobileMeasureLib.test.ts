// @vitest-environment node
import { describe, expect, it } from "vitest";
import {
  heightRatio,
  exceedsMaxScreens,
  parseMaxScreens,
  parseStep,
  contentHeight,
  heightGateApplies,
  stepOutcome,
  stepsReached,
  // @ts-expect-error وحدة .mjs بلا تعريفات أنواع
} from "./mobileMeasureLib.mjs";

describe("heightRatio", () => {
  it("scrollHeight over viewport minus sticky bar", () => {
    expect(heightRatio(1688, 844, 0)).toBe(2);
    expect(heightRatio(1500, 844, 100)).toBeCloseTo(1500 / 744, 3);
  });
  it("guards a non-positive visible viewport", () => {
    expect(heightRatio(1000, 100, 100)).toBe(Infinity);
    expect(heightRatio(1000, 100, 200)).toBe(Infinity);
  });
});

describe("parseMaxScreens", () => {
  it("returns null when absent", () => expect(parseMaxScreens({ path: "/" })).toBeNull());
  it("accepts positive numbers", () => expect(parseMaxScreens({ maxScreens: 2.5 })).toBe(2.5));
  it("rejects invalid values", () => {
    for (const bad of [0, -1, "2", NaN, Infinity])
      expect(() => parseMaxScreens({ maxScreens: bad })).toThrow();
  });
});

describe("exceedsMaxScreens", () => {
  it("fails only when strictly exceeded", () => {
    expect(exceedsMaxScreens(2.5, 2.5)).toBe(false);
    expect(exceedsMaxScreens(2.51, 2.5)).toBe(true);
    expect(exceedsMaxScreens(9, null)).toBe(false);
  });
});

describe("parseStep", () => {
  it("classifies click and fill", () => {
    expect(parseStep({ click: "حفظ" })).toEqual({ type: "click", step: { click: "حفظ" } });
    expect(parseStep({ fill: { selector: "input", value: "x" } }).type).toBe("fill");
  });
  it("rejects malformed steps", () => {
    expect(() => parseStep({ fill: { selector: "", value: "x" } })).toThrow();
    expect(() => parseStep({ fill: { selector: "input" } })).toThrow();
    expect(() => parseStep({})).toThrow();
  });
});

describe("contentHeight", () => {
  it("no inner scrollers: the outer scrollHeight", () => expect(contentHeight(800, [])).toBe(800));
  it("a clipped inner scroller (bottom sheet) adds its hidden overflow", () => {
    // sheet: outer 760 (max-h 90dvh), inner body shows 500 of 1900
    expect(contentHeight(760, [{ scrollHeight: 1900, clientHeight: 500 }])).toBe(760 + 1400 - 1);
  });
  it("a scroller that is not overflowing adds 0", () => {
    expect(
      contentHeight(760, [
        { scrollHeight: 300, clientHeight: 300 },
        { scrollHeight: 200, clientHeight: 300 },
      ])
    ).toBe(760);
  });
  it("sums several scrollers", () => {
    expect(
      contentHeight(100, [
        { scrollHeight: 150, clientHeight: 100 },
        { scrollHeight: 130, clientHeight: 100 },
      ])
    ).toBe(178);
  });
  it("ignores per-scroller overflow of 1px or less (integer rounding of horizontal strips)", () => {
    expect(contentHeight(100, [{ scrollHeight: 101, clientHeight: 100 }])).toBe(100);
    expect(contentHeight(100, [{ scrollHeight: 102, clientHeight: 100 }])).toBe(101);
  });
});

describe("heightGateApplies", () => {
  it("defaults to 390 only", () => {
    expect(heightGateApplies(390, {})).toBe(true);
    expect(heightGateApplies(360, {})).toBe(false);
    expect(heightGateApplies(430, {})).toBe(false);
  });
  it("honours heightGateWidth", () =>
    expect(heightGateApplies(360, { heightGateWidth: 360 })).toBe(true));
});

describe("step outcomes", () => {
  it("records click and fill outcomes by type", () => {
    expect(stepOutcome("click", { click: "حفظ" }, "clicked")).toBe("حفظ: clicked");
    expect(stepOutcome("fill", { fill: { selector: "#a", value: "v" } }, "filled")).toBe(
      "fill #a: filled"
    );
    expect(stepOutcome("fill", { fill: { selector: "#a", value: "v" } }, "no-target")).toBe(
      "fill #a: no-target"
    );
  });
  it("stepsReached is type-aware", () => {
    const route = { steps: [{ click: "x" }, { fill: { selector: "#a", value: "v" } }] };
    expect(stepsReached(route, ["x: clicked", "fill #a: filled"])).toBe(true);
    expect(stepsReached(route, ["x: clicked", "fill #a: clicked"])).toBe(false);
    expect(stepsReached(route, ["x: filled", "fill #a: filled"])).toBe(false);
    expect(stepsReached(route, ["x: clicked"])).toBe(false);
    expect(stepsReached({}, [])).toBe(true);
  });
});
