/**
 * المنصة تقرأ كل وقت في القاعدة وتكتبه بتوقيت UTC، لكن القيم الافتراضية (CURRENT_TIMESTAMP) تتبع توقيت خادم MySQL. فإن كان
 * الخادم على +03:00 سبقت تلك الأعمدة الوقت الفعلي بثلاث ساعات: مستند رُفع ليلًا يُحسب من اليوم التالي. لذلك تُثبَّت كل جلسة على UTC.
 */
export const SESSION_TIME_ZONE = "+00:00";
// خيار timezone في mysql2 يبقى على قيمته المبدئية (توقيت العملية): أعمدة date تُكتب من منتصف ليل محلي (server/domain/household.ts)،
// فالقيمة "Z" على جهاز توقيته شرق UTC تحفظ اليوم السابق. والخادم نفسه يعمل بتوقيت UTC (processTimeZone.ts).

/** يثبّت كل اتصال جديد في المجمع قبل أول استعلام عليه (الأوامر على الاتصال الواحد متتابعة). */
export function pinPoolToUtc<P>(pool: P): P {
  // المجمعان (mysql2 وmysql2/promise) يمرران هنا الاتصال الأصلي ذا الاستدعاء الراجع.
  type RawConnection = {
    query(sql: string, done: (error: unknown) => void): unknown;
    destroy(): void;
  };
  const emitter = pool as {
    on(event: "connection", listener: (connection: RawConnection) => void): unknown;
  };
  emitter.on("connection", connection => {
    // فشل التثبيت يعني توقيتًا غير معلوم: يُغلق الاتصال بدل أن يُكتب به وقت خاطئ.
    connection.query(`SET time_zone = '${SESSION_TIME_ZONE}'`, error => {
      if (error) connection.destroy();
    });
  });
  return pool;
}
