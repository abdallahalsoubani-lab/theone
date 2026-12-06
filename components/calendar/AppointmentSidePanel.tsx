'use client';

import { AppointmentStatus, UserRole } from '@prisma/client';
import type { AppointmentType } from '@prisma/client';
import {
  CalendarCog,
  Check,
  CircleDot,
  ExternalLink,
  FileText,
  Pencil,
  UserCog,
  X,
} from 'lucide-react';
import { useLocale, useTranslations } from 'next-intl';
import { useRouter } from 'next/navigation';
import { useState, useTransition } from 'react';
import { toast } from 'sonner';

import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from '@/components/ui/sheet';
import { Link } from '@/i18n/navigation';
import { updateStatusAction } from '@/lib/appointments/actions';
import { canStartSessionAt } from '@/lib/appointments/session-timing';
import {
  canAddSessionReport,
  roleAuthorsSessionReports,
} from '@/lib/clinical/session-notes/eligibility';
import { sessionNoteCreateHref, sessionNoteEditHref } from '@/lib/clinical/role-links';
import { formatDate, formatTime } from '@/lib/format/date';
import { patientDisplayName } from '@/lib/format/patientName';
import { formatPatientPhone } from '@/lib/format/phone';
import { patientProfileHref } from '@/lib/patients/links';
import { useIsMobile } from '@/lib/hooks/useIsMobile';

import { SendMessageSection } from '@/components/appointments/send-message/SendMessageSection';
import { panelRecipients } from '@/lib/whatsapp/manual/panelRecipients';

import { CancelAppointmentModal } from './CancelAppointmentModal';

export interface SidePanelAppointment {
  id: string;
  patientId: string;
  patientFullNameEn: string;
  patientFullNameAr: string;
  patientPhone: string;
  therapists: { id: string; fullNameEn: string; fullNameAr: string }[];
  roomName: string | null;
  startsAt: Date;
  durationMinutes: number;
  status: AppointmentStatus;
  notes: string | null;
  seriesId: string | null;
  /** Primary session note id (null = no report yet) — Prompt 46 row 5. */
  sessionNoteId?: string | null;
  /** P60 — drives the manual "Send a message" section; arrival applies once
   *  checked in. */
  appointmentType?: AppointmentType;
  /** P61 — the appointment's GROUP members WITH their P15-gated phones (empty
   *  for the single-patient types). Together with `patientId`/`patientPhone`
   *  this is the ONLY input to whether the send section renders and whether
   *  anyone on it is reachable. */
  groupPatients?: { id: string; phone: string | null }[];
  checkedInAt?: Date | null;
}

interface Props {
  open: boolean;
  appointment: SidePanelAppointment | null;
  /** Effective viewer role — the "open patient file" link must land inside
   *  the viewer's OWN interface, not the Secretary's (Prompt 33, A-19). */
  viewerRole?: UserRole;
  onClose: () => void;
  onEdit?: () => void;
  /** P65 #4 — opens the patient-day editor (time / type / clinician / room of
   *  any of the patient's appointments that day, saved together). */
  onEditDay?: () => void;
  /** Opens the change-therapist picker (Prompt 7b §4.6). The parent
   *  owns the modal state + the clinicians list. */
  onChangeTherapist?: () => void;
  /** Start-Session grace window (minutes) from clinic settings (Fix Prompt 2).
   *  Server-enforced; this only drives the disabled state + hint. */
  sessionStartGraceMinutes?: number;
  /** Prompt 45 row 3 — Doctor's view-only calendar: render the details and
   *  the patient-file link but NO mutating actions (status transitions,
   *  cancel, change-therapist, reschedule). RBAC denies the actions
   *  server-side regardless. */
  readOnly?: boolean;
}

/**
 * Slides in from the inline-end edge (RTL-aware via shadcn Sheet `end` side).
 * Patient header + appointment details + status actions gated by the legal
 * STATUS_TRANSITIONS map (see lib/appointments/status.ts).
 *
 * Cancel uses a quick-confirm with a default category — for the full reason
 * picker, Prompt 7b will replace this with the modal described in §4.9.
 */
export function AppointmentSidePanel({
  open,
  appointment,
  viewerRole = UserRole.SECRETARY,
  onClose,
  onEdit,
  onEditDay,
  onChangeTherapist,
  sessionStartGraceMinutes = 15,
  readOnly = false,
}: Props) {
  const tStatus = useTranslations('appointments.status');
  const tActions = useTranslations('appointments.actions');
  const tEditDay = useTranslations('calendar.editDay');
  const tSide = useTranslations('appointments.sidePanel');
  const tToasts = useTranslations('appointments.toasts');
  const router = useRouter();
  const locale = useLocale();
  const intlLocale: 'en' | 'ar' = locale === 'ar' ? 'ar' : 'en';
  const [pending, startTransition] = useTransition();
  // Prompt 11 §4.7.1: the side panel slides up from the bottom on
  // mobile breakpoints instead of from the inline-end edge.
  const isMobile = useIsMobile();
  const sheetSide = isMobile ? 'bottom' : 'end';
  // Prompt 7b §4.2: cancel always goes through the category modal; the
  // submit + WhatsApp notification + audit happen inside the modal's
  // own action call. The panel just opens it.
  const [cancelOpen, setCancelOpen] = useState(false);

  if (!appointment) {
    return (
      <Sheet open={open} onOpenChange={(o) => (o ? null : onClose())}>
        <SheetContent side={sheetSide} />
      </Sheet>
    );
  }

  const patientName = patientDisplayName(
    appointment.patientFullNameEn,
    appointment.patientFullNameAr,
    locale,
  );
  const therapistName = appointment.therapists
    .map((th) => (locale === 'ar' ? th.fullNameAr : th.fullNameEn))
    .join(locale === 'ar' ? '، ' : ', ');

  const handleStatus = (to: AppointmentStatus, successKey: string) =>
    startTransition(async () => {
      const r = await updateStatusAction({ id: appointment.id, to });
      if (!r.ok) {
        toast.error(locale === 'ar' ? r.error.message_ar : r.error.message_en);
        return;
      }
      toast.success(tToasts(successKey));
      router.refresh();
      onClose();
    });

  const handleCancel = () => setCancelOpen(true);

  const status = appointment.status;
  const canConfirm = !readOnly && status === AppointmentStatus.SCHEDULED;
  const canCheckIn =
    !readOnly && (status === AppointmentStatus.SCHEDULED || status === AppointmentStatus.CONFIRMED);
  // Start-Session time gate (Fix Prompt 2). Reflected here; the server action is
  // the source of truth. Instant-vs-instant comparison — tz-independent.
  const startTooEarly = !canStartSessionAt(
    new Date(),
    appointment.startsAt,
    sessionStartGraceMinutes,
  );
  // PT-B3 item 1 — sessions are closed by a human again (auto-complete is
  // disabled), so the calendar needs its own way to end one; otherwise a
  // session started here could only be closed at the arrivals desk.
  const canComplete = !readOnly && status === AppointmentStatus.IN_PROGRESS;
  const canCancel =
    !readOnly && (status === AppointmentStatus.SCHEDULED || status === AppointmentStatus.CONFIRMED);
  const canNoShow =
    !readOnly && (status === AppointmentStatus.SCHEDULED || status === AppointmentStatus.CONFIRMED);
  const canChangeTherapist =
    !readOnly && (status === AppointmentStatus.SCHEDULED || status === AppointmentStatus.CONFIRMED);

  return (
    <Sheet open={open} onOpenChange={(o) => (o ? null : onClose())}>
      <SheetContent
        side={sheetSide}
        className={
          isMobile
            ? 'max-h-[90vh] space-y-4 overflow-y-auto rounded-t-xl'
            : 'space-y-4 overflow-y-auto'
        }
      >
        <SheetHeader>
          <SheetTitle>{patientName}</SheetTitle>
          <SheetDescription>{formatPatientPhone(appointment.patientPhone)}</SheetDescription>
        </SheetHeader>

        <Link
          href={patientProfileHref(viewerRole, appointment.patientId) as `/${string}`}
          className="inline-flex items-center gap-1 text-sm text-brand-cyan hover:underline"
        >
          <ExternalLink className="size-3" />
          {tSide('openPatientFile')}
        </Link>

        <div className="space-y-2 rounded-md border border-brand-border bg-brand-bg p-3 text-sm">
          <div className="flex items-center justify-between">
            <span className="text-xs uppercase tracking-wide text-brand-textMuted">
              {tSide('appointmentDetails')}
            </span>
            <div className="flex items-center gap-1.5">
              <Badge variant="cyan">{tStatus(statusLabelKey(status))}</Badge>
            </div>
          </div>
          <p className="font-medium text-brand-navy">
            {formatDate(appointment.startsAt, intlLocale)} ·{' '}
            {formatTime(appointment.startsAt, intlLocale)}
          </p>
          <p className="text-brand-textMuted">
            <bdi>{therapistName}</bdi> · {appointment.durationMinutes} min
            {appointment.roomName ? (
              <>
                {' · '}
                <bdi>{appointment.roomName}</bdi>
              </>
            ) : null}
          </p>
          {appointment.notes ? (
            <p className="whitespace-pre-wrap text-xs text-brand-text">{appointment.notes}</p>
          ) : null}
        </div>

        <div className="space-y-2">
          {canConfirm ? (
            <Button
              type="button"
              className="w-full justify-start"
              variant="outline"
              disabled={pending}
              onClick={() => handleStatus(AppointmentStatus.CONFIRMED, 'confirmed')}
            >
              <Check className="me-2 size-4" />
              {tActions('confirm')}
            </Button>
          ) : null}
          {canCheckIn ? (
            <Button
              type="button"
              className="w-full justify-start"
              variant="outline"
              disabled={pending || startTooEarly}
              title={startTooEarly ? tActions('startTooEarlyHint') : undefined}
              onClick={() => handleStatus(AppointmentStatus.IN_PROGRESS, 'markedInProgress')}
            >
              <CircleDot className="me-2 size-4" />
              {tActions('checkIn')}
            </Button>
          ) : null}
          {canComplete ? (
            <Button
              type="button"
              className="w-full justify-start"
              disabled={pending}
              onClick={() => handleStatus(AppointmentStatus.COMPLETED, 'markedCompleted')}
            >
              <Check className="me-2 size-4" />
              {tActions('endSession')}
            </Button>
          ) : null}
          {canNoShow ? (
            <Button
              type="button"
              className="w-full justify-start"
              variant="outline"
              disabled={pending}
              onClick={() => handleStatus(AppointmentStatus.NO_SHOW, 'markedNoShow')}
            >
              <X className="me-2 size-4" />
              {tActions('noShow')}
            </Button>
          ) : null}
          {canCancel ? (
            <Button
              type="button"
              className="w-full justify-start text-destructive"
              variant="outline"
              disabled={pending}
              onClick={handleCancel}
            >
              <X className="me-2 size-4" />
              {tActions('cancel')}
            </Button>
          ) : null}
          {canChangeTherapist && onChangeTherapist ? (
            <Button
              type="button"
              className="w-full justify-start"
              variant="outline"
              disabled={pending}
              onClick={onChangeTherapist}
            >
              <UserCog className="me-2 size-4" />
              {tActions('changeTherapist')}
            </Button>
          ) : null}
          {/* P65 #4 — change type / clinician / slot of ONE appointment (or
              reorder the day) without cancelling the patient's other ones. */}
          {onEditDay &&
          canChangeTherapist &&
          (!appointment.appointmentType ||
            appointment.appointmentType === 'SESSION' ||
            appointment.appointmentType === 'STRETCHING') ? (
            <Button
              type="button"
              className="w-full justify-start"
              variant="outline"
              disabled={pending}
              onClick={onEditDay}
            >
              <CalendarCog className="me-2 size-4" />
              {tEditDay('open')}
            </Button>
          ) : null}
          {/* Prompt 48 — precision reschedule (same states as the other
              mutating actions; drag stays available alongside). */}
          {onEdit &&
          !readOnly &&
          (status === AppointmentStatus.SCHEDULED || status === AppointmentStatus.CONFIRMED) ? (
            <Button
              type="button"
              className="w-full justify-start"
              variant="outline"
              disabled={pending}
              onClick={onEdit}
            >
              <Pencil className="me-2 size-4" />
              {tActions('reschedule')}
            </Button>
          ) : null}
        </div>

        {/* P60/P61 — manual "Send a message" (SECRETARY/ADMIN via can(); the
            doctor's read-only panel never shows it).

            P61 root cause: this gate used to read
              Boolean(patientId) && type !== 'EVENT' && type !== 'GROUP'
            so every GROUP booking — including the two-therapist/one-patient
            sessions the clinic books as groups — lost the section entirely,
            even though it has a patient to message. The rule is now simply
            "has at least one patient"; only a patient-less EVENT is out.

            P61 follow-up: the recipients AND their phones now come from ONE
            helper. The first fix counted members but still read the phone off
            the scalar relation (null on a GROUP), so a one-member group
            reported "no phone on file" for a perfectly reachable patient. */}
        <SendMessageSection
          appointmentId={appointment.id}
          viewerRole={viewerRole}
          recipients={panelRecipients(appointment)}
        />

        {/* Session report (Prompt 46 row 5) — this used to be a leftover
            "coming in Prompt 9" placeholder STRING, which is exactly the QA
            finding "no button to add the session report". Clinical authoring,
            deliberately rendered even on the doctor's read-only panel (P45
            revoked appointment MUTATIONS only). Server-side RBAC + the
            IN_PROGRESS/COMPLETED guard remain the authority. */}
        {roleAuthorsSessionReports(viewerRole) &&
        appointment.patientId &&
        canAddSessionReport(status) ? (
          <div className="border-t border-brand-border pt-3">
            {appointment.sessionNoteId ? (
              <Link
                href={
                  (sessionNoteEditHref(viewerRole, appointment.sessionNoteId) ??
                    '/') as `/${string}`
                }
                className="flex w-full items-center rounded-md border border-brand-border px-4 py-2 text-sm font-medium text-brand-navy transition-colors hover:bg-brand-bg"
              >
                <FileText className="me-2 size-4" />
                {tActions('openSessionReport')}
              </Link>
            ) : (
              <Link
                href={(sessionNoteCreateHref(viewerRole, appointment.id) ?? '/') as `/${string}`}
                className="flex w-full items-center rounded-md bg-brand-cyan px-4 py-2 text-sm font-medium text-white transition-colors hover:bg-brand-cyan/90"
              >
                <FileText className="me-2 size-4" />
                {tActions('addSessionReport')}
              </Link>
            )}
          </div>
        ) : null}
      </SheetContent>
      <CancelAppointmentModal
        open={cancelOpen}
        appointmentId={appointment.id}
        seriesId={appointment.seriesId}
        onClose={() => setCancelOpen(false)}
        onCancelled={() => {
          onClose();
        }}
      />
    </Sheet>
  );
}

function statusLabelKey(s: AppointmentStatus): string {
  switch (s) {
    case 'SCHEDULED':
      return 'scheduled';
    case 'CONFIRMED':
      return 'confirmed';
    case 'IN_PROGRESS':
      return 'inProgress';
    case 'COMPLETED':
      return 'completed';
    case 'CANCELLED':
      return 'cancelled';
    case 'NO_SHOW':
      return 'noShow';
  }
}
