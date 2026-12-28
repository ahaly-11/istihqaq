export const secondDemoAdmin = {
  openId: "support-demo-admin-2",
  name: "صاحب اعتماد ثانٍ (تجربة)",
  loginMethod: "internal_demo",
} as const;

export const demoCaseWorker = {
  openId: "support-demo-case-worker-1",
  name: "دارس حالة (تجربة)",
  loginMethod: "internal_demo",
} as const;

export type DemoSignInSlot = "primary" | "second" | "case_worker";
