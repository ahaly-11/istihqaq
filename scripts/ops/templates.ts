/**
 * أداة قوالب v2 داخل صورة الإنتاج. تُحزم إلى dist/workflow-templates.js (package.json build)
 * وتُشغَّل: node dist/workflow-templates.js
 * تطبع JSON واحدًا بسبعة مفاتيح: policyTemplatesV2 وpolicyTemplateWorkflowsV2 وconditionProgramTemplates وconditionProgramTemplateWorkflows، ثم
 * fieldSchemas وsources وbenefitRules بمفاتيح المنتجات الستة. قراءة فقط: لا قاعدة ولا بيئة.
 * يقرؤها من يريد إنشاء النسخ عبر criteria.createDraft من صورة التشغيل بلا tsx.
 */
import { templatesPayload } from "./templateData";

process.stdout.write(`${JSON.stringify(templatesPayload())}\n`);
