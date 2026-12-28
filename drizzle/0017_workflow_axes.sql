-- =============================================================================================
-- 0017_workflow_axes. مولّدة بـ drizzle-kit ثم معدّلة يدويًا لتكون
-- قابلة لإعادة التشغيل: في MySQL تنفّذ كل عبارة DDL COMMIT ضمنيًا، ولا يُسجَّل صف __drizzle_migrations إلا بعد آخر عبارة،
-- فإن فشلت عبارة في المنتصف أعاد الإقلاع التالي الملف من أوله. لذلك:
--   * كل ALTER ... ADD وCREATE INDEX وADD CONSTRAINT يمر بالإجراءات migration_add_column/migration_add_index/migration_add_fk
--     التي تقرأ information_schema قبل التنفيذ (تُحذف في آخر 0021). وCREATE TABLE بصيغة IF NOT EXISTS. وMODIFY enum لا يضر تكراره.
--   * عبارات التعبئة (DML) بشرط «ما زال العمود بقيمته الافتراضية»، فتكرارها لا يغيّر شيئًا.
--   * القيد الفريد على case_study_tasks تسبقه إزالة تكرار (يبقى المفتاح على الأقدم id).
--   * الربط بين الحالة القديمة والمحاور مطابق تمامًا لـ mapLegacyApplicationToAxes في shared/workflow/legacyState.ts.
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
CREATE TABLE IF NOT EXISTS `application_deadlines` (
	`id` int AUTO_INCREMENT NOT NULL,
	`applicationId` int NOT NULL,
	`kind` enum('completion','appeal_window','reverification_due','entitlement_end') NOT NULL,
	`status` enum('open','satisfied','expired','cancelled','superseded') NOT NULL DEFAULT 'open',
	`startsAt` timestamp NOT NULL,
	`dueAt` timestamp NOT NULL,
	`basisNotificationId` int,
	`policySnapshot` json NOT NULL,
	`reminder1DueAt` timestamp,
	`reminder2DueAt` timestamp,
	`reminder1SentAt` timestamp,
	`reminder2SentAt` timestamp,
	`extendedFromDeadlineId` int,
	`extensionReason` text,
	`closedAt` timestamp,
	`closedReason` varchar(48),
	`createdByUserId` int,
	`openKey` varchar(64),
	`createdAt` timestamp NOT NULL DEFAULT (now()),
	CONSTRAINT `application_deadlines_id` PRIMARY KEY(`id`),
	CONSTRAINT `application_deadlines_open_key_uq` UNIQUE(`openKey`)
);--> statement-breakpoint
CREATE TABLE IF NOT EXISTS `completion_requests` (
	`id` int AUTO_INCREMENT NOT NULL,
	`applicationId` int NOT NULL,
	`deadlineId` int,
	`source` enum('researcher','decision_more_information','committee_return','appeal','legacy_migration') NOT NULL,
	`items` json NOT NULL,
	`applicantInstructions` varchar(1000) NOT NULL,
	`internalNote` text,
	`status` enum('open','fulfilled','cancelled','expired') NOT NULL DEFAULT 'open',
	`requestedByUserId` int,
	`fulfilledAt` timestamp,
	`fulfilledByUserId` int,
	`createdAt` timestamp NOT NULL DEFAULT (now()),
	CONSTRAINT `completion_requests_id` PRIMARY KEY(`id`)
);--> statement-breakpoint
CREATE TABLE IF NOT EXISTS `institutional_decision_events` (
	`id` int AUTO_INCREMENT NOT NULL,
	`decisionId` int NOT NULL,
	`actorUserId` int,
	`action` enum('created','edited','status_changed') NOT NULL,
	`before` json,
	`after` json,
	`createdAt` timestamp NOT NULL DEFAULT (now()),
	CONSTRAINT `institutional_decision_events_id` PRIMARY KEY(`id`)
);--> statement-breakpoint
CREATE TABLE IF NOT EXISTS `institutional_decisions` (
	`id` int AUTO_INCREMENT NOT NULL,
	`code` varchar(32) NOT NULL,
	`titleAr` varchar(240) NOT NULL,
	`questionAr` text NOT NULL,
	`safeConductAr` text NOT NULL,
	`status` enum('open','pending_confirmation','resolved','superseded') NOT NULL,
	`blocksAutomation` int NOT NULL DEFAULT 1,
	`createdByUserId` int,
	`updatedByUserId` int,
	`resolutionAr` text,
	`resolvedValue` json,
	`ownerLabel` varchar(180) NOT NULL,
	`sourceRef` varchar(160) NOT NULL,
	`affectedAreas` json NOT NULL,
	`approvedByUserId` int,
	`approvedAt` timestamp,
	`effectiveFrom` timestamp,
	`createdAt` timestamp NOT NULL DEFAULT (now()),
	`updatedAt` timestamp NOT NULL DEFAULT (now()) ON UPDATE CURRENT_TIMESTAMP,
	CONSTRAINT `institutional_decisions_id` PRIMARY KEY(`id`),
	CONSTRAINT `institutional_decisions_code_uq` UNIQUE(`code`)
);--> statement-breakpoint
CREATE TABLE IF NOT EXISTS `job_runs` (
	`id` int AUTO_INCREMENT NOT NULL,
	`jobName` varchar(64) NOT NULL,
	`startedAt` timestamp NOT NULL,
	`finishedAt` timestamp,
	`status` enum('running','succeeded','failed','skipped_locked','abandoned') NOT NULL,
	`processedCount` int NOT NULL DEFAULT 0,
	`errorMessage` varchar(1000),
	CONSTRAINT `job_runs_id` PRIMARY KEY(`id`)
);--> statement-breakpoint
CREATE TABLE IF NOT EXISTS `notification_deliveries` (
	`id` int AUTO_INCREMENT NOT NULL,
	`notificationId` int NOT NULL,
	`channel` enum('sms') NOT NULL,
	`status` enum('pending','sent','failed','skipped') NOT NULL DEFAULT 'pending',
	`attempts` int NOT NULL DEFAULT 0,
	`nextAttemptAt` timestamp,
	`lastError` varchar(255),
	`providerMessageId` varchar(128),
	`sentAt` timestamp,
	`deliveredAt` timestamp,
	`createdAt` timestamp NOT NULL DEFAULT (now()),
	CONSTRAINT `notification_deliveries_id` PRIMARY KEY(`id`),
	CONSTRAINT `notification_deliveries_channel_uq` UNIQUE(`notificationId`,`channel`)
);--> statement-breakpoint
CREATE TABLE IF NOT EXISTS `verification_attempts` (
	`id` int AUTO_INCREMENT NOT NULL,
	`applicationId` int NOT NULL,
	`factKey` varchar(96),
	`sourceKind` enum('official_source','document','declaration','field_visit','other') NOT NULL,
	`sourceLabel` varchar(180) NOT NULL,
	`outcome` enum('confirmed','mismatch','unavailable','error') NOT NULL,
	`attemptedAt` timestamp NOT NULL,
	`attemptedByUserId` int NOT NULL,
	`alternativeRequested` varchar(255),
	`note` text,
	CONSTRAINT `verification_attempts_id` PRIMARY KEY(`id`)
);--> statement-breakpoint
ALTER TABLE `application_facts` MODIFY COLUMN `evidenceState` enum('declared','pending_verification','verified','conflicting','unverifiable') NOT NULL DEFAULT 'declared';--> statement-breakpoint
-- لا يكتب exception_review أي كود؛ العبارة تؤمّن تضييق enum في الوضع الصارم.
UPDATE `support_applications` SET `state` = 'under_review', `updatedAt` = `updatedAt` WHERE `state` = 'exception_review';--> statement-breakpoint
ALTER TABLE `support_applications` MODIFY COLUMN `state` enum('draft','submitted','awaiting_documents','under_review','ready_for_committee','committee_voting','approved','rejected','ineligible','closed') NOT NULL DEFAULT 'draft';--> statement-breakpoint
CALL `migration_add_column`('application_documents', 'completionRequestId', 'ALTER TABLE `application_documents` ADD `completionRequestId` int');--> statement-breakpoint
CALL `migration_add_column`('application_documents', 'completionItemCode', 'ALTER TABLE `application_documents` ADD `completionItemCode` varchar(64)');--> statement-breakpoint
CALL `migration_add_column`('application_documents', 'uploadState', 'ALTER TABLE `application_documents` ADD `uploadState` enum(''staged'',''submitted'')');--> statement-breakpoint
CALL `migration_add_column`('application_documents', 'visibility', 'ALTER TABLE `application_documents` ADD `visibility` enum(''staff'',''applicant'') DEFAULT ''applicant'' NOT NULL');--> statement-breakpoint
CALL `migration_add_column`('application_evaluations', 'dataRevision', 'ALTER TABLE `application_evaluations` ADD `dataRevision` int');--> statement-breakpoint
CALL `migration_add_column`('application_evaluations', 'previousEvaluationId', 'ALTER TABLE `application_evaluations` ADD `previousEvaluationId` int');--> statement-breakpoint
CALL `migration_add_column`('application_evaluations', 'changeKind', 'ALTER TABLE `application_evaluations` ADD `changeKind` enum(''initial'',''changed_fact'',''correction'',''reverification'',''appeal'',''version_reselected'')');--> statement-breakpoint
CALL `migration_add_column`('application_evaluations', 'presentationGate', 'ALTER TABLE `application_evaluations` ADD `presentationGate` json');--> statement-breakpoint
CALL `migration_add_column`('application_events', 'transitionKey', 'ALTER TABLE `application_events` ADD `transitionKey` varchar(64)');--> statement-breakpoint
CALL `migration_add_column`('application_events', 'actorRole', 'ALTER TABLE `application_events` ADD `actorRole` varchar(32)');--> statement-breakpoint
CALL `migration_add_column`('application_events', 'axesBefore', 'ALTER TABLE `application_events` ADD `axesBefore` json');--> statement-breakpoint
CALL `migration_add_column`('application_events', 'axesAfter', 'ALTER TABLE `application_events` ADD `axesAfter` json');--> statement-breakpoint
CALL `migration_add_column`('application_events', 'policyVersionId', 'ALTER TABLE `application_events` ADD `policyVersionId` int');--> statement-breakpoint
CALL `migration_add_column`('application_events', 'evaluationId', 'ALTER TABLE `application_events` ADD `evaluationId` int');--> statement-breakpoint
CALL `migration_add_column`('application_events', 'correctsEventId', 'ALTER TABLE `application_events` ADD `correctsEventId` int');--> statement-breakpoint
CALL `migration_add_column`('application_events', 'reasonCode', 'ALTER TABLE `application_events` ADD `reasonCode` varchar(48)');--> statement-breakpoint
CALL `migration_add_column`('application_events', 'visibility', 'ALTER TABLE `application_events` ADD `visibility` enum(''staff'',''applicant'') DEFAULT ''staff'' NOT NULL');--> statement-breakpoint
CALL `migration_add_column`('application_events', 'applicantMessage', 'ALTER TABLE `application_events` ADD `applicantMessage` varchar(500)');--> statement-breakpoint
CALL `migration_add_column`('application_events', 'idempotencyActor', 'ALTER TABLE `application_events` ADD `idempotencyActor` varchar(32)');--> statement-breakpoint
CALL `migration_add_column`('application_events', 'idempotencyKey', 'ALTER TABLE `application_events` ADD `idempotencyKey` varchar(64)');--> statement-breakpoint
CALL `migration_add_column`('application_events', 'inputHash', 'ALTER TABLE `application_events` ADD `inputHash` char(64)');--> statement-breakpoint
CALL `migration_add_column`('case_study_tasks', 'effectKey', 'ALTER TABLE `case_study_tasks` ADD `effectKey` varchar(160)');--> statement-breakpoint
CALL `migration_add_column`('criteria_policy_versions', 'workflowSchema', 'ALTER TABLE `criteria_policy_versions` ADD `workflowSchema` json');--> statement-breakpoint
CALL `migration_add_column`('support_applications', 'requestStatus', 'ALTER TABLE `support_applications` ADD `requestStatus` enum(''draft'',''submitted'',''withdrawn'',''administratively_closed'',''decided'') DEFAULT ''draft'' NOT NULL');--> statement-breakpoint
CALL `migration_add_column`('support_applications', 'verificationStatus', 'ALTER TABLE `support_applications` ADD `verificationStatus` enum(''not_started'',''incomplete'',''in_progress'',''conflicting'',''complete'') DEFAULT ''not_started'' NOT NULL');--> statement-breakpoint
CALL `migration_add_column`('support_applications', 'eligibilityStatus', 'ALTER TABLE `support_applications` ADD `eligibilityStatus` enum(''undetermined'',''meets'',''does_not_meet'',''needs_study'') DEFAULT ''undetermined'' NOT NULL');--> statement-breakpoint
CALL `migration_add_column`('support_applications', 'deliberationStatus', 'ALTER TABLE `support_applications` ADD `deliberationStatus` enum(''not_required'',''in_preparation'',''awaiting_vote'',''awaiting_decision'',''needs_represent'',''concluded'') DEFAULT ''not_required'' NOT NULL');--> statement-breakpoint
CALL `migration_add_column`('support_applications', 'grantStatus', 'ALTER TABLE `support_applications` ADD `grantStatus` enum(''undetermined'',''proposed'',''under_approval'',''approved'',''amended'',''cancelled'') DEFAULT ''undetermined'' NOT NULL');--> statement-breakpoint
CALL `migration_add_column`('support_applications', 'fundingStatus', 'ALTER TABLE `support_applications` ADD `fundingStatus` enum(''unallocated'',''reserved'',''committed'',''released'') DEFAULT ''unallocated'' NOT NULL');--> statement-breakpoint
CALL `migration_add_column`('support_applications', 'paymentStatus', 'ALTER TABLE `support_applications` ADD `paymentStatus` enum(''not_created'',''approved'',''in_progress'',''on_hold'',''succeeded'',''failed'',''returned'') DEFAULT ''not_created'' NOT NULL');--> statement-breakpoint
CALL `migration_add_column`('support_applications', 'appealStatus', 'ALTER TABLE `support_applications` ADD `appealStatus` enum(''none'',''received'',''under_review'',''resolved'') DEFAULT ''none'' NOT NULL');--> statement-breakpoint
CALL `migration_add_column`('support_applications', 'stateVersion', 'ALTER TABLE `support_applications` ADD `stateVersion` int DEFAULT 0 NOT NULL');--> statement-breakpoint
CALL `migration_add_column`('support_applications', 'dataRevision', 'ALTER TABLE `support_applications` ADD `dataRevision` int DEFAULT 0 NOT NULL');--> statement-breakpoint
CALL `migration_add_column`('support_applications', 'currentDecisionId', 'ALTER TABLE `support_applications` ADD `currentDecisionId` int');--> statement-breakpoint
CALL `migration_add_column`('support_applications', 'stopReasonCode', 'ALTER TABLE `support_applications` ADD `stopReasonCode` varchar(48)');--> statement-breakpoint
CALL `migration_add_column`('support_applications', 'withdrawnAt', 'ALTER TABLE `support_applications` ADD `withdrawnAt` timestamp');--> statement-breakpoint
CALL `migration_add_column`('support_applications', 'closedAt', 'ALTER TABLE `support_applications` ADD `closedAt` timestamp');--> statement-breakpoint
CALL `migration_add_column`('support_applications', 'closedReasonCode', 'ALTER TABLE `support_applications` ADD `closedReasonCode` varchar(48)');--> statement-breakpoint
CALL `migration_add_column`('support_applications', 'completedAt', 'ALTER TABLE `support_applications` ADD `completedAt` timestamp');--> statement-breakpoint
CALL `migration_add_column`('support_applications', 'awaitingRole', 'ALTER TABLE `support_applications` ADD `awaitingRole` varchar(32)');--> statement-breakpoint
CALL `migration_add_column`('support_applications', 'awaitingUserId', 'ALTER TABLE `support_applications` ADD `awaitingUserId` int');--> statement-breakpoint
CALL `migration_add_column`('user_notifications', 'kind', 'ALTER TABLE `user_notifications` ADD `kind` varchar(64) DEFAULT ''legacy'' NOT NULL');--> statement-breakpoint
CALL `migration_add_column`('user_notifications', 'audience', 'ALTER TABLE `user_notifications` ADD `audience` enum(''applicant'',''staff'') DEFAULT ''applicant'' NOT NULL');--> statement-breakpoint
CALL `migration_add_column`('user_notifications', 'sentAt', 'ALTER TABLE `user_notifications` ADD `sentAt` timestamp');--> statement-breakpoint
CALL `migration_add_column`('user_notifications', 'deliveredAt', 'ALTER TABLE `user_notifications` ADD `deliveredAt` timestamp');--> statement-breakpoint
CALL `migration_add_column`('user_notifications', 'dedupeKey', 'ALTER TABLE `user_notifications` ADD `dedupeKey` varchar(160)');--> statement-breakpoint
CALL `migration_add_column`('user_notifications', 'actionPath', 'ALTER TABLE `user_notifications` ADD `actionPath` varchar(255)');--> statement-breakpoint
CALL `migration_add_column`('user_notifications', 'deadlineId', 'ALTER TABLE `user_notifications` ADD `deadlineId` int');--> statement-breakpoint
CALL `migration_add_index`('application_events', 'application_events_idempotency_uq', 'ALTER TABLE `application_events` ADD CONSTRAINT `application_events_idempotency_uq` UNIQUE(`idempotencyActor`,`idempotencyKey`)');--> statement-breakpoint
-- تعبئة effectKey للمهام القائمة المرتبطة بدليل أثر قاعدة (المفتاح في externalReference)، وإلا يبقى NULL.
-- لا يُكتب مفتاح يحمله صف آخر من قبل (taken)، فلا تصطدم إعادة التشغيل بالقيد الفريد بعد إنشائه. GROUP BY يفرض تجسيد الجدول المشتق.
UPDATE `case_study_tasks` `t` INNER JOIN `application_evidence` `e` ON `e`.`id` = `t`.`evidenceId` AND `e`.`applicationId` = `t`.`applicationId`
LEFT JOIN (SELECT `applicationId`, `effectKey` FROM `case_study_tasks` WHERE `effectKey` IS NOT NULL GROUP BY `applicationId`, `effectKey`) `taken` ON `taken`.`applicationId` = `t`.`applicationId` AND `taken`.`effectKey` = LEFT(`e`.`externalReference`, 160)
SET `t`.`effectKey` = LEFT(`e`.`externalReference`, 160), `t`.`updatedAt` = `t`.`updatedAt`
WHERE `t`.`effectKey` IS NULL AND `t`.`taskType` = 'evidence_request' AND `e`.`externalReference` LIKE 'rule-effect:%' AND `taken`.`applicationId` IS NULL;--> statement-breakpoint
-- إزالة التكرار قبل القيد الفريد: يبقى المفتاح على الأقدم id ويصير NULL لما سواه.
UPDATE `case_study_tasks` `t` INNER JOIN (SELECT `applicationId`, `effectKey`, MIN(`id`) AS `keepId` FROM `case_study_tasks` WHERE `effectKey` IS NOT NULL GROUP BY `applicationId`, `effectKey` HAVING COUNT(*) > 1) `d` ON `d`.`applicationId` = `t`.`applicationId` AND `d`.`effectKey` = `t`.`effectKey`
SET `t`.`effectKey` = NULL, `t`.`updatedAt` = `t`.`updatedAt`
WHERE `t`.`id` <> `d`.`keepId`;--> statement-breakpoint
CALL `migration_add_index`('case_study_tasks', 'case_study_tasks_effect_uq', 'ALTER TABLE `case_study_tasks` ADD CONSTRAINT `case_study_tasks_effect_uq` UNIQUE(`applicationId`,`effectKey`)');--> statement-breakpoint
CALL `migration_add_index`('user_notifications', 'user_notifications_dedupe_uq', 'ALTER TABLE `user_notifications` ADD CONSTRAINT `user_notifications_dedupe_uq` UNIQUE(`dedupeKey`)');--> statement-breakpoint
CALL `migration_add_fk`('application_deadlines', 'application_deadlines_applicationId_support_applications_id_fk', 'ALTER TABLE `application_deadlines` ADD CONSTRAINT `application_deadlines_applicationId_support_applications_id_fk` FOREIGN KEY (`applicationId`) REFERENCES `support_applications`(`id`) ON DELETE no action ON UPDATE no action');--> statement-breakpoint
CALL `migration_add_fk`('application_deadlines', 'ad_basis_notification_fk', 'ALTER TABLE `application_deadlines` ADD CONSTRAINT `ad_basis_notification_fk` FOREIGN KEY (`basisNotificationId`) REFERENCES `user_notifications`(`id`) ON DELETE no action ON UPDATE no action');--> statement-breakpoint
CALL `migration_add_fk`('application_deadlines', 'ad_extended_from_fk', 'ALTER TABLE `application_deadlines` ADD CONSTRAINT `ad_extended_from_fk` FOREIGN KEY (`extendedFromDeadlineId`) REFERENCES `application_deadlines`(`id`) ON DELETE no action ON UPDATE no action');--> statement-breakpoint
CALL `migration_add_fk`('completion_requests', 'completion_requests_applicationId_support_applications_id_fk', 'ALTER TABLE `completion_requests` ADD CONSTRAINT `completion_requests_applicationId_support_applications_id_fk` FOREIGN KEY (`applicationId`) REFERENCES `support_applications`(`id`) ON DELETE no action ON UPDATE no action');--> statement-breakpoint
CALL `migration_add_fk`('completion_requests', 'completion_requests_deadlineId_application_deadlines_id_fk', 'ALTER TABLE `completion_requests` ADD CONSTRAINT `completion_requests_deadlineId_application_deadlines_id_fk` FOREIGN KEY (`deadlineId`) REFERENCES `application_deadlines`(`id`) ON DELETE no action ON UPDATE no action');--> statement-breakpoint
CALL `migration_add_fk`('completion_requests', 'completion_requests_requestedByUserId_users_id_fk', 'ALTER TABLE `completion_requests` ADD CONSTRAINT `completion_requests_requestedByUserId_users_id_fk` FOREIGN KEY (`requestedByUserId`) REFERENCES `users`(`id`) ON DELETE no action ON UPDATE no action');--> statement-breakpoint
CALL `migration_add_fk`('completion_requests', 'completion_requests_fulfilledByUserId_users_id_fk', 'ALTER TABLE `completion_requests` ADD CONSTRAINT `completion_requests_fulfilledByUserId_users_id_fk` FOREIGN KEY (`fulfilledByUserId`) REFERENCES `users`(`id`) ON DELETE no action ON UPDATE no action');--> statement-breakpoint
CALL `migration_add_fk`('institutional_decision_events', 'ide_decision_fk', 'ALTER TABLE `institutional_decision_events` ADD CONSTRAINT `ide_decision_fk` FOREIGN KEY (`decisionId`) REFERENCES `institutional_decisions`(`id`) ON DELETE no action ON UPDATE no action');--> statement-breakpoint
CALL `migration_add_fk`('institutional_decisions', 'institutional_decisions_approvedByUserId_users_id_fk', 'ALTER TABLE `institutional_decisions` ADD CONSTRAINT `institutional_decisions_approvedByUserId_users_id_fk` FOREIGN KEY (`approvedByUserId`) REFERENCES `users`(`id`) ON DELETE no action ON UPDATE no action');--> statement-breakpoint
CALL `migration_add_fk`('notification_deliveries', 'notification_deliveries_notificationId_user_notifications_id_fk', 'ALTER TABLE `notification_deliveries` ADD CONSTRAINT `notification_deliveries_notificationId_user_notifications_id_fk` FOREIGN KEY (`notificationId`) REFERENCES `user_notifications`(`id`) ON DELETE no action ON UPDATE no action');--> statement-breakpoint
CALL `migration_add_fk`('verification_attempts', 'verification_attempts_applicationId_support_applications_id_fk', 'ALTER TABLE `verification_attempts` ADD CONSTRAINT `verification_attempts_applicationId_support_applications_id_fk` FOREIGN KEY (`applicationId`) REFERENCES `support_applications`(`id`) ON DELETE no action ON UPDATE no action');--> statement-breakpoint
CALL `migration_add_fk`('verification_attempts', 'verification_attempts_attemptedByUserId_users_id_fk', 'ALTER TABLE `verification_attempts` ADD CONSTRAINT `verification_attempts_attemptedByUserId_users_id_fk` FOREIGN KEY (`attemptedByUserId`) REFERENCES `users`(`id`) ON DELETE no action ON UPDATE no action');--> statement-breakpoint
CALL `migration_add_index`('application_deadlines', 'application_deadlines_status_due_idx', 'CREATE INDEX `application_deadlines_status_due_idx` ON `application_deadlines` (`status`,`dueAt`)');--> statement-breakpoint
CALL `migration_add_index`('application_deadlines', 'application_deadlines_status_r1_idx', 'CREATE INDEX `application_deadlines_status_r1_idx` ON `application_deadlines` (`status`,`reminder1DueAt`)');--> statement-breakpoint
CALL `migration_add_index`('application_deadlines', 'application_deadlines_status_r2_idx', 'CREATE INDEX `application_deadlines_status_r2_idx` ON `application_deadlines` (`status`,`reminder2DueAt`)');--> statement-breakpoint
CALL `migration_add_index`('application_deadlines', 'application_deadlines_application_idx', 'CREATE INDEX `application_deadlines_application_idx` ON `application_deadlines` (`applicationId`)');--> statement-breakpoint
CALL `migration_add_index`('completion_requests', 'completion_requests_application_status_idx', 'CREATE INDEX `completion_requests_application_status_idx` ON `completion_requests` (`applicationId`,`status`)');--> statement-breakpoint
CALL `migration_add_index`('institutional_decision_events', 'institutional_decision_events_decision_idx', 'CREATE INDEX `institutional_decision_events_decision_idx` ON `institutional_decision_events` (`decisionId`,`createdAt`)');--> statement-breakpoint
CALL `migration_add_index`('institutional_decisions', 'institutional_decisions_status_idx', 'CREATE INDEX `institutional_decisions_status_idx` ON `institutional_decisions` (`status`)');--> statement-breakpoint
CALL `migration_add_index`('job_runs', 'job_runs_job_started_idx', 'CREATE INDEX `job_runs_job_started_idx` ON `job_runs` (`jobName`,`startedAt`)');--> statement-breakpoint
CALL `migration_add_index`('notification_deliveries', 'notification_deliveries_status_idx', 'CREATE INDEX `notification_deliveries_status_idx` ON `notification_deliveries` (`status`,`nextAttemptAt`)');--> statement-breakpoint
CALL `migration_add_index`('verification_attempts', 'verification_attempts_application_idx', 'CREATE INDEX `verification_attempts_application_idx` ON `verification_attempts` (`applicationId`)');--> statement-breakpoint
CALL `migration_add_fk`('application_documents', 'adoc_completion_request_fk', 'ALTER TABLE `application_documents` ADD CONSTRAINT `adoc_completion_request_fk` FOREIGN KEY (`completionRequestId`) REFERENCES `completion_requests`(`id`) ON DELETE no action ON UPDATE no action');--> statement-breakpoint
CALL `migration_add_fk`('application_evaluations', 'aev_previous_evaluation_fk', 'ALTER TABLE `application_evaluations` ADD CONSTRAINT `aev_previous_evaluation_fk` FOREIGN KEY (`previousEvaluationId`) REFERENCES `application_evaluations`(`id`) ON DELETE no action ON UPDATE no action');--> statement-breakpoint
CALL `migration_add_fk`('application_events', 'application_events_evaluationId_application_evaluations_id_fk', 'ALTER TABLE `application_events` ADD CONSTRAINT `application_events_evaluationId_application_evaluations_id_fk` FOREIGN KEY (`evaluationId`) REFERENCES `application_evaluations`(`id`) ON DELETE no action ON UPDATE no action');--> statement-breakpoint
CALL `migration_add_fk`('application_events', 'application_events_correctsEventId_application_events_id_fk', 'ALTER TABLE `application_events` ADD CONSTRAINT `application_events_correctsEventId_application_events_id_fk` FOREIGN KEY (`correctsEventId`) REFERENCES `application_events`(`id`) ON DELETE no action ON UPDATE no action');--> statement-breakpoint
CALL `migration_add_fk`('application_events', 'ae_policy_version_fk', 'ALTER TABLE `application_events` ADD CONSTRAINT `ae_policy_version_fk` FOREIGN KEY (`policyVersionId`) REFERENCES `criteria_policy_versions`(`id`) ON DELETE no action ON UPDATE no action');--> statement-breakpoint
CALL `migration_add_fk`('support_applications', 'sa_current_decision_fk', 'ALTER TABLE `support_applications` ADD CONSTRAINT `sa_current_decision_fk` FOREIGN KEY (`currentDecisionId`) REFERENCES `application_decisions`(`id`) ON DELETE set null ON UPDATE no action');--> statement-breakpoint
CALL `migration_add_fk`('user_notifications', 'user_notifications_deadlineId_application_deadlines_id_fk', 'ALTER TABLE `user_notifications` ADD CONSTRAINT `user_notifications_deadlineId_application_deadlines_id_fk` FOREIGN KEY (`deadlineId`) REFERENCES `application_deadlines`(`id`) ON DELETE no action ON UPDATE no action');--> statement-breakpoint
CALL `migration_add_index`('application_events', 'application_events_app_created_idx', 'CREATE INDEX `application_events_app_created_idx` ON `application_events` (`applicationId`,`createdAt`)');--> statement-breakpoint
CALL `migration_add_index`('application_events', 'application_events_transition_idx', 'CREATE INDEX `application_events_transition_idx` ON `application_events` (`transitionKey`)');--> statement-breakpoint
CALL `migration_add_index`('support_applications', 'support_applications_axes_queue_idx', 'CREATE INDEX `support_applications_axes_queue_idx` ON `support_applications` (`requestStatus`,`verificationStatus`,`deliberationStatus`,`updatedAt`,`id`)');--> statement-breakpoint
CALL `migration_add_index`('support_applications', 'support_applications_deliberation_idx', 'CREATE INDEX `support_applications_deliberation_idx` ON `support_applications` (`deliberationStatus`,`updatedAt`,`id`)');--> statement-breakpoint
CALL `migration_add_index`('support_applications', 'support_applications_appeal_idx', 'CREATE INDEX `support_applications_appeal_idx` ON `support_applications` (`appealStatus`,`updatedAt`,`id`)');--> statement-breakpoint
CALL `migration_add_index`('support_applications', 'support_applications_worker_verification_idx', 'CREATE INDEX `support_applications_worker_verification_idx` ON `support_applications` (`assignedCaseWorkerId`,`verificationStatus`,`updatedAt`,`id`)');--> statement-breakpoint
CALL `migration_add_index`('support_applications', 'support_applications_awaiting_idx', 'CREATE INDEX `support_applications_awaiting_idx` ON `support_applications` (`awaitingRole`,`awaitingUserId`,`updatedAt`,`id`)');--> statement-breakpoint
CALL `migration_add_index`('user_notifications', 'user_notifications_recipient_read_idx', 'CREATE INDEX `user_notifications_recipient_read_idx` ON `user_notifications` (`recipientUserId`,`readAt`)');--> statement-breakpoint
CALL `migration_add_index`('user_notifications', 'user_notifications_application_idx', 'CREATE INDEX `user_notifications_application_idx` ON `user_notifications` (`applicationId`)');--> statement-breakpoint
-- ── التعبئة (DML) بعد عبارات البنية. كل عبارة مشروطة فتكرارها لا يغيّر شيئًا. ──
-- visibility='applicant' لنوعي الحدث submitted وdecision_recorded فقط، برسالة القالب (APPLICANT_EVENT_MESSAGES)، لا بنص الموظف.
UPDATE `application_events` SET `visibility` = 'applicant', `applicantMessage` = 'استلمنا طلبك.' WHERE `eventType` = 'submitted' AND `visibility` = 'staff' AND `applicantMessage` IS NULL;--> statement-breakpoint
UPDATE `application_events` SET `visibility` = 'applicant', `applicantMessage` = 'صدر قرار في طلبك. افتح الطلب لمعرفة النتيجة.' WHERE `eventType` = 'decision_recorded' AND `visibility` = 'staff' AND `applicantMessage` IS NULL;--> statement-breakpoint
-- الإشعار داخل المنصة أُرسل وقت إنشائه.
UPDATE `user_notifications` SET `sentAt` = `createdAt` WHERE `sentAt` IS NULL;--> statement-breakpoint
-- ربط الحالة القديمة بالمحاور (mapLegacyApplicationToAxes تمامًا). الشرط: لم يُعبَّأ الصف بعد (requestStatus على قيمته الافتراضية
-- وstateVersion = 0)، وليس مسودة (المسودة محاورها كلها أولية). updatedAt يُسند إلى نفسه حتى لا يغيّره ON UPDATE فيتغير ترتيب قوائم العمل.
UPDATE `support_applications` `a`
LEFT JOIN (SELECT `e`.`applicationId`, `e`.`outcome` FROM `application_evaluations` `e` INNER JOIN (SELECT `applicationId`, MAX(`id`) AS `id` FROM `application_evaluations` WHERE `isPreliminary` = 0 GROUP BY `applicationId`) `m` ON `m`.`id` = `e`.`id`) `ev` ON `ev`.`applicationId` = `a`.`id`
LEFT JOIN (SELECT `applicationId`, MIN(`createdAt`) AS `firstAt` FROM `application_evaluations` WHERE `isPreliminary` = 0 GROUP BY `applicationId`) `fe` ON `fe`.`applicationId` = `a`.`id`
LEFT JOIN (SELECT `d`.`applicationId`, `d`.`result` FROM `application_decisions` `d` INNER JOIN (SELECT `applicationId`, MAX(`id`) AS `id` FROM `application_decisions` GROUP BY `applicationId`) `m` ON `m`.`id` = `d`.`id`) `ld` ON `ld`.`applicationId` = `a`.`id`
LEFT JOIN (SELECT `applicationId`, MAX(`id`) AS `id` FROM `application_decisions` WHERE `result` <> 'more_information' GROUP BY `applicationId`) `fd` ON `fd`.`applicationId` = `a`.`id`
LEFT JOIN (SELECT DISTINCT `applicationId` FROM `application_decision_reopenings` WHERE `status` = 'open') `ro` ON `ro`.`applicationId` = `a`.`id`
LEFT JOIN (
  SELECT `p`.`applicationId`, MAX(CASE WHEN `p`.`status` = 'approved' AND COALESCE(`pa`.`n`, 0) >= IF(COALESCE(`r`.`dualApprovalRequired`, 1) = 1, 2, 0) THEN 3 WHEN `p`.`status` = 'approved' THEN 2 WHEN `p`.`status` = 'proposed' THEN 1 ELSE 0 END) AS `grantRank`
  FROM `application_benefit_proposals` `p`
  LEFT JOIN `benefit_rules` `r` ON `r`.`id` = `p`.`benefitRuleId`
  LEFT JOIN (SELECT `proposalId`, COUNT(*) AS `n` FROM `benefit_proposal_approvals` GROUP BY `proposalId`) `pa` ON `pa`.`proposalId` = `p`.`id`
  GROUP BY `p`.`applicationId`
) `g` ON `g`.`applicationId` = `a`.`id`
SET
  `a`.`requestStatus` = CASE WHEN `a`.`state` IN ('approved', 'rejected', 'ineligible') THEN 'decided' WHEN `a`.`state` = 'closed' THEN 'administratively_closed' ELSE 'submitted' END,
  `a`.`verificationStatus` = CASE `a`.`state` WHEN 'submitted' THEN 'not_started' WHEN 'closed' THEN 'not_started' WHEN 'awaiting_documents' THEN 'incomplete' WHEN 'under_review' THEN 'in_progress' WHEN 'committee_voting' THEN 'in_progress' ELSE 'complete' END,
  `a`.`eligibilityStatus` = CASE WHEN `a`.`state` = 'submitted' THEN 'undetermined' WHEN `ev`.`outcome` = 'eligible' THEN 'meets' WHEN `ev`.`outcome` = 'ineligible' THEN 'does_not_meet' WHEN `ev`.`outcome` = 'needs_review' THEN 'needs_study' ELSE 'undetermined' END,
  `a`.`deliberationStatus` = CASE
    WHEN `a`.`state` = 'awaiting_documents' AND `ld`.`result` = 'more_information' THEN 'needs_represent'
    WHEN `a`.`state` = 'under_review' AND `ro`.`applicationId` IS NOT NULL THEN 'needs_represent'
    WHEN `a`.`state` IN ('ready_for_committee', 'committee_voting') THEN 'in_preparation'
    WHEN `a`.`state` IN ('approved', 'rejected', 'ineligible') THEN 'concluded'
    ELSE 'not_required' END,
  `a`.`grantStatus` = CASE WHEN `a`.`state` = 'approved' THEN CASE COALESCE(`g`.`grantRank`, 0) WHEN 3 THEN 'approved' WHEN 2 THEN 'under_approval' WHEN 1 THEN 'proposed' ELSE 'undetermined' END ELSE 'undetermined' END,
  `a`.`currentDecisionId` = CASE WHEN `a`.`state` IN ('approved', 'rejected', 'ineligible') THEN `fd`.`id` ELSE NULL END,
  `a`.`stopReasonCode` = CASE WHEN `a`.`state` = 'awaiting_documents' THEN 'missing_documents' ELSE `a`.`stopReasonCode` END,
  `a`.`completedAt` = CASE WHEN `a`.`state` IN ('ready_for_committee', 'approved', 'rejected', 'ineligible') THEN `fe`.`firstAt` ELSE NULL END,
  `a`.`awaitingRole` = CASE
    WHEN `a`.`state` = 'awaiting_documents' THEN 'applicant'
    WHEN `a`.`state` IN ('submitted', 'under_review') THEN 'researcher'
    WHEN `a`.`state` IN ('ready_for_committee', 'committee_voting') THEN 'committee_chair'
    WHEN `a`.`state` = 'approved' AND COALESCE(`g`.`grantRank`, 0) = 1 THEN 'committee_chair'
    WHEN `a`.`state` = 'approved' AND COALESCE(`g`.`grantRank`, 0) = 2 THEN 'approval_authority'
    ELSE NULL END,
  `a`.`awaitingUserId` = CASE WHEN `a`.`state` IN ('submitted', 'under_review') THEN `a`.`assignedCaseWorkerId` ELSE NULL END,
  `a`.`updatedAt` = `a`.`updatedAt`
WHERE `a`.`stateVersion` = 0 AND `a`.`requestStatus` = 'draft' AND `a`.`state` <> 'draft';--> statement-breakpoint
-- المسودة: محاورها أولية، وينتظرها المتقدم. والمسودة التي قُدّمت فعلًا (حدث submitted أو مرفقات محفوظة) سببها missing_data.
UPDATE `support_applications` `a` SET `a`.`awaitingRole` = 'applicant', `a`.`updatedAt` = `a`.`updatedAt` WHERE `a`.`state` = 'draft' AND `a`.`stateVersion` = 0 AND `a`.`awaitingRole` IS NULL;--> statement-breakpoint
UPDATE `support_applications` `a` SET `a`.`stopReasonCode` = 'missing_data', `a`.`updatedAt` = `a`.`updatedAt`
WHERE `a`.`state` = 'draft' AND `a`.`stateVersion` = 0 AND `a`.`stopReasonCode` IS NULL
  AND (EXISTS (SELECT 1 FROM `application_events` `e` WHERE `e`.`applicationId` = `a`.`id` AND `e`.`eventType` = 'submitted') OR EXISTS (SELECT 1 FROM `application_documents` `d` WHERE `d`.`applicationId` = `a`.`id`));--> statement-breakpoint
-- committee_voting (لا صفوف متوقعة): محاورها كما في mapLegacyApplicationToAxes، فيُكتب state المشتق منها (under_review) ليبقى deriveLegacyState(axes) = state.
UPDATE `support_applications` SET `state` = 'under_review', `updatedAt` = `updatedAt` WHERE `state` = 'committee_voting' AND `requestStatus` = 'submitted' AND `verificationStatus` = 'in_progress' AND `deliberationStatus` = 'in_preparation' AND `stateVersion` = 0;--> statement-breakpoint
-- طلب استكمال legacy_migration لكل طلب «بانتظار المستندات» (الثابت I8)، بلا مهلة ولا إغلاق. LEGACY_COMPLETION_REQUEST تمامًا.
INSERT INTO `completion_requests` (`applicationId`, `deadlineId`, `source`, `items`, `applicantInstructions`, `internalNote`, `status`, `requestedByUserId`, `createdAt`)
SELECT `a`.`id`, NULL, 'legacy_migration',
  JSON_ARRAY(JSON_OBJECT('code', 'legacy_requested_items', 'labelAr', 'مستندات أو معلومات سيحددها لك فريق الدراسة', 'howToSubmitAr', 'أرسلها من زر «أرسل المطلوب» في صفحة الطلب.')),
  'سيصلك إشعار بما نحتاجه بالتحديد. ويمكنك إرسال ما لديك الآن، أو التواصل مع فريق الدعم.',
  'أُنشئ آليًا في ترحيل 0017 لطلب كان بانتظار المستندات قبل اعتماد المحاور الثمانية.',
  'open', NULL, now()
FROM `support_applications` `a`
WHERE `a`.`state` = 'awaiting_documents' AND NOT EXISTS (SELECT 1 FROM `completion_requests` `c` WHERE `c`.`applicationId` = `a`.`id` AND `c`.`source` = 'legacy_migration');
