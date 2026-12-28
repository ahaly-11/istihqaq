import { lazy, type ComponentType } from "react";

const RELOAD_FLAG = "route-chunk-reloaded";
/** إعادة التحميل التلقائية تُحتسب للحادثة نفسها خلال هذه المدة فقط، فلا تُستهلك لحوادث لاحقة. */
const RELOAD_WINDOW_MS = 30_000;

type ReloadDeps = {
  storage: Pick<Storage, "getItem" | "setItem" | "removeItem"> | null;
  reload: () => void;
  now?: () => number;
};

function defaultDeps(): ReloadDeps {
  let storage: ReloadDeps["storage"] = null;
  try {
    storage = window.sessionStorage;
  } catch {
    storage = null;
  }
  return { storage, reload: () => window.location.reload(), now: () => Date.now() };
}

/**
 * يحمّل ملف الصفحة، فإن فشل التحميل (نشر جديد غيّر أسماء الملفات أو انقطاع مؤقت على الجوال)
 * يعيد تحميل الصفحة مرة واحدة فقط، ثم يترك الخطأ يصل إلى حدود الأخطاء إن تكرر.
 */
export async function importWithReload<T>(
  load: () => Promise<T>,
  deps: ReloadDeps = defaultDeps()
): Promise<T> {
  try {
    const loaded = await load();
    try {
      deps.storage?.removeItem(RELOAD_FLAG);
    } catch {
      /* التخزين غير متاح */
    }
    return loaded;
  } catch (error) {
    const now = (deps.now ?? Date.now)();
    let alreadyReloaded = false;
    try {
      const reloadedAt = Number(deps.storage?.getItem(RELOAD_FLAG));
      alreadyReloaded =
        Number.isFinite(reloadedAt) && reloadedAt > 0 && now - reloadedAt < RELOAD_WINDOW_MS;
    } catch {
      alreadyReloaded = true;
    }
    if (!alreadyReloaded && deps.storage) {
      try {
        deps.storage.setItem(RELOAD_FLAG, String(now));
      } catch {
        throw error;
      }
      deps.reload();
      return new Promise<T>(() => {});
    }
    throw error;
  }
}

export function lazyWithRetry<T extends ComponentType<any>>(load: () => Promise<{ default: T }>) {
  return lazy(() => importWithReload(load));
}
