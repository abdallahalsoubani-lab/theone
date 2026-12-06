'use client';

import { useLocale, useTranslations } from 'next-intl';
import { useEffect, useMemo, useState, useTransition } from 'react';
import { toast } from 'sonner';

import { Button } from '@/components/ui/button';
import {
  ResponsiveModal,
  ResponsiveModalContent,
  ResponsiveModalDescription,
  ResponsiveModalFooter,
  ResponsiveModalHeader,
  ResponsiveModalTitle,
} from '@/components/ui/responsive-modal';
import { useRouter } from '@/i18n/navigation';
import { loadPatientDayAction, updatePatientDayAction } from '@/lib/appointments/actions';
import {
  rowInstant,
  validateBatchRows,
  type BatchRowDraft,
  type BatchRowIssue,
} from '@/lib/appointments/batch-validation';
import type { DayKey } from '@/lib/appointments/conflicts-time';
import { clinicDateKey, clinicHm } from '@/lib/time/clinic';

import { BatchRowsEditor, type BatchRowUI } from './BatchRowsEditor';

interface Person {
  id: string;
  fullNameEn: string;
  fullNameAr: string;
}

/** Issues a row the user did NOT touch must not raise: an earlier slot of
 *  today is "in the past" but is not being moved. */
const UNTOUCHED_OK: ReadonlySet<BatchRowIssue> = new Set(['pastDate', 'closedDay']);

const sameRow = (a: BatchRowDraft, b: BatchRowDraft) =>
  a.date === b.date &&
  a.time === b.time &&
  a.durationMinutes === b.durationMinutes &&
  a.appointmentType === b.appointmentType &&
  a.roomId === b.roomId &&
  [...a.therapistIds].sort().join(',') === [...b.therapistIds].sort().join(',');

/**
 * P65 #4 — «تعديل مواعيد المريض في هذا اليوم». Every editable appointment of
 * the patient on the selected booking's day, as rows (the multi-appointment
 * editor, without add / remove / repeat). Change any row's time, duration,
 * type (session ↔ stretching), clinician(s) or room; one save writes only
 * the changed rows, atomically — no cancelling, other rows untouched. A
 * reorder within the day works because the rows are validated as a set.
 */
export function EditPatientDayModal({
  open,
  onClose,
  appointmentId,
  patientName,
  clinicians,
  rooms,
  closedDays,
  canOverride,
}: {
  open: boolean;
  onClose: () => void;
  appointmentId: string | null;
  patientName: string;
  clinicians: Person[];
  rooms: { id: string; name: string }[];
  closedDays?: DayKey[];
  canOverride: boolean;
}) {
  const t = useTranslations('calendar.editDay');
  const tSeries = useTranslations('calendar.series');
  const tCommon = useTranslations('common');
  const locale = useLocale();
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [loading, setLoading] = useState(false);
  const [rows, setRows] = useState<BatchRowUI[]>([]);
  const [original, setOriginal] = useState<BatchRowUI[]>([]);
  const [conflicts, setConflicts] = useState<Record<number, unknown[]>>({});
  const [overridable, setOverridable] = useState(false);

  useEffect(() => {
    if (!open || !appointmentId) return;
    setRows([]);
    setConflicts({});
    setOverridable(false);
    setLoading(true);
    void loadPatientDayAction(appointmentId).then((r) => {
      setLoading(false);
      if (!r.ok || !r.data) {
        toast.error(
          r.ok ? t('notEditable') : locale === 'ar' ? r.error.message_ar : r.error.message_en,
        );
        onClose();
        return;
      }
      const loaded: BatchRowUI[] = r.data.rows.map((row) => ({
        key: row.id,
        date: clinicDateKey(new Date(row.startsAt)),
        time: clinicHm(new Date(row.startsAt)),
        appointmentType: row.appointmentType,
        therapistIds: row.therapistIds,
        roomId: row.roomId ?? '',
        durationMinutes: row.durationMinutes,
      }));
      setRows(loaded);
      setOriginal(loaded);
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps -- reload per open/anchor only
  }, [open, appointmentId]);

  const issues = useMemo(() => {
    const all = validateBatchRows(rows, { closedDays: closedDays ?? [] });
    return all.map((list, i) =>
      original[i] && sameRow(rows[i]!, original[i]!)
        ? list.filter((issue) => !UNTOUCHED_OK.has(issue))
        : list,
    );
  }, [rows, original, closedDays]);
  const changedCount = rows.filter((r, i) => !original[i] || !sameRow(r, original[i]!)).length;

  const patch = (index: number, changes: Partial<BatchRowDraft>) => {
    setRows((prev) => prev.map((r, i) => (i === index ? { ...r, ...changes } : r)));
    setConflicts({});
    setOverridable(false);
  };

  const save = (overrideConflicts: boolean) => {
    if (issues.some((list) => list.length > 0)) {
      toast.error(tSeries('fixRowsError'));
      return;
    }
    startTransition(async () => {
      const r = await updatePatientDayAction({
        overrideConflicts,
        rows: rows.map((row) => ({
          id: row.key,
          startsAt: rowInstant(row)!,
          durationMinutes: row.durationMinutes,
          appointmentType: row.appointmentType,
          therapistIds: row.appointmentType === 'STRETCHING' ? [] : row.therapistIds,
          roomId: row.roomId,
        })),
      });
      if (!r.ok) {
        const perRow = r.error.details?.rowConflicts;
        if (perRow && typeof perRow === 'object') {
          setConflicts(perRow as Record<number, unknown[]>);
          setOverridable(r.error.details?.overridable === true);
        }
        toast.error(locale === 'ar' ? r.error.message_ar : r.error.message_en);
        return;
      }
      toast.success(t('savedToast', { count: String(r.data.changedIds.length) }));
      onClose();
      router.refresh();
    });
  };

  return (
    <ResponsiveModal open={open} onOpenChange={(o) => (o ? null : onClose())}>
      <ResponsiveModalContent desktopMaxWidth="max-w-3xl">
        <ResponsiveModalHeader>
          <ResponsiveModalTitle>{t('title', { name: patientName })}</ResponsiveModalTitle>
          <ResponsiveModalDescription>{t('subtitle')}</ResponsiveModalDescription>
        </ResponsiveModalHeader>

        <div className="max-h-[55vh] space-y-3 overflow-y-auto pe-1">
          {loading ? (
            <p className="text-sm text-brand-textMuted">{tCommon('loading')}</p>
          ) : (
            <BatchRowsEditor
              rows={rows}
              issues={issues}
              conflicts={conflicts}
              clinicians={clinicians}
              rooms={rooms}
              minDate={clinicDateKey(new Date())}
              onChange={patch}
              canAddMore={false}
              closedDays={closedDays ?? []}
            />
          )}
        </div>

        <ResponsiveModalFooter>
          <Button type="button" variant="outline" onClick={onClose} disabled={pending}>
            {tCommon('cancel')}
          </Button>
          {overridable && canOverride ? (
            <Button
              type="button"
              variant="destructive"
              onClick={() => save(true)}
              disabled={pending}
            >
              {t('saveAnyway')}
            </Button>
          ) : null}
          <Button
            type="button"
            onClick={() => save(false)}
            disabled={pending || loading || changedCount === 0}
          >
            {pending ? tSeries('saving') : t('save', { count: String(changedCount) })}
          </Button>
        </ResponsiveModalFooter>
      </ResponsiveModalContent>
    </ResponsiveModal>
  );
}
