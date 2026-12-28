CREATE TABLE `audit_log_retention_policies` (
	`id` int AUTO_INCREMENT NOT NULL,
	`policyKey` varchar(64) NOT NULL,
	`retentionDays` int NOT NULL,
	`reviewIntervalDays` int NOT NULL,
	`automaticDeletionProhibited` int NOT NULL DEFAULT 1,
	`reviewProtocol` text NOT NULL,
	`approvedByUserId` int NOT NULL,
	`approvedAt` timestamp NOT NULL DEFAULT (now()),
	`nextReviewAt` timestamp NOT NULL,
	`createdAt` timestamp NOT NULL DEFAULT (now()),
	CONSTRAINT `audit_log_retention_policies_id` PRIMARY KEY(`id`),
	CONSTRAINT `audit_log_retention_policy_key_uq` UNIQUE(`policyKey`)
);
--> statement-breakpoint
CREATE TABLE `governance_operational_owners` (
	`id` int AUTO_INCREMENT NOT NULL,
	`ownershipKey` varchar(64) NOT NULL,
	`ownerUserId` int NOT NULL,
	`responsibilitySummary` text NOT NULL,
	`executionAuthorityProhibited` int NOT NULL DEFAULT 1,
	`approvedByUserId` int NOT NULL,
	`approvedAt` timestamp NOT NULL DEFAULT (now()),
	`createdAt` timestamp NOT NULL DEFAULT (now()),
	CONSTRAINT `governance_operational_owners_id` PRIMARY KEY(`id`),
	CONSTRAINT `governance_operational_owner_key_uq` UNIQUE(`ownershipKey`)
);
--> statement-breakpoint
ALTER TABLE `audit_log_retention_policies` ADD CONSTRAINT `audit_retention_approver_fk` FOREIGN KEY (`approvedByUserId`) REFERENCES `users`(`id`) ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `governance_operational_owners` ADD CONSTRAINT `governance_owner_user_fk` FOREIGN KEY (`ownerUserId`) REFERENCES `users`(`id`) ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `governance_operational_owners` ADD CONSTRAINT `governance_owner_approver_fk` FOREIGN KEY (`approvedByUserId`) REFERENCES `users`(`id`) ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX `audit_log_retention_policy_review_idx` ON `audit_log_retention_policies` (`nextReviewAt`);--> statement-breakpoint
CREATE INDEX `governance_operational_owner_approved_idx` ON `governance_operational_owners` (`approvedAt`);
