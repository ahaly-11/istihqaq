import { useAuth } from "@/_core/hooks/useAuth";
import { Avatar, AvatarFallback } from "@/components/ui/avatar";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  Sidebar,
  SidebarContent,
  SidebarFooter,
  SidebarHeader,
  SidebarInset,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarProvider,
  SidebarTrigger,
  useSidebar,
} from "@/components/ui/sidebar";
import { startLogin } from "@/const";
import { useIsMobile } from "@/hooks/useMobile";
import { useOrganizationTerms } from "@/hooks/useOrganization";
import { trpc } from "@/lib/trpc";
import {
  type Permission,
  type PermissionSubject,
  type Role,
  REQUEST_READ_PERMISSIONS,
  ROLE_LABELS_AR,
  hasAnyPermission,
  isRole,
  sortRoles,
} from "@shared/permissions";
import {
  BarChart3,
  BookMarked,
  BookOpenCheck,
  Building2,
  ClipboardList,
  Flag,
  Landmark,
  LayoutDashboard,
  LogOut,
  PanelLeft,
  Scale,
  ShieldCheck,
  SlidersHorizontal,
  UserRoundPen,
  UsersRound,
  Vote,
} from "lucide-react";
import React, { CSSProperties, useEffect, useRef, useState } from "react";
import { useLocation, useSearch } from "wouter";
import { DashboardLayoutSkeleton } from "./DashboardLayoutSkeleton";
import { Button } from "./ui/button";

/** committeeLabel: بند يحمل اسم اللجنة يُبنى من «اسم اللجنة» في إعدادات الجهة؛ label هو نصه بالاسم الافتراضي. */
type MenuItem = {
  icon: typeof LayoutDashboard;
  label: string;
  path: string;
  anyOf: readonly Permission[];
  demoOnly?: boolean;
  committeeLabel?: (committeeAr: string) => string;
};

// كل رابط يظهر فقط لمن يحمل صلاحية يقبلها الخادم لإجراءات صفحته؛ الخادم يبقى السلطة على كل إجراء.
export const menuItems: MenuItem[] = [
  // صفحة البدء لمن يجهّز المنصة (START_HERE_PERMISSIONS في pages/StartHere.tsx).
  {
    icon: Flag,
    label: "ابدأ هنا",
    path: "/admin/start",
    anyOf: ["policy.edit", "users.manage", "organization.manage", "policy.publish"],
  },
  { icon: LayoutDashboard, label: "لوحة السياسات", path: "/admin", anyOf: ["policy.read"] },
  {
    icon: SlidersHorizontal,
    label: "المعايير",
    path: "/admin?tab=criteria",
    anyOf: ["policy.read"],
  },
  { icon: BarChart3, label: "التقارير", path: "/admin?tab=reports", anyOf: ["policy.read"] },
  // يطابق تبويب «طلبات المراجعة» في AdminDashboard (REQUEST_READ_PERMISSIONS) وإجراء applications.reviewQueue: الدارس واللجنة والاطلاع الكامل.
  {
    icon: ClipboardList,
    label: "الطلبات",
    path: "/admin?tab=requests",
    anyOf: REQUEST_READ_PERMISSIONS,
  },
  {
    icon: ClipboardList,
    label: "دراسة الحالة",
    path: "/casework",
    anyOf: ["application.read.casework"],
  },
  {
    icon: Vote,
    label: "طلبات اللجنة",
    path: "/committee",
    anyOf: ["application.read.committee"],
    committeeLabel: name => `طلبات ${name}`,
  },
  {
    icon: UserRoundPen,
    label: "التقديم بالنيابة",
    path: "/proxy",
    anyOf: ["application.submitOnBehalf", "application.read.submitted"],
  },
  {
    icon: Landmark,
    label: "المنافع المعتمدة",
    path: "/finance",
    anyOf: ["application.read.approvedBenefits"],
  },
  { icon: BarChart3, label: "مؤشرات الطلبات", path: "/admin/analytics", anyOf: ["analytics.read"] },
  // سجل القرارات المؤسسية: يطابق وصول decisionRegister.list وget وhistory.
  {
    icon: BookOpenCheck,
    label: "سجل القرارات",
    path: "/admin/decisions",
    anyOf: ["policy.read", "governance.read"],
  },
  {
    icon: BookMarked,
    label: "قاموس المفاهيم",
    path: "/admin/dictionary",
    anyOf: ["policy.read", "dictionary.manage"],
  },
  // لمن يدير العضويات والتفويضات فقط (المدقق يقرؤها من سجل التدقيق)؛ الخادم يقبل القراءة أيضًا بـ governance.read.
  {
    icon: UsersRound,
    label: "عضويات اللجنة",
    path: "/admin/committee",
    anyOf: ["committee.membership.manage"],
    committeeLabel: name => `عضويات ${name}`,
  },
  {
    icon: Building2,
    label: "إعدادات الجهة",
    path: "/admin/organization",
    anyOf: ["organization.manage"],
  },
  {
    icon: ShieldCheck,
    label: "التفويضات",
    path: "/admin/delegations",
    anyOf: ["governance.approve"],
  },
  // طابور الاعتراضات لصاحب الاعتماد، وتصعيدات الأحكام لمسؤول السياسة.
  { icon: Scale, label: "الاعتراضات", path: "/appeals", anyOf: ["appeal.review"] },
  {
    icon: BookOpenCheck,
    label: "تصعيدات الأحكام",
    path: "/admin/escalations",
    anyOf: ["policy.edit"],
  },
  {
    icon: ShieldCheck,
    label: "سجل التدقيق والحوكمة",
    path: "/audit",
    anyOf: ["audit.read"],
  },
  // ليس تكرارًا لسجل التدقيق: مدير النظام لا يحمل audit.read فهذا رابطه الوحيد إلى تجهيز حسابات التجربة، ولا يراه غيره (demo.manage) ولا يظهر إلا مع تفعيل الدخول التجريبي.
  // إن اجتمع الرابطان لمستخدم واحد حُذف الثاني بالمسار نفسه في menuItemsFor.
  {
    icon: ShieldCheck,
    label: "حسابات التجربة",
    path: "/audit",
    anyOf: ["demo.manage"],
    demoOnly: true,
  },
  { icon: UsersRound, label: "المستخدمون والصلاحيات", path: "/admin/users", anyOf: ["users.read"] },
  {
    icon: ClipboardList,
    label: "طلباتي",
    path: "/my-applications",
    anyOf: ["application.read.own"],
  },
];

/** روابط القائمة المتاحة لصلاحيات المستخدم، بلا تكرار للمسار نفسه. رابط حسابات التجربة يظهر فقط عند تفعيل الدخول التجريبي. */
export function menuItemsFor(user: PermissionSubject, options: { demoEnabled?: boolean } = {}) {
  const seen = new Set<string>();
  return menuItems.filter(item => {
    if (item.demoOnly && !options.demoEnabled) return false;
    if (seen.has(item.path) || !hasAnyPermission(user, item.anyOf)) return false;
    seen.add(item.path);
    return true;
  });
}

/** نص البند المعروض: بنود اللجنة باسمها المضبوط في إعدادات الجهة، وغيرها كما هي. */
export function menuItemLabel(item: MenuItem, committeeAr: string): string {
  return item.committeeLabel ? item.committeeLabel(committeeAr) : item.label;
}

const TAB_ALIASES: Record<string, string> = { policies: "criteria", overview: "" };
const tabOf = (search: string) => {
  const tab = new URLSearchParams(search).get("tab") ?? "";
  return TAB_ALIASES[tab] ?? tab;
};

/** رابط القائمة نشط حين يتطابق المسار والتبويب معًا؛ فلا تضيء روابط /admin الأربعة كلها ولا يبقى عنوان الجوال «لوحة السياسات» دائمًا. */
export function isMenuItemActive(itemPath: string, pathname: string, search: string): boolean {
  const [itemPathname, itemQuery = ""] = itemPath.split("?");
  if (itemPathname !== pathname) return false;
  return tabOf(itemQuery) === tabOf(search);
}

/** عنوان الشاشة في الجوال: بند القائمة المطابق، وصفحة التفاصيل (/committee/round/2) تأخذ عنوان قائمتها (/committee). */
export function menuItemForLocation<T extends { path: string }>(
  items: readonly T[],
  pathname: string,
  search: string
): T | undefined {
  return (
    items.find(item => isMenuItemActive(item.path, pathname, search)) ??
    items.find(item => !item.path.includes("?") && pathname.startsWith(`${item.path}/`))
  );
}

/** تسميات أدوار المستخدم بالعربية بترتيب ثابت؛ الدور غير المعروف لا يُعرض. */
export function roleLabelsFor(
  user: PermissionSubject,
  labels: Record<Role, string> = ROLE_LABELS_AR
): string[] {
  return sortRoles((user?.roles ?? []).filter(isRole)).map(role => labels[role]);
}

export function RoleBadges({
  user,
  className = "",
}: {
  user: PermissionSubject;
  className?: string;
}) {
  const labels = roleLabelsFor(user, useOrganizationTerms().roles);
  if (!labels.length) return null;
  return (
    <ul aria-label="أدوارك في المنصة" className={`flex min-w-0 flex-wrap gap-1 ${className}`}>
      {labels.map(label => (
        <li
          key={label}
          className="max-w-full truncate rounded-full border border-brand-200 bg-brand-50 px-2 py-0.5 text-[11px] font-bold leading-5 text-brand-900"
        >
          {label}
        </li>
      ))}
    </ul>
  );
}

const SIDEBAR_WIDTH_KEY = "sidebar-width";
const DEFAULT_WIDTH = 280;
const MIN_WIDTH = 200;
const MAX_WIDTH = 480;

/** ترويسة الصفحة داخل الغلاف الموحد (عنوان ووصف) لصفحات PageShell. */
function PageHero({ title, subtitle }: { title: string; subtitle?: string }) {
  return (
    <div className="mb-6 rounded-[2rem] bg-brand-950 px-5 py-6 text-white sm:px-8">
      <h1 className="text-2xl font-black sm:text-3xl">{title}</h1>
      {subtitle && <p className="mt-2 text-sm leading-6 text-brand-100/80">{subtitle}</p>}
    </div>
  );
}

/**
 * الغلاف الوحيد لصفحات الموظفين. title/subtitle يضعان ترويسة الصفحة في منطقة المحتوى.
 * delegateAccess: تتولى الصفحة (AccessGate) حالات التحميل والزائر بنفسها، فيعرض الغلاف ترويستها ومحتواها بلا قائمة
 * بدل بطاقة الدخول الخاصة به، ولا يحجب AccessGate ولا يكرر رسالة الدخول.
 */
export default function DashboardLayout({
  children,
  title,
  subtitle,
  delegateAccess = false,
}: {
  children: React.ReactNode;
  title?: string;
  subtitle?: string;
  delegateAccess?: boolean;
}) {
  const [sidebarWidth, setSidebarWidth] = useState(() => {
    const saved = localStorage.getItem(SIDEBAR_WIDTH_KEY);
    return saved ? parseInt(saved, 10) : DEFAULT_WIDTH;
  });
  const { loading, user, refresh } = useAuth();
  const demoSignIn = trpc.auth.demoSignIn.useMutation();
  const demoOptions = trpc.auth.demoOptions.useQuery(undefined, { retry: false });

  useEffect(() => {
    localStorage.setItem(SIDEBAR_WIDTH_KEY, sidebarWidth.toString());
  }, [sidebarWidth]);

  if (delegateAccess && (loading || !user)) {
    return (
      <div dir="rtl" className="min-h-screen overflow-x-hidden bg-surface p-4">
        <main className="mx-auto max-w-4xl">
          {title && <PageHero title={title} subtitle={subtitle} />}
          {children}
        </main>
      </div>
    );
  }

  if (loading) {
    return <DashboardLayoutSkeleton />;
  }

  if (!user) {
    return (
      <div className="flex items-center justify-center min-h-screen">
        <div className="flex flex-col items-center gap-8 p-8 max-w-md w-full">
          <div className="flex flex-col items-center gap-6">
            <h1 className="text-2xl font-semibold tracking-tight text-center">
              سجّل الدخول للمتابعة
            </h1>
            <p className="text-sm text-muted-foreground text-center max-w-sm">
              بوابة الإدارة لحسابات الموظفين: البريد وكلمة المرور، ثم رمز تطبيق المصادقة.
            </p>
          </div>
          <Button
            onClick={() => startLogin()}
            size="lg"
            className="w-full shadow-lg hover:shadow-xl transition-all"
          >
            دخول الموظفين
          </Button>
          {demoOptions.data?.enabled && (
            <>
              <Button
                onClick={async () => {
                  await demoSignIn.mutateAsync({ slot: "primary" });
                  await refresh();
                }}
                size="lg"
                variant="outline"
                disabled={demoSignIn.isPending || !demoOptions.data.primaryReady}
                className="w-full"
              >
                {demoSignIn.isPending ? "يجري الدخول التجريبي…" : "دخول تجريبي — المسؤول الأول"}
              </Button>
              <Button
                onClick={async () => {
                  await demoSignIn.mutateAsync({ slot: "second" });
                  await refresh();
                }}
                size="lg"
                variant="outline"
                disabled={demoSignIn.isPending || !demoOptions.data.secondReady}
                className="w-full"
              >
                {demoSignIn.isPending
                  ? "يجري الدخول التجريبي…"
                  : demoOptions.data.secondReady
                    ? "دخول تجريبي — صاحب الاعتماد الثاني"
                    : "صاحب الاعتماد الثاني يُجهز من سجل التدقيق"}
              </Button>
              <Button
                onClick={async () => {
                  await demoSignIn.mutateAsync({ slot: "case_worker" });
                  await refresh();
                }}
                size="lg"
                variant="outline"
                disabled={demoSignIn.isPending || !demoOptions.data.caseWorkerReady}
                className="w-full"
              >
                {demoSignIn.isPending
                  ? "يجري الدخول التجريبي…"
                  : demoOptions.data.caseWorkerReady
                    ? "دخول تجريبي — دارس الحالة"
                    : "دارس الحالة يُجهز من سجل التدقيق"}
              </Button>
              {demoSignIn.error && (
                <p role="alert" className="text-center text-sm text-rose-700">
                  {demoSignIn.error.message}
                </p>
              )}
              <p className="text-center text-xs leading-5 text-muted-foreground">
                تظهر أزرار الدخول التجريبي في بيئة التطوير وحدها وبعد تفعيلها. يُجهَّز حسابا صاحب
                الاعتماد الثاني ودارس الحالة من مركز سجل التدقيق.
              </p>
            </>
          )}
        </div>
      </div>
    );
  }

  return (
    <SidebarProvider
      dir="rtl"
      style={
        {
          "--sidebar-width": `${sidebarWidth}px`,
        } as CSSProperties
      }
    >
      <DashboardLayoutContent setSidebarWidth={setSidebarWidth} title={title} subtitle={subtitle}>
        {children}
      </DashboardLayoutContent>
    </SidebarProvider>
  );
}

type DashboardLayoutContentProps = {
  children: React.ReactNode;
  setSidebarWidth: (width: number) => void;
  title?: string;
  subtitle?: string;
};

function DashboardLayoutContent({
  children,
  setSidebarWidth,
  title,
  subtitle,
}: DashboardLayoutContentProps) {
  const { user, logout } = useAuth();
  const demoOptions = trpc.auth.demoOptions.useQuery(undefined, { retry: false });
  const [location, setLocation] = useLocation();
  const search = useSearch();
  const { state, toggleSidebar } = useSidebar();
  const isCollapsed = state === "collapsed";
  const [isResizing, setIsResizing] = useState(false);
  const sidebarRef = useRef<HTMLDivElement>(null);
  const terms = useOrganizationTerms();
  const visibleItems = menuItemsFor(user, { demoEnabled: Boolean(demoOptions.data?.enabled) }).map(
    item => ({ ...item, label: menuItemLabel(item, terms.committeeAr) })
  );
  const activeMenuItem = menuItemForLocation(visibleItems, location, search);
  const isMobile = useIsMobile();

  useEffect(() => {
    if (isCollapsed) {
      setIsResizing(false);
    }
  }, [isCollapsed]);

  useEffect(() => {
    const handleMouseMove = (e: MouseEvent) => {
      if (!isResizing) return;

      const sidebarRight = sidebarRef.current?.getBoundingClientRect().right ?? window.innerWidth;
      const newWidth = sidebarRight - e.clientX;
      if (newWidth >= MIN_WIDTH && newWidth <= MAX_WIDTH) {
        setSidebarWidth(newWidth);
      }
    };

    const handleMouseUp = () => {
      setIsResizing(false);
    };

    if (isResizing) {
      document.addEventListener("mousemove", handleMouseMove);
      document.addEventListener("mouseup", handleMouseUp);
      document.body.style.cursor = "col-resize";
      document.body.style.userSelect = "none";
    }

    return () => {
      document.removeEventListener("mousemove", handleMouseMove);
      document.removeEventListener("mouseup", handleMouseUp);
      document.body.style.cursor = "";
      document.body.style.userSelect = "";
    };
  }, [isResizing, setSidebarWidth]);

  return (
    <>
      <div className={isMobile ? "hidden" : "relative"} ref={sidebarRef}>
        <Sidebar
          side="right"
          collapsible="icon"
          className="border-l-0"
          disableTransition={isResizing}
        >
          <SidebarHeader className="h-16 justify-center">
            <div className="flex items-center gap-3 px-2 transition-all w-full">
              <button
                onClick={toggleSidebar}
                className="h-11 w-11 min-h-11 min-w-11 flex items-center justify-center hover:bg-accent rounded-lg transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-ring shrink-0"
                aria-label="فتح القائمة أو إغلاقها"
              >
                <PanelLeft className="h-4 w-4 text-muted-foreground" />
              </button>
              {!isCollapsed ? (
                <div className="flex items-center gap-2 min-w-0">
                  <span className="font-semibold tracking-tight truncate">إدارة الدعم</span>
                </div>
              ) : null}
            </div>
          </SidebarHeader>

          <SidebarContent className="gap-0">
            <SidebarMenu className="px-2 py-1">
              {visibleItems.map(item => {
                const isActive = isMenuItemActive(item.path, location, search);
                return (
                  <SidebarMenuItem key={item.path}>
                    <SidebarMenuButton
                      isActive={isActive}
                      onClick={() => setLocation(item.path)}
                      tooltip={item.label}
                      className={`min-h-11 transition-all font-normal`}
                    >
                      <item.icon className={`h-4 w-4 ${isActive ? "text-primary" : ""}`} />
                      <span>{item.label}</span>
                    </SidebarMenuButton>
                  </SidebarMenuItem>
                );
              })}
            </SidebarMenu>
          </SidebarContent>

          <SidebarFooter className="p-3">
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <button className="flex min-h-11 items-center gap-3 rounded-lg px-1 py-1 hover:bg-accent/50 transition-colors w-full text-right group-data-[collapsible=icon]:justify-center focus:outline-none focus-visible:ring-2 focus-visible:ring-ring">
                  <Avatar className="h-9 w-9 border shrink-0">
                    <AvatarFallback className="text-xs font-medium">
                      {user?.name?.charAt(0).toUpperCase()}
                    </AvatarFallback>
                  </Avatar>
                  <div className="flex-1 min-w-0 group-data-[collapsible=icon]:hidden">
                    <p className="text-sm font-medium truncate leading-none">{user?.name || "-"}</p>
                    <RoleBadges user={user} className="mt-1.5" />
                  </div>
                </button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" className="w-48">
                <DropdownMenuItem
                  onClick={logout}
                  className="min-h-11 cursor-pointer text-destructive focus:text-destructive"
                >
                  <LogOut className="ml-2 h-4 w-4" />
                  <span>تسجيل الخروج</span>
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          </SidebarFooter>
        </Sidebar>
        <div
          className={`absolute top-0 left-0 w-1 h-full cursor-col-resize hover:bg-primary/20 transition-colors ${isCollapsed ? "hidden" : ""}`}
          onMouseDown={() => {
            if (isCollapsed) return;
            setIsResizing(true);
          }}
          style={{ zIndex: 50 }}
        />
      </div>

      <SidebarInset>
        {isMobile && (
          <div className="flex border-b min-h-14 items-center justify-between gap-2 bg-background/95 px-2 py-1 backdrop-blur supports-[backdrop-filter]:backdrop-blur sticky top-0 z-40">
            <div className="flex min-w-0 flex-1 items-center gap-2">
              <SidebarTrigger
                aria-label="فتح القائمة"
                className="h-11 w-11 min-h-11 min-w-11 shrink-0 rounded-lg bg-background"
              />
              <div className="flex min-w-0 flex-col">
                <span className="truncate tracking-tight text-foreground">
                  {activeMenuItem?.label ?? "القائمة"}
                </span>
                <span
                  className="truncate text-[11px] text-muted-foreground"
                  data-testid="mobile-role-summary"
                >
                  {roleLabelsFor(user, terms.roles).join("، ")}
                </span>
              </div>
            </div>
          </div>
        )}
        <div className="min-w-0 flex-1 overflow-x-hidden p-4">
          {title ? (
            <div className="mx-auto max-w-4xl">
              <PageHero title={title} subtitle={subtitle} />
              {children}
            </div>
          ) : (
            children
          )}
        </div>
      </SidebarInset>
    </>
  );
}
