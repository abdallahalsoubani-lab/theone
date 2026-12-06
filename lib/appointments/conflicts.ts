import { AppointmentStatus, AppointmentType, type LanguagePref } from '@prisma/client';

import { db } from '@/lib/db';

import { DAY_KEYS, type DayKey } from './conflicts-time';
import {
  CLINIC_DEFAULT_TZ,
  type DayHours,
  type WorkingHoursReason,
  isWithinWorkingHours,
  localDayKey,
} from './working-hours';

/**
 * Conflict detection engine — the SINGLE source of truth for whether a
 * proposed appointment slot is valid (Prompt 7 §4.3, extended for multiple
 * therapists per session in Prompt 20).
 *
 * Every server action that creates or moves an appointment routes through
 * `checkConflicts`. Do not scatter conflict logic across pages.
 *
 * A session may have several therapists; the slot is invalid if it clashes for
 * ANY of them. THERAPIST_OVERLAP / THERAPIST_ON_LEAVE conflicts therefore name
 * the specific therapist who is busy so the UI can say who.
 *
 * Pure read; safe to call concurrently from the live-preview endpoint.
 */

export interface ConflictCheckInput {
  /** When updating an existing appointment, exclude it from overlap calc. */
  appointmentId?: string;
  /** P65 #4 — editing a patient's whole day at once: the sibling rows being
   *  saved in the same batch are moving too, so their STORED slots must not
   *  block each other (their NEW slots are checked against each other by the
   *  batch schema's internal-overlap rule). */
  excludeAppointmentIds?: string[];
  /** Null/absent for a patient-less EVENT (July #8 part 2) — skips the
   *  patient-overlap check. */
  patientId?: string | null;
  /** GROUP / WORKSHOP members (R-22, Prompt 42) — every member runs the
   *  same-patient overlap check; the scalar `patientId` stays null for
   *  groups (choice B — Hybrid). */
  patientIds?: string[];
  /** Therapists on the session. SESSION has ≥1; STRETCHING has none; EVENT has
   *  0..N (July #8). */
  therapistIds: string[];
  /** UTC start. Timezone display is the locale layer's concern. */
  startsAt: Date;
  durationMinutes: number;
  /** Booking type (July #8). Defaults to SESSION. STRETCHING runs a room
   *  bed-capacity check instead of relying on a therapist column. */
  appointmentType?: AppointmentType;
  /** Room — required for the STRETCHING capacity check. */
  roomId?: string | null;
}

export interface PersonName {
  id: string;
  fullNameEn: string;
  fullNameAr: string;
}

export interface AppointmentSummary {
  id: string;
  startsAt: Date;
  durationMinutes: number;
  status: AppointmentStatus;
  /** Null for a patient-less EVENT (July #8) — the UI shows `title` instead. */
  patient: { id: string; fullNameEn: string; fullNameAr: string } | null;
  appointmentType: AppointmentType;
  /** EVENT label (null for patient bookings). */
  title: string | null;
  /** Therapists on the clashing appointment (for PATIENT_OVERLAP display). */
  therapists: PersonName[];
}

export interface LeaveSummary {
  id: string;
  userId: string;
  startDate: Date;
  endDate: Date;
}

export type Conflict =
  | { kind: 'THERAPIST_OVERLAP'; therapist: PersonName; appointment: AppointmentSummary }
  // `patient` names WHOSE schedule clashes — meaningful for GROUP bookings
  // where several members are checked (R-22, Prompt 42); optional so older
  // constructed payloads stay valid.
  | { kind: 'PATIENT_OVERLAP'; appointment: AppointmentSummary; patient?: PersonName }
  | { kind: 'THERAPIST_ON_LEAVE'; therapist: PersonName; leave: LeaveSummary }
  | {
      kind: 'OUTSIDE_BUSINESS_HOURS';
      reason: WorkingHoursReason;
      openTime: string;
      closeTime: string;
      dayKey: DayKey;
    }
  | { kind: 'CLINIC_CLOSED_THIS_DAY'; dayKey: DayKey }
  // July #8 part 2 — the room is held by an overlapping EVENT (e.g. maintenance
  // / a meeting): it can't take another booking of any type at that time.
  | { kind: 'ROOM_BLOCKED_BY_EVENT'; roomId: string; roomName: string; event: AppointmentSummary }
  // July #8 — a STRETCHING booking would exceed the room's bed capacity: as
  // many concurrent stretching appointments as beds are allowed; one more is
  // blocked.
  | { kind: 'ROOM_AT_CAPACITY'; roomId: string; roomName: string; bedCount: number };

export type ConflictResult = { ok: true } | { ok: false; conflicts: Conflict[] };

/**
 * Hard-blocked conflicts can NEVER be overridden (QA retest #15 + Prompt 22
 * §4.1/§4.2, re-affirmed by the R-22 owner ruling in Prompt 42):
 *   - PATIENT_OVERLAP — booking the same patient into two time-overlapping
 *     slots is absolutely forbidden («اذا نفس الوقت بالضبط لا ممنوع ابدا»).
 *     "Add anyway" is rejected server-side and hidden in the UI. "Add to
 *     waiting list" REMAINS available for this kind (R-22): parking the
 *     patient for a freed slot creates no appointment, so it can't violate
 *     the rule.
 *   - CLINIC_CLOSED_THIS_DAY — non-working days (Friday/Saturday per clinic
 *     settings) are blocked server-side for everyone, including holders of
 *     appointments.override_conflict.
 */
export function isHardBlockedConflict(c: Conflict): boolean {
  return (
    c.kind === 'PATIENT_OVERLAP' ||
    c.kind === 'CLINIC_CLOSED_THIS_DAY' ||
    // Bed capacity is a physical limit — it can't be "overridden" (July #8).
    c.kind === 'ROOM_AT_CAPACITY' ||
    // A room held by an event (maintenance/meeting) is physically unavailable.
    c.kind === 'ROOM_BLOCKED_BY_EVENT'
  );
}

export function hasHardBlockedConflict(conflicts: Conflict[]): boolean {
  return conflicts.some(isHardBlockedConflict);
}

/**
 * R-22 (Prompt 42) dialog rule: a same-patient overlap forbids "Add anyway"
 * but keeps "Add to waiting list" — waitlisting books nothing, so parking
 * the patient for a freed slot stays legitimate.
 */
export function hasSamePatientOverlap(conflicts: Conflict[]): boolean {
  return conflicts.some((c) => c.kind === 'PATIENT_OVERLAP');
}

interface ClinicHoursPayload {
  hours: Record<DayKey, DayHours> | null;
  timeZone: string;
}

// Statuses considered "active" — terminal statuses (COMPLETED / CANCELLED /
// NO_SHOW) never collide with new bookings.
const ACTIVE_STATUSES: AppointmentStatus[] = [
  AppointmentStatus.SCHEDULED,
  AppointmentStatus.CONFIRMED,
  AppointmentStatus.IN_PROGRESS,
];

export async function checkConflicts(
  input: ConflictCheckInput,
  options: { hours?: ClinicHoursPayload } = {},
): Promise<ConflictResult> {
  const conflicts: Conflict[] = [];
  const endsAt = new Date(input.startsAt.getTime() + input.durationMinutes * 60_000);
  const therapistIds = [...new Set(input.therapistIds)];
  // Every patient on the booking — the scalar (SESSION/STRETCHING) plus the
  // GROUP membership set (R-22, Prompt 42). Each runs the overlap check.
  // The row itself + any sibling rows saved in the same batch (P65 #4).
  const excludeIds = [
    ...new Set([
      ...(input.appointmentId ? [input.appointmentId] : []),
      ...(input.excludeAppointmentIds ?? []),
    ]),
  ];
  const patientIdsToCheck = [
    ...new Set([...(input.patientId ? [input.patientId] : []), ...(input.patientIds ?? [])]),
  ];

  // Names for the assigned therapists + checked patients, so overlap/leave
  // conflicts can say who — one query for both.
  const people = await db.user.findMany({
    where: { id: { in: [...therapistIds, ...patientIdsToCheck] } },
    select: { id: true, fullNameEn: true, fullNameAr: true },
  });
  const personById = new Map<string, PersonName>(people.map((p) => [p.id, p]));
  const personFor = (id: string): PersonName =>
    personById.get(id) ?? { id, fullNameEn: id, fullNameAr: id };

  // ── 1. Therapist overlap (per assigned therapist) ─────────────────────
  for (const therapistId of therapistIds) {
    const overlaps = await findOverlappingAppointments({
      scope: { therapistId },
      startsAt: input.startsAt,
      endsAt,
      excludeIds,
    });
    for (const a of overlaps) {
      conflicts.push({
        kind: 'THERAPIST_OVERLAP',
        therapist: personFor(therapistId),
        appointment: a,
      });
    }
  }

  // ── 2. Patient overlap (skipped for a patient-less EVENT) ─────────────
  // Covers the scalar patient AND every GROUP member (R-22, Prompt 42). The
  // scope matches both ways an existing appointment can hold the patient:
  // scalar patientId or AppointmentPatient membership.
  for (const pid of patientIdsToCheck) {
    const patientOverlaps = await findOverlappingAppointments({
      scope: { patientId: pid },
      startsAt: input.startsAt,
      endsAt,
      excludeIds,
    });
    for (const a of patientOverlaps) {
      conflicts.push({ kind: 'PATIENT_OVERLAP', appointment: a, patient: personFor(pid) });
    }
  }

  // ── 3. Therapist(s) on approved leave ─────────────────────────────────
  const leaveStart = startOfUtcDay(input.startsAt);
  const leaveEnd = startOfUtcDay(endsAt);
  const leaves = await db.leave.findMany({
    where: {
      userId: { in: therapistIds },
      status: 'APPROVED',
      startDate: { lte: leaveEnd },
      endDate: { gte: leaveStart },
    },
    select: { id: true, userId: true, startDate: true, endDate: true },
  });
  for (const leave of leaves) {
    conflicts.push({ kind: 'THERAPIST_ON_LEAVE', therapist: personFor(leave.userId), leave });
  }

  // ── 4. Business hours ─────────────────────────────────────────────────
  // Clinic hours are clinic-LOCAL wall-clock; the appointment is a UTC instant.
  // All day/time resolution happens in clinic-local time via the shared helper
  // (see lib/appointments/working-hours.ts) — never in UTC.
  const hours = options.hours ?? (await loadClinicHours());
  if (hours.hours) {
    const dayKey = localDayKey(input.startsAt, hours.timeZone);
    const day = hours.hours[dayKey];
    if (day?.closed) {
      conflicts.push({ kind: 'CLINIC_CLOSED_THIS_DAY', dayKey });
    } else {
      const verdict = isWithinWorkingHours(input.startsAt, endsAt, {
        hours: hours.hours,
        timeZone: hours.timeZone,
      });
      if (!verdict.ok) {
        conflicts.push({
          kind: 'OUTSIDE_BUSINESS_HOURS',
          reason: verdict.reason,
          openTime: verdict.openTime,
          closeTime: verdict.closeTime,
          dayKey: verdict.dayKey,
        });
      }
    }
  }

  // ── 5. STRETCHING bed capacity (July #8) ──────────────────────────────
  // Rooms are NOT exclusively booked for SESSIONs (no room conflict exists for
  // them). For STRETCHING the room is capacity-limited: at most `bedCount`
  // concurrent stretching appointments. Therapist/leave checks above are
  // no-ops for stretching (it carries no therapists).
  //
  // ── 5a. Room held by an overlapping EVENT (July #8 part 2) ────────────
  // Any booking that wants a room is blocked if a maintenance/meeting EVENT
  // holds that room at the same time (an event takes the room exclusively).
  // The new booking being created can itself be an EVENT — two events can't
  // hold the same room at once either.
  if (input.roomId) {
    const blocker = await findRoomBlockingEvent({
      roomId: input.roomId,
      startsAt: input.startsAt,
      endsAt,
      excludeIds,
    });
    if (blocker) {
      const room = await db.room.findUnique({
        where: { id: input.roomId },
        select: { name: true },
      });
      conflicts.push({
        kind: 'ROOM_BLOCKED_BY_EVENT',
        roomId: input.roomId,
        roomName: room?.name ?? input.roomId,
        event: blocker,
      });
    }
  }

  // ── 5b. STRETCHING bed capacity (July #8) ─────────────────────────────
  if (input.appointmentType === AppointmentType.STRETCHING && input.roomId) {
    const room = await db.room.findUnique({
      where: { id: input.roomId },
      select: { name: true, bedCount: true },
    });
    if (room) {
      const used = await countOverlappingStretching({
        roomId: input.roomId,
        startsAt: input.startsAt,
        endsAt,
        excludeIds,
      });
      if (used >= room.bedCount) {
        conflicts.push({
          kind: 'ROOM_AT_CAPACITY',
          roomId: input.roomId,
          roomName: room.name,
          bedCount: room.bedCount,
        });
      }
    }
  }

  return conflicts.length === 0 ? { ok: true } : { ok: false, conflicts };
}

/**
 * Find an active EVENT that holds `roomId` and overlaps [startsAt, endsAt) —
 * the first one is enough to block the room (July #8 part 2). Returns a summary
 * (title/therapists) for the conflict message, or null if the room is free of
 * events.
 */
async function findRoomBlockingEvent(args: {
  roomId: string;
  startsAt: Date;
  endsAt: Date;
  excludeIds?: string[];
}): Promise<AppointmentSummary | null> {
  const windowStart = new Date(args.startsAt.getTime() - 12 * 60 * 60 * 1000);
  const windowEnd = new Date(args.endsAt.getTime() + 12 * 60 * 60 * 1000);

  const candidates = await db.appointment.findMany({
    where: {
      roomId: args.roomId,
      appointmentType: AppointmentType.EVENT,
      status: { in: ACTIVE_STATUSES },
      startsAt: { gte: windowStart, lte: windowEnd },
      ...(args.excludeIds && args.excludeIds.length > 0 ? { id: { notIn: args.excludeIds } } : {}),
    },
    include: {
      patient: { select: { id: true, fullNameEn: true, fullNameAr: true } },
      therapists: {
        include: { therapist: { select: { id: true, fullNameEn: true, fullNameAr: true } } },
      },
    },
  });

  const ts = args.startsAt.getTime();
  const te = args.endsAt.getTime();
  const hit = candidates.find((c) => {
    const cs = c.startsAt.getTime();
    const ce = cs + c.durationMinutes * 60_000;
    return cs < te && ce > ts;
  });
  if (!hit) return null;
  return {
    id: hit.id,
    startsAt: hit.startsAt,
    durationMinutes: hit.durationMinutes,
    status: hit.status,
    patient: hit.patient,
    appointmentType: hit.appointmentType,
    title: hit.title,
    therapists: hit.therapists.map((t) => t.therapist),
  };
}

/**
 * Count active STRETCHING appointments overlapping [startsAt, endsAt) in a
 * room — each occupies one bed. Same window+precise-overlap technique as
 * findOverlappingAppointments.
 */
async function countOverlappingStretching(args: {
  roomId: string;
  startsAt: Date;
  endsAt: Date;
  excludeIds?: string[];
}): Promise<number> {
  const windowStart = new Date(args.startsAt.getTime() - 12 * 60 * 60 * 1000);
  const windowEnd = new Date(args.endsAt.getTime() + 12 * 60 * 60 * 1000);

  const candidates = await db.appointment.findMany({
    where: {
      roomId: args.roomId,
      appointmentType: AppointmentType.STRETCHING,
      status: { in: ACTIVE_STATUSES },
      startsAt: { gte: windowStart, lte: windowEnd },
      ...(args.excludeIds && args.excludeIds.length > 0 ? { id: { notIn: args.excludeIds } } : {}),
    },
    select: { startsAt: true, durationMinutes: true },
  });

  const ts = args.startsAt.getTime();
  const te = args.endsAt.getTime();
  return candidates.filter((c) => {
    const cs = c.startsAt.getTime();
    const ce = cs + c.durationMinutes * 60_000;
    return cs < te && ce > ts; // precise half-open overlap
  }).length;
}

async function findOverlappingAppointments(args: {
  scope: { therapistId: string } | { patientId: string };
  startsAt: Date;
  endsAt: Date;
  excludeIds?: string[];
}): Promise<AppointmentSummary[]> {
  // Two appointments overlap iff: a.startsAt < b.endsAt AND a.endsAt > b.startsAt.
  // Prisma can't express "computed endsAt" in a where clause without a raw
  // query, so we use a generous window (startsAt within +/- 12h of target)
  // and apply the precise overlap filter in JS.
  const windowStart = new Date(args.startsAt.getTime() - 12 * 60 * 60 * 1000);
  const windowEnd = new Date(args.endsAt.getTime() + 12 * 60 * 60 * 1000);

  const scopeWhere =
    'therapistId' in args.scope
      ? { therapists: { some: { therapistId: args.scope.therapistId } } }
      : // An existing appointment holds a patient either via the scalar
        // patientId (SESSION/STRETCHING) or via GROUP membership in the
        // AppointmentPatient M2M (R-22, Prompt 42) — both block the slot.
        {
          OR: [
            { patientId: args.scope.patientId },
            { groupPatients: { some: { patientId: args.scope.patientId } } },
          ],
        };

  const candidates = await db.appointment.findMany({
    where: {
      ...scopeWhere,
      status: { in: ACTIVE_STATUSES },
      startsAt: { gte: windowStart, lte: windowEnd },
      ...(args.excludeIds && args.excludeIds.length > 0 ? { id: { notIn: args.excludeIds } } : {}),
    },
    include: {
      patient: { select: { id: true, fullNameEn: true, fullNameAr: true } },
      therapists: {
        include: { therapist: { select: { id: true, fullNameEn: true, fullNameAr: true } } },
      },
    },
  });

  const ts = args.startsAt.getTime();
  const te = args.endsAt.getTime();
  return candidates
    .filter((c) => {
      const cs = c.startsAt.getTime();
      const ce = cs + c.durationMinutes * 60_000;
      return cs < te && ce > ts;
    })
    .map((c) => ({
      id: c.id,
      startsAt: c.startsAt,
      durationMinutes: c.durationMinutes,
      status: c.status,
      patient: c.patient,
      appointmentType: c.appointmentType,
      title: c.title,
      therapists: c.therapists.map((t) => t.therapist),
    }));
}

async function loadClinicHours(): Promise<ClinicHoursPayload> {
  const row = await db.clinicSettings.findUnique({
    where: { id: 'default' },
    select: { businessHours: true, timezone: true },
  });
  return {
    hours: (row?.businessHours as unknown as Record<DayKey, DayHours> | null) ?? null,
    timeZone: row?.timezone ?? CLINIC_DEFAULT_TZ,
  };
}

function startOfUtcDay(d: Date): Date {
  const out = new Date(d);
  out.setUTCHours(0, 0, 0, 0);
  return out;
}

export type { DayHours };
export { DAY_KEYS, type DayKey };
export type LocalizedConflictLabel = (c: Conflict, language: LanguagePref) => string;
