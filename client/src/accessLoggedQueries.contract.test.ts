/**
 * كل استعلام في الواجهة يكتب صفًا في sensitive_access_log يمرر
 * { retry: false, refetchOnWindowFocus: false, refetchOnReconnect: false }، فلا يُكتب صف بلا فتح حقيقي. الكتّاب في الخادم:
 * committee.package وaudit.traceChain (كل استدعاء)، ومصدر T21 للرئيس (non_presentation_source) في applications.details
 * وapplications.decisionContext وapplications.reviewQueue (server/domain/nonPresentationAccess.ts). صفحات المتقدم لا تمر بالامتداد.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { ACCESS_LOGGED_QUERY_OPTIONS } from "./lib/support";

/** [ملف، نمط النداء] لكل استعلام يكتب صف وصول في واجهة الموظفين. */
const LOGGED_QUERIES: ReadonlyArray<[string, RegExp]> = [
  ["pages/CommitteeRound.tsx", /\.package\.useQuery\(/],
  ["pages/TraceChain.tsx", /audit\.traceChain\.useQuery\(/],
  ["pages/StaffApplicationView.tsx", /applications\.details\.useQuery\(/],
  ["pages/StaffApplicationView.tsx", /\.decisionContext\.useQuery\(/],
  ["pages/CommitteeQueue.tsx", /applications\.reviewQueue\.useQuery\(/],
  ["pages/CaseworkWorkspace.tsx", /applications\.reviewQueue\.useQuery\(/],
  ["pages/AdminDashboard.tsx", /applications\.reviewQueue\.useQuery\(/],
];

/** نص النداء من نمطه إلى قوس الإغلاق المطابق. */
function callText(source: string, pattern: RegExp): string | null {
  const match = pattern.exec(source);
  if (!match) return null;
  let depth = 0;
  for (let index = match.index + match[0].length - 1; index < source.length; index += 1) {
    if (source[index] === "(") depth += 1;
    else if (source[index] === ")" && --depth === 0) return source.slice(match.index, index + 1);
  }
  return null;
}

describe("استعلامات تكتب صف وصول", () => {
  it("الخيارات الثلاثة معًا في ثابت واحد", () => {
    expect(ACCESS_LOGGED_QUERY_OPTIONS).toEqual({
      retry: false,
      refetchOnWindowFocus: false,
      refetchOnReconnect: false,
    });
  });

  it.each(LOGGED_QUERIES)("%s يمرر ACCESS_LOGGED_QUERY_OPTIONS في نداء %s", (file, pattern) => {
    const call = callText(readFileSync(join(__dirname, file), "utf8"), pattern);
    expect(call, `${file} ${pattern}`).not.toBeNull();
    expect(call).toContain("...ACCESS_LOGGED_QUERY_OPTIONS");
  });
});
