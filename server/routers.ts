import { authRouter } from "./auth/router";
import { systemRouter } from "./_core/systemRouter";
import { router } from "./_core/trpc";
import { analyticsRouter } from "./routers/analytics";
import { applicationsRouter } from "./routers/applications";
import { criteriaRouter } from "./routers/criteria";
import { notificationsRouter } from "./routers/notifications";
import { usersRouter } from "./routers/users";
import { supportTypesRouter } from "./routers/supportTypes";
import { policyCatalogRouter } from "./routers/policyCatalog";
import { caseworkRouter } from "./routers/casework";
import { benefitsRouter } from "./routers/benefits";
import { auditRouter } from "./routers/audit";
import { governanceRouter } from "./routers/governance";
import { workflowRouter } from "./routers/workflow";
import { decisionRegisterRouter } from "./routers/decisionRegister";
import { committeeRouter } from "./routers/committee";
import { appealsRouter } from "./routers/appeals";
import { organizationRouter } from "./routers/organization";

export const appRouter = router({
  system: systemRouter,
  // الدخول والجلسات الذاتية: رمز تحقق للمتقدم، وكلمة مرور مع TOTP للموظف، وجلسات قابلة للإبطال من الخادم.
  auth: authRouter,
  criteria: criteriaRouter,
  applications: applicationsRouter,
  analytics: analyticsRouter,
  notifications: notificationsRouter,
  users: usersRouter,
  supportTypes: supportTypesRouter,
  policyCatalog: policyCatalogRouter,
  casework: caseworkRouter,
  benefits: benefitsRouter,
  audit: auditRouter,
  governance: governanceRouter,
  workflow: workflowRouter,
  decisionRegister: decisionRegisterRouter,
  committee: committeeRouter,
  appeals: appealsRouter,
  // هوية الجهة: بيانات في config/organization.json لا نصوص في الكود.
  organization: organizationRouter,
});

export type AppRouter = typeof appRouter;
