import { getTranslations, setRequestLocale } from 'next-intl/server';
import { notFound } from 'next/navigation';

import { auth } from '@/auth';
import { PlanCard } from '@/components/clinical/PlanCard';
import { BackButton } from '@/components/navigation/BackButton';
import { getPlanById } from '@/lib/clinical/plans/queries';
import { ensureCanReadPatient } from '@/lib/patients/access';
import { requirePermission } from '@/lib/rbac/guards';

export default async function TherapistPlanPage({
  params,
}: {
  params: Promise<{ locale: string; id: string }>;
}) {
  const { locale, id } = await params;
  setRequestLocale(locale);
  await requirePermission('treatment_plans.read.assigned', {});
  const t = await getTranslations('clinical.plans');
  const session = await auth();
  const plan = await getPlanById(id);
  if (!plan) notFound();
  // Care-team gate — the permission above is unscoped, so without this any
  // therapist could open any plan by id (P64 #16).
  await ensureCanReadPatient(plan.patientId);

  return (
    <section className="mx-auto max-w-4xl space-y-6 p-6">
      <header className="space-y-2">
        {/* Back to the patient file — parity with the doctor plan page (6B). */}
        {/* P65 #1 — back to the origin (plans list, dashboard, notification,
            patient file); a fresh tab falls back to the file's plan tab. */}
        <BackButton fallbackHref={`/therapist/patients/${plan.patientId}?tab=plan`} />
        <h1 className="text-2xl font-medium text-brand-navy">{t('viewPlanTitle')}</h1>
      </header>
      <PlanCard
        plan={plan}
        viewerRole={(session?.user?.role ?? 'THERAPIST') as 'THERAPIST'}
        editHref={plan.status === 'ACTIVE' ? `/therapist/plans/${plan.id}/edit` : undefined}
      />
    </section>
  );
}
