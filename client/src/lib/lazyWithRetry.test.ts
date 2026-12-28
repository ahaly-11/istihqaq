import { describe, expect, it, vi } from "vitest";
import { importWithReload } from "./lazyWithRetry";

function memoryStorage() {
  const map = new Map<string, string>();
  return {
    getItem: (key: string) => map.get(key) ?? null,
    setItem: (key: string, value: string) => {
      map.set(key, value);
    },
    removeItem: (key: string) => {
      map.delete(key);
    },
    map,
  };
}

describe("تحميل ملفات الصفحات مع إعادة محاولة واحدة", () => {
  it("يعيد الوحدة عند النجاح ويمسح علامة إعادة التحميل", async () => {
    const storage = memoryStorage();
    storage.setItem("route-chunk-reloaded", "1");
    const reload = vi.fn();
    await expect(
      importWithReload(async () => ({ default: "page" }), { storage, reload })
    ).resolves.toEqual({ default: "page" });
    expect(reload).not.toHaveBeenCalled();
    expect(storage.map.has("route-chunk-reloaded")).toBe(false);
  });

  it("يعيد تحميل الصفحة مرة واحدة عند أول فشل ثم يترك الخطأ يظهر في المرة الثانية", async () => {
    const storage = memoryStorage();
    const reload = vi.fn();
    const failing = () => Promise.reject(new Error("Failed to fetch dynamically imported module"));
    void importWithReload(failing, { storage, reload });
    await vi.waitFor(() => expect(reload).toHaveBeenCalledTimes(1));
    await expect(importWithReload(failing, { storage, reload })).rejects.toThrow(
      "dynamically imported"
    );
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it("لا يستهلك علامة قديمة: حادثة جديدة بعد انقضاء المهلة تحصل على إعادة تحميل جديدة", async () => {
    const storage = memoryStorage();
    const reload = vi.fn();
    let clock = 1_000_000;
    const failing = () => Promise.reject(new Error("chunk missing"));
    void importWithReload(failing, { storage, reload, now: () => clock });
    await vi.waitFor(() => expect(reload).toHaveBeenCalledTimes(1));
    clock += 5_000;
    await expect(importWithReload(failing, { storage, reload, now: () => clock })).rejects.toThrow(
      "chunk missing"
    );
    expect(reload).toHaveBeenCalledTimes(1);
    clock += 60_000;
    void importWithReload(failing, { storage, reload, now: () => clock });
    await vi.waitFor(() => expect(reload).toHaveBeenCalledTimes(2));
  });

  it("لا يدخل في حلقة إعادة تحميل عندما لا يتوفر التخزين", async () => {
    const reload = vi.fn();
    await expect(
      importWithReload(() => Promise.reject(new Error("offline")), { storage: null, reload })
    ).rejects.toThrow("offline");
    expect(reload).not.toHaveBeenCalled();
  });
});
