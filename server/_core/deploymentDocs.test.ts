/**
 * دليل النشر لا يعد بإعداد لا يصل إلى التطبيق: كل متغير تشغيل في جداول docs/deployment.md ممرَّر في docker-compose.prod.yml،
 * والمتغيرات الإلزامية في ملف Compose موجودة كلها في .env.production.example. (--env-file يعوّض ${...} وحدها ولا يمرر غيرها إلى الحاوية.)
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const read = (file: string) =>
  readFileSync(path.resolve(import.meta.dirname, "../..", file), "utf8");
const guide = read("docs/deployment.md");
const compose = read("docker-compose.prod.yml");
const example = read(".env.production.example");

/** أسماء المتغيرات في العمود الأول من جداول الدليل. */
const documented = Array.from(
  new Set(
    guide
      .split(/\r?\n/)
      .filter(line => line.startsWith("| `"))
      .flatMap(line =>
        Array.from(line.split("|")[1].matchAll(/`([A-Z][A-Z0-9_]+)`/g), match => match[1])
      )
  )
);

describe("دليل النشر يطابق ملف Compose للإنتاج", () => {
  it("كل متغير موثق يصل إلى الحاوية", () => {
    expect(documented.length).toBeGreaterThan(20);
    expect(documented.filter(name => !new RegExp(`^ {6,}${name}:`, "m").test(compose))).toEqual([]);
  });
  it("كل متغير إلزامي في ملف Compose موجود في .env.production.example", () => {
    const required = Array.from(
      new Set(
        Array.from(compose.matchAll(/^(?!\s*#).*?\$\{([A-Z0-9_]+):\?\}/gm), match => match[1])
      )
    );
    expect(required.length).toBeGreaterThan(3);
    expect(required.filter(name => !new RegExp(`^${name}=`, "m").test(example))).toEqual([]);
  });
});
