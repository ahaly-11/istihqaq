/**
 * سلّم ألوان الجهة (brand) ومقياس التباين. المصدر الوحيد لنسب الخلط؛ client/src/index.css يكررها تمامًا ويفحص
 * shared/orgColors.test.ts التطابق. الفكرة: أي لون أساسي يُنتج سلّمًا متدرجًا، فالجهة لا تختار 11 لونًا بل واحدًا.
 * الدرجة 900 هي اللون الأساسي نفسه؛ ما دونها يُخلط نحو الأبيض، و950 نحو الأسود، في فضاء oklch كما يفعل color-mix في CSS.
 * النسبة هي حصة اللون الأساسي من الخليط.
 */
export const BRAND_SCALE: Record<string, { percent: number; toward: "white" | "black" }> = {
  "50": { percent: 5, toward: "white" },
  "100": { percent: 11, toward: "white" },
  "200": { percent: 22, toward: "white" },
  "300": { percent: 38, toward: "white" },
  "400": { percent: 52, toward: "white" },
  "500": { percent: 66, toward: "white" },
  "600": { percent: 80, toward: "white" },
  "700": { percent: 90, toward: "white" },
  "800": { percent: 95, toward: "white" },
  "900": { percent: 100, toward: "white" },
  "950": { percent: 55, toward: "black" },
};

type Rgb = [number, number, number];

export function parseHex(hex: string): Rgb {
  if (!/^#[0-9A-Fa-f]{6}$/.test(hex)) throw new Error(`لون غير صالح: ${hex}`);
  return [1, 3, 5].map(index => parseInt(hex.slice(index, index + 2), 16) / 255) as Rgb;
}

const toLinear = (c: number) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
const toGamma = (c: number) => (c <= 0.0031308 ? 12.92 * c : 1.055 * c ** (1 / 2.4) - 0.055);

function toOklab([r, g, b]: Rgb): Rgb {
  const [lr, lg, lb] = [toLinear(r), toLinear(g), toLinear(b)];
  const l = Math.cbrt(0.4122214708 * lr + 0.5363325363 * lg + 0.0514459929 * lb);
  const m = Math.cbrt(0.2119034982 * lr + 0.6806995451 * lg + 0.1073969566 * lb);
  const s = Math.cbrt(0.0883024619 * lr + 0.2817188376 * lg + 0.6299787005 * lb);
  return [
    0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
    1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
    0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s,
  ];
}

function fromOklab([L, a, b]: Rgb): Rgb {
  const l = (L + 0.3963377774 * a + 0.2158037573 * b) ** 3;
  const m = (L - 0.1055613458 * a - 0.0638541728 * b) ** 3;
  const s = (L - 0.0894841775 * a - 1.291485548 * b) ** 3;
  const linear = [
    4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
    -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
    -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s,
  ];
  return linear.map(value => Math.min(1, Math.max(0, toGamma(value)))) as Rgb;
}

/** خلط اللون مع الأبيض أو الأسود في oklch (الأبيض والأسود بلا لون، فيحتفظ الخليط بزاوية اللون الأساسي كما في CSS). */
function mixToward(primary: string, percent: number, toward: "white" | "black"): string {
  const [L, a, b] = toOklab(parseHex(primary));
  const chroma = Math.hypot(a, b);
  const hue = Math.atan2(b, a);
  const t = percent / 100;
  const targetL = toward === "white" ? 1 : 0;
  const mixedL = L * t + targetL * (1 - t);
  const mixedC = chroma * t;
  const [r, g, bl] = fromOklab([mixedL, mixedC * Math.cos(hue), mixedC * Math.sin(hue)]);
  return `#${[r, g, bl]
    .map(value =>
      Math.round(value * 255)
        .toString(16)
        .padStart(2, "0")
    )
    .join("")}`.toUpperCase();
}

/** السلّم الكامل للون أساسي: {50…950} بصيغة #RRGGBB، والـ900 هو اللون نفسه. */
export function brandScale(
  primary: string
): Record<50 | 100 | 200 | 300 | 400 | 500 | 600 | 700 | 800 | 900 | 950, string> {
  const result: Record<string, string> = {};
  for (const [step, spec] of Object.entries(BRAND_SCALE))
    result[step] =
      step === "900" ? primary.toUpperCase() : mixToward(primary, spec.percent, spec.toward);
  return result as ReturnType<typeof brandScale>;
}

function relativeLuminance(color: string): number {
  const [r, g, b] = parseHex(color).map(toLinear);
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/** نسبة التباين WCAG 2.x بين لونين #RRGGBB. */
export function contrastRatio(a: string, b: string): number {
  const [x, y] = [relativeLuminance(a), relativeLuminance(b)];
  return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
}
