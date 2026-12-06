/**
 * In-app history model for the shared Back button (P65 #1 — «زر الرجوع ما
 * بيرجع للصفحة السابقة»).
 *
 * `router.back()` is only safe when the previous browser entry is a page of
 * THIS app loaded in THIS document. It is not after a fresh tab, a pasted
 * link, a reload, or a hard navigation (Act-As / Exit use
 * `window.location.assign`): back then leaves the app, or lands on a page
 * the middleware bounces to the role home. Neither `history.length` nor
 * `document.referrer` can tell those cases apart.
 *
 * So the app keeps its own stack of pathnames, in module memory: a full
 * document load starts it empty, which is exactly the "no safe back" case.
 * Only the pathname is tracked — `?date=` / `?tab=` / filter changes are
 * `replace`-style and never add a browser entry.
 *
 * Pure (no DOM) so the push / pop rules are unit-testable.
 */
export function nextStack(stack: readonly string[], pathname: string): string[] {
  if (stack[stack.length - 1] === pathname) return [...stack];
  // Arriving on the entry just below the top = the user went back.
  if (stack.length >= 2 && stack[stack.length - 2] === pathname) return stack.slice(0, -1);
  return [...stack, pathname];
}

/** True when the browser's previous entry is a page this document rendered. */
export function canGoBackInApp(stack: readonly string[]): boolean {
  return stack.length >= 2;
}

let stack: string[] = [];

export function recordPathname(pathname: string): void {
  stack = nextStack(stack, pathname);
}

export function hasInAppHistory(): boolean {
  return canGoBackInApp(stack);
}

/** Called right before `router.back()`, so a double tap can't skip two pages. */
export function consumeBack(): void {
  stack = stack.slice(0, -1);
}

declare global {
  interface Window {
    /** Installed by `NavigationTracker` (P65 #1) — see there. */
    theoneGoBack?: (fallbackHref: string) => void;
  }
}
