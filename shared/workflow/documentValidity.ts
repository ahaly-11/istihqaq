/**
 * أنواع المرفقات التي يُفحص بها عمر مستند الدخل وسريان الهوية، في shared لتقرأها شاشة الباحث والخادم من مصدر واحد.
 * يعيد تصديرها server/domain/evidenceValidity.ts كما هي، فلا يتغير سلوك الخادم.
 */
export const INCOME_DOCUMENT_TYPES: readonly string[] = ["bank_statement", "salary_certificate"];
/** نوع مرفق الهوية في متطلبات المنتجات (applicationValidation.ts: identity في كل منتج). */
export const IDENTITY_DOCUMENT_TYPES: readonly string[] = ["identity"];
