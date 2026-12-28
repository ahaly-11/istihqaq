CREATE TABLE `planning_integration_decisions` (
	`id` int AUTO_INCREMENT NOT NULL,
	`decisionKey` varchar(64) NOT NULL,
	`status` enum('approved_for_planning') NOT NULL DEFAULT 'approved_for_planning',
	`decisionSummary` text NOT NULL,
	`executionProhibited` int NOT NULL DEFAULT 1,
	`approvedByUserId` int NOT NULL,
	`approvedAt` timestamp NOT NULL DEFAULT (now()),
	`createdAt` timestamp NOT NULL DEFAULT (now()),
	CONSTRAINT `planning_integration_decisions_id` PRIMARY KEY(`id`),
	CONSTRAINT `planning_integration_decision_key_uq` UNIQUE(`decisionKey`)
);
--> statement-breakpoint
ALTER TABLE `planning_integration_decisions` ADD CONSTRAINT `planning_integration_decisions_approvedByUserId_users_id_fk` FOREIGN KEY (`approvedByUserId`) REFERENCES `users`(`id`) ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX `planning_integration_decision_approved_idx` ON `planning_integration_decisions` (`approvedAt`);