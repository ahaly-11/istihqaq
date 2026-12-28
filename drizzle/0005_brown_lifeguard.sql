CREATE TABLE `application_decision_reopenings` (
	`id` int AUTO_INCREMENT NOT NULL,
	`applicationId` int NOT NULL,
	`originalDecisionId` int NOT NULL,
	`requestReason` text NOT NULL,
	`status` enum('open','closed') NOT NULL DEFAULT 'open',
	`requestedByUserId` int NOT NULL,
	`reopenedByUserId` int,
	`openedAt` timestamp NOT NULL DEFAULT (now()),
	`closedAt` timestamp,
	`replacementDecisionId` int,
	`createdAt` timestamp NOT NULL DEFAULT (now()),
	`updatedAt` timestamp NOT NULL DEFAULT (now()) ON UPDATE CURRENT_TIMESTAMP,
	CONSTRAINT `application_decision_reopenings_id` PRIMARY KEY(`id`)
);
--> statement-breakpoint
ALTER TABLE `application_decision_reopenings` ADD CONSTRAINT `adr_app_fk` FOREIGN KEY (`applicationId`) REFERENCES `support_applications`(`id`) ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `application_decision_reopenings` ADD CONSTRAINT `adr_original_fk` FOREIGN KEY (`originalDecisionId`) REFERENCES `application_decisions`(`id`) ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `application_decision_reopenings` ADD CONSTRAINT `adr_requester_fk` FOREIGN KEY (`requestedByUserId`) REFERENCES `users`(`id`) ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `application_decision_reopenings` ADD CONSTRAINT `adr_reopener_fk` FOREIGN KEY (`reopenedByUserId`) REFERENCES `users`(`id`) ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `application_decision_reopenings` ADD CONSTRAINT `adr_replacement_fk` FOREIGN KEY (`replacementDecisionId`) REFERENCES `application_decisions`(`id`) ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX `application_decision_reopenings_application_idx` ON `application_decision_reopenings` (`applicationId`);--> statement-breakpoint
CREATE INDEX `application_decision_reopenings_status_idx` ON `application_decision_reopenings` (`applicationId`,`status`);--> statement-breakpoint
CREATE INDEX `application_decision_reopenings_original_decision_idx` ON `application_decision_reopenings` (`originalDecisionId`);
