import { getTranslations, setRequestLocale } from 'next-intl/server';
import { notFound } from 'next/navigation';

import { auth } from '@/auth';
import { PlanCard } from '@/components/clinical/PlanCard';
import { BackButton } from '@/components/navigation/BackButton';
import { getPlanById } from '@/lib/clinical/plans/queries';
import { requirePermission } from '@/lib/rbac/guards';

export default async function DoctorPlanPage({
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

  return (
    <section className="mx-auto max-w-4xl space-y-6 p-6">
      <header className="space-y-2">
        {/* Back to the patient file — after marking a plan complete the card
            has no actions, so this is the way out (Fix 6B item 6). */}
        {/* P65 #1 — back to the origin (plans list, dashboard, notification,
            patient file); a fresh tab falls back to the file's plan tab. */}
        <BackButton fallbackHref={`/doctor/patients/${plan.patientId}?tab=plan`} />
        <h1 className="text-2xl font-medium text-brand-navy">{t('viewPlanTitle')}</h1>
      </header>
      <PlanCard
        plan={plan}
        viewerRole={(session?.user?.role ?? 'DOCTOR') as 'DOCTOR'}
        editHref={plan.status === 'ACTIVE' ? `/doctor/plans/${plan.id}/edit` : undefined}
      />
    </section>
  );
}
