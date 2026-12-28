import { readFileSync, readdirSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";
import { AUDIT_EVENT_LABELS_AR } from "./auditEventLabels";

const root = join(import.meta.dirname, "..");

function sources(dir: string): string[] {
  return readdirSync(join(root, dir), { recursive: true, withFileTypes: true })
    .filter(entry => entry.isFile() && entry.name.endsWith(".ts"))
    .map(entry => relative(root, join(entry.parentPath, entry.name)).replaceAll("\\", "/"))
    .filter(path => !path.includes(".test.") && !path.endsWith(".support.ts"));
}

/** أسماء الأحداث التي يكتبها الخادم: نص حرفي، أو أحد فرعي شرط، أو ثابت معرّف في الملف نفسه. */
export function writtenEventTypes(text: string): string[] {
  const names = new Set<string>();
  const constant = (name: string) =>
    new RegExp(`const ${name}(?:: [^=]+)? = "([a-z_]+)"`).exec(text)?.[1];
  // event: للانتقالات في shared/workflow/transitions.ts وحدها، وeventType: لكل ما سواها.
  const field = text.includes('event: "submitted"') ? "(?:eventType|event)" : "eventType";
  for (const [, value] of text.matchAll(new RegExp(`\\b${field}:\\s*([^,;{}]+)`, "g"))) {
    for (const [, literal] of value.matchAll(/(?<!=== )"([a-z]+(?:_[a-z]+)*)"/g))
      names.add(literal);
    const name = /^([A-Z][A-Z_]+)\b/.exec(value.trim())?.[1];
    const resolved = name && constant(name);
    if (resolved) names.add(resolved);
  }
  for (const [, literal] of text.matchAll(/auditValues\(\s*[^,]+,\s*"([a-z_]+)"/g))
    names.add(literal);
  return [...names];
}

describe("أسماء أحداث سجل التدقيق", () => {
  it("كل حدث يكتبه الخادم له اسم يفهمه المدقق", () => {
    const missing: string[] = [];
    const seen = new Set<string>();
    for (const path of [...sources("server"), ...sources("shared/workflow")])
      for (const type of writtenEventTypes(readFileSync(join(root, path), "utf8"))) {
        seen.add(type);
        if (!Object.hasOwn(AUDIT_EVENT_LABELS_AR, type)) missing.push(`${type} (${path})`);
      }
    expect(missing).toEqual([]);
    // الفاحص يرى الأحداث فعلًا، ومنها ما يُكتب بثابت أو بشرط أو بدالة مساعدة.
    expect(seen.size).toBeGreaterThan(60);
    for (const type of ["vote_cast", "delegation_revoked", "user_disabled"])
      expect([...seen], type).toContain(type);
  });

  it("الأسماء عربية ومختلفة، فلا يلتبس حدثان في المرشح", () => {
    const labels = Object.values(AUDIT_EVENT_LABELS_AR);
    expect(labels.filter(label => /[A-Za-z]/.test(label))).toEqual([]);
    expect(new Set(labels).size).toBe(labels.length);
  });

  it("الفاحص يمسك حدثًا بلا اسم", () => {
    expect(writtenEventTypes('insert({ eventType: "made_up_event", message: "" })')).toEqual([
      "made_up_event",
    ]);
  });
});
