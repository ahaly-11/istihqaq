ALTER TABLE `benefit_rules` ADD `recipientType` enum('applicant','landlord','service_provider','committee_designated') DEFAULT 'applicant' NOT NULL;--> statement-breakpoint
ALTER TABLE `benefit_rules` ADD `recipientVerificationRequired` int DEFAULT 1 NOT NULL;--> statement-breakpoint
ALTER TABLE `benefit_rules` ADD `dualApprovalRequired` int DEFAULT 1 NOT NULL;
