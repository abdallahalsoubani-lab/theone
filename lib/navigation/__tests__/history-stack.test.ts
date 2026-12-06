import { describe, expect, it } from 'vitest';

import { canGoBackInApp, nextStack } from '../history-stack';

describe('in-app history stack (P65 #1)', () => {
  it('a fresh document has no safe back', () => {
    expect(canGoBackInApp(nextStack([], '/ar/doctor/plans/1'))).toBe(false);
  });

  it('a client navigation makes back safe', () => {
    const s = nextStack(nextStack([], '/ar/doctor/plans'), '/ar/doctor/plans/1');
    expect(canGoBackInApp(s)).toBe(true);
  });

  it('returning to the entry below the top pops instead of pushing', () => {
    let s = nextStack([], '/a');
    s = nextStack(s, '/b');
    s = nextStack(s, '/a');
    expect(s).toEqual(['/a']);
    expect(canGoBackInApp(s)).toBe(false);
  });

  it('the same pathname twice (search-param change) is not a new entry', () => {
    const s = nextStack(nextStack([], '/a'), '/a');
    expect(s).toEqual(['/a']);
  });
});
