/**
 * جمع النقاط بلا أثر للفاصلة العشرية: 17.6 + 18.2 + 3.9 + 0.3 + 20 في JavaScript يساوي 59.99999999999999، فيُرفض من بلغ
 * 60 تمامًا. كل جمع أو طرح للنقاط قبل مقارنته بحد القبول يمر من هنا.
 */
const POINT_PRECISION = 1e6;

export const roundPoints = (value: number): number =>
  Math.round(value * POINT_PRECISION) / POINT_PRECISION;

export const addPoints = (...values: readonly number[]): number =>
  roundPoints(values.reduce((sum, value) => sum + value, 0));
