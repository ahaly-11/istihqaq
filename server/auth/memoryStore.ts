import { type StaffRole, sortRoles } from "@shared/permissions";
import type { AuthOtpChallenge, AuthSession, User } from "../../drizzle/schema";
import {
  type AuthStore,
  type CliProvisionDetails,
  REFUSED_OTP_CODE_HASH,
  isStaffAccount,
} from "./store";

/** مستخدم البذرة: roles تُحفظ في user_roles الوهمي (حساب staff بلا roles يعني موظفًا بلا أدوار). */
export type SeedUser = Partial<User> & Pick<User, "id"> & { roles?: readonly StaffRole[] };

/**
 * مخزن في الذاكرة بالسلوك الذري نفسه لمخزن drizzle؛ للاختبارات فقط ولا يستورده كود الإنتاج.
 * كل عملية متزامنة داخليًا (مثل UPDATE واحد)، والتداخل بين الطلبات يحدث عند await في الخدمات كما في الإنتاج.
 */
export function createMemoryAuthStore(seed: { users?: SeedUser[] } = {}) {
  const usersById = new Map<number, User>();
  const rolesByUser = new Map<number, StaffRole[]>();
  const sessions = new Map<string, AuthSession>();
  const challenges: AuthOtpChallenge[] = [];
  /** ما يكتبه مسار أداة الخادم في user_staff_provisioned_cli (للاختبار). */
  const cliAudits: Array<
    {
      userId: number;
      rolesBefore: StaffRole[];
      rolesAfter: StaffRole[];
      at: Date;
    } & CliProvisionDetails
  > = [];
  let nextUserId = 1;
  let nextChallengeId = 1;

  const addUser = ({ roles, ...partial }: SeedUser): User => {
    const now = new Date();
    const user: User = {
      openId: `seed-${partial.id}`,
      name: null,
      email: null,
      loginMethod: null,
      role: "applicant",
      createdAt: now,
      updatedAt: now,
      lastSignedIn: now,
      phone: null,
      passwordHash: null,
      totpSecretEncrypted: null,
      totpEnabledAt: null,
      totpLastUsedStep: null,
      mustChangePassword: 0,
      failedLoginCount: 0,
      lockedUntil: null,
      disabledAt: null,
      totpResetByAdminAt: null,
      ...partial,
    };
    usersById.set(user.id, user);
    if (roles) rolesByUser.set(user.id, sortRoles(roles));
    nextUserId = Math.max(nextUserId, user.id + 1);
    return user;
  };
  for (const user of seed.users ?? []) addUser(user);
  const copy = <T extends object>(value: T | undefined): T | undefined =>
    value ? { ...value } : undefined;
  const isLockedAt = (user: User, now: Date) =>
    Boolean(user.lockedUntil && user.lockedUntil.getTime() > now.getTime());

  const store: AuthStore = {
    async findUserById(id) {
      return copy(usersById.get(id));
    },
    async findUserByPhone(phone) {
      return copy(Array.from(usersById.values()).find(user => user.phone === phone));
    },
    async findUserByOpenId(openId) {
      return copy(Array.from(usersById.values()).find(user => user.openId === openId));
    },
    async findStaffByEmail(email) {
      return Array.from(usersById.values())
        .filter(
          user => user.email?.toLowerCase() === email.toLowerCase() && isStaffAccount(user.role)
        )
        .slice(0, 2)
        .map(user => ({ ...user }));
    },
    async findUsersByEmail(email) {
      return Array.from(usersById.values())
        .filter(user => user.email?.toLowerCase() === email.toLowerCase())
        .slice(0, 2)
        .map(user => ({ ...user }));
    },
    async insertUser(row) {
      return addUser({ ...(row as Partial<User>), id: nextUserId }).id;
    },
    async createApplicant({ openId, phone, name, now }) {
      const existing = Array.from(usersById.values()).find(user => user.phone === phone);
      if (existing) return { ...existing };
      return {
        ...addUser({
          id: nextUserId,
          openId,
          phone,
          name,
          loginMethod: "phone_otp",
          role: "applicant",
          createdAt: now,
          updatedAt: now,
          lastSignedIn: now,
        }),
      };
    },
    async updateUser(id, patch) {
      const user = usersById.get(id);
      if (user) usersById.set(id, { ...user, ...(patch as Partial<User>) });
    },
    async listUserRoles(userId) {
      return [...(rolesByUser.get(userId) ?? [])];
    },
    async replaceUserRoles(userId, roles) {
      rolesByUser.set(userId, sortRoles(roles));
    },
    async replaceUserRolesWithAudit(userId, roles, now, details) {
      const rolesBefore = [...(rolesByUser.get(userId) ?? [])];
      rolesByUser.set(userId, sortRoles(roles));
      cliAudits.push({ userId, rolesBefore, rolesAfter: sortRoles(roles), at: now, ...details });
    },
    async reserveLoginAttempt(id, now, max) {
      const user = usersById.get(id);
      if (!user || isLockedAt(user, now) || user.failedLoginCount >= max) return false;
      user.failedLoginCount += 1;
      return true;
    },
    async refundLoginAttempt(id, now) {
      const user = usersById.get(id);
      if (user && user.failedLoginCount > 0 && !isLockedAt(user, now)) user.failedLoginCount -= 1;
    },
    async resetLoginAttempts(id, now) {
      const user = usersById.get(id);
      if (user && !isLockedAt(user, now))
        Object.assign(user, { failedLoginCount: 0, lockedUntil: null });
    },
    async lockIfThresholdReached(id, threshold, lockedUntil) {
      const user = usersById.get(id);
      if (user && user.failedLoginCount >= threshold)
        Object.assign(user, { lockedUntil, failedLoginCount: 0 });
    },
    async recordTotpSuccess(id, { step, enroll }) {
      const user = usersById.get(id);
      if (!user) return false;
      if (user.totpLastUsedStep !== null && user.totpLastUsedStep >= step) return false;
      if (enroll && user.totpEnabledAt) return false;
      Object.assign(
        user,
        { totpLastUsedStep: step },
        enroll ? { totpSecretEncrypted: enroll.secretEncrypted, totpEnabledAt: enroll.at } : {}
      );
      return true;
    },

    async insertSession(row) {
      if (sessions.has(row.id)) throw new Error("duplicate session id");
      sessions.set(row.id, { revokedAt: null, userAgent: null, ...row } as AuthSession);
    },
    async findSessionWithUser(id) {
      const session = sessions.get(id);
      const user = session ? usersById.get(session.userId) : undefined;
      return session && user ? { session: { ...session }, user: { ...user } } : undefined;
    },
    async touchSession(id, at) {
      const session = sessions.get(id);
      if (session) session.lastSeenAt = at;
    },
    async revokeSession(id, at) {
      const session = sessions.get(id);
      if (session && !session.revokedAt) session.revokedAt = at;
    },
    async revokeUserSessions(userId, at, exceptId) {
      let count = 0;
      for (const session of Array.from(sessions.values())) {
        if (
          session.userId !== userId ||
          session.revokedAt ||
          session.expiresAt <= at ||
          session.id === exceptId
        )
          continue;
        session.revokedAt = at;
        count += 1;
      }
      return count;
    },

    async insertOtpChallenge(row) {
      const id = nextChallengeId++;
      challenges.push({
        id,
        attempts: 0,
        consumedAt: null,
        requesterHash: null,
        ...row,
      } as AuthOtpChallenge);
      return id;
    },
    async rankOtpChallenge(phone, id, since, requesterHash) {
      return challenges.filter(
        challenge =>
          challenge.phone === phone &&
          challenge.createdAt > since &&
          challenge.id <= id &&
          challenge.codeHash !== REFUSED_OTP_CODE_HASH &&
          (requesterHash === undefined || challenge.requesterHash === requesterHash)
      ).length;
    },
    async hasConsumedOtpChallenge(phone, requesterHash) {
      return challenges.some(
        challenge =>
          challenge.phone === phone &&
          challenge.requesterHash === requesterHash &&
          challenge.consumedAt !== null &&
          challenge.codeHash !== REFUSED_OTP_CODE_HASH
      );
    },
    async otpGlobalLimitExceeded(id, since, limit) {
      const previous = challenges
        .filter(challenge => challenge.id <= id && challenge.codeHash !== REFUSED_OTP_CODE_HASH)
        .sort((a, b) => b.id - a.id)[limit];
      return Boolean(previous && previous.createdAt > since);
    },
    async refuseOtpChallenge(id, at) {
      const challenge = challenges.find(item => item.id === id);
      if (challenge) Object.assign(challenge, { codeHash: REFUSED_OTP_CODE_HASH, consumedAt: at });
    },
    async latestOtpChallenge(phone, requesterHash) {
      return copy(
        [...challenges]
          .reverse()
          .find(
            challenge =>
              challenge.phone === phone &&
              challenge.requesterHash === requesterHash &&
              challenge.codeHash !== REFUSED_OTP_CODE_HASH
          )
      );
    },
    async registerOtpAttempt(id, maxAttempts) {
      const challenge = challenges.find(item => item.id === id);
      if (!challenge || challenge.consumedAt || challenge.attempts >= maxAttempts) return false;
      challenge.attempts += 1;
      return true;
    },
    async consumeOtpChallenge(id, at) {
      const challenge = challenges.find(item => item.id === id);
      if (!challenge || challenge.consumedAt) return false;
      challenge.consumedAt = at;
      return true;
    },
  };

  return { store, users: usersById, roles: rolesByUser, sessions, challenges, cliAudits, addUser };
}
