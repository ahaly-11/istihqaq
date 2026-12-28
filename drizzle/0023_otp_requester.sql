-- =============================================================================================
-- 0023_otp_requester.
-- auth_otp_challenges.requesterHash: بصمة sha256 لمعرّف المتصفح الذي طلب الرمز (كوكي otp_device، server/auth/otp.ts).
-- فلا يتحقق بالرمز ولا يستنفد محاولاته ولا يبطله متصفح آخر. NULL للتحديات الأقدم، ولا يُتحقق بها.
-- قابلة لإعادة التشغيل بنمط 0017-0022، وتحذف الإجراء المساعد في آخرها. لا DML.
-- لا يُستعمل حرف علامة الاستفهام اللاتينية في هذا الملف (mysql2 يعدّه موضع معامل).
-- =============================================================================================
DROP PROCEDURE IF EXISTS `migration_add_column`;--> statement-breakpoint
CREATE PROCEDURE `migration_add_column`(IN p_table VARCHAR(64), IN p_column VARCHAR(64), IN p_ddl TEXT)
BEGIN
  IF NOT EXISTS (SELECT 1 FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = p_table AND COLUMN_NAME = p_column) THEN
    SET @migration_ddl = p_ddl;
    PREPARE migration_stmt FROM @migration_ddl;
    EXECUTE migration_stmt;
    DEALLOCATE PREPARE migration_stmt;
  END IF;
END;--> statement-breakpoint
CALL `migration_add_column`('auth_otp_challenges', 'requesterHash', 'ALTER TABLE `auth_otp_challenges` ADD `requesterHash` varchar(64)');--> statement-breakpoint
DROP PROCEDURE IF EXISTS `migration_add_column`;
