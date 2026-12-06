'use client';

import { useLocale, useTranslations } from 'next-intl';
import { useRouter } from 'next/navigation';
import { useMemo } from 'react';
import type { FieldValues, UseFormReturn } from 'react-hook-form';

import { AppForm } from '@/components/forms/AppForm';
import { PediatricIntakeFields } from '@/components/intake/PediatricIntakeFields';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import { Link } from '@/i18n/navigation';
import type { CustomQuestionRow } from '@/lib/admin/custom-questions/queries';
import { withCustomAnswerRules } from '@/lib/intake/buildCustomQuestionSchema';
import { createPediatricIntakeAction } from '@/lib/intake/actions';
import { pediatricIntakeSchema, type PediatricIntakeInput } from '@/lib/intake/schemas';
import { formatDate } from '@/lib/format/date';
import type { PatientFileData } from '@/lib/patients/queries';

interface Props {
  patient: PatientFileData;
  customQuestions: CustomQuestionRow[];
  /** Viewer's patients segment (A-19) — links/redirects stay in-shell. */
  basePath?: '/secretary/patients' | '/admin/patients';
}

/**
 * Pediatric intake form — Prompt 6 §4.5. Section A is the read-only profile
 * crosscheck; the question fields are rendered by the shared
 * <PediatricIntakeFields/> (also used by the public form, Prompt 23).
 */
export function PediatricIntakeForm({
  patient,
  customQuestions,
  basePath = '/secretary/patients',
}: Props) {
  const tIntake = useTranslations('intake');
  const tCommon = useTranslations('common');
  const tPatients = useTranslations('patients.form');
  const router = useRouter();
  const locale = useLocale();
  const intlLocale: 'en' | 'ar' = locale === 'ar' ? 'ar' : 'en';

  // P64 #8 — only custom answers are collected now (no hidden defaults).
  const defaultValues: Partial<PediatricIntakeInput> = { customAnswers: {} };
  const schema = useMemo(
    () => withCustomAnswerRules(pediatricIntakeSchema, customQuestions),
    [customQuestions],
  );

  return (
    <AppForm
      schema={schema}
      defaultValues={defaultValues as never}
      action={(values) =>
        createPediatricIntakeAction({
          patientId: patient.id,
          data: values as PediatricIntakeInput,
        })
      }
      successToast={tIntake('completedToast')}
      onSuccess={() => {
        router.push(`/${locale}${basePath}/${patient.id}`);
      }}
    >
      {(form) => (
        <div className="space-y-6">
          {/* Section A — profile crosscheck */}
          <Card>
            <CardContent className="space-y-3 p-6">
              <div className="flex items-center justify-between gap-2">
                <h2 className="text-lg font-medium text-brand-navy">
                  {tIntake('profileCrosscheck')}
                </h2>
                <Button asChild variant="outline" size="sm">
                  <Link href={`${basePath}/${patient.id}/edit`}>{tPatients('editTitle')}</Link>
                </Button>
              </div>
              <p className="text-xs text-brand-textMuted">{tIntake('profileCrosscheckHelp')}</p>
              <div className="grid gap-3 text-sm sm:grid-cols-2">
                <ReadField
                  label={tPatients('dateOfBirth')}
                  value={formatDate(patient.dateOfBirth, intlLocale)}
                />
                <ReadField label={tPatients('gender')} value={patient.gender} />
                <ReadField label={tPatients('phone')} value={patient.phone} />
              </div>
            </CardContent>
          </Card>

          <PediatricIntakeFields
            form={form as unknown as UseFormReturn<FieldValues>}
            customQuestions={customQuestions}
            locale={intlLocale}
          />

          <div className="sticky bottom-2 flex items-center justify-end gap-2 rounded-md border border-brand-border bg-brand-surface/95 p-3 backdrop-blur">
            <Button asChild variant="outline" type="button">
              <Link href={`${basePath}/${patient.id}?tab=intake`}>{tCommon('cancel')}</Link>
            </Button>
            <Button type="submit" disabled={form.formState.isSubmitting}>
              {tCommon('save')}
            </Button>
          </div>
        </div>
      )}
    </AppForm>
  );
}

function ReadField({ label, value }: { label: string; value: string | null }) {
  return (
    <div>
      <p className="text-xs font-medium uppercase tracking-wider text-brand-textMuted">{label}</p>
      <p className="text-sm text-brand-text">{value ?? '—'}</p>
    </div>
  );
}
