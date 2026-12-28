CREATE TABLE `application_evidence` (
	`id` int AUTO_INCREMENT NOT NULL,
	`applicationId` int NOT NULL,
	`factId` int,
	`documentId` int,
	`evidenceType` varchar(96) NOT NULL,
	`title` varchar(180) NOT NULL,
	`externalReference` varchar(255),
	`state` enum('requested','received','verified','rejected','conflicting') NOT NULL DEFAULT 'requested',
	`reviewerNote` text,
	`reviewedByUserId` int,
	`reviewedAt` timestamp,
	`createdAt` timestamp NOT NULL DEFAULT (now()),
	`updatedAt` timestamp NOT NULL DEFAULT (now()) ON UPDATE CURRENT_TIMESTAMP,
	CONSTRAINT `application_evidence_id` PRIMARY KEY(`id`)
);
--> statement-breakpoint
CREATE TABLE `application_facts` (
	`id` int AUTO_INCREMENT NOT NULL,
	`applicationId` int NOT NULL,
	`fieldKey` varchar(96) NOT NULL,
	`fieldLabel` varchar(180) NOT NULL,
	`valueKind` enum('declared','verified','derived','human_judgment') NOT NULL,
	`value` json NOT NULL,
	`applicability` enum('applicable','not_applicable','unknown') NOT NULL DEFAULT 'applicable',
	`evidenceState` enum('declared','pending_verification','verified','conflicting') NOT NULL DEFAULT 'declared',
	`isPolicyValue` int NOT NULL DEFAULT 0,
	`policyRationale` text,
	`recordedByUserId` int,
	`recordedAt` timestamp NOT NULL DEFAULT (now()),
	`updatedAt` timestamp NOT NULL DEFAULT (now()) ON UPDATE CURRENT_TIMESTAMP,
	CONSTRAINT `application_facts_id` PRIMARY KEY(`id`)
);
--> statement-breakpoint
CREATE TABLE `case_study_tasks` (
	`id` int AUTO_INCREMENT NOT NULL,
	`applicationId` int NOT NULL,
	`factId` int,
	`evidenceId` int,
	`taskType` enum('evidence_request','verify_fact','human_judgment','follow_up','committee_brief') NOT NULL,
	`title` varchar(180) NOT NULL,
	`instructions` text NOT NULL,
	`priority` enum('normal','high') NOT NULL DEFAULT 'normal',
	`status` enum('open','in_progress','completed','cancelled') NOT NULL DEFAULT 'open',
	`resultNote` text,
	`assignedToUserId` int,
	`completedByUserId` int,
	`completedAt` timestamp,
	`createdByUserId` int NOT NULL,
	`createdAt` timestamp NOT NULL DEFAULT (now()),
	`updatedAt` timestamp NOT NULL DEFAULT (now()) ON UPDATE CURRENT_TIMESTAMP,
	CONSTRAINT `case_study_tasks_id` PRIMARY KEY(`id`)
);
--> statement-breakpoint
ALTER TABLE `application_evidence` ADD CONSTRAINT `application_evidence_applicationId_support_applications_id_fk` FOREIGN KEY (`applicationId`) REFERENCES `support_applications`(`id`) ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `application_evidence` ADD CONSTRAINT `application_evidence_factId_application_facts_id_fk` FOREIGN KEY (`factId`) REFERENCES `application_facts`(`id`) ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `application_evidence` ADD CONSTRAINT `application_evidence_documentId_application_documents_id_fk` FOREIGN KEY (`documentId`) REFERENCES `application_documents`(`id`) ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `application_evidence` ADD CONSTRAINT `application_evidence_reviewedByUserId_users_id_fk` FOREIGN KEY (`reviewedByUserId`) REFERENCES `users`(`id`) ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `application_facts` ADD CONSTRAINT `application_facts_applicationId_support_applications_id_fk` FOREIGN KEY (`applicationId`) REFERENCES `support_applications`(`id`) ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `application_facts` ADD CONSTRAINT `application_facts_recordedByUserId_users_id_fk` FOREIGN KEY (`recordedByUserId`) REFERENCES `users`(`id`) ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `case_study_tasks` ADD CONSTRAINT `case_study_tasks_applicationId_support_applications_id_fk` FOREIGN KEY (`applicationId`) REFERENCES `support_applications`(`id`) ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `case_study_tasks` ADD CONSTRAINT `case_study_tasks_factId_application_facts_id_fk` FOREIGN KEY (`factId`) REFERENCES `application_facts`(`id`) ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `case_study_tasks` ADD CONSTRAINT `case_study_tasks_evidenceId_application_evidence_id_fk` FOREIGN KEY (`evidenceId`) REFERENCES `application_evidence`(`id`) ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `case_study_tasks` ADD CONSTRAINT `case_study_tasks_assignedToUserId_users_id_fk` FOREIGN KEY (`assignedToUserId`) REFERENCES `users`(`id`) ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `case_study_tasks` ADD CONSTRAINT `case_study_tasks_completedByUserId_users_id_fk` FOREIGN KEY (`completedByUserId`) REFERENCES `users`(`id`) ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `case_study_tasks` ADD CONSTRAINT `case_study_tasks_createdByUserId_users_id_fk` FOREIGN KEY (`createdByUserId`) REFERENCES `users`(`id`) ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX `application_evidence_application_idx` ON `application_evidence` (`applicationId`);--> statement-breakpoint
CREATE INDEX `application_evidence_fact_idx` ON `application_evidence` (`factId`);--> statement-breakpoint
CREATE INDEX `application_evidence_state_idx` ON `application_evidence` (`state`);--> statement-breakpoint
CREATE INDEX `application_facts_application_idx` ON `application_facts` (`applicationId`);--> statement-breakpoint
CREATE INDEX `application_facts_field_idx` ON `application_facts` (`applicationId`,`fieldKey`);--> statement-breakpoint
CREATE INDEX `application_facts_kind_idx` ON `application_facts` (`valueKind`);--> statement-breakpoint
CREATE INDEX `case_study_tasks_application_idx` ON `case_study_tasks` (`applicationId`);--> statement-breakpoint
CREATE INDEX `case_study_tasks_status_idx` ON `case_study_tasks` (`status`);--> statement-breakpoint
CREATE INDEX `case_study_tasks_assignee_idx` ON `case_study_tasks` (`assignedToUserId`);