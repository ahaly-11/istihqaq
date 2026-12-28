// دوال نقية لفحص الجوال (يستوردها scripts/measureMobileLayout.mjs): نسبة الارتفاع الرأسي، وقراءة maxScreens، وتصنيف الخطوات، وسكربت ملء الحقول.

/** نسبة الشاشات: scrollHeight ÷ (innerHeight − ارتفاع الشريط السفلي الثابت). لا ارتفاع مرئي موجب → Infinity. */
export function heightRatio(scrollHeight, innerHeight, stickyBarHeight = 0) {
  const visible = innerHeight - (stickyBarHeight || 0);
  if (!(visible > 0)) return Infinity;
  return scrollHeight / visible;
}

/** maxScreens في المسار: غير موجود → null، وإلا رقم موجب محدود وإلا خطأ. */
export function parseMaxScreens(route) {
  if (route?.maxScreens === undefined || route?.maxScreens === null) return null;
  const value = route.maxScreens;
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0)
    throw new Error(`maxScreens must be a positive number, got ${JSON.stringify(value)}`);
  return value;
}

/** يفشل فقط عند التجاوز الصارم. */
export function exceedsMaxScreens(ratio, maxScreens) {
  return maxScreens != null && ratio > maxScreens;
}

/** خطوة المسار: {click} أو {fill:{selector,value}}. */
export function parseStep(step) {
  if (step && typeof step.click === "string") return { type: "click", step };
  if (step && step.fill !== undefined) {
    const { selector, value } = step.fill ?? {};
    if (typeof selector !== "string" || !selector || typeof value !== "string")
      throw new Error(`fill step needs {selector, value} strings: ${JSON.stringify(step)}`);
    return { type: "fill", step };
  }
  throw new Error(`unknown step: ${JSON.stringify(step)}`);
}

/** سكربت يُنفَّذ في الصفحة: يملأ الحقل بمُعيِّن value الأصلي ثم يطلق input وchange لتلتقطهما React. يعيد "filled" أو "no-target". */
export const FILL_SCRIPT = step => `(() => {
  const el = document.querySelector(${JSON.stringify(step.fill.selector)});
  if (!el) return "no-target";
  const proto = el.tagName === "TEXTAREA" ? HTMLTextAreaElement.prototype : el.tagName === "SELECT" ? HTMLSelectElement.prototype : HTMLInputElement.prototype;
  const setter = Object.getOwnPropertyDescriptor(proto, "value").set;
  el.scrollIntoView({ block: "center" });
  setter.call(el, ${JSON.stringify(step.fill.value)});
  el.dispatchEvent(new Event("input", { bubbles: true }));
  el.dispatchEvent(new Event("change", { bubbles: true }));
  return "filled";
})()`;

/** ارتفاع محتوى الحاوية: scrollHeight الخارجي + ما تخفيه الحاويات الداخلية القابلة للتمرير (scrollHeight − clientHeight حين يفيض). */
export const SCROLLER_TOLERANCE_PX = 1;
export function contentHeight(outerScrollHeight, innerScrollers = []) {
  // فيض ≤ 1px يُهمل: overflow-x:auto وحده يجعل overflow-y يحسب auto فتدخل الشرائط الأفقية، وتقريب الأعداد الصحيحة لا يُضخّم النسبة.
  return innerScrollers.reduce(
    (sum, el) => sum + Math.max(0, el.scrollHeight - el.clientHeight - SCROLLER_TOLERANCE_PX),
    outerScrollHeight
  );
}

/** فحص الارتفاع (maxScreens) تُطبَّق عند عرض واحد فقط: heightGateWidth في الإعداد (الافتراضي 390). تُقاس النسبة وتُبلَّغ عند كل عرض. */
export function heightGateApplies(width, config = {}) {
  return width === (config?.heightGateWidth ?? 390);
}

/** سطر نتيجة خطوة بحسب نوعها: «<نص>: clicked» أو «fill <selector>: filled». */
export function stepOutcome(type, step, done) {
  return type === "fill" ? `fill ${step.fill.selector}: ${done}` : `${step.click}: ${done}`;
}

/** كل خطوة مسجّلة بلغت نتيجتها الناجحة بحسب نوعها (clicked للنقر، filled للملء) وعدد المسجّل يساوي عدد خطوات المسار. */
export function stepsReached(route, recorded) {
  const steps = route?.steps ?? [];
  return (
    recorded.length === steps.length &&
    steps.every((raw, index) =>
      recorded[index].endsWith(parseStep(raw).type === "fill" ? ": filled" : ": clicked")
    )
  );
}

/** سكربت القياس الرأسي داخل الصفحة: الحاوية = أعلى حوار ظاهر وإلا الصفحة؛ الشريط = [data-testid="action-bar"] الثابت السفلي؛ وعند قياس حوار يُبحث عن الشريط داخل الحوار فقط (شريط الصفحة خلف طبقة الحوار) وإلا 0.
 *  يعيد scrollHeight الخارجي وقائمة الحاويات الداخلية (overflow-y auto/scroll) ليحسب contentHeight في node. */
export const HEIGHT_SCRIPT = `(() => {
  const shown = el => { const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0; };
  const dialogs = [...document.querySelectorAll('[role="dialog"]')].filter(shown);
  const dialog = dialogs[dialogs.length - 1];
  const bar = [...(dialog || document).querySelectorAll('[data-testid="action-bar"]')].find(el => shown(el) && getComputedStyle(el).position === "fixed");
  const barHeight = bar ? bar.getBoundingClientRect().height : 0;
  const container = dialog || document.documentElement;
  const scrollers = [...(dialog || document.body).querySelectorAll("*")]
    .filter(el => el !== container && (dialog || !el.closest('[role="dialog"]')))
    .filter(el => { const y = getComputedStyle(el).overflowY; return y === "auto" || y === "scroll"; })
    .map(el => ({ scrollHeight: el.scrollHeight, clientHeight: el.clientHeight }));
  return JSON.stringify({ scrollHeight: container.scrollHeight, scrollers, innerHeight: window.innerHeight, stickyBarHeight: barHeight, container: dialog ? "dialog" : "page" });
})()`;
