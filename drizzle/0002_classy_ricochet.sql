CREATE TABLE `support_types` (
  `id` int AUTO_INCREMENT NOT NULL,
  `code` varchar(64) NOT NULL,
  `name` varchar(180) NOT NULL,
  `description` text,
  `isArchived` int NOT NULL DEFAULT 0,
  `createdByUserId` int,
  `createdAt` timestamp NOT NULL DEFAULT (now()),
  `updatedAt` timestamp NOT NULL DEFAULT (now()) ON UPDATE CURRENT_TIMESTAMP,
  CONSTRAINT `support_types_id` PRIMARY KEY(`id`),
  CONSTRAINT `support_types_code_uq` UNIQUE(`code`)
);
--> statement-breakpoint
INSERT INTO `support_types` (`code`, `name`, `description`) VALUES
  ('nafaqa', 'نفقة شهرية', 'دعم شهري للأسرة محدودة الدخل التي تعول أفرادًا. يُحسب المبلغ من جدول يجمع عدد المعالين وشريحة الدخل، وتصوّت اللجنة على الطلب بعد دراسته.'),
  ('rent', 'سداد إيجار', 'مساعدة الأسرة المستأجرة في إيجار سكنها. يُدفع للمؤجر الإيجار السنوي المثبت في العقد كاملًا أو نصفه بحسب شريحة الدخل وعدد المعالين، ويُرفق بالطلب عقد الإيجار.'),
  ('emergency', 'إعانة طارئة', 'إعانة لمن تعرّض لطارئ أو حادث، مرة واحدة وفي حدود سقف البرنامج، وتُدفع للمستفيد مباشرة إذا أمكن.'),
  ('marriage', 'إعانة زواج', 'إعانة لمرة واحدة تساعد على تكاليف الزواج، بحسب شروط البرنامج الذي تنشره الجهة.'),
  ('other', 'دعم آخر', 'دعم لا يندرج تحت البرامج الأخرى، تحدد الجهة شروطه في برنامجه.');
--> statement-breakpoint
ALTER TABLE `criteria_policies` ADD `supportTypeId` int;--> statement-breakpoint
ALTER TABLE `support_applications` ADD `supportTypeId` int;--> statement-breakpoint
UPDATE `criteria_policies` p
INNER JOIN `support_types` t ON t.`code` = p.`supportType`
SET p.`supportTypeId` = t.`id`;--> statement-breakpoint
UPDATE `support_applications` a
INNER JOIN `support_types` t ON t.`code` = a.`supportType`
SET a.`supportTypeId` = t.`id`;--> statement-breakpoint
ALTER TABLE `criteria_policies` MODIFY `supportTypeId` int NOT NULL;--> statement-breakpoint
ALTER TABLE `support_applications` MODIFY `supportTypeId` int NOT NULL;--> statement-breakpoint
CREATE TABLE `active_support_type_policies` (
  `supportTypeId` int NOT NULL,
  `policyVersionId` int NOT NULL,
  `activatedByUserId` int,
  `activatedAt` timestamp NOT NULL DEFAULT (now()),
  CONSTRAINT `active_support_type_policies_supportTypeId` PRIMARY KEY(`supportTypeId`),
  CONSTRAINT `active_support_type_policies_version_uq` UNIQUE(`policyVersionId`)
);
--> statement-breakpoint
INSERT INTO `active_support_type_policies` (`supportTypeId`, `policyVersionId`, `activatedAt`)
SELECT p.`supportTypeId`, MAX(v.`id`), NOW()
FROM `criteria_policy_versions` v
INNER JOIN `criteria_policies` p ON p.`id` = v.`policyId`
WHERE v.`status` = 'published'
GROUP BY p.`supportTypeId`;--> statement-breakpoint
UPDATE `criteria_policy_versions` v
INNER JOIN `criteria_policies` p ON p.`id` = v.`policyId`
LEFT JOIN `active_support_type_policies` active ON active.`policyVersionId` = v.`id`
SET v.`status` = 'retired'
WHERE v.`status` = 'published' AND active.`policyVersionId` IS NULL;--> statement-breakpoint
ALTER TABLE `active_support_type_policies` ADD CONSTRAINT `active_policy_type_fk` FOREIGN KEY (`supportTypeId`) REFERENCES `support_types`(`id`) ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `active_support_type_policies` ADD CONSTRAINT `active_policy_version_fk` FOREIGN KEY (`policyVersionId`) REFERENCES `criteria_policy_versions`(`id`) ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `active_support_type_policies` ADD CONSTRAINT `active_policy_actor_fk` FOREIGN KEY (`activatedByUserId`) REFERENCES `users`(`id`) ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `support_types` ADD CONSTRAINT `support_type_creator_fk` FOREIGN KEY (`createdByUserId`) REFERENCES `users`(`id`) ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `criteria_policies` ADD CONSTRAINT `criteria_policy_type_fk` FOREIGN KEY (`supportTypeId`) REFERENCES `support_types`(`id`) ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `support_applications` ADD CONSTRAINT `application_type_fk` FOREIGN KEY (`supportTypeId`) REFERENCES `support_types`(`id`) ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX `support_types_active_idx` ON `support_types` (`isArchived`);--> statement-breakpoint
DROP INDEX `criteria_policies_support_type_idx` ON `criteria_policies`;--> statement-breakpoint
DROP INDEX `support_applications_type_idx` ON `support_applications`;--> statement-breakpoint
CREATE INDEX `criteria_policies_support_type_idx` ON `criteria_policies` (`supportTypeId`);--> statement-breakpoint
CREATE INDEX `support_applications_type_idx` ON `support_applications` (`supportTypeId`);--> statement-breakpoint
ALTER TABLE `criteria_policies` DROP COLUMN `supportType`;--> statement-breakpoint
ALTER TABLE `support_applications` DROP COLUMN `supportType`;
