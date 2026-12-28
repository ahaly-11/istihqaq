-- =============================================================================================
-- 0018_deliberation. مولّدة بـ drizzle-kit ثم معدّلة يدويًا لتكون قابلة لإعادة التشغيل
-- بنمط 0017 نفسه: كل ALTER... ADD وCREATE INDEX وADD CONSTRAINT يمر بـ migration_add_column/migration_add_index/migration_add_fk
-- (يُعاد إنشاؤها هنا فلا تعتمد 0018 على بقائها من 0017، وتُحذف في آخر 0021)، وCREATE TABLE بصيغة IF NOT EXISTS، وMODIFY enum لا يضر تكراره.
-- التعبئة (DML) في آخر الملف، كل عبارة مشروطة بأن الصف لم يُعبَّأ بعد، فتكرارها لا يغيّر شيئًا:
-- 1) لجنة واحدة main بلا أعضاء: لا عضويات تلقائية من الأدوار.
--   2) application_benefit_proposals.decisionId = آخر قرار اعتماد للطلب نفسه سابق للاقتراح.
--   3) كل اقتراح proposed أو approved لا يتبع currentDecisionId للطلب يصير invalidated بالسبب legacy_reopened_decision.
--   4) إعادة اشتقاق محور المنحة (ومن ينتظر الطلب) للطلبات المحسومة باعتماد، بالربط نفسه في grantFromProposals وتعبئة 0017.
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
CREATE TABLE IF NOT EXISTS `authority_delegations` (
	`id` int AUTO_INCREMENT NOT NULL,
	`delegateUserId` int NOT NULL,
	`scope` enum('cap_override','urgent_path','exception_approval') NOT NULL,
	`supportTypeId` int,
	`maxAmount` decimal(12,2),
	`effectiveFrom` timestamp NOT NULL,
	`effectiveTo` timestamp,
	`documentReference` varchar(255) NOT NULL,
	`grantedByUserId` int NOT NULL,
	`grantedAt` timestamp NOT NULL,
	`revokedAt` timestamp,
	`revokedByUserId` int,
	CONSTRAINT `authority_delegations_id` PRIMARY KEY(`id`)
);--> statement-breakpoint
CREATE TABLE IF NOT EXISTS `committee_memberships` (
	`id` int AUTO_INCREMENT NOT NULL,
	`committeeId` int NOT NULL,
	`userId` int NOT NULL,
	`memberRole` enum('member','chair') NOT NULL,
	`effectiveFrom` timestamp NOT NULL,
	`effectiveTo` timestamp,
	`grantedByUserId` int NOT NULL,
	`grantedAt` timestamp NOT NULL,
	`endedByUserId` int,
	`endReason` varchar(255),
	`activeKey` varchar(64),
	CONSTRAINT `committee_memberships_id` PRIMARY KEY(`id`),
	CONSTRAINT `committee_memberships_active_uq` UNIQUE(`activeKey`)
);--> statement-breakpoint
CREATE TABLE IF NOT EXISTS `committee_votes` (
	`id` int AUTO_INCREMENT NOT NULL,
	`roundId` int NOT NULL,
	`packageId` int NOT NULL,
	`voterUserId` int NOT NULL,
	`value` enum('approve','reject','abstain') NOT NULL,
	`isCastingVote` int NOT NULL DEFAULT 0,
	`reason` varchar(1000),
	`castAt` timestamp NOT NULL,
	`invalidatedAt` timestamp,
	`invalidationReason` enum('changed_by_voter','package_superseded','round_voided','recused_after_vote'),
	`activeKey` varchar(64),
	CONSTRAINT `committee_votes_id` PRIMARY KEY(`id`),
	CONSTRAINT `committee_votes_active_uq` UNIQUE(`activeKey`)
);--> statement-breakpoint
CREATE TABLE IF NOT EXISTS `committees` (
	`id` int AUTO_INCREMENT NOT NULL,
	`code` varchar(64) NOT NULL,
	`nameAr` varchar(180) NOT NULL,
	`officialSize` int,
	`isActive` int NOT NULL DEFAULT 1,
	`createdByUserId` int,
	`createdAt` timestamp NOT NULL DEFAULT (now()),
	CONSTRAINT `committees_id` PRIMARY KEY(`id`),
	CONSTRAINT `committees_code_uq` UNIQUE(`code`)
);--> statement-breakpoint
CREATE TABLE IF NOT EXISTS `deliberation_packages` (
	`id` int AUTO_INCREMENT NOT NULL,
	`applicationId` int NOT NULL,
	`policyVersionId` int NOT NULL,
	`evaluationId` int NOT NULL,
	`dataRevision` int NOT NULL,
	`factsSnapshot` json NOT NULL,
	`evidenceSummary` json NOT NULL,
	`documentSummary` json NOT NULL,
	`recommendationText` text NOT NULL,
	`recommendedByUserId` int NOT NULL,
	`recommendedAmount` decimal(12,2),
	`tableAmount` decimal(12,2),
	`recipientSummary` json,
	`contentHash` char(64) NOT NULL,
	`createdAt` timestamp NOT NULL DEFAULT (now()),
	`supersededAt` timestamp,
	`supersededReason` varchar(255),
	CONSTRAINT `deliberation_packages_id` PRIMARY KEY(`id`)
);--> statement-breakpoint
CREATE TABLE IF NOT EXISTS `deliberation_participants` (
	`id` int AUTO_INCREMENT NOT NULL,
	`roundId` int NOT NULL,
	`userId` int NOT NULL,
	`attendance` enum('present','excused','absent'),
	`attendanceRecordedByUserId` int,
	`attendanceRecordedAt` timestamp,
	`recusal` enum('none','declared','auto'),
	`disclosureReason` varchar(500),
	`disclosedAt` timestamp,
	CONSTRAINT `deliberation_participants_id` PRIMARY KEY(`id`),
	CONSTRAINT `deliberation_participants_round_user_uq` UNIQUE(`roundId`,`userId`)
);--> statement-breakpoint
CREATE TABLE IF NOT EXISTS `deliberation_round_events` (
	`id` int AUTO_INCREMENT NOT NULL,
	`roundId` int NOT NULL,
	`actorUserId` int,
	`subjectUserId` int,
	`kind` enum('opened','attendance_set','disclosed','auto_recused','vote_cast','vote_changed','vote_invalidated','tally_previewed','closed','closed_without_result','voided') NOT NULL,
	`detail` json,
	`createdAt` timestamp NOT NULL DEFAULT (now()),
	CONSTRAINT `deliberation_round_events_id` PRIMARY KEY(`id`)
);--> statement-breakpoint
CREATE TABLE IF NOT EXISTS `deliberation_rounds` (
	`id` int AUTO_INCREMENT NOT NULL,
	`applicationId` int NOT NULL,
	`roundNumber` int NOT NULL,
	`committeeId` int NOT NULL,
	`packageId` int NOT NULL,
	`status` enum('open','closed','voided') NOT NULL,
	`openKey` varchar(32),
	`votePolicySnapshot` json NOT NULL,
	`memberSnapshot` json NOT NULL,
	`councilSize` int NOT NULL,
	`presentCount` int,
	`recusedCount` int,
	`eligibleVoterCount` int,
	`approveCount` int,
	`rejectCount` int,
	`abstainCount` int,
	`quorumMet` int,
	`resultCategory` enum('unanimous','majority','minority','tie','incomplete','quorum_not_met','no_eligible_voters','unanimity_undetermined'),
	`castingVoteUsed` int NOT NULL DEFAULT 0,
	`outcome` enum('decision_ready','needs_represent','returned_to_research'),
	`outcomeReason` text,
	`openedByUserId` int NOT NULL,
	`openedAt` timestamp NOT NULL,
	`closedByUserId` int,
	`closedAt` timestamp,
	`voidedReason` varchar(255),
	CONSTRAINT `deliberation_rounds_id` PRIMARY KEY(`id`),
	CONSTRAINT `deliberation_rounds_app_number_uq` UNIQUE(`applicationId`,`roundNumber`),
	CONSTRAINT `deliberation_rounds_open_key_uq` UNIQUE(`openKey`)
);--> statement-breakpoint
CREATE TABLE IF NOT EXISTS `sensitive_access_log` (
	`id` int AUTO_INCREMENT NOT NULL,
	`userId` int NOT NULL,
	`applicationId` int NOT NULL,
	`resource` enum('package','document','trace_chain') NOT NULL,
	`resourceId` int,
	`roundId` int,
	`scope` varchar(32) NOT NULL,
	`allowed` int NOT NULL,
	`createdAt` timestamp NOT NULL DEFAULT (now()),
	CONSTRAINT `sensitive_access_log_id` PRIMARY KEY(`id`)
);--> statement-breakpoint
ALTER TABLE `application_benefit_proposals` MODIFY COLUMN `status` enum('draft','proposed','approved','rejected','returned','invalidated') NOT NULL DEFAULT 'draft';--> statement-breakpoint
CALL `migration_add_column`('application_benefit_proposals', 'decisionId', 'ALTER TABLE `application_benefit_proposals` ADD `decisionId` int');--> statement-breakpoint
CALL `migration_add_column`('application_benefit_proposals', 'packageId', 'ALTER TABLE `application_benefit_proposals` ADD `packageId` int');--> statement-breakpoint
CALL `migration_add_column`('application_benefit_proposals', 'requestedAmount', 'ALTER TABLE `application_benefit_proposals` ADD `requestedAmount` decimal(12,2)');--> statement-breakpoint
CALL `migration_add_column`('application_benefit_proposals', 'provenAmount', 'ALTER TABLE `application_benefit_proposals` ADD `provenAmount` decimal(12,2)');--> statement-breakpoint
CALL `migration_add_column`('application_benefit_proposals', 'policyCapAmount', 'ALTER TABLE `application_benefit_proposals` ADD `policyCapAmount` decimal(12,2)');--> statement-breakpoint
CALL `migration_add_column`('application_benefit_proposals', 'tableAmount', 'ALTER TABLE `application_benefit_proposals` ADD `tableAmount` decimal(12,2)');--> statement-breakpoint
CALL `migration_add_column`('application_benefit_proposals', 'approvalTier', 'ALTER TABLE `application_benefit_proposals` ADD `approvalTier` enum(''standard'',''higher'')');--> statement-breakpoint
CALL `migration_add_column`('application_benefit_proposals', 'pendingDecisionCode', 'ALTER TABLE `application_benefit_proposals` ADD `pendingDecisionCode` varchar(32)');--> statement-breakpoint
CALL `migration_add_column`('application_benefit_proposals', 'proposalHash', 'ALTER TABLE `application_benefit_proposals` ADD `proposalHash` char(64)');--> statement-breakpoint
CALL `migration_add_column`('application_benefit_proposals', 'invalidatedAt', 'ALTER TABLE `application_benefit_proposals` ADD `invalidatedAt` timestamp');--> statement-breakpoint
CALL `migration_add_column`('application_benefit_proposals', 'invalidatedReason', 'ALTER TABLE `application_benefit_proposals` ADD `invalidatedReason` varchar(255)');--> statement-breakpoint
CALL `migration_add_column`('application_benefit_proposals', 'returnedAt', 'ALTER TABLE `application_benefit_proposals` ADD `returnedAt` timestamp');--> statement-breakpoint
CALL `migration_add_column`('application_benefit_proposals', 'returnReason', 'ALTER TABLE `application_benefit_proposals` ADD `returnReason` text');--> statement-breakpoint
CALL `migration_add_column`('application_benefit_proposals', 'rejectedByAuthorityUserId', 'ALTER TABLE `application_benefit_proposals` ADD `rejectedByAuthorityUserId` int');--> statement-breakpoint
CALL `migration_add_column`('application_decisions', 'evaluationId', 'ALTER TABLE `application_decisions` ADD `evaluationId` int');--> statement-breakpoint
CALL `migration_add_column`('application_decisions', 'roundId', 'ALTER TABLE `application_decisions` ADD `roundId` int');--> statement-breakpoint
CALL `migration_add_column`('application_decisions', 'packageId', 'ALTER TABLE `application_decisions` ADD `packageId` int');--> statement-breakpoint
CALL `migration_add_column`('application_decisions', 'basis', 'ALTER TABLE `application_decisions` ADD `basis` enum(''committee_vote'',''presentation_gate'',''procedural'',''legacy'') DEFAULT ''legacy'' NOT NULL');--> statement-breakpoint
CALL `migration_add_column`('application_decisions', 'supersedesDecisionId', 'ALTER TABLE `application_decisions` ADD `supersedesDecisionId` int');--> statement-breakpoint
CALL `migration_add_column`('application_decisions', 'entitlementStart', 'ALTER TABLE `application_decisions` ADD `entitlementStart` date');--> statement-breakpoint
CALL `migration_add_column`('application_decisions', 'entitlementEnd', 'ALTER TABLE `application_decisions` ADD `entitlementEnd` date');--> statement-breakpoint
CALL `migration_add_column`('benefit_proposal_approvals', 'proposalHash', 'ALTER TABLE `benefit_proposal_approvals` ADD `proposalHash` char(64)');--> statement-breakpoint
CALL `migration_add_fk`('authority_delegations', 'adel_delegate_fk', 'ALTER TABLE `authority_delegations` ADD CONSTRAINT `adel_delegate_fk` FOREIGN KEY (`delegateUserId`) REFERENCES `users`(`id`) ON DELETE no action ON UPDATE no action');--> statement-breakpoint
CALL `migration_add_fk`('authority_delegations', 'adel_support_type_fk', 'ALTER TABLE `authority_delegations` ADD CONSTRAINT `adel_support_type_fk` FOREIGN KEY (`supportTypeId`) REFERENCES `support_types`(`id`) ON DELETE no action ON UPDATE no action');--> statement-breakpoint
CALL `migration_add_fk`('authority_delegations', 'adel_granted_by_fk', 'ALTER TABLE `authority_delegations` ADD CONSTRAINT `adel_granted_by_fk` FOREIGN KEY (`grantedByUserId`) REFERENCES `users`(`id`) ON DELETE no action ON UPDATE no action');--> statement-breakpoint
CALL `migration_add_fk`('authority_delegations', 'adel_revoked_by_fk', 'ALTER TABLE `authority_delegations` ADD CONSTRAINT `adel_revoked_by_fk` FOREIGN KEY (`revokedByUserId`) REFERENCES `users`(`id`) ON DELETE no action ON UPDATE no action');--> statement-breakpoint
CALL `migration_add_fk`('committee_memberships', 'cm_committee_fk', 'ALTER TABLE `committee_memberships` ADD CONSTRAINT `cm_committee_fk` FOREIGN KEY (`committeeId`) REFERENCES `committees`(`id`) ON DELETE no action ON UPDATE no action');--> statement-breakpoint
CALL `migration_add_fk`('committee_memberships', 'cm_user_fk', 'ALTER TABLE `committee_memberships` ADD CONSTRAINT `cm_user_fk` FOREIGN KEY (`userId`) REFERENCES `users`(`id`) ON DELETE no action ON UPDATE no action');--> statement-breakpoint
CALL `migration_add_fk`('committee_memberships', 'cm_granted_by_fk', 'ALTER TABLE `committee_memberships` ADD CONSTRAINT `cm_granted_by_fk` FOREIGN KEY (`grantedByUserId`) REFERENCES `users`(`id`) ON DELETE no action ON UPDATE no action');--> statement-breakpoint
CALL `migration_add_fk`('committee_memberships', 'cm_ended_by_fk', 'ALTER TABLE `committee_memberships` ADD CONSTRAINT `cm_ended_by_fk` FOREIGN KEY (`endedByUserId`) REFERENCES `users`(`id`) ON DELETE no action ON UPDATE no action');--> statement-breakpoint
CALL `migration_add_fk`('committee_votes', 'cv_round_fk', 'ALTER TABLE `committee_votes` ADD CONSTRAINT `cv_round_fk` FOREIGN KEY (`roundId`) REFERENCES `deliberation_rounds`(`id`) ON DELETE no action ON UPDATE no action');--> statement-breakpoint
CALL `migration_add_fk`('committee_votes', 'cv_package_fk', 'ALTER TABLE `committee_votes` ADD CONSTRAINT `cv_package_fk` FOREIGN KEY (`packageId`) REFERENCES `deliberation_packages`(`id`) ON DELETE no action ON UPDATE no action');--> statement-breakpoint
CALL `migration_add_fk`('committee_votes', 'cv_voter_fk', 'ALTER TABLE `committee_votes` ADD CONSTRAINT `cv_voter_fk` FOREIGN KEY (`voterUserId`) REFERENCES `users`(`id`) ON DELETE no action ON UPDATE no action');--> statement-breakpoint
CALL `migration_add_fk`('committees', 'cmt_created_by_fk', 'ALTER TABLE `committees` ADD CONSTRAINT `cmt_created_by_fk` FOREIGN KEY (`createdByUserId`) REFERENCES `users`(`id`) ON DELETE no action ON UPDATE no action');--> statement-breakpoint
CALL `migration_add_fk`('deliberation_packages', 'dpkg_application_fk', 'ALTER TABLE `deliberation_packages` ADD CONSTRAINT `dpkg_application_fk` FOREIGN KEY (`applicationId`) REFERENCES `support_applications`(`id`) ON DELETE no action ON UPDATE no action');--> statement-breakpoint
CALL `migration_add_fk`('deliberation_packages', 'dpkg_policy_version_fk', 'ALTER TABLE `deliberation_packages` ADD CONSTRAINT `dpkg_policy_version_fk` FOREIGN KEY (`policyVersionId`) REFERENCES `criteria_policy_versions`(`id`) ON DELETE no action ON UPDATE no action');--> statement-breakpoint
CALL `migration_add_fk`('deliberation_packages', 'dpkg_evaluation_fk', 'ALTER TABLE `deliberation_packages` ADD CONSTRAINT `dpkg_evaluation_fk` FOREIGN KEY (`evaluationId`) REFERENCES `application_evaluations`(`id`) ON DELETE no action ON UPDATE no action');--> statement-breakpoint
CALL `migration_add_fk`('deliberation_packages', 'dpkg_recommended_by_fk', 'ALTER TABLE `deliberation_packages` ADD CONSTRAINT `dpkg_recommended_by_fk` FOREIGN KEY (`recommendedByUserId`) REFERENCES `users`(`id`) ON DELETE no action ON UPDATE no action');--> statement-breakpoint
CALL `migration_add_fk`('deliberation_participants', 'dpart_round_fk', 'ALTER TABLE `deliberation_participants` ADD CONSTRAINT `dpart_round_fk` FOREIGN KEY (`roundId`) REFERENCES `deliberation_rounds`(`id`) ON DELETE no action ON UPDATE no action');--> statement-breakpoint
CALL `migration_add_fk`('deliberation_participants', 'dpart_user_fk', 'ALTER TABLE `deliberation_participants` ADD CONSTRAINT `dpart_user_fk` FOREIGN KEY (`userId`) REFERENCES `users`(`id`) ON DELETE no action ON UPDATE no action');--> statement-breakpoint
CALL `migration_add_fk`('deliberation_round_events', 'dre_round_fk', 'ALTER TABLE `deliberation_round_events` ADD CONSTRAINT `dre_round_fk` FOREIGN KEY (`roundId`) REFERENCES `deliberation_rounds`(`id`) ON DELETE no action ON UPDATE no action');--> statement-breakpoint
CALL `migration_add_fk`('deliberation_rounds', 'dr_application_fk', 'ALTER TABLE `deliberation_rounds` ADD CONSTRAINT `dr_application_fk` FOREIGN KEY (`applicationId`) REFERENCES `support_applications`(`id`) ON DELETE no action ON UPDATE no action');--> statement-breakpoint
CALL `migration_add_fk`('deliberation_rounds', 'dr_committee_fk', 'ALTER TABLE `deliberation_rounds` ADD CONSTRAINT `dr_committee_fk` FOREIGN KEY (`committeeId`) REFERENCES `committees`(`id`) ON DELETE no action ON UPDATE no action');--> statement-breakpoint
CALL `migration_add_fk`('deliberation_rounds', 'dr_package_fk', 'ALTER TABLE `deliberation_rounds` ADD CONSTRAINT `dr_package_fk` FOREIGN KEY (`packageId`) REFERENCES `deliberation_packages`(`id`) ON DELETE no action ON UPDATE no action');--> statement-breakpoint
CALL `migration_add_fk`('deliberation_rounds', 'dr_opened_by_fk', 'ALTER TABLE `deliberation_rounds` ADD CONSTRAINT `dr_opened_by_fk` FOREIGN KEY (`openedByUserId`) REFERENCES `users`(`id`) ON DELETE no action ON UPDATE no action');--> statement-breakpoint
CALL `migration_add_fk`('deliberation_rounds', 'dr_closed_by_fk', 'ALTER TABLE `deliberation_rounds` ADD CONSTRAINT `dr_closed_by_fk` FOREIGN KEY (`closedByUserId`) REFERENCES `users`(`id`) ON DELETE no action ON UPDATE no action');--> statement-breakpoint
CALL `migration_add_fk`('sensitive_access_log', 'sal_user_fk', 'ALTER TABLE `sensitive_access_log` ADD CONSTRAINT `sal_user_fk` FOREIGN KEY (`userId`) REFERENCES `users`(`id`) ON DELETE no action ON UPDATE no action');--> statement-breakpoint
CALL `migration_add_fk`('sensitive_access_log', 'sal_application_fk', 'ALTER TABLE `sensitive_access_log` ADD CONSTRAINT `sal_application_fk` FOREIGN KEY (`applicationId`) REFERENCES `support_applications`(`id`) ON DELETE no action ON UPDATE no action');--> statement-breakpoint
CALL `migration_add_fk`('sensitive_access_log', 'sal_round_fk', 'ALTER TABLE `sensitive_access_log` ADD CONSTRAINT `sal_round_fk` FOREIGN KEY (`roundId`) REFERENCES `deliberation_rounds`(`id`) ON DELETE no action ON UPDATE no action');--> statement-breakpoint
CALL `migration_add_index`('authority_delegations', 'authority_delegations_delegate_scope_idx', 'CREATE INDEX `authority_delegations_delegate_scope_idx` ON `authority_delegations` (`delegateUserId`,`scope`)');--> statement-breakpoint
CALL `migration_add_index`('committee_memberships', 'committee_memberships_user_idx', 'CREATE INDEX `committee_memberships_user_idx` ON `committee_memberships` (`userId`)');--> statement-breakpoint
CALL `migration_add_index`('committee_memberships', 'committee_memberships_committee_idx', 'CREATE INDEX `committee_memberships_committee_idx` ON `committee_memberships` (`committeeId`)');--> statement-breakpoint
CALL `migration_add_index`('committee_votes', 'committee_votes_round_idx', 'CREATE INDEX `committee_votes_round_idx` ON `committee_votes` (`roundId`)');--> statement-breakpoint
CALL `migration_add_index`('deliberation_packages', 'deliberation_packages_app_created_idx', 'CREATE INDEX `deliberation_packages_app_created_idx` ON `deliberation_packages` (`applicationId`,`createdAt`)');--> statement-breakpoint
CALL `migration_add_index`('deliberation_round_events', 'deliberation_round_events_round_created_idx', 'CREATE INDEX `deliberation_round_events_round_created_idx` ON `deliberation_round_events` (`roundId`,`createdAt`)');--> statement-breakpoint
CALL `migration_add_index`('deliberation_rounds', 'deliberation_rounds_status_idx', 'CREATE INDEX `deliberation_rounds_status_idx` ON `deliberation_rounds` (`status`,`openedAt`)');--> statement-breakpoint
CALL `migration_add_index`('deliberation_rounds', 'deliberation_rounds_package_idx', 'CREATE INDEX `deliberation_rounds_package_idx` ON `deliberation_rounds` (`packageId`)');--> statement-breakpoint
CALL `migration_add_index`('sensitive_access_log', 'sensitive_access_log_app_created_idx', 'CREATE INDEX `sensitive_access_log_app_created_idx` ON `sensitive_access_log` (`applicationId`,`createdAt`)');--> statement-breakpoint
CALL `migration_add_index`('sensitive_access_log', 'sensitive_access_log_user_created_idx', 'CREATE INDEX `sensitive_access_log_user_created_idx` ON `sensitive_access_log` (`userId`,`createdAt`)');--> statement-breakpoint
CALL `migration_add_fk`('application_benefit_proposals', 'abp_decision_fk', 'ALTER TABLE `application_benefit_proposals` ADD CONSTRAINT `abp_decision_fk` FOREIGN KEY (`decisionId`) REFERENCES `application_decisions`(`id`) ON DELETE no action ON UPDATE no action');--> statement-breakpoint
CALL `migration_add_fk`('application_benefit_proposals', 'abp_package_fk', 'ALTER TABLE `application_benefit_proposals` ADD CONSTRAINT `abp_package_fk` FOREIGN KEY (`packageId`) REFERENCES `deliberation_packages`(`id`) ON DELETE no action ON UPDATE no action');--> statement-breakpoint
CALL `migration_add_fk`('application_benefit_proposals', 'abp_rejected_by_fk', 'ALTER TABLE `application_benefit_proposals` ADD CONSTRAINT `abp_rejected_by_fk` FOREIGN KEY (`rejectedByAuthorityUserId`) REFERENCES `users`(`id`) ON DELETE no action ON UPDATE no action');--> statement-breakpoint
CALL `migration_add_fk`('application_decisions', 'adec_evaluation_fk', 'ALTER TABLE `application_decisions` ADD CONSTRAINT `adec_evaluation_fk` FOREIGN KEY (`evaluationId`) REFERENCES `application_evaluations`(`id`) ON DELETE no action ON UPDATE no action');--> statement-breakpoint
CALL `migration_add_fk`('application_decisions', 'adec_round_fk', 'ALTER TABLE `application_decisions` ADD CONSTRAINT `adec_round_fk` FOREIGN KEY (`roundId`) REFERENCES `deliberation_rounds`(`id`) ON DELETE no action ON UPDATE no action');--> statement-breakpoint
CALL `migration_add_fk`('application_decisions', 'adec_package_fk', 'ALTER TABLE `application_decisions` ADD CONSTRAINT `adec_package_fk` FOREIGN KEY (`packageId`) REFERENCES `deliberation_packages`(`id`) ON DELETE no action ON UPDATE no action');--> statement-breakpoint
CALL `migration_add_fk`('application_decisions', 'adec_supersedes_fk', 'ALTER TABLE `application_decisions` ADD CONSTRAINT `adec_supersedes_fk` FOREIGN KEY (`supersedesDecisionId`) REFERENCES `application_decisions`(`id`) ON DELETE no action ON UPDATE no action');--> statement-breakpoint
-- ── التعبئة (DML) بعد عبارات البنية. كل عبارة مشروطة فتكرارها لا يغيّر شيئًا. ──
-- لجنة واحدة «main» بلا أعضاء. ينشئ صاحب الاعتماد العضويات صراحة (committee.memberships.grant، القاعدة 10).
INSERT INTO `committees` (`code`, `nameAr`, `officialSize`, `isActive`, `createdByUserId`, `createdAt`)
SELECT 'main', 'اللجنة', NULL, 1, NULL, now() FROM DUAL WHERE NOT EXISTS (SELECT 1 FROM `committees` WHERE `code` = 'main');--> statement-breakpoint
-- decisionId = آخر قرار اعتماد (approved أو exception_approved) للطلب نفسه سابق للاقتراح. يبقى NULL إن لم يوجد.
UPDATE `application_benefit_proposals` `p`
SET `p`.`decisionId` = (SELECT MAX(`d`.`id`) FROM `application_decisions` `d` WHERE `d`.`applicationId` = `p`.`applicationId` AND `d`.`result` IN ('approved', 'exception_approved') AND `d`.`decidedAt` <= `p`.`createdAt`),
    `p`.`updatedAt` = `p`.`updatedAt`
WHERE `p`.`decisionId` IS NULL;--> statement-breakpoint
-- إعادة الفتح القائمة لا تمس الاقتراحات، فكل اقتراح نشط لا يتبع القرار الساري يُبطل قبل اشتقاق المحور.
UPDATE `application_benefit_proposals` `p` INNER JOIN `support_applications` `a` ON `a`.`id` = `p`.`applicationId`
SET `p`.`status` = 'invalidated', `p`.`invalidatedAt` = now(), `p`.`invalidatedReason` = 'legacy_reopened_decision', `p`.`updatedAt` = `p`.`updatedAt`
WHERE `p`.`status` IN ('proposed', 'approved') AND (`p`.`decisionId` IS NULL OR `a`.`currentDecisionId` IS NULL OR `p`.`decisionId` <> `a`.`currentDecisionId`);--> statement-breakpoint
-- محور المنحة للطلبات المحسومة باعتماد من الاقتراحات غير المبطلة (grantFromProposals تمامًا)، فلا تبقى اعتمادات سابقة undetermined
-- ولا يبقى اعتماد مبطل approved لدى المالية. لا اقتراح فعّال: undetermined، إلا cancelled تبقى كما هي. awaitingRole بـ deriveAwaiting للمحسوم.
-- updatedAt يُسند إلى نفسه حتى لا يتغير ترتيب قوائم العمل، ولا يتغير state لأن المنحة لا تدخل deriveLegacyState.
UPDATE `support_applications` `a`
INNER JOIN `application_decisions` `cd` ON `cd`.`id` = `a`.`currentDecisionId` AND `cd`.`result` IN ('approved', 'exception_approved')
LEFT JOIN (
  SELECT `p`.`applicationId`, MAX(CASE WHEN `p`.`status` = 'approved' AND COALESCE(`pa`.`n`, 0) >= IF(COALESCE(`r`.`dualApprovalRequired`, 1) = 1, 2, 0) THEN 3 WHEN `p`.`status` = 'approved' THEN 2 WHEN `p`.`status` = 'proposed' THEN 1 ELSE 0 END) AS `grantRank`
  FROM `application_benefit_proposals` `p`
  LEFT JOIN `benefit_rules` `r` ON `r`.`id` = `p`.`benefitRuleId`
  LEFT JOIN (SELECT `proposalId`, COUNT(*) AS `n` FROM `benefit_proposal_approvals` GROUP BY `proposalId`) `pa` ON `pa`.`proposalId` = `p`.`id`
  GROUP BY `p`.`applicationId`
) `g` ON `g`.`applicationId` = `a`.`id`
SET
  `a`.`grantStatus` = CASE COALESCE(`g`.`grantRank`, 0) WHEN 3 THEN 'approved' WHEN 2 THEN 'under_approval' WHEN 1 THEN 'proposed' ELSE IF(`a`.`grantStatus` = 'cancelled', 'cancelled', 'undetermined') END,
  `a`.`awaitingRole` = CASE WHEN `a`.`appealStatus` IN ('received', 'under_review') THEN 'approval_authority' WHEN COALESCE(`g`.`grantRank`, 0) = 1 THEN 'committee_chair' WHEN COALESCE(`g`.`grantRank`, 0) = 2 THEN 'approval_authority' ELSE NULL END,
  `a`.`awaitingUserId` = NULL,
  `a`.`updatedAt` = `a`.`updatedAt`
WHERE `a`.`requestStatus` = 'decided'
  AND `a`.`grantStatus` <> CASE COALESCE(`g`.`grantRank`, 0) WHEN 3 THEN 'approved' WHEN 2 THEN 'under_approval' WHEN 1 THEN 'proposed' ELSE IF(`a`.`grantStatus` = 'cancelled', 'cancelled', 'undetermined') END;
