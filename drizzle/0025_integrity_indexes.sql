-- =============================================================================================
-- 0025_integrity_indexes.
-- users.email فريد، فلا يُنشأ حسابان ببريد واحد ولو تزامن طلبا إنشاء. MySQL يقبل أكثر من NULL (المتقدم بلا بريد).
--     يفشل الترحيل إن وُجد بريد مكرر فعلًا. وعندها عالج المكرر ثم أعد التشغيل.
-- application_events (createdAt)، فمركز التدقيق يرتب الأحدث بلا مسح الجدول كله.
-- job_runs (status، startedAt) لـ markAbandoned، و(startedAt) لحذف ما تجاوز مدة الاحتفاظ (server/jobs/scheduler.ts).
-- قابلة لإعادة التشغيل بنمط 0017-0024، وتحذف الإجراء المساعد في آخرها. لا DML.
-- لا يُستعمل حرف علامة الاستفهام اللاتينية في هذا الملف (mysql2 يعدّه موضع معامل).
-- =============================================================================================
DROP PROCEDURE IF EXISTS `migration_add_index`;--> statement-breakpoint
CREATE PROCEDURE `migration_add_index`(IN p_table VARCHAR(64), IN p_index VARCHAR(64), IN p_ddl TEXT)
BEGIN
  IF NOT EXISTS (SELECT 1 FROM information_schema.STATISTICS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = p_table AND INDEX_NAME = p_index) THEN
    SET @migration_ddl = p_ddl;
    PREPARE migration_stmt FROM @migration_ddl;
    EXECUTE migration_stmt;
    DEALLOCATE PREPARE migration_stmt;
  END IF;
END;--> statement-breakpoint
CALL `migration_add_index`('users', 'users_email_unique', 'ALTER TABLE `users` ADD CONSTRAINT `users_email_unique` UNIQUE(`email`)');--> statement-breakpoint
CALL `migration_add_index`('application_events', 'application_events_created_idx', 'CREATE INDEX `application_events_created_idx` ON `application_events` (`createdAt`)');--> statement-breakpoint
CALL `migration_add_index`('job_runs', 'job_runs_status_started_idx', 'CREATE INDEX `job_runs_status_started_idx` ON `job_runs` (`status`,`startedAt`)');--> statement-breakpoint
CALL `migration_add_index`('job_runs', 'job_runs_started_idx', 'CREATE INDEX `job_runs_started_idx` ON `job_runs` (`startedAt`)');--> statement-breakpoint
DROP PROCEDURE IF EXISTS `migration_add_index`;
