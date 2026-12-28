/**
 * سجل بطاقات «؟» كلها. كل شاشة تجهيز لها ملفها، والمفتاح «شاشة.حقل» فريد في السجل كله (يحرسه fieldHelp.contract.test.ts).
 */
import type { FieldHelpEntry, FieldHelpModule } from "./types";
import { ADMIN_PAGES_HELP } from "./adminPages";
import { CONDITIONS_HELP } from "./conditions";
import { POLICY_EDITOR_HELP } from "./policyEditor";
import { PROGRAM_EDITOR_HELP } from "./programEditor";

export type { FieldHelpEntry, FieldHelpModule } from "./types";

export const FIELD_HELP_MODULES: Readonly<Record<string, FieldHelpModule>> = {
  policyEditor: POLICY_EDITOR_HELP,
  conditions: CONDITIONS_HELP,
  programEditor: PROGRAM_EDITOR_HELP,
  adminPages: ADMIN_PAGES_HELP,
};
export const FIELD_HELP: Readonly<Record<string, FieldHelpEntry>> = Object.assign(
  {},
  ...Object.values(FIELD_HELP_MODULES)
);
export const fieldHelp = (key: string): FieldHelpEntry | undefined => FIELD_HELP[key];
