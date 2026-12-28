CREATE TABLE `user_roles` (
	`id` int AUTO_INCREMENT NOT NULL,
	`userId` int NOT NULL,
	`role` enum('proxy_applicant','researcher','committee_member','committee_chair','approval_authority','finance','policy_officer','auditor','system_admin') NOT NULL,
	`grantedByUserId` int,
	`grantedAt` timestamp NOT NULL DEFAULT (now()),
	CONSTRAINT `user_roles_id` PRIMARY KEY(`id`),
	CONSTRAINT `user_roles_user_role_uq` UNIQUE(`userId`,`role`)
);
--> statement-breakpoint
-- Hand-written data migration: users.role becomes the account kind (applicant|staff); staff roles move to user_roles.
-- A direct MODIFY to enum('applicant','staff') would fail (strict mode) or blank existing admin/case_worker rows, so:
-- 1) widen the enum, 2) backfill user_roles from the legacy role, 3) relabel admin/case_worker as staff, 4) narrow the enum.
ALTER TABLE `users` MODIFY COLUMN `role` enum('admin','case_worker','applicant','staff') NOT NULL DEFAULT 'applicant';--> statement-breakpoint
INSERT INTO `user_roles` (`userId`, `role`, `grantedByUserId`, `grantedAt`) SELECT `u`.`id`, `r`.`role`, NULL, now() FROM `users` `u` CROSS JOIN (SELECT 'system_admin' AS `role` UNION ALL SELECT 'policy_officer' UNION ALL SELECT 'approval_authority' UNION ALL SELECT 'committee_chair') `r` WHERE `u`.`role` = 'admin';--> statement-breakpoint
INSERT INTO `user_roles` (`userId`, `role`, `grantedByUserId`, `grantedAt`) SELECT `u`.`id`, 'researcher', NULL, now() FROM `users` `u` WHERE `u`.`role` = 'case_worker';--> statement-breakpoint
UPDATE `users` SET `role` = 'staff' WHERE `role` IN ('admin', 'case_worker');--> statement-breakpoint
ALTER TABLE `users` MODIFY COLUMN `role` enum('applicant','staff') NOT NULL DEFAULT 'applicant';--> statement-breakpoint
ALTER TABLE `criteria_policy_versions` ADD `updatedByUserId` int;--> statement-breakpoint
ALTER TABLE `support_applications` ADD `submittedByUserId` int;--> statement-breakpoint
ALTER TABLE `support_applications` ADD `proxyCapacity` enum('relative','guardian','social_worker','other');--> statement-breakpoint
ALTER TABLE `support_applications` ADD `proxyCapacityNote` varchar(500);--> statement-breakpoint
ALTER TABLE `users` ADD `disabledAt` timestamp;--> statement-breakpoint
ALTER TABLE `user_roles` ADD CONSTRAINT `user_roles_userId_users_id_fk` FOREIGN KEY (`userId`) REFERENCES `users`(`id`) ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `user_roles` ADD CONSTRAINT `user_roles_grantedByUserId_users_id_fk` FOREIGN KEY (`grantedByUserId`) REFERENCES `users`(`id`) ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `criteria_policy_versions` ADD CONSTRAINT `criteria_policy_versions_updatedByUserId_users_id_fk` FOREIGN KEY (`updatedByUserId`) REFERENCES `users`(`id`) ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `support_applications` ADD CONSTRAINT `support_applications_submittedByUserId_users_id_fk` FOREIGN KEY (`submittedByUserId`) REFERENCES `users`(`id`) ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX `support_applications_submitted_by_idx` ON `support_applications` (`submittedByUserId`);