CREATE TABLE `future_financial_design_authorizations` (
	`id` int AUTO_INCREMENT NOT NULL,
	`authorizationKey` varchar(64) NOT NULL,
	`policyReference` varchar(180) NOT NULL,
	`recipientModel` varchar(180) NOT NULL,
	`executionModel` varchar(180) NOT NULL,
	`processOwner` varchar(180) NOT NULL,
	`reconciliationOwner` varchar(180) NOT NULL,
	`exceptionBoundary` text NOT NULL,
	`failureBoundary` text NOT NULL,
	`executionProhibited` int NOT NULL DEFAULT 1,
	`externalIntegrationProhibited` int NOT NULL DEFAULT 1,
	`approvedByUserId` int NOT NULL,
	`approvedAt` timestamp NOT NULL DEFAULT (now()),
	`createdAt` timestamp NOT NULL DEFAULT (now()),
	CONSTRAINT `future_financial_design_authorizations_id` PRIMARY KEY(`id`),
	CONSTRAINT `future_financial_design_authorization_key_uq` UNIQUE(`authorizationKey`)
);
--> statement-breakpoint
ALTER TABLE `future_financial_design_authorizations` ADD CONSTRAINT `future_design_auth_user_fk` FOREIGN KEY (`approvedByUserId`) REFERENCES `users`(`id`) ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX `future_financial_design_authorization_approved_idx` ON `future_financial_design_authorizations` (`approvedAt`);
