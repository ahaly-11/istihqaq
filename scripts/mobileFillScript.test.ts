// @vitest-environment jsdom
import { act, createElement, useState } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it } from "vitest";
// @ts-expect-error وحدة .mjs بلا تعريفات أنواع
import { FILL_SCRIPT } from "./mobileMeasureLib.mjs";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function Controlled() {
  const [value, setValue] = useState("");
  return createElement(
    "div",
    null,
    createElement("input", {
      id: "f",
      value,
      onChange: (e: { target: { value: string } }) => setValue(e.target.value),
    }),
    createElement("output", { id: "mirror" }, value)
  );
}

const run = (code: string) => (0, eval)(code);
let host: HTMLElement | null = null;
afterEach(() => {
  host?.remove();
  host = null;
});

describe("FILL_SCRIPT (behavioural)", () => {
  it("fills a React controlled input so state updates", () => {
    host = document.createElement("div");
    document.body.appendChild(host);
    const root = createRoot(host);
    act(() => {
      root.render(createElement(Controlled));
    });
    (Element.prototype as { scrollIntoView?: () => void }).scrollIntoView ??= () => {};
    let result: string | undefined;
    act(() => {
      result = run(FILL_SCRIPT({ fill: { selector: "#f", value: "مرحبا" } }));
    });
    expect(result).toBe("filled");
    expect((document.querySelector("#f") as HTMLInputElement).value).toBe("مرحبا");
    expect(document.querySelector("#mirror")!.textContent).toBe("مرحبا");
    act(() => root.unmount());
  });
  it("returns no-target for a missing selector", () => {
    expect(run(FILL_SCRIPT({ fill: { selector: "#missing", value: "x" } }))).toBe("no-target");
  });
});
