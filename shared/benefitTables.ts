/**
 * الجدول الذي تحتاجه قاعدة المنفعة في النسخة نفسها (ruleSchema.tables): «مبلغ من الجدول» تحتاج جدول مبلغ، و«تصنيف مشروط» تحتاج جدول تصنيف.
 * مصدر واحد للخادم (فحص النشر benefit_table_missing) وللمحرر (تعطيل الخيار الذي سيرفضه النشر).
 */
export type BenefitTableKind = "amount" | "classification";

export function benefitTableKindNeeded(
  benefitType: string | null | undefined
): BenefitTableKind | null {
  return benefitType === "table_lookup"
    ? "amount"
    : benefitType === "classification_conditional"
      ? "classification"
      : null;
}

/** هل في ruleSchema.tables جدول من هذا النوع؟ */
export function hasBenefitTable(ruleSchema: unknown, kind: BenefitTableKind): boolean {
  const tables =
    ruleSchema && typeof ruleSchema === "object"
      ? (ruleSchema as { tables?: unknown }).tables
      : null;
  return (
    Array.isArray(tables) &&
    tables.some(
      table => table && typeof table === "object" && (table as { kind?: unknown }).kind === kind
    )
  );
}

/** سبب منع نوع القاعدة في هذه النسخة، أو null إن لم تكن تحتاج جدولًا أو كان جدولها موجودًا. */
export function benefitTableIssue(
  ruleSchema: unknown,
  benefitType: string | null | undefined
): string | null {
  const needed = benefitTableKindNeeded(benefitType);
  if (!needed || hasBenefitTable(ruleSchema, needed)) return null;
  return needed === "amount"
    ? "قاعدة المنفعة «مبلغ من الجدول» تحتاج جدول مبلغ منشورًا في النسخة نفسها."
    : "قاعدة المنفعة «تصنيف مشروط» تحتاج جدول تصنيف منشورًا في النسخة نفسها.";
}
