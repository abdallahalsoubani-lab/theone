'use client';

import { useLocale } from 'next-intl';
import { usePathname, useRouter } from 'next/navigation';
import { useEffect } from 'react';

import { consumeBack, hasInAppHistory, recordPathname } from '@/lib/navigation/history-stack';

/**
 * P65 #1 — mounted once in the locale layout. Feeds every client-side
 * pathname change into the in-app history stack AND installs the one
 * "go back" function (`window.theoneGoBack`) that every Back / Cancel control
 * calls: back to the page the user came from when that page belongs to this
 * app session, else to `fallbackHref` (a locale-less app path).
 *
 * Why a window function instead of an imported hook: the Back controls live
 * in ~20 client forms and pages. Each new import there got DUPLICATED into
 * every shared chunk those forms land in, which cost ~20 kB on the 800 kB
 * size-limit gate. Calling one global installed here costs nothing per page.
 */
export function NavigationTracker() {
  const pathname = usePathname();
  const router = useRouter();
  const locale = useLocale();

  useEffect(() => {
    if (pathname) recordPathname(pathname);
  }, [pathname]);

  useEffect(() => {
    const goBack = (fallbackHref: string) => {
      if (hasInAppHistory()) {
        consumeBack();
        router.back();
      } else {
        router.push(`/${locale}${fallbackHref}`);
      }
    };
    window.theoneGoBack = goBack;
    // Server-rendered <BackButton> links (`a[data-theone-back]`, href already
    // locale-prefixed): same rule, client-side. Modified clicks (new tab /
    // window) are left to the browser.
    const onClick = (e: MouseEvent) => {
      if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey)
        return;
      const link = (e.target as Element | null)?.closest?.('a[data-theone-back]');
      if (!(link instanceof HTMLAnchorElement)) return;
      e.preventDefault();
      if (hasInAppHistory()) {
        consumeBack();
        router.back();
      } else {
        router.push(link.pathname + link.search);
      }
    };
    document.addEventListener('click', onClick);
    return () => document.removeEventListener('click', onClick);
  }, [router, locale]);

  return null;
}
