import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * P65 #4 — edit ONE of a patient's same-day appointments (or reorder them)
 * without cancelling the others. Pins:
 *   - only CHANGED rows are written; untouched rows are never re-validated;
 *   - each changed row runs the engine with ALL sibling ids excluded, so a
 *     swap inside the day is possible;
 *   - type change SESSION → STRETCHING drops the clinicians;
 *   - soft conflicts need the override flag; hard ones never pass;
 *   - a row that already started is refused (stale editor);
 *   - one reschedule message for the day.
 */

const { checkConflictsMock, updates, dispatchMock, therapistRows } = vi.hoisted(() => ({
  checkConflictsMock: vi.fn(async (_input: Record<string, unknown>) => ({ ok: true }) as unknown),
  updates: [] as Array<{ id: string; data: Record<string, unknown> }>,
  dispatchMock: vi.fn(async () => ({ entryId: 'd1', suppressed: null, confirmWasPending: false })),
  therapistRows: new Map<string, string[]>(),
}));

vi.mock('@/auth', () => ({
  auth: vi.fn(async () => ({ user: { id: 'sec-1', role: 'SECRETARY' } })),
}));
vi.mock('@/lib/impersonation/session', () => ({
  getEffectiveSession: vi.fn(async () => ({ user: { id: 'sec-1' }, isImpersonating: false })),
}));
vi.mock('../conflicts', async (importOriginal) => {
  const actual = (await importOriginal()) as Record<string, unknown>;
  return { ...actual, checkConflicts: checkConflictsMock };
});
vi.mock('@/lib/patients/assignment', () => ({ addCareTeamMemberTx: vi.fn(async () => {}) }));
vi.mock('@/lib/whatsapp/dispatch/service', () => ({ recordDispatchEvent: dispatchMock }));
vi.mock('@/lib/queue/jobs/appointmentReminder', () => ({
  enqueueAppointmentReminder: vi.fn(async () => {}),
  scheduleLifecycleMessage: vi.fn(async () => {}),
  cancelAppointmentReminder: vi.fn(async () => {}),
  cancelLifecycleMessages: vi.fn(async () => {}),
}));
vi.mock('@/lib/queue/jobs/autoCompleteSession', () => ({
  enqueueAutoCompleteSession: vi.fn(async () => {}),
  cancelAutoCompleteSession: vi.fn(async () => {}),
}));
vi.mock('@/lib/waitlist/services', () => ({ notifyWaitlistForFreedSlot: vi.fn(async () => {}) }));
vi.mock('@/lib/time/clinic-server', () => ({ getClinicTimeZone: vi.fn(async () => 'Asia/Amman') }));
vi.mock('@/lib/notifications/actions', () => ({ createNotification: vi.fn(async () => {}) }));

const day = (h: number) => {
  const d = new Date();
  d.setUTCDate(d.getUTCDate() + 7);
  d.setUTCHours(h, 0, 0, 0);
  return d;
};

const state = vi.hoisted(() => ({ stored: [] as Array<Record<string, unknown>> }));

vi.mock('@/lib/db', () => {
  const tx = {
    appointment: {
      update: vi.fn(
        async ({ where, data }: { where: { id: string }; data: Record<string, unknown> }) => {
          updates.push({ id: where.id, data });
          return {};
        },
      ),
    },
    appointmentTherapist: {
      findMany: vi.fn(async ({ where }: { where: { appointmentId: string } }) =>
        (therapistRows.get(where.appointmentId) ?? []).map((therapistId) => ({ therapistId })),
      ),
      deleteMany: vi.fn(
        async ({ where }: { where: { appointmentId: string; therapistId: { in: string[] } } }) => {
          const cur = therapistRows.get(where.appointmentId) ?? [];
          therapistRows.set(
            where.appointmentId,
            cur.filter((id) => !where.therapistId.in.includes(id)),
          );
        },
      ),
      create: vi.fn(async ({ data }: { data: { appointmentId: string; therapistId: string } }) => {
        therapistRows.set(data.appointmentId, [
          ...(therapistRows.get(data.appointmentId) ?? []),
          data.therapistId,
        ]);
      }),
    },
  };
  return {
    db: {
      $transaction: vi.fn(async (cb: (t: typeof tx) => Promise<unknown>) => cb(tx)),
      appointment: { findMany: vi.fn(async () => state.stored) },
      clinicSettings: {
        findUnique: vi.fn(async () => ({
          defaultReminderOffsetMinutes: 1440,
          reminderWindowStart: '08:00',
          reminderWindowEnd: '18:00',
          timezone: 'Asia/Amman',
          bookingConfirmationDelayMinutes: 0,
          rescheduleMessageDelayMinutes: 0,
        })),
      },
      auditLog: { create: vi.fn(async ({ data }: { data: unknown }) => data) },
    },
    toLocalizedError: (e: unknown) => ({ code: 'X', message_en: String(e), message_ar: '' }),
  };
});

import { patientDayEditSchema } from '../schemas';
import { AppointmentError, updatePatientDay } from '../services';

const stored = (
  id: string,
  h: number,
  therapists: string[],
  extra: Record<string, unknown> = {},
) => ({
  id,
  patientId: 'p1',
  status: 'SCHEDULED',
  appointmentType: 'SESSION',
  startsAt: day(h),
  durationMinutes: 60,
  roomId: 'r1',
  patient: { fullNameEn: 'Sara' },
  therapists: therapists.map((therapistId) => ({ therapistId })),
  ...extra,
});

const row = (
  id: string,
  h: number,
  therapistIds: string[],
  extra: Record<string, unknown> = {},
) => ({
  id,
  startsAt: day(h),
  durationMinutes: 60,
  appointmentType: 'SESSION' as const,
  therapistIds,
  roomId: 'r1',
  ...extra,
});

const parse = (rows: unknown[], overrideConflicts = false) =>
  patientDayEditSchema.parse({ rows, overrideConflicts });

beforeEach(() => {
  updates.length = 0;
  checkConflictsMock.mockReset();
  checkConflictsMock.mockResolvedValue({ ok: true });
  dispatchMock.mockClear();
  therapistRows.clear();
  therapistRows.set('a', ['t1']);
  therapistRows.set('b', ['t2']);
  therapistRows.set('c', ['t3']);
  state.stored = [stored('a', 7, ['t1']), stored('b', 8, ['t2']), stored('c', 9, ['t3'])];
});

describe('patient day edit (P65 #4)', () => {
  it('changes ONE row and leaves the others untouched', async () => {
    const r = await updatePatientDay(
      parse([row('a', 7, ['t1']), row('b', 8, ['t4']), row('c', 9, ['t3'])]),
    );
    expect(r.changedIds).toEqual(['b']);
    expect(updates.map((u) => u.id)).toEqual(['b']);
    expect(therapistRows.get('b')).toEqual(['t4']);
    expect(checkConflictsMock).toHaveBeenCalledTimes(1);
    // therapist-only change: no reschedule message
    expect(dispatchMock).not.toHaveBeenCalled();
  });

  it('swaps two back-to-back rows — siblings are excluded from the engine', async () => {
    const r = await updatePatientDay(
      parse([row('a', 8, ['t1']), row('b', 7, ['t2']), row('c', 9, ['t3'])]),
    );
    expect(r.changedIds.sort()).toEqual(['a', 'b']);
    const input = checkConflictsMock.mock.calls[0]![0];
    expect(input.excludeAppointmentIds).toEqual(['a', 'b', 'c']);
    // one reschedule message for the whole day
    expect(dispatchMock).toHaveBeenCalledTimes(1);
  });

  it('turns a session into stretching (clinicians dropped)', async () => {
    await updatePatientDay(
      parse([
        row('a', 7, ['t1']),
        row('b', 8, [], { appointmentType: 'STRETCHING' }),
        row('c', 9, ['t3']),
      ]),
    );
    expect(updates[0]).toMatchObject({ id: 'b', data: { appointmentType: 'STRETCHING' } });
    expect(therapistRows.get('b')).toEqual([]);
  });

  it('soft conflict needs the override; with it the save goes through', async () => {
    checkConflictsMock.mockResolvedValue({
      ok: false,
      conflicts: [{ kind: 'OUTSIDE_BUSINESS_HOURS' }],
    });
    const rows = [row('a', 7, ['t1']), row('b', 8, ['t4']), row('c', 9, ['t3'])];
    const err = await updatePatientDay(parse(rows)).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(AppointmentError);
    expect((err as AppointmentError).error.code).toBe('SERIES_ROW_CONFLICT');
    expect((err as AppointmentError).error.details?.overridable).toBe(true);
    expect((err as AppointmentError).error.details?.rowIndex).toBe(1);
    expect(updates).toHaveLength(0);

    const ok = await updatePatientDay(parse(rows, true));
    expect(ok.conflictsOverridden).toBe(true);
    expect(updates.map((u) => u.id)).toEqual(['b']);
  });

  it('hard conflict never passes, even with the override', async () => {
    checkConflictsMock.mockResolvedValue({ ok: false, conflicts: [{ kind: 'PATIENT_OVERLAP' }] });
    const err = await updatePatientDay(
      parse([row('a', 7, ['t1']), row('b', 8, ['t4']), row('c', 9, ['t3'])], true),
    ).catch((e: unknown) => e);
    expect((err as AppointmentError).error.code).toBe('SERIES_ROW_CONFLICT');
    expect((err as AppointmentError).error.details?.overridable).toBe(false);
    expect(updates).toHaveLength(0);
  });

  it('refuses a stale editor once a row has started', async () => {
    state.stored = [stored('a', 7, ['t1'], { status: 'IN_PROGRESS' }), stored('b', 8, ['t2'])];
    const err = await updatePatientDay(parse([row('a', 7, ['t1']), row('b', 8, ['t4'])])).catch(
      (e: unknown) => e,
    );
    expect((err as AppointmentError).error.code).toBe('PATIENT_DAY_NOT_EDITABLE');
  });

  it('no change → nothing written, no audit-worthy work', async () => {
    const r = await updatePatientDay(
      parse([row('a', 7, ['t1']), row('b', 8, ['t2']), row('c', 9, ['t3'])]),
    );
    expect(r.changedIds).toEqual([]);
    expect(updates).toHaveLength(0);
  });
});

describe('patientDayEditSchema (P65 #4)', () => {
  it('rejects rows that overlap each other after the edit', () => {
    const res = patientDayEditSchema.safeParse({
      rows: [row('a', 7, ['t1']), row('b', 7, ['t2'])],
    });
    expect(res.success).toBe(false);
  });

  it('rejects the same appointment twice', () => {
    const res = patientDayEditSchema.safeParse({
      rows: [row('a', 7, ['t1']), row('a', 9, ['t1'])],
    });
    expect(res.success).toBe(false);
  });

  it('a stretching row may not carry clinicians', () => {
    const res = patientDayEditSchema.safeParse({
      rows: [row('a', 7, ['t1'], { appointmentType: 'STRETCHING' })],
    });
    expect(res.success).toBe(false);
  });
});
