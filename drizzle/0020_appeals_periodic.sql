-- =============================================================================================
-- 0020_appeals_periodic: الاعتراض، وإيقاف المنحة، وإعادة التحقق الدورية.
-- مولّدة بـ drizzle-kit ثم معدّلة يدويًا لتكون قابلة لإعادة التشغيل بنمط 0017-0019 (migration_add_column/migration_add_index/migration_add_fk
-- التي تقرأ information_schema قبل التنفيذ، وCREATE TABLE IF NOT EXISTS، وMODIFY enum توسيعًا فقط). الإجراءات المساعدة تُحذف في آخر 0021.
--   * application_appeals: الاعتراض بأنواعه الثلاثة، وopenKey فريد يجعل الاعتراض المفتوح واحدًا لكل طلب.
--   * grant_suspensions: علامة إيقاف المنحة عند انقضاء الاستحقاق، وactiveKey فريد.
--   * application_decisions.appealId، وapplication_decision_reopenings.source (staff افتراضيًا لكل صف قائم)،
--     وsupport_applications.previousApplicationId وresubmissionStatement (إعادة التقديم بدليل جديد).
--   * application_documents.documentDate وexpiresAt، وappealId لمرفقات الاعتراض.
--   * sensitive_access_log.resource يُوسَّع بـ non_presentation_source.
--   * case_study_tasks.createdByUserId يقبل NULL (= النظام) لمهمة reverification التي ينشئها T30 (periodic_reverification).
-- لا تعبئة (DML): لا اعتراض ولا إيقاف قبل هذه الهجرة، والقيمة الافتراضية لـ source تغطي إعادات الفتح القائمة. ولا تُفتح مهلة اعتراض بأثر رجعي
-- للقرارات السابقة (المهلة تبدأ من إرسال إشعار القرار)؛ وفتحها إن لزم قرار من الجهة لا تعبئة.
-- لا تمس ruleSchema ولا fieldSchema ولا أي قيمة يقرؤها المحرك.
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
CREATE TABLE IF NOT EXISTS `application_appeals` (
	`id` int AUTO_INCREMENT NOT NULL,
	`applicationId` int NOT NULL,
	`decisionId` int NOT NULL,
	`type` enum('data_correction','rule_application','exception_request') NOT NULL,
	`status` enum('received','under_review','accepted','rejected','withdrawn') NOT NULL,
	`statement` text NOT NULL,
	`filedByUserId` int NOT NULL,
	`filedOnBehalf` int NOT NULL DEFAULT 0,
	`filedAt` timestamp NOT NULL,
	`deadlineId` int,
	`reviewerUserId` int,
	`assignedAt` timestamp,
	`resolution` text,
	`resolvedByUserId` int,
	`resolvedAt` timestamp,
	`reopeningId` int,
	`replacementDecisionId` int,
	`delegationId` int,
	`openKey` varchar(32),
	CONSTRAINT `application_appeals_id` PRIMARY KEY(`id`),
	CONSTRAINT `application_appeals_open_key_uq` UNIQUE(`openKey`)
);--> statement-breakpoint
CREATE TABLE IF NOT EXISTS `grant_suspensions` (
	`id` int AUTO_INCREMENT NOT NULL,
	`applicationId` int NOT NULL,
	`decisionId` int NOT NULL,
	`reason` enum('entitlement_ended','manual') NOT NULL,
	`raisedByUserId` int,
	`raisedAt` timestamp NOT NULL,
	`liftedAt` timestamp,
	`liftedByUserId` int,
	`note` text,
	`activeKey` varchar(32),
	CONSTRAINT `grant_suspensions_id` PRIMARY KEY(`id`),
	CONSTRAINT `grant_suspensions_active_key_uq` UNIQUE(`activeKey`)
);--> statement-breakpoint
-- توسيع فقط (القيم القائمة كما هي)، وتكراره لا يضر.
ALTER TABLE `sensitive_access_log` MODIFY COLUMN `resource` enum('package','document','trace_chain','non_presentation_source') NOT NULL;--> statement-breakpoint
-- T30: مهمة إعادة التحقق ينشئها النظام، فمنشئها NULL = النظام. توسيع فقط (NOT NULL إلى NULL)، والقيم القائمة كما هي، وتكراره لا يضر.
ALTER TABLE `case_study_tasks` MODIFY COLUMN `createdByUserId` int;--> statement-breakpoint
CALL `migration_add_column`('application_decision_reopenings', 'source', 'ALTER TABLE `application_decision_reopenings` ADD `source` enum(''staff'',''appeal'') DEFAULT ''staff'' NOT NULL');--> statement-breakpoint
CALL `migration_add_column`('application_decisions', 'appealId', 'ALTER TABLE `application_decisions` ADD `appealId` int');--> statement-breakpoint
CALL `migration_add_column`('application_documents', 'documentDate', 'ALTER TABLE `application_documents` ADD `documentDate` date');--> statement-breakpoint
CALL `migration_add_column`('application_documents', 'expiresAt', 'ALTER TABLE `application_documents` ADD `expiresAt` date');--> statement-breakpoint
CALL `migration_add_column`('application_documents', 'appealId', 'ALTER TABLE `application_documents` ADD `appealId` int');--> statement-breakpoint
CALL `migration_add_column`('support_applications', 'previousApplicationId', 'ALTER TABLE `support_applications` ADD `previousApplicationId` int');--> statement-breakpoint
CALL `migration_add_column`('support_applications', 'resubmissionStatement', 'ALTER TABLE `support_applications` ADD `resubmissionStatement` text');--> statement-breakpoint
CALL `migration_add_fk`('application_appeals', 'aap_application_fk', 'ALTER TABLE `application_appeals` ADD CONSTRAINT `aap_application_fk` FOREIGN KEY (`applicationId`) REFERENCES `support_applications`(`id`) ON DELETE no action ON UPDATE no action');--> statement-breakpoint
CALL `migration_add_fk`('application_appeals', 'aap_decision_fk', 'ALTER TABLE `application_appeals` ADD CONSTRAINT `aap_decision_fk` FOREIGN KEY (`decisionId`) REFERENCES `application_decisions`(`id`) ON DELETE no action ON UPDATE no action');--> statement-breakpoint
CALL `migration_add_fk`('application_appeals', 'aap_filed_by_fk', 'ALTER TABLE `application_appeals` ADD CONSTRAINT `aap_filed_by_fk` FOREIGN KEY (`filedByUserId`) REFERENCES `users`(`id`) ON DELETE no action ON UPDATE no action');--> statement-breakpoint
CALL `migration_add_fk`('application_appeals', 'aap_deadline_fk', 'ALTER TABLE `application_appeals` ADD CONSTRAINT `aap_deadline_fk` FOREIGN KEY (`deadlineId`) REFERENCES `application_deadlines`(`id`) ON DELETE no action ON UPDATE no action');--> statement-breakpoint
CALL `migration_add_fk`('application_appeals', 'aap_reviewer_fk', 'ALTER TABLE `application_appeals` ADD CONSTRAINT `aap_reviewer_fk` FOREIGN KEY (`reviewerUserId`) REFERENCES `users`(`id`) ON DELETE no action ON UPDATE no action');--> statement-breakpoint
CALL `migration_add_fk`('application_appeals', 'aap_resolved_by_fk', 'ALTER TABLE `application_appeals` ADD CONSTRAINT `aap_resolved_by_fk` FOREIGN KEY (`resolvedByUserId`) REFERENCES `users`(`id`) ON DELETE no action ON UPDATE no action');--> statement-breakpoint
CALL `migration_add_fk`('application_appeals', 'aap_reopening_fk', 'ALTER TABLE `application_appeals` ADD CONSTRAINT `aap_reopening_fk` FOREIGN KEY (`reopeningId`) REFERENCES `application_decision_reopenings`(`id`) ON DELETE no action ON UPDATE no action');--> statement-breakpoint
CALL `migration_add_fk`('application_appeals', 'aap_replacement_decision_fk', 'ALTER TABLE `application_appeals` ADD CONSTRAINT `aap_replacement_decision_fk` FOREIGN KEY (`replacementDecisionId`) REFERENCES `application_decisions`(`id`) ON DELETE no action ON UPDATE no action');--> statement-breakpoint
CALL `migration_add_fk`('application_appeals', 'aap_delegation_fk', 'ALTER TABLE `application_appeals` ADD CONSTRAINT `aap_delegation_fk` FOREIGN KEY (`delegationId`) REFERENCES `authority_delegations`(`id`) ON DELETE no action ON UPDATE no action');--> statement-breakpoint
CALL `migration_add_fk`('grant_suspensions', 'gs_application_fk', 'ALTER TABLE `grant_suspensions` ADD CONSTRAINT `gs_application_fk` FOREIGN KEY (`applicationId`) REFERENCES `support_applications`(`id`) ON DELETE no action ON UPDATE no action');--> statement-breakpoint
CALL `migration_add_fk`('grant_suspensions', 'gs_decision_fk', 'ALTER TABLE `grant_suspensions` ADD CONSTRAINT `gs_decision_fk` FOREIGN KEY (`decisionId`) REFERENCES `application_decisions`(`id`) ON DELETE no action ON UPDATE no action');--> statement-breakpoint
CALL `migration_add_fk`('grant_suspensions', 'gs_raised_by_fk', 'ALTER TABLE `grant_suspensions` ADD CONSTRAINT `gs_raised_by_fk` FOREIGN KEY (`raisedByUserId`) REFERENCES `users`(`id`) ON DELETE no action ON UPDATE no action');--> statement-breakpoint
CALL `migration_add_fk`('grant_suspensions', 'gs_lifted_by_fk', 'ALTER TABLE `grant_suspensions` ADD CONSTRAINT `gs_lifted_by_fk` FOREIGN KEY (`liftedByUserId`) REFERENCES `users`(`id`) ON DELETE no action ON UPDATE no action');--> statement-breakpoint
CALL `migration_add_index`('application_appeals', 'application_appeals_application_idx', 'CREATE INDEX `application_appeals_application_idx` ON `application_appeals` (`applicationId`)');--> statement-breakpoint
CALL `migration_add_index`('application_appeals', 'application_appeals_status_filed_idx', 'CREATE INDEX `application_appeals_status_filed_idx` ON `application_appeals` (`status`,`filedAt`,`id`)');--> statement-breakpoint
CALL `migration_add_index`('application_appeals', 'application_appeals_reviewer_idx', 'CREATE INDEX `application_appeals_reviewer_idx` ON `application_appeals` (`reviewerUserId`)');--> statement-breakpoint
CALL `migration_add_index`('grant_suspensions', 'grant_suspensions_application_idx', 'CREATE INDEX `grant_suspensions_application_idx` ON `grant_suspensions` (`applicationId`)');--> statement-breakpoint
CALL `migration_add_fk`('application_decisions', 'adec_appeal_fk', 'ALTER TABLE `application_decisions` ADD CONSTRAINT `adec_appeal_fk` FOREIGN KEY (`appealId`) REFERENCES `application_appeals`(`id`) ON DELETE no action ON UPDATE no action');--> statement-breakpoint
CALL `migration_add_fk`('application_documents', 'adoc_appeal_fk', 'ALTER TABLE `application_documents` ADD CONSTRAINT `adoc_appeal_fk` FOREIGN KEY (`appealId`) REFERENCES `application_appeals`(`id`) ON DELETE no action ON UPDATE no action');--> statement-breakpoint
CALL `migration_add_fk`('support_applications', 'sa_previous_application_fk', 'ALTER TABLE `support_applications` ADD CONSTRAINT `sa_previous_application_fk` FOREIGN KEY (`previousApplicationId`) REFERENCES `support_applications`(`id`) ON DELETE no action ON UPDATE no action');--> statement-breakpoint
CALL `migration_add_index`('application_documents', 'application_documents_appeal_idx', 'CREATE INDEX `application_documents_appeal_idx` ON `application_documents` (`appealId`)');--> statement-breakpoint
CALL `migration_add_index`('support_applications', 'support_applications_previous_idx', 'CREATE INDEX `support_applications_previous_idx` ON `support_applications` (`previousApplicationId`)');
