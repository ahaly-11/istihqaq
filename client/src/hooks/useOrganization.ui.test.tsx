import { cleanup, render, screen } from "@testing-library/react";
import React from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";

const query = vi.hoisted(() => ({ useQuery: vi.fn() }));
vi.mock("@/lib/trpc", () => ({ trpc: { organization: { profile: query } } }));

const profile = JSON.parse(
  readFileSync(path.resolve(import.meta.dirname, "../../../config/organization.json"), "utf8")
);

/** الإعداد العام للاختبارات يحاكي الخطاف؛ هنا نختبر الخطاف الحقيقي. */
async function realHook() {
  return (await vi.importActual<typeof import("./useOrganization")>("./useOrganization"))
    .useOrganization;
}

function Probe({
  useOrganization,
}: {
  useOrganization: () => { nameAr: string; shortNameAr: string };
}) {
  const org = useOrganization();
  return (
    <p data-testid="org">
      {org.nameAr}|{org.shortNameAr}
    </p>
  );
}

afterEach(() => {
  cleanup();
  query.useQuery.mockReset();
  document.getElementById("org-profile")?.remove();
});

describe("useOrganization", () => {
  it("يعيد ملف الجهة من organization.profile، ويخزنه دائمًا (الهوية لا تتغير أثناء الجلسة)", async () => {
    query.useQuery.mockReturnValue({ data: profile });
    const useOrganization = await realHook();
    render(<Probe useOrganization={useOrganization} />);
    expect(screen.getByTestId("org").textContent).toBe("جمعية النموذج الخيرية|جمعية النموذج");
    const options = query.useQuery.mock.calls[0][1] as {
      staleTime: number;
      refetchOnWindowFocus: boolean;
    };
    expect(options.staleTime).toBe(Infinity);
    expect(options.refetchOnWindowFocus).toBe(false);
  });

  it("قبل وصول الرد يعرض اسمًا عامًا محايدًا لا هوية جهة مكتوبة في الكود", async () => {
    query.useQuery.mockReturnValue({ data: undefined });
    const useOrganization = await realHook();
    render(<Probe useOrganization={useOrganization} />);
    expect(screen.getByTestId("org").textContent).toBe("منصة الدعم|منصة الدعم");
  });

  it("يستعمل الملف الذي حقنه الخادم في الصفحة كبيانات أولية (بلا وميض ولا طلب إضافي)", async () => {
    query.useQuery.mockReturnValue({ data: undefined });
    const script = document.createElement("script");
    script.id = "org-profile";
    script.type = "application/json";
    script.textContent = JSON.stringify(profile);
    document.head.appendChild(script);
    const useOrganization = await realHook();
    render(<Probe useOrganization={useOrganization} />);
    const options = query.useQuery.mock.calls[0][1] as {
      initialData?: () => { nameAr: string } | undefined;
    };
    // initialData دالة تُستدعى مرة عند إنشاء الاستعلام، لا تحليل في كل رسم.
    expect(typeof options.initialData).toBe("function");
    expect(options.initialData?.()?.nameAr).toBe("جمعية النموذج الخيرية");
  });

  it("JSON مضمّن فاسد أو ناقص يُهمل بصمت ويسقط إلى الاستعلام", async () => {
    query.useQuery.mockReturnValue({ data: undefined });
    const script = document.createElement("script");
    script.id = "org-profile";
    script.type = "application/json";
    script.textContent = '{"nameAr":1}';
    document.head.appendChild(script);
    const useOrganization = await realHook();
    render(<Probe useOrganization={useOrganization} />);
    expect(
      (query.useQuery.mock.calls[0][1] as { initialData?: () => unknown }).initialData?.()
    ).toBeUndefined();
  });
});

describe("useOrganizationTerms: التسميات تتبع مصطلحات المؤسسة", () => {
  // أُلغيت تسمية التصويت، فالمصطلحات المحلولة أدوار واسم لجنة فقط.
  function Terms({ hook }: { hook: () => { roles: Record<string, string>; committeeAr: string } }) {
    const terms = hook();
    return (
      <p data-testid="terms">
        {terms.roles.committee_member}|{terms.roles.auditor}|{terms.committeeAr}
      </p>
    );
  }
  const hookOf = async () =>
    (await vi.importActual<typeof import("./useOrganization")>("./useOrganization"))
      .useOrganizationTerms;

  it("useOrganization يكشف terms القادمة من الخادم، والمصطلحات المحلولة تتبعها", async () => {
    query.useQuery.mockReturnValue({
      data: {
        ...profile,
        terms: { roles: { committee_member: "عضو المجلس" }, committeeAr: "المجلس" },
      },
    });
    render(<Terms hook={await hookOf()} />);
    expect(screen.getByTestId("terms").textContent).toBe("عضو المجلس|المدقق|المجلس");
  });

  it("بلا terms (أو قبل وصول الرد) يوجد احتياط محايد لكل تسمية بلا اسم جهة", async () => {
    for (const data of [profile, undefined]) {
      query.useQuery.mockReturnValue({ data });
      render(<Terms hook={await hookOf()} />);
      expect(screen.getByTestId("terms").textContent).toBe("عضو اللجنة|المدقق|اللجنة");
      cleanup();
    }
  });
});
