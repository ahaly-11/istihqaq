// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it } from "vitest";
// @ts-expect-error وحدة .mjs بلا تعريفات أنواع
import { HEIGHT_SCRIPT } from "./mobileMeasureLib.mjs";

type Layout = { w?: number; h?: number; scrollHeight?: number; clientHeight?: number };

function box(
  style: string,
  layout: Layout = {},
  parent: Element = document.body,
  attrs: Record<string, string> = {}
) {
  const el = document.createElement("div");
  el.setAttribute("style", style);
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v);
  const { w = 100, h = 50, scrollHeight = h, clientHeight = h } = layout;
  Object.defineProperty(el, "getBoundingClientRect", {
    value: () => ({
      width: w,
      height: h,
      top: 0,
      left: 0,
      right: w,
      bottom: h,
      x: 0,
      y: 0,
      toJSON() {},
    }),
  });
  Object.defineProperty(el, "scrollHeight", { value: scrollHeight, configurable: true });
  Object.defineProperty(el, "clientHeight", { value: clientHeight, configurable: true });
  parent.appendChild(el);
  return el;
}
const dialog = (layout: Layout = {}) => box("", layout, document.body, { role: "dialog" });
const actionBar = (style: string, layout: Layout, parent: Element = document.body) =>
  box(style, layout, parent, { "data-testid": "action-bar" });
const run = () => JSON.parse((0, eval)(HEIGHT_SCRIPT));

beforeEach(() => {
  Object.defineProperty(window, "innerHeight", { value: 844, configurable: true });
  Object.defineProperty(document.documentElement, "scrollHeight", {
    value: 2000,
    configurable: true,
  });
});
afterEach(() => {
  document.body.innerHTML = "";
});

describe("HEIGHT_SCRIPT (behavioural)", () => {
  it("(a) no visible dialog: page container, documentElement scrollHeight, scrollers outside dialogs", () => {
    box("overflow-y:auto", { scrollHeight: 900, clientHeight: 300 });
    const r = run();
    expect(r.container).toBe("page");
    expect(r.scrollHeight).toBe(2000);
    expect(r.innerHeight).toBe(844);
    expect(r.scrollers).toEqual([{ scrollHeight: 900, clientHeight: 300 }]);
  });

  it("(b) a scroller inside a hidden (zero-rect) dialog does not make the dialog the container", () => {
    const hidden = dialog({ w: 0, h: 0 });
    box("overflow-y:auto", { scrollHeight: 700, clientHeight: 100 }, hidden);
    const r = run();
    expect(r.container).toBe("page");
    expect(r.scrollHeight).toBe(2000);
    expect(r.scrollers).toEqual([]);
  });

  it("(c) two visible dialogs: the last is the container and only its descendants are scrollers", () => {
    const first = dialog({ scrollHeight: 500, clientHeight: 500 });
    box("overflow-y:auto", { scrollHeight: 111, clientHeight: 11 }, first);
    const last = dialog({ scrollHeight: 760, clientHeight: 760 });
    box("overflow-y:scroll", { scrollHeight: 1900, clientHeight: 500 }, last);
    box("overflow-y:auto", { scrollHeight: 333, clientHeight: 33 });
    const r = run();
    expect(r.container).toBe("dialog");
    expect(r.scrollHeight).toBe(760);
    expect(r.scrollers).toEqual([{ scrollHeight: 1900, clientHeight: 500 }]);
  });

  it("(d) a visible fixed action bar sets stickyBarHeight; non-fixed or zero-size gives 0", () => {
    actionBar("position:fixed;bottom:0", { h: 72 });
    expect(run().stickyBarHeight).toBe(72);
    document.body.innerHTML = "";
    actionBar("position:static", { h: 72 });
    expect(run().stickyBarHeight).toBe(0);
    document.body.innerHTML = "";
    actionBar("position:fixed", { w: 0, h: 0 });
    expect(run().stickyBarHeight).toBe(0);
  });

  it("(e) a page-level fixed action bar behind an open dialog gives stickyBarHeight 0", () => {
    actionBar("position:fixed;bottom:0", { h: 72 });
    dialog({ scrollHeight: 760, clientHeight: 760 });
    const r = run();
    expect(r.container).toBe("dialog");
    expect(r.stickyBarHeight).toBe(0);
  });

  it("(e2) a fixed action bar inside the open dialog counts", () => {
    const d = dialog({ scrollHeight: 760, clientHeight: 760 });
    actionBar("position:fixed;bottom:0", { h: 64 }, d);
    expect(run().stickyBarHeight).toBe(64);
  });
});
