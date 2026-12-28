-- =============================================================================================
-- 0019_policy_versioning_rules_v2. مولّدة بـ drizzle-kit ثم معدّلة يدويًا لتكون
-- قابلة لإعادة التشغيل بنمط 0017 و0018 (migration_add_column/migration_add_index/migration_add_fk، وCREATE TABLE IF NOT EXISTS، وMODIFY enum توسيعًا فقط).
-- لا تمس ruleSchema ولا fieldSchema ولا أي قيمة يقرؤها المحرك: النسخ المنشورة تُقيَّم بعدها تمامًا كما قبلها.
-- التعبئة (DML) في آخر الملف، كل عبارة مشروطة بأن الصف لم يُعبَّأ بعد:
--   0) (DDL) effectiveFrom يصير timestamp(3) مثل effectiveTo.
--   1) effectiveFrom = COALESCE(effectiveFrom, publishedAt) للمنشورة والمتقاعدة.
--   2) effectiveTo = effectiveFrom للنسخة التالية للمنتج نفسه (LEAD على criteria_policies.supportTypeId مرتبًا بـ publishedAt ثم id).
--   3) كل نسخة منشورة نافذتها صفرية (effectiveTo <= effectiveFrom) تصير retired، ما لم تكن النسخة النشطة لمنتجها.
--   4) صف submitted_at لكل منتج في support_type_version_rules بأقدم effectiveFrom لنسخه.
--   5) الطلبات المقدَّمة: versionSelectionRule = legacy_active_pointer، وversionReferenceDate = versionPinnedAt = submittedAt.
--   6) engineVersion وboundaryConvention للتقييمات القائمة من ruleSchema نسختها (v1: '1' وlegacy_closed).
-- لا يُستعمل حرف علامة الاستفهام اللاتينية في هذا الملف (mysql2 يعدّه موضع معامل).
-- =============================================================================================
DROP PROCEDURE IF EXISTS `migration_add_column`;--> statement-breakpoint
CREATE PROCEDURE `migration_add_column`(IN p_table VARCHAR(64), IN p_column VARCHAR(64), IN p_ddl TEXT)
BEGIN
  IF NOT EXISTS (SELECT 1 FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = p_table AND COLUMN_NAME = p_column) THEN
    SET @migration_ddl = p_ddl;
    PREPARE migration_stmt FROM @migration_ddl;
    EXECUTE migration_stmt;
    DEALLOCATE PREPARE migration_stmt;
  END IF;
END;--> statement-breakpoint
DROP PROCEDURE IF EXISTS `migration_add_index`;--> statement-breakpoint
CREATE PROCEDURE `migration_add_index`(IN p_table VARCHAR(64), IN p_index VARCHAR(64), IN p_ddl TEXT)
BEGIN
  IF NOT EXISTS (SELECT 1 FROM information_schema.STATISTICS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = p_table AND INDEX_NAME = p_index) THEN
    SET @migration_ddl = p_ddl;
    PREPARE migration_stmt FROM @migration_ddl;
    EXECUTE migration_stmt;
    DEALLOCATE PREPARE migration_stmt;
  END IF;
END;--> statement-breakpoint
DROP PROCEDURE IF EXISTS `migration_add_fk`;--> statement-breakpoint
CREATE PROCEDURE `migration_add_fk`(IN p_table VARCHAR(64), IN p_fk VARCHAR(64), IN p_ddl TEXT)
BEGIN
  IF NOT EXISTS (SELECT 1 FROM information_schema.TABLE_CONSTRAINTS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = p_table AND CONSTRAINT_NAME = p_fk AND CONSTRAINT_TYPE = 'FOREIGN KEY') THEN
    SET @migration_ddl = p_ddl;
    PREPARE migration_stmt FROM @migration_ddl;
    EXECUTE migration_stmt;
    DEALLOCATE PREPARE migration_stmt;
  END IF;
END;--> statement-breakpoint
CREATE TABLE IF NOT EXISTS `dictionary_mappings` (
	`id` int AUTO_INCREMENT NOT NULL,
	`policyVersionId` int NOT NULL,
	`fieldKey` varchar(96) NOT NULL,
	`sourceOptionId` varchar(64) NOT NULL,
	`targetBandId` varchar(64),
	`decisionCode` varchar(32),
	CONSTRAINT `dictionary_mappings_id` PRIMARY KEY(`id`),
	CONSTRAINT `dictionary_mappings_version_field_option_uq` UNIQUE(`policyVersionId`,`fieldKey`,`sourceOptionId`)
);--> statement-breakpoint
CREATE TABLE IF NOT EXISTS `human_judgments` (
	`id` int AUTO_INCREMENT NOT NULL,
	`applicationId` int NOT NULL,
	`policyVersionId` int NOT NULL,
	`judgmentKey` varchar(96) NOT NULL,
	`scope` enum('application','household','person','item') NOT NULL,
	`scopeRefId` int,
	`result` enum('satisfied','not_satisfied','partial','unknown') NOT NULL,
	`rationale` text NOT NULL,
	`evidenceIds` json NOT NULL,
	`recordedByUserId` int NOT NULL,
	`recordedAt` timestamp NOT NULL,
	`supersedesJudgmentId` int,
	`escalationTaskId` int,
	CONSTRAINT `human_judgments_id` PRIMARY KEY(`id`)
);--> statement-breakpoint
CREATE TABLE IF NOT EXISTS `support_type_version_rules` (
	`id` int AUTO_INCREMENT NOT NULL,
	`supportTypeId` int NOT NULL,
	`rule` enum('submitted_at','completed_at') NOT NULL,
	`effectiveFrom` timestamp(3) NOT NULL,
	`effectiveTo` timestamp(3),
	`documentReference` varchar(255) NOT NULL,
	`setByUserId` int,
	`createdAt` timestamp NOT NULL DEFAULT (now()),
	CONSTRAINT `support_type_version_rules_id` PRIMARY KEY(`id`)
);--> statement-breakpoint
ALTER TABLE `case_study_tasks` MODIFY COLUMN `taskType` enum('evidence_request','verify_fact','human_judgment','follow_up','committee_brief','negotiation','lower_quote','escalation','reverification') NOT NULL;--> statement-breakpoint
ALTER TABLE `field_definitions` MODIFY COLUMN `kind` enum('numeric_band','select','condition','control','date_compare','multi_select','human_judgment','derived') NOT NULL;--> statement-breakpoint
CALL `migration_add_column`('application_evaluations', 'engineVersion', 'ALTER TABLE `application_evaluations` ADD `engineVersion` varchar(16)');--> statement-breakpoint
CALL `migration_add_column`('application_evaluations', 'boundaryConvention', 'ALTER TABLE `application_evaluations` ADD `boundaryConvention` varchar(48)');--> statement-breakpoint
CALL `migration_add_column`('application_evaluations', 'outputs', 'ALTER TABLE `application_evaluations` ADD `outputs` json');--> statement-breakpoint
CALL `migration_add_column`('application_facts', 'periodStart', 'ALTER TABLE `application_facts` ADD `periodStart` date');--> statement-breakpoint
CALL `migration_add_column`('application_facts', 'periodEnd', 'ALTER TABLE `application_facts` ADD `periodEnd` date');--> statement-breakpoint
CALL `migration_add_column`('application_facts', 'sourceKind', 'ALTER TABLE `application_facts` ADD `sourceKind` enum(''official_source'',''document'',''declaration'')');--> statement-breakpoint
CALL `migration_add_column`('application_facts', 'supersedesFactId', 'ALTER TABLE `application_facts` ADD `supersedesFactId` int');--> statement-breakpoint
CALL `migration_add_column`('application_facts', 'changeKind', 'ALTER TABLE `application_facts` ADD `changeKind` enum(''changed_fact'',''correction'')');--> statement-breakpoint
CALL `migration_add_column`('case_study_tasks', 'strength', 'ALTER TABLE `case_study_tasks` ADD `strength` enum(''mandatory'',''non_binding'',''preferred'',''if_possible'',''permissive'',''unspecified'')');--> statement-breakpoint
CALL `migration_add_column`('case_study_tasks', 'blocksDecision', 'ALTER TABLE `case_study_tasks` ADD `blocksDecision` int DEFAULT 1 NOT NULL');--> statement-breakpoint
CALL `migration_add_column`('case_study_tasks', 'outcome', 'ALTER TABLE `case_study_tasks` ADD `outcome` enum(''done'',''not_possible'',''not_needed'')');--> statement-breakpoint
CALL `migration_add_column`('case_study_tasks', 'notPossibleReason', 'ALTER TABLE `case_study_tasks` ADD `notPossibleReason` text');--> statement-breakpoint
-- effectiveFrom بدقة effectiveTo نفسها (timestamp(3))، فلا تتداخل نسختان متعاقبتان في ثانية النشر. توسيع للدقة فقط: القيم القائمة
-- (ثوانٍ كاملة) تبقى كما هي، وتكراره لا يضر، ولا يمس updatedAt (لا ON UPDATE لـ ALTER).
ALTER TABLE `criteria_policy_versions` MODIFY COLUMN `effectiveFrom` timestamp(3) NULL;--> statement-breakpoint
CALL `migration_add_column`('criteria_policy_versions', 'effectiveTo', 'ALTER TABLE `criteria_policy_versions` ADD `effectiveTo` timestamp(3)');--> statement-breakpoint
CALL `migration_add_column`('criteria_policy_versions', 'intakeSuspendedAt', 'ALTER TABLE `criteria_policy_versions` ADD `intakeSuspendedAt` timestamp(3)');--> statement-breakpoint
CALL `migration_add_column`('criteria_policy_versions', 'intakeSuspendedByUserId', 'ALTER TABLE `criteria_policy_versions` ADD `intakeSuspendedByUserId` int');--> statement-breakpoint
CALL `migration_add_column`('criteria_policy_versions', 'intakeSuspensionNote', 'ALTER TABLE `criteria_policy_versions` ADD `intakeSuspensionNote` text');--> statement-breakpoint
CALL `migration_add_column`('criteria_policy_versions', 'existingFilesDisposition', 'ALTER TABLE `criteria_policy_versions` ADD `existingFilesDisposition` enum(''continue_on_version'',''reassess_on_successor'')');--> statement-breakpoint
CALL `migration_add_column`('criteria_policy_versions', 'contentHash', 'ALTER TABLE `criteria_policy_versions` ADD `contentHash` char(64)');--> statement-breakpoint
CALL `migration_add_column`('field_definitions', 'valueSchema', 'ALTER TABLE `field_definitions` ADD `valueSchema` json');--> statement-breakpoint
CALL `migration_add_column`('field_definitions', 'subject', 'ALTER TABLE `field_definitions` ADD `subject` enum(''application'',''household'',''person'',''item'')');--> statement-breakpoint
CALL `migration_add_column`('field_definitions', 'options', 'ALTER TABLE `field_definitions` ADD `options` json');--> statement-breakpoint
CALL `migration_add_column`('support_applications', 'versionReferenceDate', 'ALTER TABLE `support_applications` ADD `versionReferenceDate` timestamp');--> statement-breakpoint
CALL `migration_add_column`('support_applications', 'versionSelectionRule', 'ALTER TABLE `support_applications` ADD `versionSelectionRule` enum(''submitted_at'',''completed_at'',''legacy_active_pointer'')');--> statement-breakpoint
CALL `migration_add_column`('support_applications', 'versionPinnedAt', 'ALTER TABLE `support_applications` ADD `versionPinnedAt` timestamp');--> statement-breakpoint
CALL `migration_add_fk`('dictionary_mappings', 'dm_policy_version_fk', 'ALTER TABLE `dictionary_mappings` ADD CONSTRAINT `dm_policy_version_fk` FOREIGN KEY (`policyVersionId`) REFERENCES `criteria_policy_versions`(`id`) ON DELETE no action ON UPDATE no action');--> statement-breakpoint
CALL `migration_add_fk`('human_judgments', 'hj_application_fk', 'ALTER TABLE `human_judgments` ADD CONSTRAINT `hj_application_fk` FOREIGN KEY (`applicationId`) REFERENCES `support_applications`(`id`) ON DELETE no action ON UPDATE no action');--> statement-breakpoint
CALL `migration_add_fk`('human_judgments', 'hj_policy_version_fk', 'ALTER TABLE `human_judgments` ADD CONSTRAINT `hj_policy_version_fk` FOREIGN KEY (`policyVersionId`) REFERENCES `criteria_policy_versions`(`id`) ON DELETE no action ON UPDATE no action');--> statement-breakpoint
CALL `migration_add_fk`('human_judgments', 'hj_recorded_by_fk', 'ALTER TABLE `human_judgments` ADD CONSTRAINT `hj_recorded_by_fk` FOREIGN KEY (`recordedByUserId`) REFERENCES `users`(`id`) ON DELETE no action ON UPDATE no action');--> statement-breakpoint
CALL `migration_add_fk`('human_judgments', 'hj_supersedes_fk', 'ALTER TABLE `human_judgments` ADD CONSTRAINT `hj_supersedes_fk` FOREIGN KEY (`supersedesJudgmentId`) REFERENCES `human_judgments`(`id`) ON DELETE no action ON UPDATE no action');--> statement-breakpoint
CALL `migration_add_fk`('human_judgments', 'hj_escalation_task_fk', 'ALTER TABLE `human_judgments` ADD CONSTRAINT `hj_escalation_task_fk` FOREIGN KEY (`escalationTaskId`) REFERENCES `case_study_tasks`(`id`) ON DELETE no action ON UPDATE no action');--> statement-breakpoint
CALL `migration_add_fk`('support_type_version_rules', 'stvr_support_type_fk', 'ALTER TABLE `support_type_version_rules` ADD CONSTRAINT `stvr_support_type_fk` FOREIGN KEY (`supportTypeId`) REFERENCES `support_types`(`id`) ON DELETE no action ON UPDATE no action');--> statement-breakpoint
CALL `migration_add_fk`('support_type_version_rules', 'stvr_set_by_fk', 'ALTER TABLE `support_type_version_rules` ADD CONSTRAINT `stvr_set_by_fk` FOREIGN KEY (`setByUserId`) REFERENCES `users`(`id`) ON DELETE no action ON UPDATE no action');--> statement-breakpoint
CALL `migration_add_index`('human_judgments', 'human_judgments_application_key_idx', 'CREATE INDEX `human_judgments_application_key_idx` ON `human_judgments` (`applicationId`,`judgmentKey`)');--> statement-breakpoint
CALL `migration_add_index`('support_type_version_rules', 'support_type_version_rules_type_effective_idx', 'CREATE INDEX `support_type_version_rules_type_effective_idx` ON `support_type_version_rules` (`supportTypeId`,`effectiveFrom`)');--> statement-breakpoint
CALL `migration_add_fk`('application_facts', 'af_supersedes_fk', 'ALTER TABLE `application_facts` ADD CONSTRAINT `af_supersedes_fk` FOREIGN KEY (`supersedesFactId`) REFERENCES `application_facts`(`id`) ON DELETE no action ON UPDATE no action');--> statement-breakpoint
CALL `migration_add_fk`('criteria_policy_versions', 'cpv_intake_suspended_by_fk', 'ALTER TABLE `criteria_policy_versions` ADD CONSTRAINT `cpv_intake_suspended_by_fk` FOREIGN KEY (`intakeSuspendedByUserId`) REFERENCES `users`(`id`) ON DELETE no action ON UPDATE no action');--> statement-breakpoint
CALL `migration_add_index`('criteria_policy_versions', 'criteria_policy_versions_status_effective_idx', 'CREATE INDEX `criteria_policy_versions_status_effective_idx` ON `criteria_policy_versions` (`status`,`effectiveFrom`)');--> statement-breakpoint
-- ── التعبئة (DML) بعد عبارات البنية. كل عبارة مشروطة فتكرارها لا يغيّر شيئًا. updatedAt يُسند إلى نفسه حيث يوجد ON UPDATE. ──
-- (1): بداية النافذة للمنشورة والمتقاعدة.
UPDATE `criteria_policy_versions` SET `effectiveFrom` = `publishedAt`, `updatedAt` = `updatedAt`
WHERE `effectiveFrom` IS NULL AND `publishedAt` IS NOT NULL AND `status` IN ('published', 'retired');--> statement-breakpoint
-- (2): نهاية النافذة = بداية النسخة التالية للمنتج نفسه، مرتبة بـ (publishedAt، النشطة أخيرًا، id) لأن العمودين بدقة ثانية
-- والمعرّف يُعطى عند إنشاء المسودة لا عند النشر. النسخة النشطة (active_support_type_policies) لا تأخذ
-- نهاية هنا أبدًا. الجدول المشتق بدالة نافذة يُجسَّد فلا يصطدم بقيد «تعديل الجدول المقروء».
UPDATE `criteria_policy_versions` `v`
INNER JOIN (
  SELECT `x`.`id`, LEAD(`x`.`effectiveFrom`) OVER (PARTITION BY `p`.`supportTypeId` ORDER BY `x`.`publishedAt`, (`ap`.`policyVersionId` IS NOT NULL), `x`.`id`) AS `nextFrom`
  FROM `criteria_policy_versions` `x` INNER JOIN `criteria_policies` `p` ON `p`.`id` = `x`.`policyId`
  LEFT JOIN `active_support_type_policies` `ap` ON `ap`.`policyVersionId` = `x`.`id`
  WHERE `x`.`status` IN ('published', 'retired') AND `x`.`publishedAt` IS NOT NULL AND `x`.`effectiveFrom` IS NOT NULL
) `w` ON `w`.`id` = `v`.`id`
LEFT JOIN `active_support_type_policies` `a` ON `a`.`policyVersionId` = `v`.`id`
SET `v`.`effectiveTo` = `w`.`nextFrom`, `v`.`updatedAt` = `v`.`updatedAt`
WHERE `v`.`effectiveTo` IS NULL AND `w`.`nextFrom` IS NOT NULL AND `a`.`policyVersionId` IS NULL;--> statement-breakpoint
-- (2، تصحيح): المؤشر النشط هو السلطة في البيانات القديمة (0002 جعلته MAX(id) لا آخر منشورة). لكل منتج له مؤشر نشط
-- النشطة نافذتها مفتوحة [F,∞)، وكل نسخة غير نشطة تبدأ عند F أو بعده نافذتها صفرية [t,t)، وكل نسخة غير نشطة تبدأ قبله وتتجاوزه تنتهي
-- عند F. فلا يختار selectPolicyVersion بالتاريخ نسخة غير النشطة لأي تاريخ بعد F. متساوية الأثر: القيم حتمية، وتكرارها لا يغيّر شيئًا.
UPDATE `criteria_policy_versions` `v`
INNER JOIN `criteria_policies` `p` ON `p`.`id` = `v`.`policyId`
INNER JOIN `active_support_type_policies` `a` ON `a`.`supportTypeId` = `p`.`supportTypeId`
INNER JOIN `criteria_policy_versions` `av` ON `av`.`id` = `a`.`policyVersionId`
SET `v`.`effectiveTo` = CASE WHEN `v`.`id` = `av`.`id` THEN NULL WHEN `v`.`effectiveFrom` >= `av`.`effectiveFrom` THEN `v`.`effectiveFrom` ELSE `av`.`effectiveFrom` END,
    `v`.`updatedAt` = `v`.`updatedAt`
WHERE `v`.`status` IN ('published', 'retired') AND `v`.`effectiveFrom` IS NOT NULL AND `av`.`effectiveFrom` IS NOT NULL
  AND (
    (`v`.`id` = `av`.`id` AND `v`.`effectiveTo` IS NOT NULL)
    OR (`v`.`id` <> `av`.`id` AND `v`.`effectiveFrom` >= `av`.`effectiveFrom` AND (`v`.`effectiveTo` IS NULL OR `v`.`effectiveTo` <> `v`.`effectiveFrom`))
    OR (`v`.`id` <> `av`.`id` AND `v`.`effectiveFrom` < `av`.`effectiveFrom` AND (`v`.`effectiveTo` IS NULL OR `v`.`effectiveTo` > `av`.`effectiveFrom`))
  );--> statement-breakpoint
-- (3): نسخة منشورة بلا نافذة (نُشرت التالية في الثانية نفسها) تُعلَّم retired، ويطبعها --report. النسخة النشطة لا تُمس.
UPDATE `criteria_policy_versions` `v` LEFT JOIN `active_support_type_policies` `a` ON `a`.`policyVersionId` = `v`.`id`
SET `v`.`status` = 'retired', `v`.`updatedAt` = `v`.`updatedAt`
WHERE `v`.`status` = 'published' AND `v`.`effectiveFrom` IS NOT NULL AND `v`.`effectiveTo` IS NOT NULL AND `v`.`effectiveTo` <= `v`.`effectiveFrom` AND `a`.`policyVersionId` IS NULL;--> statement-breakpoint
-- (4): قاعدة اختيار النسخة على مستوى المنتج، submitted_at من أقدم بداية سريان لنسخه.
INSERT INTO `support_type_version_rules` (`supportTypeId`, `rule`, `effectiveFrom`, `effectiveTo`, `documentReference`, `setByUserId`, `createdAt`)
SELECT `p`.`supportTypeId`, 'submitted_at', MIN(`v`.`effectiveFrom`), NULL, 'قيمة مبدئية من المنصة: المرجع تاريخ التقديم.', NULL, now()
FROM `criteria_policy_versions` `v` INNER JOIN `criteria_policies` `p` ON `p`.`id` = `v`.`policyId`
WHERE `v`.`status` IN ('published', 'retired') AND `v`.`effectiveFrom` IS NOT NULL
  AND NOT EXISTS (SELECT 1 FROM `support_type_version_rules` `r` WHERE `r`.`supportTypeId` = `p`.`supportTypeId`)
GROUP BY `p`.`supportTypeId`;--> statement-breakpoint
-- (5): الطلبات المقدَّمة ثُبّتت نسختها بالمؤشر النشط وقت التقديم. المسودات تُثبَّت عند تقديمها (insertEvaluation.versionPin).
UPDATE `support_applications` SET `versionSelectionRule` = 'legacy_active_pointer', `versionReferenceDate` = `submittedAt`, `versionPinnedAt` = `submittedAt`, `updatedAt` = `updatedAt`
WHERE `versionSelectionRule` IS NULL AND `submittedAt` IS NOT NULL AND `requestStatus` <> 'draft';--> statement-breakpoint
-- (6): سياق المحرك للتقييمات القائمة، بمنطق evaluationEngineInfo تمامًا (server/workflow/insertEvaluation.ts).
UPDATE `application_evaluations` `e` INNER JOIN `criteria_policy_versions` `v` ON `v`.`id` = `e`.`policyVersionId`
SET `e`.`engineVersion` = IF(JSON_EXTRACT(`v`.`ruleSchema`, '$.schemaVersion') = 2, '2.0', '1'),
    `e`.`boundaryConvention` = IF(JSON_EXTRACT(`v`.`ruleSchema`, '$.schemaVersion') = 2, COALESCE(JSON_UNQUOTE(JSON_EXTRACT(`v`.`ruleSchema`, '$.boundaryConvention')), 'lower_inclusive_upper_exclusive'), 'legacy_closed')
WHERE `e`.`engineVersion` IS NULL;
