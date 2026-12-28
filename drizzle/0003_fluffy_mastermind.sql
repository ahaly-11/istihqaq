CREATE TABLE `field_definitions` (
	`id` int AUTO_INCREMENT NOT NULL,
	`key` varchar(96) NOT NULL,
	`name` varchar(180) NOT NULL,
	`description` text NOT NULL,
	`kind` enum('numeric_band','select') NOT NULL,
	`unitLabel` varchar(80),
	`defaultStage` enum('applicant','review','committee') NOT NULL DEFAULT 'applicant',
	`isActive` int NOT NULL DEFAULT 1,
	`createdByUserId` int,
	`createdAt` timestamp NOT NULL DEFAULT (now()),
	`updatedAt` timestamp NOT NULL DEFAULT (now()) ON UPDATE CURRENT_TIMESTAMP,
	CONSTRAINT `field_definitions_id` PRIMARY KEY(`id`),
	CONSTRAINT `field_definitions_key_uq` UNIQUE(`key`)
);
--> statement-breakpoint
CREATE TABLE `policy_sources` (
	`id` int AUTO_INCREMENT NOT NULL,
	`policyVersionId` int NOT NULL,
	`sourceKey` varchar(96) NOT NULL,
	`title` varchar(240) NOT NULL,
	`sectionLabel` varchar(180),
	`clauseReference` varchar(96),
	`originalText` text,
	`institutionalInterpretation` text NOT NULL,
	`executionMode` enum('automatic','after_verification','human_judgment','committee','approval') NOT NULL DEFAULT 'automatic',
	`createdByUserId` int,
	`createdAt` timestamp NOT NULL DEFAULT (now()),
	CONSTRAINT `policy_sources_id` PRIMARY KEY(`id`),
	CONSTRAINT `policy_sources_version_key_uq` UNIQUE(`policyVersionId`,`sourceKey`)
);
--> statement-breakpoint
ALTER TABLE `field_definitions` ADD CONSTRAINT `field_definitions_createdByUserId_users_id_fk` FOREIGN KEY (`createdByUserId`) REFERENCES `users`(`id`) ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `policy_sources` ADD CONSTRAINT `policy_sources_policyVersionId_criteria_policy_versions_id_fk` FOREIGN KEY (`policyVersionId`) REFERENCES `criteria_policy_versions`(`id`) ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `policy_sources` ADD CONSTRAINT `policy_sources_createdByUserId_users_id_fk` FOREIGN KEY (`createdByUserId`) REFERENCES `users`(`id`) ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX `field_definitions_active_idx` ON `field_definitions` (`isActive`);--> statement-breakpoint
CREATE INDEX `policy_sources_version_idx` ON `policy_sources` (`policyVersionId`);