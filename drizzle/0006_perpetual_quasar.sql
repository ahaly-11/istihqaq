CREATE TABLE `application_benefit_proposals` (
	`id` int AUTO_INCREMENT NOT NULL,
	`applicationId` int NOT NULL,
	`policyVersionId` int NOT NULL,
	`benefitRuleId` int,
	`calculatedAmount` decimal(12,2),
	`cappedAmount` decimal(12,2),
	`proposedAmount` decimal(12,2),
	`status` enum('draft','proposed','approved','rejected') NOT NULL DEFAULT 'draft',
	`rationale` text NOT NULL,
	`exceptionReason` text,
	`createdByUserId` int NOT NULL,
	`reviewedByUserId` int,
	`reviewedAt` timestamp,
	`createdAt` timestamp NOT NULL DEFAULT (now()),
	`updatedAt` timestamp NOT NULL DEFAULT (now()) ON UPDATE CURRENT_TIMESTAMP,
	CONSTRAINT `application_benefit_proposals_id` PRIMARY KEY(`id`)
);
--> statement-breakpoint
CREATE TABLE `benefit_rules` (
	`id` int AUTO_INCREMENT NOT NULL,
	`policyVersionId` int NOT NULL,
	`benefitType` enum('fixed','percentage','caseworker_proposal') NOT NULL,
	`fixedAmount` decimal(12,2),
	`percentageRate` decimal(7,4),
	`sourceFieldKey` varchar(96),
	`capAmount` decimal(12,2),
	`formulaSchema` json NOT NULL,
	`recipientGuidance` text,
	`createdByUserId` int,
	`createdAt` timestamp NOT NULL DEFAULT (now()),
	`updatedAt` timestamp NOT NULL DEFAULT (now()) ON UPDATE CURRENT_TIMESTAMP,
	CONSTRAINT `benefit_rules_id` PRIMARY KEY(`id`),
	CONSTRAINT `benefit_rules_version_uq` UNIQUE(`policyVersionId`)
);
--> statement-breakpoint
ALTER TABLE `application_benefit_proposals` ADD CONSTRAINT `abp_app_fk` FOREIGN KEY (`applicationId`) REFERENCES `support_applications`(`id`) ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `application_benefit_proposals` ADD CONSTRAINT `abp_policy_fk` FOREIGN KEY (`policyVersionId`) REFERENCES `criteria_policy_versions`(`id`) ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `application_benefit_proposals` ADD CONSTRAINT `abp_rule_fk` FOREIGN KEY (`benefitRuleId`) REFERENCES `benefit_rules`(`id`) ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `application_benefit_proposals` ADD CONSTRAINT `abp_creator_fk` FOREIGN KEY (`createdByUserId`) REFERENCES `users`(`id`) ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `application_benefit_proposals` ADD CONSTRAINT `abp_reviewer_fk` FOREIGN KEY (`reviewedByUserId`) REFERENCES `users`(`id`) ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `benefit_rules` ADD CONSTRAINT `br_policy_fk` FOREIGN KEY (`policyVersionId`) REFERENCES `criteria_policy_versions`(`id`) ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `benefit_rules` ADD CONSTRAINT `br_creator_fk` FOREIGN KEY (`createdByUserId`) REFERENCES `users`(`id`) ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX `application_benefit_proposals_application_idx` ON `application_benefit_proposals` (`applicationId`);--> statement-breakpoint
CREATE INDEX `application_benefit_proposals_policy_idx` ON `application_benefit_proposals` (`policyVersionId`);--> statement-breakpoint
CREATE INDEX `application_benefit_proposals_status_idx` ON `application_benefit_proposals` (`applicationId`,`status`);--> statement-breakpoint
CREATE INDEX `benefit_rules_policy_idx` ON `benefit_rules` (`policyVersionId`);
