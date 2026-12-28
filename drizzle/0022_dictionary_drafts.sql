-- =============================================================================================
-- 0022_dictionary_drafts.
-- بطاقة الحقل في القاموس، ونسب المسودات، ومنشأ الإجابات، ومصطلحات المؤسسة؛ قابلة لإعادة التشغيل بنمط 0017-0021 (الإجراءات المساعدة تُحذف في آخرها). لا DML ولا تعبئة:
--   * field_definitions.answerType (NULL = يُشتق بـ fallbackAnswerType) وfield_definitions.card (بطاقة الحقل، NULL = غير معلنة).
--   * criteria_policy_versions.sourceVersionId (نسب المسودة، قيد ذاتي).
--   * policy_draft_creations: UNIQUE(actorUserId, creationKey) لمنع تكرار إنشاء المسودة على مستوى القاعدة.
--   * support_applications.answerProvenance: من أين جاءت كل إجابة (كتبها المتقدم أو عُبّئت من طلب سابق).
--   * organization_settings: صف واحد لمصطلحات المؤسسة.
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
CREATE TABLE IF NOT EXISTS `policy_draft_creations` (
	`id` int AUTO_INCREMENT NOT NULL,
	`actorUserId` int NOT NULL,
	`creationKey` varchar(64) NOT NULL,
	`inputHash` char(64) NOT NULL,
	`policyId` int NOT NULL,
	`versionId` int NOT NULL,
	`createdAt` timestamp NOT NULL DEFAULT (now()),
	CONSTRAINT `policy_draft_creations_id` PRIMARY KEY(`id`),
	CONSTRAINT `policy_draft_creations_actor_key_uq` UNIQUE(`actorUserId`,`creationKey`)
);--> statement-breakpoint
CREATE TABLE IF NOT EXISTS `organization_settings` (
	`id` tinyint NOT NULL,
	`terms` json NOT NULL,
	`updatedByUserId` int,
	`updatedAt` timestamp(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	CONSTRAINT `organization_settings_id` PRIMARY KEY(`id`)
);--> statement-breakpoint
CALL `migration_add_column`('field_definitions', 'answerType', 'ALTER TABLE `field_definitions` ADD `answerType` enum(''text'',''integer'',''money'',''percent'',''date'',''single_choice'',''multi_choice'',''repeating'',''attachment'',''derived'')');--> statement-breakpoint
CALL `migration_add_column`('field_definitions', 'card', 'ALTER TABLE `field_definitions` ADD `card` json');--> statement-breakpoint
CALL `migration_add_column`('criteria_policy_versions', 'sourceVersionId', 'ALTER TABLE `criteria_policy_versions` ADD `sourceVersionId` int');--> statement-breakpoint
CALL `migration_add_column`('support_applications', 'answerProvenance', 'ALTER TABLE `support_applications` ADD `answerProvenance` json');--> statement-breakpoint
CALL `migration_add_fk`('policy_draft_creations', 'pdc_actor_fk', 'ALTER TABLE `policy_draft_creations` ADD CONSTRAINT `pdc_actor_fk` FOREIGN KEY (`actorUserId`) REFERENCES `users`(`id`) ON DELETE no action ON UPDATE no action');--> statement-breakpoint
CALL `migration_add_fk`('organization_settings', 'os_updated_by_fk', 'ALTER TABLE `organization_settings` ADD CONSTRAINT `os_updated_by_fk` FOREIGN KEY (`updatedByUserId`) REFERENCES `users`(`id`) ON DELETE no action ON UPDATE no action');--> statement-breakpoint
CALL `migration_add_fk`('criteria_policy_versions', 'cpv_source_version_fk', 'ALTER TABLE `criteria_policy_versions` ADD CONSTRAINT `cpv_source_version_fk` FOREIGN KEY (`sourceVersionId`) REFERENCES `criteria_policy_versions`(`id`) ON DELETE no action ON UPDATE no action');--> statement-breakpoint
DROP PROCEDURE IF EXISTS `migration_add_column`;--> statement-breakpoint
DROP PROCEDURE IF EXISTS `migration_add_index`;--> statement-breakpoint
DROP PROCEDURE IF EXISTS `migration_add_fk`;
