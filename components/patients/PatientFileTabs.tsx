'use client';

import {
  Activity,
  Baby,
  Calendar,
  ClipboardList,
  FileText,
  FolderOpen,
  Home,
  Stethoscope,
  User,
} from 'lucide-react';
import { useLocale, useTranslations } from 'next-intl';
import { useSearchParams } from 'next/navigation';
import { useState, type ReactNode } from 'react';

import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';

const TAB_KEYS = [
  'profile',
  'intake',
  'appointments',
  'plan',
  'notes',
  'home',
  'pediatric',
  'documents',
  'timeline',
  'activity',
] as const;
type TabKey = (typeof TAB_KEYS)[number];

function isTabKey(v: string | null): v is TabKey {
  return v !== null && (TAB_KEYS as readonly string[]).includes(v);
}

interface Props {
  defaultTab?: TabKey;
  profile: ReactNode;
  intake: ReactNode;
  activity: ReactNode;
  /** Appointments tab content (Prompt 33 — NI-2). Falls back to the placeholder if omitted. */
  appointments?: ReactNode;
  /** Treatment-plan tab content (Prompt 9). Falls back to the placeholder if omitted. */
  plan?: ReactNode;
  /** Session-notes tab content (Prompt 9). Falls back to the placeholder if omitted. */
  notes?: ReactNode;
  /** Clinical timeline (Prompt 9). Falls back to the placeholder if omitted. */
  timeline?: ReactNode;
  /** Home program (Prompt 10). Falls back to the placeholder if omitted. */
  homeProgram?: ReactNode;
  /** Pediatric assessment (Prompt 21). Shown only when the viewer can read it. */
  pediatric?: ReactNode;
  /** Documents + reports (Prompt 22). Shown only for staff viewers. */
  documents?: ReactNode;
}

export function PatientFileTabs({
  defaultTab = 'profile',
  profile,
  intake,
  activity,
  appointments,
  plan,
  notes,
  timeline,
  homeProgram,
  pediatric,
  documents,
}: Props) {
  const t = useTranslations('patients.file');
  const locale = useLocale();
  // P65 #1 — the open tab lives in `?tab=` so every "back to the patient
  // file" (and the browser's own Back) returns to the tab the user left
  // instead of always opening Profile. `history.replaceState` updates the
  // URL without a server round-trip or a new history entry (Next ≥14.1
  // keeps useSearchParams in sync with it).
  const searchParams = useSearchParams();
  const fromUrl = searchParams.get('tab');
  const [tab, setTab] = useState<TabKey>(isTabKey(fromUrl) ? fromUrl : defaultTab);
  const changeTab = (next: string) => {
    if (!isTabKey(next)) return;
    setTab(next);
    const url = new URL(window.location.href);
    url.searchParams.set('tab', next);
    window.history.replaceState(window.history.state, '', url);
  };
  // A `?tab=` for a tab this viewer doesn't get (pediatric / documents are
  // conditional) would render an empty panel — show Profile instead.
  const shown: TabKey =
    (tab === 'pediatric' && !pediatric) || (tab === 'documents' && !documents) ? 'profile' : tab;

  return (
    // `dir` is required on the Radix root: Radix does not read the DOM's
    // html[dir] attribute, so without it roving focus (ArrowLeft/ArrowRight
    // across the tab strip) stays LTR on /ar even though the CSS flow is
    // already RTL (QA Prompt-22 §7.6). Shared by all staff roles' patient
    // files, so one prop covers Secretary/Doctor/Therapist tab sets.
    <Tabs value={shown} onValueChange={changeTab} dir={locale === 'ar' ? 'rtl' : 'ltr'}>
      {/* `wrap` = real flex + flex-wrap + auto height on the base TabsList,
          so the ~10 tabs flow onto multiple rows instead of overflowing/
          overlapping inside the default 40px inline row. Logical
          justify-start keeps both LTR and RTL correct. QA retest #10,
          Prompt-22 §7.5. */}
      <TabsList wrap>
        <TabsTrigger value="profile">
          <User className="me-2 size-4" />
          {t('tabProfile')}
        </TabsTrigger>
        <TabsTrigger value="intake">
          <ClipboardList className="me-2 size-4" />
          {t('tabIntake')}
        </TabsTrigger>
        <TabsTrigger value="appointments">
          <Calendar className="me-2 size-4" />
          {t('tabAppointments')}
        </TabsTrigger>
        <TabsTrigger value="plan">
          <Stethoscope className="me-2 size-4" />
          {t('tabTreatmentPlan')}
        </TabsTrigger>
        <TabsTrigger value="notes">
          <FileText className="me-2 size-4" />
          {t('tabSessionNotes')}
        </TabsTrigger>
        <TabsTrigger value="home">
          <Home className="me-2 size-4" />
          {t('tabHomeProgram')}
        </TabsTrigger>
        {pediatric ? (
          <TabsTrigger value="pediatric">
            <Baby className="me-2 size-4" />
            {t('tabPediatric')}
          </TabsTrigger>
        ) : null}
        {documents ? (
          <TabsTrigger value="documents">
            <FolderOpen className="me-2 size-4" />
            {t('tabDocuments')}
          </TabsTrigger>
        ) : null}
        <TabsTrigger value="timeline">
          <Activity className="me-2 size-4" />
          {t('tabTimeline')}
        </TabsTrigger>
        <TabsTrigger value="activity">
          <Activity className="me-2 size-4" />
          {t('tabActivity')}
        </TabsTrigger>
      </TabsList>

      <TabsContent value="profile">{profile}</TabsContent>
      <TabsContent value="intake">{intake}</TabsContent>

      <TabsContent value="appointments">
        {appointments ?? (
          <Placeholder
            icon={<Calendar className="size-6" />}
            message={t('placeholderAppointments')}
          />
        )}
      </TabsContent>
      <TabsContent value="plan">
        {plan ?? (
          <Placeholder
            icon={<Stethoscope className="size-6" />}
            message={t('placeholderTreatmentPlan')}
          />
        )}
      </TabsContent>
      <TabsContent value="notes">
        {notes ?? (
          <Placeholder
            icon={<FileText className="size-6" />}
            message={t('placeholderSessionNotes')}
          />
        )}
      </TabsContent>
      <TabsContent value="home">
        {homeProgram ?? (
          <Placeholder icon={<Home className="size-6" />} message={t('placeholderHomeProgram')} />
        )}
      </TabsContent>
      {pediatric ? <TabsContent value="pediatric">{pediatric}</TabsContent> : null}
      {documents ? <TabsContent value="documents">{documents}</TabsContent> : null}
      <TabsContent value="timeline">
        {timeline ?? (
          <Placeholder icon={<Activity className="size-6" />} message={t('placeholderTimeline')} />
        )}
      </TabsContent>

      <TabsContent value="activity">{activity}</TabsContent>
    </Tabs>
  );
}

function Placeholder({ icon, message }: { icon: ReactNode; message: string }) {
  return (
    <div className="flex flex-col items-center gap-3 rounded-md border border-dashed border-brand-border bg-brand-bg p-12 text-center text-brand-textMuted">
      {icon}
      <p className="text-sm">{message}</p>
    </div>
  );
}
