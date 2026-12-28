-- =============================================================================================
-- 0024_storage_uploads.
-- storage_uploads: صف لكل ملف يُكتب في التخزين قبل معاملة الطلب (server/storageLedger.ts). منه الحصة اليومية لكل مستخدم،
-- ومنه تجد مهمة cleanup_orphan_uploads الملف الذي لم يُربط بمستند فتحذفه. لا قيد أجنبي: دفتر مؤقت يُمسح بعد يوم.
-- قابلة لإعادة التشغيل بنمط 0017-0023، وتحذف الإجراء المساعد في آخرها. لا DML.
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
CREATE TABLE IF NOT EXISTS `storage_uploads` (
	`id` int AUTO_INCREMENT NOT NULL,
	`storageKey` text NOT NULL,
	`userId` int NOT NULL,
	`sizeBytes` int NOT NULL,
	`createdAt` timestamp(3) NOT NULL,
	CONSTRAINT `storage_uploads_id` PRIMARY KEY(`id`)
);--> statement-breakpoint
CALL `migration_add_index`('storage_uploads', 'storage_uploads_user_created_idx', 'CREATE INDEX `storage_uploads_user_created_idx` ON `storage_uploads` (`userId`,`createdAt`)');--> statement-breakpoint
CALL `migration_add_index`('storage_uploads', 'storage_uploads_created_idx', 'CREATE INDEX `storage_uploads_created_idx` ON `storage_uploads` (`createdAt`)');--> statement-breakpoint
DROP PROCEDURE IF EXISTS `migration_add_index`;
