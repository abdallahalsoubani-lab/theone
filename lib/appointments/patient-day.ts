import { AppointmentStatus, AppointmentType } from '@prisma/client';

import { db } from '@/lib/db';
import { clinicDayRange } from '@/lib/time/clinic';
import { getClinicTimeZone } from '@/lib/time/clinic-server';

import type { BatchRowType } from './schemas';

/**
 * P65 #4 — «تعديل مواعيد المريض في هذا اليوم». A patient booked for 3–4
 * hours of back-to-back sessions could not change ONE of them (its
 * clinician, its type, or its slot) without cancelling the day: there was
 * no type change at all, and any reorder tripped the hard same-patient
 * overlap one move at a time. The editor loads every EDITABLE appointment
 * of that patient on that clinic day as rows; the save (services.ts →
 * updatePatientDay) writes only the rows that changed, in one transaction.
 */

/** Editable = still bookable, single-patient, and a batch row type. */
export const EDITABLE_DAY_STATUSES = [AppointmentStatus.SCHEDULED, AppointmentStatus.CONFIRMED];
export const EDITABLE_DAY_TYPES: readonly BatchRowType[] = [
  AppointmentType.SESSION,
  AppointmentType.STRETCHING,
];

export interface PatientDayRow {
  id: string;
  startsAt: Date;
  durationMinutes: number;
  appointmentType: BatchRowType;
  therapistIds: string[];
  roomId: string | null;
}

export interface PatientDay {
  patientId: string;
  rows: PatientDayRow[];
}

/** Rows for the editor, or null when the anchor isn't an editable booking. */
export async function getPatientDayForEdit(appointmentId: string): Promise<PatientDay | null> {
  const anchor = await db.appointment.findUnique({
    where: { id: appointmentId },
    select: { patientId: true, startsAt: true, status: true, appointmentType: true },
  });
  if (
    !anchor?.patientId ||
    !EDITABLE_DAY_STATUSES.includes(anchor.status as (typeof EDITABLE_DAY_STATUSES)[number]) ||
    !EDITABLE_DAY_TYPES.includes(anchor.appointmentType as BatchRowType)
  ) {
    return null;
  }
  const { start, end } = clinicDayRange(anchor.startsAt, await getClinicTimeZone());
  const appts = await db.appointment.findMany({
    where: {
      patientId: anchor.patientId,
      startsAt: { gte: start, lt: end },
      status: { in: EDITABLE_DAY_STATUSES },
      appointmentType: { in: [...EDITABLE_DAY_TYPES] },
    },
    orderBy: { startsAt: 'asc' },
    select: {
      id: true,
      startsAt: true,
      durationMinutes: true,
      appointmentType: true,
      roomId: true,
      therapists: { orderBy: { createdAt: 'asc' }, select: { therapistId: true } },
    },
  });
  return {
    patientId: anchor.patientId,
    rows: appts.map((a) => ({
      id: a.id,
      startsAt: a.startsAt,
      durationMinutes: a.durationMinutes,
      appointmentType: a.appointmentType as BatchRowType,
      therapistIds: a.therapists.map((t) => t.therapistId),
      roomId: a.roomId,
    })),
  };
}

export interface RowChange {
  startChanged: boolean;
  slotChanged: boolean;
  typeChanged: boolean;
  roomChanged: boolean;
  addedTherapists: string[];
  removedTherapists: string[];
}

/** Pure diff of one stored row against its edited version. */
export function diffDayRow(
  before: PatientDayRow,
  after: Omit<PatientDayRow, 'roomId'> & { roomId: string },
): RowChange {
  const prev = new Set(before.therapistIds);
  const next = new Set(after.therapistIds);
  const startChanged = before.startsAt.getTime() !== after.startsAt.getTime();
  return {
    startChanged,
    slotChanged: startChanged || before.durationMinutes !== after.durationMinutes,
    typeChanged: before.appointmentType !== after.appointmentType,
    roomChanged: before.roomId !== after.roomId,
    addedTherapists: [...next].filter((id) => !prev.has(id)),
    removedTherapists: [...prev].filter((id) => !next.has(id)),
  };
}

export function isChanged(c: RowChange): boolean {
  return (
    c.slotChanged ||
    c.typeChanged ||
    c.roomChanged ||
    c.addedTherapists.length > 0 ||
    c.removedTherapists.length > 0
  );
}
