/**
 * أنواع البنود في القوالب من القائمة الرسمية وحدها: كل نوع بند يذكره قالب (itemTypes في شرط أو ضابط، أو appliesWhen من نوع item_type ولو داخل
 * all/any/not) موجود في ITEM_TYPES (shared/workflow/household.ts، وعمود itemType في drizzle/schema.ts). النوع الغريب لا يطابق أي بند فعلي، فيبقى
 * الشرط «غير منطبق» على كل بند بصمت؛ ومثاله كتابة «appliances» بالجمع بدل الاسم الرسمي «appliance».
 */
import { describe, expect, it } from "vitest";
import { policyTemplatesV2 } from "../../../server/rulesEngine";
import { ITEM_TYPES } from "../../workflow/household";
import { CONDITION_PROGRAM_PRODUCTS, conditionProgramTemplates } from "./conditionPrograms";

/** كل قيمة تحت مفتاح itemTypes في أي عمق من القالب (شرط أو ضابط أو توجيه أو predicate متداخل). */
function itemTypesIn(value: unknown, out: string[] = []): string[] {
  if (Array.isArray(value)) {
    for (const item of value) itemTypesIn(item, out);
    return out;
  }
  if (!value || typeof value !== "object") return out;
  const node = value as Record<string, unknown>;
  if (Array.isArray(node.itemTypes)) out.push(...node.itemTypes.map(item => String(item)));
  for (const child of Object.values(node)) itemTypesIn(child, out);
  return out;
}

describe("أنواع البنود في القوالب من القائمة الرسمية ITEM_TYPES", () => {
  it("قوالب البرامج الأربعة: كل نوع بند مذكور من ITEM_TYPES؛ وملكية المسكن لبنود الترميم، وغياب البديل للأثاث والأجهزة، بأسمائها الرسمية", () => {
    const official = new Set<string>(ITEM_TYPES);
    for (const product of CONDITION_PROGRAM_PRODUCTS) {
      for (const type of itemTypesIn(conditionProgramTemplates[product]))
        expect(official.has(type), `${product}: نوع البند «${type}» خارج ITEM_TYPES`).toBe(true);
    }
    const renovation = conditionProgramTemplates.renovation.conditions;
    expect(
      itemTypesIn(renovation.find(item => item.id === "renovation.condition.owned_home"))
    ).toEqual(["renovation"]);
    expect(
      itemTypesIn(renovation.find(item => item.id === "renovation.condition.no_substitute"))
    ).toEqual(["furniture", "appliance"]);
  });

  it("قالبا النفقة والإيجار: لا نوع بند خارج ITEM_TYPES", () => {
    const official = new Set<string>(ITEM_TYPES);
    for (const product of ["nafaqa", "rent"] as const) {
      for (const type of itemTypesIn(policyTemplatesV2[product]))
        expect(official.has(type), `${product}: نوع البند «${type}» خارج ITEM_TYPES`).toBe(true);
    }
  });
});
