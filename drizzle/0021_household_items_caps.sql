-- =============================================================================================
-- 0021_household_items_caps: الأسر والبنود والسقوف والمطالبات المكررة.
-- قابلة لإعادة التشغيل بنمط 0017-0020، وتحذف الإجراءات المساعدة في آخرها.
--   * households وhousehold_members (البصمة HMAC بمفتاح مشتق) وapplication_household_snapshots (لقطة لكل تقييم).
--   * application_items بإزالة بلا محو، وقرار البند في الجولة.
--   * benefit_commitments: كاتبها الوحيد server/workflow/commitments.ts، وUNIQUE(proposalId) لتساوي الأثر.
--   * claim_fingerprints وclaim_links: ربط وتنبيه فقط.
--   * توسيع benefit_rules (الأنواع الأربعة وcreditor وcurrency وperiod)، وapplication_benefit_proposals (disbursementConditions
--     وpendingDecisionCodes)، وsupport_applications.householdId، وdeliberation_packages (itemsSummary وhouseholdSummary).
-- لا تعبئة: البصمة تحتاج المفتاح، فالتعبئة في node dist/workflow-axes.js --households. لا تمس ruleSchema ولا fieldSchema.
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
CREATE TABLE IF NOT EXISTS `households` (
	`id` int AUTO_INCREMENT NOT NULL,
	`createdAt` timestamp NOT NULL DEFAULT (now()),
	`createdByUserId` int,
	CONSTRAINT `households_id` PRIMARY KEY(`id`)
);--> statement-breakpoint
CREATE TABLE IF NOT EXISTS `household_members` (
	`id` int AUTO_INCREMENT NOT NULL,
	`householdId` int NOT NULL,
	`nationalIdHash` char(64),
	`hashKeyVersion` varchar(16) NOT NULL DEFAULT 'v1',
	`relation` enum('head','spouse','child','parent','sibling','other') NOT NULL,
	`isDependent` int NOT NULL,
	`isChild` int NOT NULL,
	`birthDate` date,
	`healthCondition` enum('healthy','chronic','disabled','unknown') NOT NULL DEFAULT 'unknown',
	`effectiveFrom` date NOT NULL,
	`effectiveTo` date,
	`recordedByUserId` int,
	`createdAt` timestamp NOT NULL DEFAULT (now()),
	`updatedAt` timestamp NOT NULL DEFAULT (now()) ON UPDATE CURRENT_TIMESTAMP,
	CONSTRAINT `household_members_id` PRIMARY KEY(`id`)
);--> statement-breakpoint
CREATE TABLE IF NOT EXISTS `application_household_snapshots` (
	`id` int AUTO_INCREMENT NOT NULL,
	`applicationId` int NOT NULL,
	`householdId` int NOT NULL,
	`evaluationId` int,
	`snapshot` json NOT NULL,
	`membersCount` int NOT NULL,
	`dependentsCount` int NOT NULL,
	`childrenCount` int NOT NULL,
	`regularMonthlyIncome` decimal(12,2),
	`healthTopMemberId` int,
	`createdAt` timestamp NOT NULL DEFAULT (now()),
	CONSTRAINT `application_household_snapshots_id` PRIMARY KEY(`id`),
	CONSTRAINT `application_household_snapshots_evaluation_uq` UNIQUE(`evaluationId`)
);--> statement-breakpoint
CREATE TABLE IF NOT EXISTS `application_items` (
	`id` int AUTO_INCREMENT NOT NULL,
	`applicationId` int NOT NULL,
	`itemType` enum('debt','renovation','furniture','appliance','medical_service','incident_loss','other') NOT NULL,
	`description` varchar(500) NOT NULL,
	`quantity` int,
	`estimatedAmount` decimal(12,2),
	`quotedAmount` decimal(12,2),
	`provenAmount` decimal(12,2),
	`counterpartyName` varchar(180),
	`debtOriginalAmount` decimal(12,2),
	`debtBalance` decimal(12,2),
	`debtSettlementAmount` decimal(12,2),
	`debtStartDate` date,
	`debtLastPaymentDate` date,
	`insuranceCompensation` decimal(12,2),
	`decision` enum('pending','approved','rejected','deferred') NOT NULL DEFAULT 'pending',
	`approvedQuantity` int,
	`approvedAmount` decimal(12,2),
	`decisionReason` text,
	`decidedInRoundId` int,
	`decidedByUserId` int,
	`decidedAt` timestamp,
	`removedAt` timestamp,
	`removedByUserId` int,
	`removedReason` varchar(500),
	`createdByUserId` int NOT NULL,
	`createdAt` timestamp NOT NULL DEFAULT (now()),
	`updatedAt` timestamp NOT NULL DEFAULT (now()) ON UPDATE CURRENT_TIMESTAMP,
	CONSTRAINT `application_items_id` PRIMARY KEY(`id`)
);--> statement-breakpoint
CREATE TABLE IF NOT EXISTS `benefit_commitments` (
	`id` int AUTO_INCREMENT NOT NULL,
	`householdId` int NOT NULL,
	`supportTypeId` int NOT NULL,
	`needKey` varchar(64) NOT NULL,
	`applicationId` int NOT NULL,
	`proposalId` int,
	`amount` decimal(12,2) NOT NULL,
	`status` enum('pending_approval','approved','released') NOT NULL,
	`source` enum('workflow','backfill') NOT NULL DEFAULT 'workflow',
	`countedFrom` timestamp NOT NULL,
	`countedUntil` timestamp NOT NULL,
	`releasedAt` timestamp,
	`releaseReason` varchar(64),
	`createdAt` timestamp NOT NULL DEFAULT (now()),
	CONSTRAINT `benefit_commitments_id` PRIMARY KEY(`id`),
	CONSTRAINT `benefit_commitments_proposal_uq` UNIQUE(`proposalId`)
);--> statement-breakpoint
CREATE TABLE IF NOT EXISTS `claim_fingerprints` (
	`id` int AUTO_INCREMENT NOT NULL,
	`applicationId` int NOT NULL,
	`itemId` int,
	`kind` enum('invoice','quote','contract') NOT NULL,
	`fingerprintHash` char(64) NOT NULL,
	`hashKeyVersion` varchar(16) NOT NULL DEFAULT 'v1',
	`createdByUserId` int,
	`createdAt` timestamp NOT NULL DEFAULT (now()),
	CONSTRAINT `claim_fingerprints_id` PRIMARY KEY(`id`),
	CONSTRAINT `claim_fingerprints_app_hash_uq` UNIQUE(`applicationId`,`fingerprintHash`)
);--> statement-breakpoint
CREATE TABLE IF NOT EXISTS `claim_links` (
	`id` int AUTO_INCREMENT NOT NULL,
	`fingerprintHash` char(64) NOT NULL,
	`applicationIdA` int NOT NULL,
	`applicationIdB` int NOT NULL,
	`status` enum('flagged','confirmed_duplicate','dismissed') NOT NULL DEFAULT 'flagged',
	`reviewedByUserId` int,
	`reviewedAt` timestamp,
	`note` text,
	`createdAt` timestamp NOT NULL DEFAULT (now()),
	CONSTRAINT `claim_links_id` PRIMARY KEY(`id`),
	CONSTRAINT `claim_links_pair_uq` UNIQUE(`fingerprintHash`,`applicationIdA`,`applicationIdB`)
);--> statement-breakpoint
-- توسيع فقط (القيم القائمة كما هي)، وتكراره لا يضر.
ALTER TABLE `benefit_rules` MODIFY COLUMN `benefitType` enum('fixed','percentage','caseworker_proposal','table_lookup','classification_conditional','committee_amount_within_cap','gap_after_insurance') NOT NULL;--> statement-breakpoint
ALTER TABLE `benefit_rules` MODIFY COLUMN `recipientType` enum('applicant','landlord','service_provider','committee_designated','creditor') NOT NULL DEFAULT 'applicant';--> statement-breakpoint
CALL `migration_add_column`('benefit_rules', 'currency', 'ALTER TABLE `benefit_rules` ADD `currency` char(3) DEFAULT ''SAR'' NOT NULL');--> statement-breakpoint
CALL `migration_add_column`('benefit_rules', 'period', 'ALTER TABLE `benefit_rules` ADD `period` enum(''monthly'',''annual'',''one_time'')');--> statement-breakpoint
CALL `migration_add_column`('application_benefit_proposals', 'disbursementConditions', 'ALTER TABLE `application_benefit_proposals` ADD `disbursementConditions` json');--> statement-breakpoint
CALL `migration_add_column`('application_benefit_proposals', 'pendingDecisionCodes', 'ALTER TABLE `application_benefit_proposals` ADD `pendingDecisionCodes` json');--> statement-breakpoint
CALL `migration_add_column`('support_applications', 'householdId', 'ALTER TABLE `support_applications` ADD `householdId` int');--> statement-breakpoint
CALL `migration_add_column`('deliberation_packages', 'itemsSummary', 'ALTER TABLE `deliberation_packages` ADD `itemsSummary` json');--> statement-breakpoint
CALL `migration_add_column`('deliberation_packages', 'householdSummary', 'ALTER TABLE `deliberation_packages` ADD `householdSummary` json');--> statement-breakpoint
CALL `migration_add_fk`('households', 'hh_created_by_fk', 'ALTER TABLE `households` ADD CONSTRAINT `hh_created_by_fk` FOREIGN KEY (`createdByUserId`) REFERENCES `users`(`id`) ON DELETE no action ON UPDATE no action');--> statement-breakpoint
CALL `migration_add_fk`('household_members', 'hm_household_fk', 'ALTER TABLE `household_members` ADD CONSTRAINT `hm_household_fk` FOREIGN KEY (`householdId`) REFERENCES `households`(`id`) ON DELETE no action ON UPDATE no action');--> statement-breakpoint
CALL `migration_add_fk`('household_members', 'hm_recorded_by_fk', 'ALTER TABLE `household_members` ADD CONSTRAINT `hm_recorded_by_fk` FOREIGN KEY (`recordedByUserId`) REFERENCES `users`(`id`) ON DELETE no action ON UPDATE no action');--> statement-breakpoint
CALL `migration_add_fk`('application_household_snapshots', 'ahs_application_fk', 'ALTER TABLE `application_household_snapshots` ADD CONSTRAINT `ahs_application_fk` FOREIGN KEY (`applicationId`) REFERENCES `support_applications`(`id`) ON DELETE no action ON UPDATE no action');--> statement-breakpoint
CALL `migration_add_fk`('application_household_snapshots', 'ahs_household_fk', 'ALTER TABLE `application_household_snapshots` ADD CONSTRAINT `ahs_household_fk` FOREIGN KEY (`householdId`) REFERENCES `households`(`id`) ON DELETE no action ON UPDATE no action');--> statement-breakpoint
CALL `migration_add_fk`('application_household_snapshots', 'ahs_evaluation_fk', 'ALTER TABLE `application_household_snapshots` ADD CONSTRAINT `ahs_evaluation_fk` FOREIGN KEY (`evaluationId`) REFERENCES `application_evaluations`(`id`) ON DELETE no action ON UPDATE no action');--> statement-breakpoint
CALL `migration_add_fk`('application_household_snapshots', 'ahs_health_top_fk', 'ALTER TABLE `application_household_snapshots` ADD CONSTRAINT `ahs_health_top_fk` FOREIGN KEY (`healthTopMemberId`) REFERENCES `household_members`(`id`) ON DELETE no action ON UPDATE no action');--> statement-breakpoint
CALL `migration_add_fk`('application_items', 'ai_application_fk', 'ALTER TABLE `application_items` ADD CONSTRAINT `ai_application_fk` FOREIGN KEY (`applicationId`) REFERENCES `support_applications`(`id`) ON DELETE no action ON UPDATE no action');--> statement-breakpoint
CALL `migration_add_fk`('application_items', 'ai_created_by_fk', 'ALTER TABLE `application_items` ADD CONSTRAINT `ai_created_by_fk` FOREIGN KEY (`createdByUserId`) REFERENCES `users`(`id`) ON DELETE no action ON UPDATE no action');--> statement-breakpoint
CALL `migration_add_fk`('application_items', 'ai_removed_by_fk', 'ALTER TABLE `application_items` ADD CONSTRAINT `ai_removed_by_fk` FOREIGN KEY (`removedByUserId`) REFERENCES `users`(`id`) ON DELETE no action ON UPDATE no action');--> statement-breakpoint
CALL `migration_add_fk`('application_items', 'ai_decided_by_fk', 'ALTER TABLE `application_items` ADD CONSTRAINT `ai_decided_by_fk` FOREIGN KEY (`decidedByUserId`) REFERENCES `users`(`id`) ON DELETE no action ON UPDATE no action');--> statement-breakpoint
CALL `migration_add_fk`('application_items', 'ai_round_fk', 'ALTER TABLE `application_items` ADD CONSTRAINT `ai_round_fk` FOREIGN KEY (`decidedInRoundId`) REFERENCES `deliberation_rounds`(`id`) ON DELETE no action ON UPDATE no action');--> statement-breakpoint
CALL `migration_add_fk`('benefit_commitments', 'bc_household_fk', 'ALTER TABLE `benefit_commitments` ADD CONSTRAINT `bc_household_fk` FOREIGN KEY (`householdId`) REFERENCES `households`(`id`) ON DELETE no action ON UPDATE no action');--> statement-breakpoint
CALL `migration_add_fk`('benefit_commitments', 'bc_support_type_fk', 'ALTER TABLE `benefit_commitments` ADD CONSTRAINT `bc_support_type_fk` FOREIGN KEY (`supportTypeId`) REFERENCES `support_types`(`id`) ON DELETE no action ON UPDATE no action');--> statement-breakpoint
CALL `migration_add_fk`('benefit_commitments', 'bc_application_fk', 'ALTER TABLE `benefit_commitments` ADD CONSTRAINT `bc_application_fk` FOREIGN KEY (`applicationId`) REFERENCES `support_applications`(`id`) ON DELETE no action ON UPDATE no action');--> statement-breakpoint
CALL `migration_add_fk`('benefit_commitments', 'bc_proposal_fk', 'ALTER TABLE `benefit_commitments` ADD CONSTRAINT `bc_proposal_fk` FOREIGN KEY (`proposalId`) REFERENCES `application_benefit_proposals`(`id`) ON DELETE no action ON UPDATE no action');--> statement-breakpoint
CALL `migration_add_fk`('claim_fingerprints', 'cf_application_fk', 'ALTER TABLE `claim_fingerprints` ADD CONSTRAINT `cf_application_fk` FOREIGN KEY (`applicationId`) REFERENCES `support_applications`(`id`) ON DELETE no action ON UPDATE no action');--> statement-breakpoint
CALL `migration_add_fk`('claim_fingerprints', 'cf_item_fk', 'ALTER TABLE `claim_fingerprints` ADD CONSTRAINT `cf_item_fk` FOREIGN KEY (`itemId`) REFERENCES `application_items`(`id`) ON DELETE no action ON UPDATE no action');--> statement-breakpoint
CALL `migration_add_fk`('claim_fingerprints', 'cf_created_by_fk', 'ALTER TABLE `claim_fingerprints` ADD CONSTRAINT `cf_created_by_fk` FOREIGN KEY (`createdByUserId`) REFERENCES `users`(`id`) ON DELETE no action ON UPDATE no action');--> statement-breakpoint
CALL `migration_add_fk`('claim_links', 'cl_application_a_fk', 'ALTER TABLE `claim_links` ADD CONSTRAINT `cl_application_a_fk` FOREIGN KEY (`applicationIdA`) REFERENCES `support_applications`(`id`) ON DELETE no action ON UPDATE no action');--> statement-breakpoint
CALL `migration_add_fk`('claim_links', 'cl_application_b_fk', 'ALTER TABLE `claim_links` ADD CONSTRAINT `cl_application_b_fk` FOREIGN KEY (`applicationIdB`) REFERENCES `support_applications`(`id`) ON DELETE no action ON UPDATE no action');--> statement-breakpoint
CALL `migration_add_fk`('claim_links', 'cl_reviewed_by_fk', 'ALTER TABLE `claim_links` ADD CONSTRAINT `cl_reviewed_by_fk` FOREIGN KEY (`reviewedByUserId`) REFERENCES `users`(`id`) ON DELETE no action ON UPDATE no action');--> statement-breakpoint
CALL `migration_add_fk`('support_applications', 'sa_household_fk', 'ALTER TABLE `support_applications` ADD CONSTRAINT `sa_household_fk` FOREIGN KEY (`householdId`) REFERENCES `households`(`id`) ON DELETE no action ON UPDATE no action');--> statement-breakpoint
CALL `migration_add_index`('household_members', 'household_members_household_nid_idx', 'CREATE INDEX `household_members_household_nid_idx` ON `household_members` (`householdId`,`nationalIdHash`)');--> statement-breakpoint
CALL `migration_add_index`('household_members', 'household_members_nid_idx', 'CREATE INDEX `household_members_nid_idx` ON `household_members` (`nationalIdHash`)');--> statement-breakpoint
CALL `migration_add_index`('application_household_snapshots', 'application_household_snapshots_app_idx', 'CREATE INDEX `application_household_snapshots_app_idx` ON `application_household_snapshots` (`applicationId`,`createdAt`)');--> statement-breakpoint
CALL `migration_add_index`('application_items', 'application_items_application_idx', 'CREATE INDEX `application_items_application_idx` ON `application_items` (`applicationId`)');--> statement-breakpoint
CALL `migration_add_index`('benefit_commitments', 'benefit_commitments_scope_idx', 'CREATE INDEX `benefit_commitments_scope_idx` ON `benefit_commitments` (`householdId`,`supportTypeId`,`needKey`,`status`,`countedUntil`)');--> statement-breakpoint
CALL `migration_add_index`('benefit_commitments', 'benefit_commitments_application_idx', 'CREATE INDEX `benefit_commitments_application_idx` ON `benefit_commitments` (`applicationId`)');--> statement-breakpoint
CALL `migration_add_index`('claim_fingerprints', 'claim_fingerprints_hash_idx', 'CREATE INDEX `claim_fingerprints_hash_idx` ON `claim_fingerprints` (`fingerprintHash`)');--> statement-breakpoint
CALL `migration_add_index`('claim_links', 'claim_links_a_idx', 'CREATE INDEX `claim_links_a_idx` ON `claim_links` (`applicationIdA`)');--> statement-breakpoint
CALL `migration_add_index`('claim_links', 'claim_links_b_idx', 'CREATE INDEX `claim_links_b_idx` ON `claim_links` (`applicationIdB`)');--> statement-breakpoint
CALL `migration_add_index`('support_applications', 'support_applications_household_idx', 'CREATE INDEX `support_applications_household_idx` ON `support_applications` (`householdId`)');--> statement-breakpoint
DROP PROCEDURE IF EXISTS `migration_add_column`;--> statement-breakpoint
DROP PROCEDURE IF EXISTS `migration_add_index`;--> statement-breakpoint
DROP PROCEDURE IF EXISTS `migration_add_fk`;
