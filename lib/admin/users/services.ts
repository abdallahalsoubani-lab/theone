import { AuditAction, type Prisma, UserRole } from '@prisma/client';

import { auth } from '@/auth';
import { withAudit } from '@/lib/audit/withAudit';
import { hashPassword } from '@/lib/auth/password';
import { AUTH_ERRORS } from '@/lib/auth/result';
import { db, toLocalizedError, type LocalizedError } from '@/lib/db';

import { sendStaffTestAlert } from '@/lib/whatsapp/templates/sendStaffArrivalAlert';

import { generateTempPassword } from '../temp-password';
import { countActiveAdmins } from './queries';
import type { UserCreateInput, UserUpdateInput } from './schemas';

export class UserAdminError extends Error {
  constructor(public readonly error: LocalizedError) {
    super(error.message_en);
    this.name = 'UserAdminError';
  }
}

const cannotArchiveSelf: LocalizedError = {
  code: 'CANNOT_ARCHIVE_SELF',
  message_en: 'You cannot archive your own account.',
  message_ar: 'لا يمكنك أرشفة حسابك الخاص.',
};

const cannotArchiveLastAdmin: LocalizedError = {
  code: 'CANNOT_ARCHIVE_LAST_ADMIN',
  message_en: 'Cannot archive the last active admin.',
  message_ar: 'لا يمكن أرشفة آخر مسؤول نشط.',
};

const cannotDemoteLastAdmin: LocalizedError = {
  code: 'CANNOT_DEMOTE_LAST_ADMIN',
  message_en: 'Cannot remove the last active admin.',
  message_ar: 'لا يمكن إزالة آخر مسؤول نشط.',
};

const duplicateIdentifier: LocalizedError = {
  code: 'DUPLICATE_IDENTIFIER',
  message_en: 'Email or phone already in use.',
  message_ar: 'البريد الإلكتروني أو الهاتف مستخدم مسبقاً.',
};

/**
 * P62 follow-up — the duplicate pre-check mirrors the DB rule, not a stricter
 * one. `User_phone_unique_active_staff` (migration 20260726) keeps a phone
 * unique among ACTIVE STAFF only: patients may share a number with each other
 * AND with a staff member (a therapist whose child is a patient, a
 * receptionist who registered herself as a test patient). Checking every
 * role here is what blocked the admin from saving a staff phone that any
 * patient row already held. Email stays global (`User_email_unique_active`
 * spans every role). NULL phone never participates (P50).
 */
function identifierConflictWhere(email: string, phone: string | null): Prisma.UserWhereInput {
  return {
    deletedAt: null,
    OR: [{ email }, ...(phone ? [{ phone, role: { not: UserRole.PATIENT } }] : [])],
  };
}

interface CreateUserResult {
  userId: string;
  tempPassword: string;
}

export const createUser = withAudit<[UserCreateInput], CreateUserResult>(
  {
    entityType: 'User',
    action: AuditAction.CREATE,
    extractEntityId: (_args, result) => result.userId,
    extractAfter: (result) => ({ userId: result.userId, event: 'USER_CREATED' }),
  },
  async function createUserInner(input: UserCreateInput): Promise<CreateUserResult> {
    const email = input.email.toLowerCase();
    const conflict = await db.user.findFirst({
      where: identifierConflictWhere(email, input.phone),
      select: { id: true },
    });
    if (conflict) throw new UserAdminError(duplicateIdentifier);

    const tempPassword = generateTempPassword();
    const passwordHash = await hashPassword(tempPassword);
    const user = await db.$transaction(async (tx) => {
      const created = await tx.user.create({
        data: {
          email,
          phone: input.phone,
          role: input.role,
          fullNameEn: input.fullNameEn,
          fullNameAr: input.fullNameAr,
          languagePref: input.languagePref,
          passwordHash,
          mustChangePassword: input.mustChangePassword,
        },
      });
      if (input.specialtyIds.length > 0) {
        await tx.userSpecialty.createMany({
          data: input.specialtyIds.map((specialtyId) => ({
            userId: created.id,
            specialtyId,
          })),
          skipDuplicates: true,
        });
      }
      return created;
    });

    return { userId: user.id, tempPassword };
  },
);

export const updateUser = withAudit<[UserUpdateInput], { userId: string }>(
  {
    entityType: 'User',
    action: AuditAction.UPDATE,
    extractEntityId: (args) => args[0].id,
    extractBefore: async (args) => {
      const u = await db.user.findUnique({
        where: { id: args[0].id },
        select: { role: true, fullNameEn: true, fullNameAr: true, email: true, phone: true },
      });
      return u;
    },
    extractAfter: (result) => result,
  },
  async function updateUserInner(input: UserUpdateInput): Promise<{ userId: string }> {
    const existing = await db.user.findUnique({
      where: { id: input.id },
      select: { role: true, deletedAt: true },
    });
    if (!existing) throw new UserAdminError(AUTH_ERRORS.UNAUTHENTICATED);

    if (existing.role === UserRole.ADMIN && input.role !== UserRole.ADMIN) {
      const activeAdmins = await countActiveAdmins();
      if (activeAdmins <= 1) throw new UserAdminError(cannotDemoteLastAdmin);
    }

    const email = input.email.toLowerCase();
    const conflict = await db.user.findFirst({
      where: { id: { not: input.id }, ...identifierConflictWhere(email, input.phone) },
      select: { id: true },
    });
    if (conflict) throw new UserAdminError(duplicateIdentifier);

    await db.$transaction(async (tx) => {
      await tx.user.update({
        where: { id: input.id },
        data: {
          email,
          phone: input.phone,
          role: input.role,
          fullNameEn: input.fullNameEn,
          fullNameAr: input.fullNameAr,
          languagePref: input.languagePref,
          mustChangePassword: input.mustChangePassword,
        },
      });
      await tx.userSpecialty.deleteMany({ where: { userId: input.id } });
      if (input.specialtyIds.length > 0) {
        await tx.userSpecialty.createMany({
          data: input.specialtyIds.map((specialtyId) => ({
            userId: input.id,
            specialtyId,
          })),
          skipDuplicates: true,
        });
      }
    });
    return { userId: input.id };
  },
);

export const archiveUser = withAudit<[string], { userId: string }>(
  {
    entityType: 'User',
    action: AuditAction.UPDATE,
    extractEntityId: (args) => args[0],
    extractAfter: () => ({ event: 'USER_ARCHIVED' }),
  },
  async function archiveUserInner(id: string): Promise<{ userId: string }> {
    const session = await auth();
    if (session?.user?.id === id) throw new UserAdminError(cannotArchiveSelf);

    const target = await db.user.findUnique({
      where: { id },
      select: { role: true, deletedAt: true },
    });
    if (!target || target.deletedAt) throw new UserAdminError(AUTH_ERRORS.UNAUTHENTICATED);

    if (target.role === UserRole.ADMIN) {
      const activeAdmins = await countActiveAdmins();
      if (activeAdmins <= 1) throw new UserAdminError(cannotArchiveLastAdmin);
    }

    await db.user.update({
      where: { id },
      data: { deletedAt: new Date() },
    });
    return { userId: id };
  },
);

export const restoreUser = withAudit<[string], { userId: string }>(
  {
    entityType: 'User',
    action: AuditAction.UPDATE,
    extractEntityId: (args) => args[0],
    extractAfter: () => ({ event: 'USER_RESTORED' }),
  },
  async function restoreUserInner(id: string): Promise<{ userId: string }> {
    await db.user.update({
      where: { id },
      data: { deletedAt: null, failedLoginAttempts: 0, lockedUntil: null },
    });
    return { userId: id };
  },
);

interface ForceResetResult {
  userId: string;
  tempPassword: string;
}

export const forceResetPassword = withAudit<[string], ForceResetResult>(
  {
    entityType: 'User',
    action: AuditAction.UPDATE,
    extractEntityId: (args) => args[0],
    extractAfter: () => ({ event: 'PASSWORD_FORCE_RESET' }),
  },
  async function forceResetInner(id: string): Promise<ForceResetResult> {
    const tempPassword = generateTempPassword();
    const passwordHash = await hashPassword(tempPassword);
    await db.user.update({
      where: { id },
      data: {
        passwordHash,
        mustChangePassword: true,
        passwordChangedAt: new Date(),
        failedLoginAttempts: 0,
        lockedUntil: null,
      },
    });
    return { userId: id, tempPassword };
  },
);

const staffNoPhone: LocalizedError = {
  code: 'STAFF_NO_PHONE',
  message_en: 'This staff member has no phone number — add one first, then send the test.',
  message_ar: 'لا يوجد رقم هاتف لهذا الموظف — أضف الرقم أولاً ثم أرسل الرسالة التجريبية.',
};

const staffTemplateUnavailable: LocalizedError = {
  code: 'STAFF_TEMPLATE_UNAVAILABLE',
  message_en: 'The WhatsApp message template is not approved for this language yet.',
  message_ar: 'قالب رسالة الواتساب غير معتمد لهذه اللغة بعد.',
};

/**
 * P65 #2 — one test WhatsApp to a staff member through the arrival-alert
 * path, so the admin can prove the alert reaches them. Audited as an UPDATE
 * on the user (event STAFF_TEST_WHATSAPP); no state changes besides the
 * outbound log row the worker writes.
 */
export const sendStaffTestWhatsapp = withAudit<[string], { userId: string }>(
  {
    entityType: 'User',
    action: AuditAction.UPDATE,
    extractEntityId: (args) => args[0],
    extractAfter: () => ({ event: 'STAFF_TEST_WHATSAPP' }),
  },
  async function sendStaffTestWhatsappInner(id: string): Promise<{ userId: string }> {
    const outcome = await sendStaffTestAlert(id);
    if (outcome.kind === 'NOT_FOUND') throw new UserAdminError(AUTH_ERRORS.UNAUTHENTICATED);
    if (outcome.kind === 'NO_PHONE') throw new UserAdminError(staffNoPhone);
    if (outcome.kind === 'NOT_APPROVED') throw new UserAdminError(staffTemplateUnavailable);
    return { userId: id };
  },
);

/** Friendly error toLocalizedError for the action facade. */
export function adminToLocalized(err: unknown): LocalizedError {
  if (err instanceof UserAdminError) return err.error;
  return toLocalizedError(err);
}
