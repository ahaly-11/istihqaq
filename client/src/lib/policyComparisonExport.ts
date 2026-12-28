export type ShareablePolicyComparison = {
  baseline: { versionNumber: number; status: string; changeSummary: string };
  comparison: { versionNumber: number; status: string; changeSummary: string };
  summary: { additions: number; removals: number; modifications: number };
  changes: Array<{
    section: string;
    label: string;
    before: string;
    after: string;
    kind: "added" | "removed" | "changed";
  }>;
};

const kindLabel = { added: "إضافة", removed: "حذف", changed: "تغيير" } as const;

export function policyComparisonToMarkdown(data: ShareablePolicyComparison) {
  const lines = [
    "# تقرير مقارنة إصدارات سياسة الدعم",
    "",
    `**النسخة المرجعية:** ${data.baseline.versionNumber} — ${data.baseline.changeSummary || "لا يوجد ملخص تغيير."}`,
    `**النسخة المقارنة:** ${data.comparison.versionNumber} — ${data.comparison.changeSummary || "لا يوجد ملخص تغيير."}`,
    "",
    `**ملخص الفروقات:** ${data.summary.additions} إضافة، ${data.summary.modifications} تغيير، ${data.summary.removals} حذف.`,
    "",
    "| القسم | التغيير | قبل | بعد |",
    "|---|---|---|---|",
    ...data.changes.map(
      change =>
        `| ${change.section} — ${change.label} | ${kindLabel[change.kind]} | ${change.before.replaceAll("|", "\\|")} | ${change.after.replaceAll("|", "\\|")} |`
    ),
    "",
    "> هذا التقرير يصف فروقات السياسة والمنفعة فقط. لا يتضمن بيانات متقدمين، ولا يمثل قرار أهلية أو اقتراح منفعة أو أمر صرف.",
  ];
  return lines.join("\n");
}

export function downloadPolicyComparisonMarkdown(data: ShareablePolicyComparison) {
  const blob = new Blob([policyComparisonToMarkdown(data)], {
    type: "text/markdown;charset=utf-8",
  });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = `مقارنة-سياسة-${data.baseline.versionNumber}-إلى-${data.comparison.versionNumber}.md`;
  link.click();
  URL.revokeObjectURL(url);
}
