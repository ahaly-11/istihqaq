import { AuditViewerProvider } from "@/components/DecisionCode";
import { trpc } from "@/lib/trpc";
import { UNAUTHED_ERR_MSG } from "@shared/const";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { httpBatchLink, TRPCClientError } from "@trpc/client";
import { createRoot } from "react-dom/client";
import superjson from "superjson";
import App from "./App";
import { startLogin } from "./const";
import "./index.css";

if ("serviceWorker" in navigator) {
  window.addEventListener("load", () => {
    navigator.serviceWorker
      .register("/sw.js")
      .catch(error => console.warn("تعذر تجهيز وضع التثبيت:", error));
  });
}

// الجوال: لا يُعاد جلب كل شيء عند العودة إلى التبويب (بعد الكاميرا أو منتقي الملفات)، والجلب يتجدد عند فتح الصفحة كما كان.
// ومحاولة إعادة واحدة لخطأ الشبكة أو الخادم بدل ثلاث، ولا إعادة لرفض الصلاحية أو المدخل (4xx)، فنتيجته لن تتغير.
const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      refetchOnWindowFocus: false,
      retry: (failureCount, error) =>
        failureCount < 1 &&
        !(error instanceof TRPCClientError && Number(error.data?.httpStatus) < 500),
    },
  },
});

const redirectToLoginIfUnauthorized = (error: unknown) => {
  if (!(error instanceof TRPCClientError)) return;
  if (typeof window === "undefined") return;

  const isUnauthorized = error.message === UNAUTHED_ERR_MSG;

  if (!isUnauthorized) return;

  startLogin();
};

queryClient.getQueryCache().subscribe(event => {
  if (event.type === "updated" && event.action.type === "error") {
    const error = event.query.state.error;
    redirectToLoginIfUnauthorized(error);
    console.error("[API Query Error]", error);
  }
});

queryClient.getMutationCache().subscribe(event => {
  if (event.type === "updated" && event.action.type === "error") {
    const error = event.mutation.state.error;
    redirectToLoginIfUnauthorized(error);
    console.error("[API Mutation Error]", error);
  }
});

const trpcClient = trpc.createClient({
  links: [
    httpBatchLink({
      url: "/api/trpc",
      transformer: superjson,
      // الخادم يرفض الدفعات الأكبر من 10 (maxBatchSize)، فتُقسم الصفحات كثيرة الاستعلامات إلى طلبات متعددة.
      maxItems: 10,
      // الاستعلامات أيضًا بـ POST: المدخل في جسم الطلب، فلا يدخل رقم جوال ولا كلمة بحث في سجل وصول وكيل أو خادم أمام المنصة.
      methodOverride: "POST",
      // الجلسة في كوكي httpOnly فقط (SameSite=Lax)؛ لا نسخة منها في تخزين المتصفح ولا ترويسة إضافية.
      fetch(input, init) {
        return globalThis.fetch(input, {
          ...(init ?? {}),
          credentials: "include",
        });
      },
    }),
  ],
});

createRoot(document.getElementById("root")!).render(
  <trpc.Provider client={trpcClient} queryClient={queryClient}>
    <QueryClientProvider client={queryClient}>
      <AuditViewerProvider>
        <App />
      </AuditViewerProvider>
    </QueryClientProvider>
  </trpc.Provider>
);
