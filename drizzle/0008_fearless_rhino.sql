CREATE TABLE `benefit_proposal_approvals` (
	`id` int AUTO_INCREMENT NOT NULL,
	`proposalId` int NOT NULL,
	`approvalOrder` int NOT NULL,
	`approvedByUserId` int NOT NULL,
	`note` text NOT NULL,
	`approvedAt` timestamp NOT NULL DEFAULT (now()),
	CONSTRAINT `benefit_proposal_approvals_id` PRIMARY KEY(`id`),
	CONSTRAINT `benefit_approval_order_uq` UNIQUE(`proposalId`,`approvalOrder`),
	CONSTRAINT `benefit_approval_user_uq` UNIQUE(`proposalId`,`approvedByUserId`)
);
--> statement-breakpoint
ALTER TABLE `benefit_proposal_approvals` ADD CONSTRAINT `benefit_approval_prop_fk` FOREIGN KEY (`proposalId`) REFERENCES `application_benefit_proposals`(`id`) ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `benefit_proposal_approvals` ADD CONSTRAINT `benefit_approval_user_fk` FOREIGN KEY (`approvedByUserId`) REFERENCES `users`(`id`) ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX `benefit_approval_proposal_idx` ON `benefit_proposal_approvals` (`proposalId`);
