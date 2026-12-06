import { getLocale, getTranslations } from 'next-intl/server';
import type { ReactNode } from 'react';

/**
 * The ONE back control (P65 #1 — «زر الرجوع ما بيرجع للصفحة السابقة»).
 *
 * A SERVER component rendering a real link to `fallbackHref` (a role-correct,
 * locale-less app path such as `/doctor/patients/{id}?tab=plan`) marked with
 * `data-theone-back`. `NavigationTracker` (locale layout) intercepts clicks on
 * that marker: when the previous page belongs to this app session it goes
 * BACK to it (list filters, calendar date, the tab the user left all
 * survive); otherwise — new tab, pasted link, reload, after Act-As — it
 * follows the link. Without JS it is still a working link; ctrl/⌘-click
 * still opens a new tab.
 *
 * Why not a client component: it sits on ~15 pages, and every client import
 * there was copied into the shared chunks the 800 kB size-limit counts.
 */
export async function BackButton({
  fallbackHref,
  children,
}: {
  fallbackHref: string;
  children?: ReactNode;
}) {
  const [locale, t] = await Promise.all([getLocale(), getTranslations('common')]);
  return (
    <a
      href={`/${locale}${fallbackHref}`}
      data-theone-back=""
      className="inline-flex items-center gap-1 text-sm text-brand-cyan hover:underline"
    >
      <svg
        aria-hidden="true"
        viewBox="0 0 24 24"
        className="size-4 rtl:-scale-x-100"
        fill="none"
        stroke="currentColor"
        strokeWidth="2"
        strokeLinecap="round"
        strokeLinejoin="round"
      >
        <path d="m12 19-7-7 7-7M19 12H5" />
      </svg>
      {children ?? t('back')}
    </a>
  );
}
