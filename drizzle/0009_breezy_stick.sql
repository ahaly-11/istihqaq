CREATE TABLE `system_audit_events` (
	`id` int AUTO_INCREMENT NOT NULL,
	`actorUserId` int,
	`eventType` varchar(96) NOT NULL,
	`entityType` varchar(64) NOT NULL,
	`entityId` int,
	`message` text NOT NULL,
	`metadata` json,
	`createdAt` timestamp NOT NULL DEFAULT (now()),
	CONSTRAINT `system_audit_events_id` PRIMARY KEY(`id`)
);
--> statement-breakpoint
ALTER TABLE `system_audit_events` ADD CONSTRAINT `system_audit_events_actorUserId_users_id_fk` FOREIGN KEY (`actorUserId`) REFERENCES `users`(`id`) ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX `system_audit_events_created_idx` ON `system_audit_events` (`createdAt`);--> statement-breakpoint
CREATE INDEX `system_audit_events_type_idx` ON `system_audit_events` (`eventType`);