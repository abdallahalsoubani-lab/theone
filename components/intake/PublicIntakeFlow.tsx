'use client';

import { Gender, LanguagePref } from '@prisma/client';
import { Baby, CheckCircle2, User } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useMemo, useState } from 'react';
import type { FieldValues, UseFormReturn } from 'react-hook-form';

import { AppForm } from '@/components/forms/AppForm';
import { AdultIntakeFields } from '@/components/intake/AdultIntakeFields';
import { PediatricIntakeFields } from '@/components/intake/PediatricIntakeFields';
import { PublicProfileFields } from '@/components/intake/PublicProfileFields';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import type { CustomQuestionRow } from '@/lib/admin/custom-questions/queries';
import { withCustomAnswerRules } from '@/lib/intake/buildCustomQuestionSchema';
import { adultIntakeSchema, pediatricIntakeSchema } from '@/lib/intake/schemas';
import { submitPublicIntakeAction } from '@/lib/intake-submissions/publicActions';
import {
  publicAdultSubmissionSchema,
  publicPediatricSubmissionSchema,
} from '@/lib/intake-submissions/schemas';
import { submitIntakeViaLinkAction } from '@/lib/intake-links/publicActions';

/**
 * P52 — the tokenized personal-link mode: the secretary already chose the
 * form type and entered name + phone, so we skip the chooser, prefill and
 * LOCK identity, and submit straight to the patient file via the token.
 */
export interface IntakeLinkMode {
  token: string;
  forcedType: 'ADULT' | 'PEDIATRIC';
  lockedProfile: { fullNameEn: string; phone: string };
}

interface Props {
  locale: 'en' | 'ar';
  adultQuestions: CustomQuestionRow[];
  pediatricQuestions: CustomQuestionRow[];
  /** When set, the flow runs in single-use personal-link mode. */
  linkMode?: IntakeLinkMode;
}

type Step = 'choose' | 'adult' | 'pediatric' | 'done';

// P64 #8 — only the admin custom questions are asked; the retired fixed
// fields stay unset (hidden pre-filled defaults would be saved as answers).
const ANSWER_DEFAULTS = { customAnswers: {} };

export function PublicIntakeFlow({ locale, adultQuestions, pediatricQuestions, linkMode }: Props) {
  const t = useTranslations('publicIntake');
  const tCommon = useTranslations('common');
  // Required admin questions are enforced on submit (P64 #8).
  const adultSchema = useMemo(
    () =>
      publicAdultSubmissionSchema.extend({
        answers: withCustomAnswerRules(adultIntakeSchema, adultQuestions),
      }),
    [adultQuestions],
  );
  const pediatricSchema = useMemo(
    () =>
      publicPediatricSubmissionSchema.extend({
        answers: withCustomAnswerRules(pediatricIntakeSchema, pediatricQuestions),
      }),
    [pediatricQuestions],
  );
  const [step, setStep] = useState<Step>(
    linkMode ? (linkMode.forcedType === 'ADULT' ? 'adult' : 'pediatric') : 'choose',
  );

  // Built inside the component because the preferred-language radio (QA 5.3)
  // defaults to the locale the form is being filled in. Two name fields
  // (QA 5.2): AR required, EN optional.
  const emptyProfile = {
    fullNameEn: linkMode?.lockedProfile.fullNameEn ?? '',
    phone: linkMode?.lockedProfile.phone ?? '',
    dateOfBirth: '',
    gender: Gender.MALE,
    languagePref: locale === 'ar' ? LanguagePref.AR : LanguagePref.EN,
    address: '',
    email: '',
  };

  // Personal-link submit: merge the token, ignore identity server-side.
  const submitViaLink = (type: 'ADULT' | 'PEDIATRIC') => (values: FieldValues) =>
    submitIntakeViaLinkAction({ ...values, type, token: linkMode!.token });

  if (step === 'done') {
    return (
      <Card>
        <CardContent className="flex flex-col items-center gap-4 p-10 text-center">
          <CheckCircle2 className="size-12 text-brand-teal" />
          <h2 className="text-xl font-semibold text-brand-navy">{t('thankYouTitle')}</h2>
          <p className="max-w-md text-sm text-brand-textMuted">{t('thankYouBody')}</p>
          {linkMode ? null : (
            <Button type="button" variant="outline" onClick={() => setStep('choose')}>
              {t('submitAnother')}
            </Button>
          )}
        </CardContent>
      </Card>
    );
  }

  if (step === 'choose') {
    return (
      <div className="space-y-4">
        <p className="text-sm text-brand-textMuted">{t('chooseHelp')}</p>
        <div className="grid gap-4 sm:grid-cols-2">
          <ChoiceCard
            icon={<User className="size-8 text-brand-cyan" />}
            label={t('chooseAdult')}
            description={t('chooseAdultHelp')}
            onClick={() => setStep('adult')}
          />
          <ChoiceCard
            icon={<Baby className="size-8 text-brand-teal" />}
            label={t('chooseChild')}
            description={t('chooseChildHelp')}
            onClick={() => setStep('pediatric')}
          />
        </div>
      </div>
    );
  }

  const isAdult = step === 'adult';

  return (
    <div className="space-y-4">
      {linkMode ? null : (
        <Button type="button" variant="ghost" size="sm" onClick={() => setStep('choose')}>
          <span aria-hidden="true" className="me-1 inline-block rtl:-scale-x-100">
            ←
          </span>
          {t('back')}
        </Button>
      )}
      {isAdult ? (
        <AppForm
          schema={adultSchema}
          defaultValues={
            {
              type: 'ADULT',
              locale,
              website: '',
              profile: emptyProfile,
              answers: ANSWER_DEFAULTS,
            } as never
          }
          action={linkMode ? submitViaLink('ADULT') : (values) => submitPublicIntakeAction(values)}
          successToast={t('thankYouTitle')}
          onSuccess={() => setStep('done')}
        >
          {(form) => (
            <div className="space-y-6">
              <Honeypot form={form as unknown as UseFormReturn<FieldValues>} />
              <PublicProfileFields
                form={form as unknown as UseFormReturn<FieldValues>}
                lockIdentity={Boolean(linkMode)}
              />
              <AdultIntakeFields
                form={form as unknown as UseFormReturn<FieldValues>}
                customQuestions={adultQuestions}
                locale={locale}
                namePrefix="answers."
              />
              <SubmitBar pending={form.formState.isSubmitting} label={tCommon('save')} />
            </div>
          )}
        </AppForm>
      ) : (
        <AppForm
          schema={pediatricSchema}
          defaultValues={
            {
              type: 'PEDIATRIC',
              locale,
              website: '',
              profile: emptyProfile,
              answers: ANSWER_DEFAULTS,
            } as never
          }
          action={
            linkMode ? submitViaLink('PEDIATRIC') : (values) => submitPublicIntakeAction(values)
          }
          successToast={t('thankYouTitle')}
          onSuccess={() => setStep('done')}
        >
          {(form) => (
            <div className="space-y-6">
              <Honeypot form={form as unknown as UseFormReturn<FieldValues>} />
              <PublicProfileFields
                form={form as unknown as UseFormReturn<FieldValues>}
                lockIdentity={Boolean(linkMode)}
              />
              <PediatricIntakeFields
                form={form as unknown as UseFormReturn<FieldValues>}
                customQuestions={pediatricQuestions}
                locale={locale}
                namePrefix="answers."
              />
              <SubmitBar pending={form.formState.isSubmitting} label={tCommon('save')} />
            </div>
          )}
        </AppForm>
      )}
    </div>
  );
}

function ChoiceCard({
  icon,
  label,
  description,
  onClick,
}: {
  icon: React.ReactNode;
  label: string;
  description: string;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="flex flex-col items-center gap-2 rounded-lg border border-brand-border bg-brand-surface p-8 text-center transition hover:border-brand-cyan hover:shadow-sm"
    >
      {icon}
      <span className="text-lg font-medium text-brand-navy">{label}</span>
      <span className="text-sm text-brand-textMuted">{description}</span>
    </button>
  );
}

/**
 * Hidden honeypot field. A human never sees or fills it; a scripted submit that
 * fills every input trips it and the server silently drops the row. Positioned
 * off-screen (not display:none, which some bots skip) and excluded from tab
 * order + a11y tree.
 */
function Honeypot({ form }: { form: UseFormReturn<FieldValues> }) {
  return (
    <input
      type="text"
      tabIndex={-1}
      autoComplete="off"
      aria-hidden="true"
      className="absolute -left-[9999px] top-0 h-0 w-0 opacity-0"
      {...form.register('website' as never)}
    />
  );
}

function SubmitBar({ pending, label }: { pending: boolean; label: string }) {
  return (
    <div className="sticky bottom-2 flex items-center justify-end rounded-md border border-brand-border bg-brand-surface/95 p-3 backdrop-blur">
      <Button type="submit" disabled={pending}>
        {label}
      </Button>
    </div>
  );
}
