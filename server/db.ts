import { type StaffRole, isStaffRole, sortRoles } from "@shared/permissions";
import { and, eq, inArray, isNull, sql } from "drizzle-orm";
import type { MySqlDatabase } from "drizzle-orm/mysql-core";
import { drizzle } from "drizzle-orm/mysql2";
import { createPool } from "mysql2";
import { userRoles, users } from "../drizzle/schema";
import { pinPoolToUtc } from "./_core/databaseTime";

let _db: ReturnType<typeof drizzle> | null = null;

// Lazily create the drizzle instance so local tooling can run without a DB.
export async function getDb() {
  if (!_db && process.env.DATABASE_URL) {
    try {
      _db = drizzle(pinPoolToUtc(createPool({ uri: process.env.DATABASE_URL })));
    } catch (error) {
      console.warn("[Database] Failed to connect:", error);
      _db = null;
    }
  }
  return _db;
}

// ---------------------------------------------------------------------------------------------
// أدوار الموظفين: user_roles هو مصدر الأدوار، وusers.role نوع الحساب فقط (applicant | staff).
// تقبل الدوال قاعدة البيانات أو معاملة (transaction) جارية، ليُكتب تغيير الأدوار وسجل تدقيقه معًا.
// ---------------------------------------------------------------------------------------------
export type DbOrTx = MySqlDatabase<any, any, any, any>;

/** أدوار موظف واحد بترتيب ثابت؛ تُهمل أي قيمة غير معروفة (لا تمنح صلاحية). */
export async function listUserRoles(db: DbOrTx, userId: number): Promise<StaffRole[]> {
  const rows = await db
    .select({ role: userRoles.role })
    .from(userRoles)
    .where(eq(userRoles.userId, userId));
  return sortRoles(rows.map(row => row.role).filter(isStaffRole));
}

/** أدوار عدة موظفين دفعة واحدة (لشاشة المستخدمين). */
export async function listRolesForUsers(
  db: DbOrTx,
  userIds: readonly number[]
): Promise<Map<number, StaffRole[]>> {
  const result = new Map<number, StaffRole[]>(userIds.map(id => [id, []]));
  if (userIds.length === 0) return result;
  const rows = await db
    .select({ userId: userRoles.userId, role: userRoles.role })
    .from(userRoles)
    .where(inArray(userRoles.userId, [...userIds]));
  for (const row of rows) if (isStaffRole(row.role)) result.get(row.userId)?.push(row.role);
  for (const [id, roles] of Array.from(result.entries())) result.set(id, sortRoles(roles));
  return result;
}

/**
 * يجعل أدوار الموظف مطابقة للمجموعة المعطاة: يحذف ما لم يعد فيها ويضيف الجديد، ويبقي تاريخ منح الأدوار المستمرة.
 * لا يتحقق من صحة المجموعة؛ المستدعي يفحصها بـ staffRoleSetError ويطبق قيود فصل الواجبات قبلها.
 */
export async function replaceUserRoles(
  db: DbOrTx,
  userId: number,
  roles: readonly StaffRole[],
  grantedByUserId: number | null,
  now: Date = new Date()
): Promise<void> {
  const wanted = sortRoles(roles);
  const current = await listUserRoles(db, userId);
  const removed = current.filter(role => !wanted.includes(role));
  const added = wanted.filter(role => !current.includes(role));
  if (removed.length)
    await db
      .delete(userRoles)
      .where(and(eq(userRoles.userId, userId), inArray(userRoles.role, removed)));
  if (added.length)
    await db
      .insert(userRoles)
      .values(added.map(role => ({ userId, role, grantedByUserId, grantedAt: now })));
}

/** عدد حسابات مدير النظام النشطة (غير المعطلة)، لمنع إزالة آخر مدير نظام أو تعطيله. */
export async function countActiveSystemAdmins(db: DbOrTx): Promise<number> {
  const rows = await db
    .select({ count: sql<number>`count(distinct ${users.id})` })
    .from(users)
    .innerJoin(userRoles, eq(userRoles.userId, users.id))
    .where(
      and(eq(userRoles.role, "system_admin"), eq(users.role, "staff"), isNull(users.disabledAt))
    );
  return Number(rows[0]?.count ?? 0);
}
