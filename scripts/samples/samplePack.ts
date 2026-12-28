/**
 * أداة طباعة حزمة البرامج النموذجية: تُحزم إلى dist/sample-pack.js (انظر سكربت build في package.json) وتُشغَّل: node dist/sample-pack.js.
 * تطبع JSON واحدًا بثلاثة مفاتيح: fieldSchemas (نموذج حقول كل برنامج) وconceptInputs (مدخل policyCatalog.createField لكل مفهوم،
 * ومعه مفاهيم القواعد وحدها) وdemoAnswers (إجابات تجريبية صالحة للحقول الإلزامية). قراءة فقط: لا قاعدة ولا بيئة.
 */
import { SAMPLE_DEMO_ANSWERS } from "./sampleDemoAnswers";
import {
  SAMPLE_ALL_CONCEPT_KEYS,
  SAMPLE_PRODUCTS,
  SAMPLE_RULE_ONLY_CONCEPTS,
  sampleCreateFieldInput,
  sampleFieldSchema,
} from "./samplePrograms";

export function samplePackPayload() {
  return {
    fieldSchemas: Object.fromEntries(
      SAMPLE_PRODUCTS.map(product => [product, sampleFieldSchema(product)])
    ),
    conceptInputs: [
      ...SAMPLE_ALL_CONCEPT_KEYS.map(key => sampleCreateFieldInput(key)),
      ...SAMPLE_RULE_ONLY_CONCEPTS.map(concept => ({
        key: concept.key,
        name: concept.name,
        description: concept.description,
        kind: concept.kind,
        defaultStage: concept.defaultStage,
        card: concept.card,
      })),
    ],
    demoAnswers: SAMPLE_DEMO_ANSWERS,
  };
}

process.stdout.write(`${JSON.stringify(samplePackPayload())}\n`);
