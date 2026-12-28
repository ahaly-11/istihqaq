import React from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { EmptyState, ErrorState, LoadingState, PageNav, useCursorPages } from "./states";
import { ACTION_BAR_PADDING, ActionBar, ActionBarSpacer } from "./workflow";

afterEach(cleanup);

describe("حالات الشاشة المشتركة", () => {
  it("التحميل: role=status ونص عربي لقارئ الشاشة", () => {
    render(<LoadingState />);
    expect(screen.getByRole("status").textContent).toContain("جارٍ التحميل");
  });
  it("التحميل: نص مخصص", () => {
    render(<LoadingState label="جارٍ تحميل الطلبات" />);
    expect(screen.getByRole("status").textContent).toContain("جارٍ تحميل الطلبات");
  });
  it("الخطأ: role=alert وزر إعادة المحاولة بارتفاع لمس ويستدعي onRetry", () => {
    const retry = vi.fn();
    render(<ErrorState message="تعذّر جلب الطلبات" onRetry={retry} />);
    expect(screen.getByRole("alert").textContent).toContain("تعذّر جلب الطلبات");
    const button = screen.getByRole("button", { name: "إعادة المحاولة" });
    expect(button.className).toContain("min-h-11");
    fireEvent.click(button);
    expect(retry).toHaveBeenCalledTimes(1);
  });
  it("الخطأ: بلا onRetry لا يظهر زر، ورسالة افتراضية عربية", () => {
    render(<ErrorState />);
    expect(screen.queryByRole("button")).toBeNull();
    expect(screen.getByRole("alert").textContent).toMatch(/[؀-ۿ]/);
  });
  it("الفراغ: role=status ويعرض الرسالة والإجراء الاختياري", () => {
    render(
      <EmptyState message="لا توجد طلبات بعد.">
        <button type="button" className="min-h-11">
          طلب جديد
        </button>
      </EmptyState>
    );
    expect(screen.getByRole("status").textContent).toContain("لا توجد طلبات بعد.");
    expect(screen.getByRole("button", { name: "طلب جديد" })).toBeTruthy();
  });
});

describe("مساحة ActionBar المشتركة", () => {
  it("المساحة مخفية عن التقنيات المساعدة وتراعي حافة الشاشة", () => {
    render(<ActionBarSpacer />);
    const spacer = screen.getByTestId("action-bar-spacer");
    expect(spacer.getAttribute("aria-hidden")).toBe("true");
    expect(spacer.getAttribute("style")).toContain("safe-area-inset-bottom");
    expect(ACTION_BAR_PADDING).toBe("pb-32");
  });
  it("تُرسم مع ActionBar دون تعارض", () => {
    render(
      <>
        <ActionBarSpacer />
        <ActionBar label="إرسال" onAction={() => {}} />
      </>
    );
    expect(screen.getByTestId("action-bar")).toBeTruthy();
    expect(screen.getByTestId("action-bar-spacer")).toBeTruthy();
  });
});

describe("صفحات بمؤشر", () => {
  function Pages({ next }: { next: Record<string, string | null> }) {
    const pages = useCursorPages();
    return (
      <>
        <p data-testid="cursor">{pages.cursor ?? "الأحدث"}</p>
        <PageNav
          page={pages.page}
          nextCursor={next[pages.cursor ?? ""]}
          onOlder={pages.older}
          onNewer={pages.newer}
        />
      </>
    );
  }
  it("«الأقدم» يدفع المؤشر التالي و«الأحدث» يعود، والزر المعطل حيث لا صفحة، وبأهداف لمس 44px", () => {
    render(<Pages next={{ "": "1700000000000:40", "1700000000000:40": null }} />);
    const newer = screen.getByRole("button", { name: "الأحدث" }) as HTMLButtonElement;
    const older = screen.getByRole("button", { name: "الأقدم" }) as HTMLButtonElement;
    expect(newer.disabled).toBe(true);
    expect(older.className).toContain("min-h-11");
    fireEvent.click(older);
    expect(screen.getByTestId("cursor").textContent).toBe("1700000000000:40");
    expect((screen.getByRole("button", { name: "الأقدم" }) as HTMLButtonElement).disabled).toBe(
      true
    );
    expect(screen.getByTestId("page-nav").textContent).toContain("2");
    fireEvent.click(screen.getByRole("button", { name: "الأحدث" }));
    expect(screen.getByTestId("cursor").textContent).toBe("الأحدث");
  });
  it("لا يظهر لقائمة من صفحة واحدة", () => {
    render(<PageNav page={1} nextCursor={null} onOlder={() => {}} onNewer={() => {}} />);
    expect(screen.queryByTestId("page-nav")).toBeNull();
  });
});
