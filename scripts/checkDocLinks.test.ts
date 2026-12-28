import { describe, expect, it } from "vitest";
import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
// @ts-expect-error plain ESM script without type declarations
import { findBrokenLinks } from "./checkDocLinks.mjs";

describe("checkDocLinks", () => {
  it("finds no broken relative markdown links in the repository docs", () => {
    expect(findBrokenLinks()).toEqual([]);
  });

  it("reports a broken link and ignores urls, anchors and code", () => {
    const root = mkdtempSync(path.join(os.tmpdir(), "doclinks-"));
    mkdirSync(path.join(root, "docs"));
    writeFileSync(path.join(root, "docs", "ok.md"), "# ok\n");
    writeFileSync(
      path.join(root, "docs", "a.md"),
      "[g](ok.md#x) [h](https://x.y/z.md) [i](#top) `[c](nope.md)`\n[b](missing.md)\n```\n[f](nope2.md)\n```\n"
    );
    expect(findBrokenLinks(root)).toEqual([{ file: "docs/a.md", line: 2, target: "missing.md" }]);
  });

  it("a missing file that .dockerignore leaves out of the image is not a broken link (the test image lacks it)", () => {
    const root = mkdtempSync(path.join(os.tmpdir(), "doclinks-"));
    mkdirSync(path.join(root, "docs"));
    writeFileSync(
      path.join(root, ".dockerignore"),
      "# comment\n**/node_modules\ndocs/dump*.json\n"
    );
    writeFileSync(path.join(root, "docs", "a.md"), "[d](dump.json) [m](missing.json)\n");
    expect(findBrokenLinks(root)).toEqual([{ file: "docs/a.md", line: 1, target: "missing.json" }]);
  });
});
