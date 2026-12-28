import { Toaster } from "@/components/ui/sonner";
import NotFound from "@/pages/NotFound";
import React, { Suspense } from "react";
import { Route, Switch } from "wouter";
import ErrorBoundary from "./components/ErrorBoundary";
import RouteFallback from "./components/RouteFallback";
import { lazyWithRetry } from "./lib/lazyWithRetry";
import Home from "./pages/Home";

// Home and NotFound stay eager for first paint; every other page is split into its own chunk.
// lazyWithRetry reloads once if a chunk fails to load (new deploy or flaky mobile network).
const Apply = lazyWithRetry(() => import("./pages/Apply"));
const AdminDashboard = lazyWithRetry(() => import("./pages/AdminDashboard"));
const ApplicationDetail = lazyWithRetry(() => import("./pages/ApplicationDetail"));
const MyApplications = lazyWithRetry(() => import("./pages/MyApplications"));
const CaseworkWorkspace = lazyWithRetry(() => import("./pages/CaseworkWorkspace"));
const AuditCenter = lazyWithRetry(() => import("./pages/AuditCenter"));
const AdminAnalytics = lazyWithRetry(() => import("./pages/AdminAnalytics"));
const Login = lazyWithRetry(() => import("./pages/Login"));
// صفحات الأطراف؛ كل صفحة تعرض حالة منع واضحة لمن لا يحمل صلاحيتها، والخادم هو السلطة على كل إجراء.
const UsersManagement = lazyWithRetry(() => import("./pages/UsersManagement"));
const CommitteeQueue = lazyWithRetry(() => import("./pages/CommitteeQueue"));
const ProxyApply = lazyWithRetry(() => import("./pages/ProxyApply"));
const FinanceBenefits = lazyWithRetry(() => import("./pages/FinanceBenefits"));
// صفحات الإكمال والإشعارات وسجل القرارات والقاموس.
const CompleteApplication = lazyWithRetry(() => import("./pages/CompleteApplication"));
const Notifications = lazyWithRetry(() => import("./pages/Notifications"));
const DecisionRegister = lazyWithRetry(() => import("./pages/DecisionRegister"));
const DictionaryManagement = lazyWithRetry(() => import("./pages/DictionaryManagement"));
// صفحات اللجنة والتفويض: جولة التصويت والعضويات والتفويضات وإعدادات الجهة.
const CommitteeRound = lazyWithRetry(() => import("./pages/CommitteeRound"));
const CommitteeMemberships = lazyWithRetry(() => import("./pages/CommitteeMemberships"));
const OrganizationSettings = lazyWithRetry(() => import("./pages/OrganizationSettings"));
const Delegations = lazyWithRetry(() => import("./pages/Delegations"));
// صفحات الاعتراض وإعادة التقديم وطابور الاعتراضات وتصعيدات الأحكام وصفحة البدء.
const AppealApplication = lazyWithRetry(() => import("./pages/AppealApplication"));
const ResubmitApplication = lazyWithRetry(() => import("./pages/ResubmitApplication"));
const AppealsQueue = lazyWithRetry(() => import("./pages/AppealsQueue"));
const JudgmentEscalations = lazyWithRetry(() => import("./pages/JudgmentEscalations"));
const StartHere = lazyWithRetry(() => import("./pages/StartHere"));
// صفحة سلسلة التتبع: محروسة بـ audit.read.
const TraceChain = lazyWithRetry(() => import("./pages/TraceChain"));

function Router() {
  // make sure to consider if you need authentication for certain routes
  return (
    <Suspense fallback={<RouteFallback />}>
      <Switch>
        <Route path={"/"} component={Home} />
        <Route path={"/login"} component={Login} />
        <Route path={"/apply"} component={Apply} />
        <Route path={"/my-applications"} component={MyApplications} />
        <Route path={"/admin/users"} component={UsersManagement} />
        <Route path={"/admin/analytics"} component={AdminAnalytics} />
        <Route path={"/admin/decisions"} component={DecisionRegister} />
        <Route path={"/admin/dictionary"} component={DictionaryManagement} />
        <Route path={"/admin/committee"} component={CommitteeMemberships} />
        <Route path={"/admin/organization"} component={OrganizationSettings} />
        <Route path={"/admin/delegations"} component={Delegations} />
        <Route path={"/admin/escalations"} component={JudgmentEscalations} />
        <Route path={"/admin/start"} component={StartHere} />
        <Route path={"/admin"} component={AdminDashboard} />
        <Route path={"/casework"} component={CaseworkWorkspace} />
        <Route path={"/committee/round/:id"} component={CommitteeRound} />
        <Route path={"/committee"} component={CommitteeQueue} />
        <Route path={"/appeals/:id"} component={AppealsQueue} />
        <Route path={"/appeals"} component={AppealsQueue} />
        <Route path={"/proxy"} component={ProxyApply} />
        <Route path={"/finance"} component={FinanceBenefits} />
        <Route path={"/audit/application/:id/trace"} component={TraceChain} />
        <Route path={"/audit"} component={AuditCenter} />
        <Route path={"/application/:id/complete"} component={CompleteApplication} />
        <Route path={"/application/:id/appeal"} component={AppealApplication} />
        <Route path={"/application/:id/resubmit"} component={ResubmitApplication} />
        <Route path={"/application/:id"} component={ApplicationDetail} />
        <Route path={"/notifications"} component={Notifications} />
        <Route path={"/404"} component={NotFound} />
        {/* Final fallback route */}
        <Route component={NotFound} />
      </Switch>
    </Suspense>
  );
}

// السمة فاتحة ثابتة: لا مزود سمات، فلا صنف dark يُضاف أبدًا.
function App() {
  return (
    <ErrorBoundary>
      {/* لا TooltipProvider هنا: القائمة الجانبية (ui/sidebar.tsx) وكل Tooltip تحمل مزودها، فلا تُحمَّل مكتبة التلميح في الصفحة الرئيسية. */}
      <Toaster />
      <Router />
    </ErrorBoundary>
  );
}

export default App;
