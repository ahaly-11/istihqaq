CREATE TABLE `application_decisions` (
	`id` int AUTO_INCREMENT NOT NULL,
	`applicationId` int NOT NULL,
	`policyVersionId` int NOT NULL,
	`result` enum('approved','rejected','ineligible','exception_approved','more_information') NOT NULL,
	`approvedAmount` decimal(12,2),
	`approvedDurationMonths` int,
	`decisionReason` text NOT NULL,
	`exceptionReason` text,
	`voteSnapshot` json,
	`decidedByUserId` int NOT NULL,
	`decidedAt` timestamp NOT NULL DEFAULT (now()),
	CONSTRAINT `application_decisions_id` PRIMARY KEY(`id`)
);
--> statement-breakpoint
CREATE TABLE `application_documents` (
	`id` int AUTO_INCREMENT NOT NULL,
	`applicationId` int NOT NULL,
	`documentType` varchar(64) NOT NULL,
	`originalFilename` varchar(255) NOT NULL,
	`storageKey` text NOT NULL,
	`storageUrl` text NOT NULL,
	`mimeType` varchar(128) NOT NULL,
	`sizeBytes` int NOT NULL,
	`verificationState` enum('pending','verified','rejected') NOT NULL DEFAULT 'pending',
	`uploadedByUserId` int NOT NULL,
	`createdAt` timestamp NOT NULL DEFAULT (now()),
	CONSTRAINT `application_documents_id` PRIMARY KEY(`id`)
);
--> statement-breakpoint
CREATE TABLE `application_evaluations` (
	`id` int AUTO_INCREMENT NOT NULL,
	`applicationId` int NOT NULL,
	`policyVersionId` int NOT NULL,
	`dataSnapshot` json NOT NULL,
	`factorResults` json NOT NULL,
	`totalScore` decimal(10,2),
	`outcome` enum('eligible','ineligible','needs_review','incomplete') NOT NULL,
	`explanation` text NOT NULL,
	`isPreliminary` int NOT NULL DEFAULT 0,
	`calculatedByUserId` int,
	`createdAt` timestamp NOT NULL DEFAULT (now()),
	CONSTRAINT `application_evaluations_id` PRIMARY KEY(`id`)
);
--> statement-breakpoint
CREATE TABLE `application_events` (
	`id` int AUTO_INCREMENT NOT NULL,
	`applicationId` int NOT NULL,
	`actorUserId` int,
	`eventType` varchar(96) NOT NULL,
	`fromState` varchar(48),
	`toState` varchar(48),
	`message` text NOT NULL,
	`metadata` json,
	`createdAt` timestamp NOT NULL DEFAULT (now()),
	CONSTRAINT `application_events_id` PRIMARY KEY(`id`)
);
--> statement-breakpoint
CREATE TABLE `criteria_policies` (
	`id` int AUTO_INCREMENT NOT NULL,
	`supportType` enum('nafaqa','rent','emergency','marriage','other') NOT NULL,
	`name` varchar(180) NOT NULL,
	`description` text,
	`createdByUserId` int,
	`createdAt` timestamp NOT NULL DEFAULT (now()),
	`updatedAt` timestamp NOT NULL DEFAULT (now()) ON UPDATE CURRENT_TIMESTAMP,
	CONSTRAINT `criteria_policies_id` PRIMARY KEY(`id`)
);
--> statement-breakpoint
CREATE TABLE `criteria_policy_versions` (
	`id` int AUTO_INCREMENT NOT NULL,
	`policyId` int NOT NULL,
	`versionNumber` int NOT NULL,
	`status` enum('draft','published','retired') NOT NULL DEFAULT 'draft',
	`effectiveFrom` timestamp,
	`publishedAt` timestamp,
	`createdByUserId` int,
	`changeSummary` text,
	`fieldSchema` json NOT NULL,
	`ruleSchema` json NOT NULL,
	`explanationSchema` json NOT NULL,
	`createdAt` timestamp NOT NULL DEFAULT (now()),
	`updatedAt` timestamp NOT NULL DEFAULT (now()) ON UPDATE CURRENT_TIMESTAMP,
	CONSTRAINT `criteria_policy_versions_id` PRIMARY KEY(`id`)
);
--> statement-breakpoint
CREATE TABLE `support_applications` (
	`id` int AUTO_INCREMENT NOT NULL,
	`referenceCode` varchar(32) NOT NULL,
	`applicantUserId` int NOT NULL,
	`supportType` enum('nafaqa','rent','emergency','marriage','other') NOT NULL,
	`state` enum('draft','submitted','awaiting_documents','under_review','ready_for_committee','committee_voting','approved','rejected','ineligible','exception_review','closed') NOT NULL DEFAULT 'draft',
	`selectedPolicyVersionId` int,
	`applicantData` json NOT NULL,
	`verifiedData` json,
	`submittedAt` timestamp,
	`assignedCaseWorkerId` int,
	`createdAt` timestamp NOT NULL DEFAULT (now()),
	`updatedAt` timestamp NOT NULL DEFAULT (now()) ON UPDATE CURRENT_TIMESTAMP,
	CONSTRAINT `support_applications_id` PRIMARY KEY(`id`),
	CONSTRAINT `support_applications_referenceCode_unique` UNIQUE(`referenceCode`)
);
--> statement-breakpoint
CREATE TABLE `user_notifications` (
	`id` int AUTO_INCREMENT NOT NULL,
	`recipientUserId` int NOT NULL,
	`applicationId` int,
	`title` varchar(180) NOT NULL,
	`body` text NOT NULL,
	`readAt` timestamp,
	`createdAt` timestamp NOT NULL DEFAULT (now()),
	CONSTRAINT `user_notifications_id` PRIMARY KEY(`id`)
);
--> statement-breakpoint
UPDATE `users` SET `role` = 'applicant' WHERE `role` = 'user';--> statement-breakpoint
ALTER TABLE `users` MODIFY COLUMN `role` enum('admin','case_worker','applicant') NOT NULL DEFAULT 'applicant';--> statement-breakpoint
ALTER TABLE `application_decisions` ADD CONSTRAINT `app_dec_app_fk` FOREIGN KEY (`applicationId`) REFERENCES `support_applications`(`id`) ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `application_decisions` ADD CONSTRAINT `app_dec_ver_fk` FOREIGN KEY (`policyVersionId`) REFERENCES `criteria_policy_versions`(`id`) ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `application_decisions` ADD CONSTRAINT `app_dec_user_fk` FOREIGN KEY (`decidedByUserId`) REFERENCES `users`(`id`) ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `application_documents` ADD CONSTRAINT `app_doc_app_fk` FOREIGN KEY (`applicationId`) REFERENCES `support_applications`(`id`) ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `application_documents` ADD CONSTRAINT `app_doc_user_fk` FOREIGN KEY (`uploadedByUserId`) REFERENCES `users`(`id`) ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `application_evaluations` ADD CONSTRAINT `app_eval_app_fk` FOREIGN KEY (`applicationId`) REFERENCES `support_applications`(`id`) ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `application_evaluations` ADD CONSTRAINT `app_eval_ver_fk` FOREIGN KEY (`policyVersionId`) REFERENCES `criteria_policy_versions`(`id`) ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `application_evaluations` ADD CONSTRAINT `app_eval_user_fk` FOREIGN KEY (`calculatedByUserId`) REFERENCES `users`(`id`) ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `application_events` ADD CONSTRAINT `app_event_app_fk` FOREIGN KEY (`applicationId`) REFERENCES `support_applications`(`id`) ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `application_events` ADD CONSTRAINT `app_event_user_fk` FOREIGN KEY (`actorUserId`) REFERENCES `users`(`id`) ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `criteria_policies` ADD CONSTRAINT `policy_creator_fk` FOREIGN KEY (`createdByUserId`) REFERENCES `users`(`id`) ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `criteria_policy_versions` ADD CONSTRAINT `policy_ver_policy_fk` FOREIGN KEY (`policyId`) REFERENCES `criteria_policies`(`id`) ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `criteria_policy_versions` ADD CONSTRAINT `policy_ver_creator_fk` FOREIGN KEY (`createdByUserId`) REFERENCES `users`(`id`) ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `support_applications` ADD CONSTRAINT `app_applicant_fk` FOREIGN KEY (`applicantUserId`) REFERENCES `users`(`id`) ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `support_applications` ADD CONSTRAINT `app_policy_ver_fk` FOREIGN KEY (`selectedPolicyVersionId`) REFERENCES `criteria_policy_versions`(`id`) ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `support_applications` ADD CONSTRAINT `app_worker_fk` FOREIGN KEY (`assignedCaseWorkerId`) REFERENCES `users`(`id`) ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `user_notifications` ADD CONSTRAINT `note_recipient_fk` FOREIGN KEY (`recipientUserId`) REFERENCES `users`(`id`) ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `user_notifications` ADD CONSTRAINT `note_app_fk` FOREIGN KEY (`applicationId`) REFERENCES `support_applications`(`id`) ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX `application_decisions_application_idx` ON `application_decisions` (`applicationId`);--> statement-breakpoint
CREATE INDEX `application_documents_application_idx` ON `application_documents` (`applicationId`);--> statement-breakpoint
CREATE INDEX `application_evaluations_application_idx` ON `application_evaluations` (`applicationId`);--> statement-breakpoint
CREATE INDEX `application_evaluations_policy_idx` ON `application_evaluations` (`policyVersionId`);--> statement-breakpoint
CREATE INDEX `application_events_application_idx` ON `application_events` (`applicationId`);--> statement-breakpoint
CREATE INDEX `criteria_policies_support_type_idx` ON `criteria_policies` (`supportType`);--> statement-breakpoint
CREATE INDEX `criteria_policy_versions_policy_idx` ON `criteria_policy_versions` (`policyId`);--> statement-breakpoint
CREATE INDEX `criteria_policy_versions_status_idx` ON `criteria_policy_versions` (`status`);--> statement-breakpoint
CREATE INDEX `support_applications_applicant_idx` ON `support_applications` (`applicantUserId`);--> statement-breakpoint
CREATE INDEX `support_applications_state_idx` ON `support_applications` (`state`);--> statement-breakpoint
CREATE INDEX `support_applications_type_idx` ON `support_applications` (`supportType`);--> statement-breakpoint
CREATE INDEX `support_applications_worker_idx` ON `support_applications` (`assignedCaseWorkerId`);--> statement-breakpoint
CREATE INDEX `user_notifications_recipient_idx` ON `user_notifications` (`recipientUserId`);
