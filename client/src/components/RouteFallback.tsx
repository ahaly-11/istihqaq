import React from "react";

/** Lightweight route-loading skeleton shown while a lazily-loaded page chunk downloads. No heavy imports by design. */
export default function RouteFallback() {
  return (
    <div
      dir="rtl"
      role="status"
      aria-live="polite"
      aria-busy="true"
      className="min-h-screen-safe w-full bg-background px-4 py-6 sm:px-6"
    >
      <span className="sr-only">جارٍ تحميل الصفحة…</span>
      <div
        aria-hidden="true"
        className="mx-auto w-full max-w-3xl space-y-4 motion-safe:animate-pulse"
      >
        <div className="h-8 w-2/3 rounded-lg bg-muted" />
        <div className="h-4 w-full rounded bg-muted" />
        <div className="h-4 w-5/6 rounded bg-muted" />
        <div className="grid gap-3 sm:grid-cols-2">
          <div className="h-28 rounded-xl bg-muted" />
          <div className="h-28 rounded-xl bg-muted" />
        </div>
      </div>
    </div>
  );
}
