import { storageConfig, type StorageConfig } from "../env";
import type { StorageDriver } from "./common";
import { createEncryptedStorageDriver } from "./encrypted";
import { createLocalStorageDriver } from "./local";
import { createS3StorageDriver } from "./s3";

export * from "./common";
export {
  createEncryptedStorageDriver,
  decryptObject,
  encryptObject,
  ENCRYPTED_OBJECT_MAGIC,
  isEncryptedObject,
  STORAGE_OBJECT_KEY_INFO,
} from "./encrypted";
export { createLocalStorageDriver, LOCAL_META_SUFFIX, resolveLocalPath } from "./local";
export { createS3StorageDriver, S3_PRESIGN_TTL_SECONDS, s3ObjectUrl } from "./s3";

/**
 * يبني المحرك من STORAGE_DRIVER: "local" (مجلد دائم، الافتراضي) أو "s3" (MinIO أو خدمة متوافقة).
 * والمحركان مغلّفان بالتشفير عند التخزين (encrypted.ts)، فلا يُكتب مرفق نصًا صريحًا.
 */
export function createStorageDriver(config: StorageConfig = storageConfig()): StorageDriver {
  return createEncryptedStorageDriver(
    config.driver === "s3"
      ? createS3StorageDriver(config.s3)
      : createLocalStorageDriver(config.localDir)
  );
}

let cached: StorageDriver | null = null;

/** المحرك المشترك للعملية؛ يُبنى عند أول استخدام، ولا يُحفظ إن فشل إعداده فيظهر الخطأ في كل طلب حتى يُصلح. */
export function getStorageDriver(): StorageDriver {
  cached ??= createStorageDriver();
  return cached;
}

/** للاختبارات: يستبدل المحرك المشترك أو يعيده إلى الإعداد (null). */
export function setStorageDriverForTesting(driver: StorageDriver | null): void {
  cached = driver;
}
