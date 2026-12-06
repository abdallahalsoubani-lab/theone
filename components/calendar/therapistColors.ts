import { createContext, useContext } from 'react';

/**
 * Per-clinician calendar colours (P64 #7 — «لون مختلف لكل معالج»).
 *
 * The old scheme hashed the therapist id onto 6 tints, so two clinicians
 * could (and with 10 staff, must) share a colour. Now every active clinician
 * gets their OWN tint, assigned automatically by rank: ids sorted ascending.
 * Ids are cuids — time-ordered — so a newly added clinician lands at the end
 * and everyone else keeps their colour. 12 tints cover the clinic's staff
 * without repeats; beyond 12 the palette wraps (still deterministic).
 *
 * Each entry is a soft-fill / strong-border pair readable behind the navy
 * event text. Data-viz coloration (not a brand token) — it sits next to the
 * brand palette without replacing it.
 */
export interface TherapistTint {
  bg: string;
  border: string;
  swatch: string;
}

// Order matters: clinicians get tints by rank, so neighbouring entries are
// deliberately far apart on the colour wheel (P65 #3 — the first three used
// to be blue / cyan / teal, which read as one colour on a phone). The fill is
// strong enough to tell apart at chip size; the solid `swatch` also paints a
// thick inline-start stripe on every chip (see `chipTintStyle`).
export const THERAPIST_TINTS: ReadonlyArray<TherapistTint> = [
  { bg: 'rgba(37, 99, 235, 0.20)', border: 'rgba(37, 99, 235, 0.60)', swatch: '#2563eb' }, // blue
  { bg: 'rgba(217, 119, 6, 0.22)', border: 'rgba(217, 119, 6, 0.65)', swatch: '#d97706' }, // amber
  { bg: 'rgba(5, 150, 105, 0.20)', border: 'rgba(5, 150, 105, 0.60)', swatch: '#059669' }, // emerald
  { bg: 'rgba(219, 39, 119, 0.18)', border: 'rgba(219, 39, 119, 0.60)', swatch: '#db2777' }, // pink
  { bg: 'rgba(124, 58, 237, 0.18)', border: 'rgba(124, 58, 237, 0.60)', swatch: '#7c3aed' }, // violet
  { bg: 'rgba(8, 145, 178, 0.20)', border: 'rgba(8, 145, 178, 0.60)', swatch: '#0891b2' }, // cyan
  { bg: 'rgba(220, 38, 38, 0.16)', border: 'rgba(220, 38, 38, 0.55)', swatch: '#dc2626' }, // red
  { bg: 'rgba(101, 163, 13, 0.22)', border: 'rgba(101, 163, 13, 0.65)', swatch: '#65a30d' }, // lime
  { bg: 'rgba(30, 58, 138, 0.20)', border: 'rgba(30, 58, 138, 0.60)', swatch: '#1e3a8a' }, // navy
  { bg: 'rgba(234, 88, 12, 0.20)', border: 'rgba(234, 88, 12, 0.60)', swatch: '#ea580c' }, // orange
  { bg: 'rgba(192, 38, 211, 0.18)', border: 'rgba(192, 38, 211, 0.60)', swatch: '#c026d3' }, // fuchsia
  { bg: 'rgba(15, 118, 110, 0.20)', border: 'rgba(15, 118, 110, 0.60)', swatch: '#0f766e' }, // teal
];

/** Neutral tint for the synthetic lanes (stretching / other) — never a clinician colour. */
export const NEUTRAL_TINT: TherapistTint = {
  bg: 'rgba(71, 85, 105, 0.10)',
  border: 'rgba(71, 85, 105, 0.45)',
  swatch: '#475569',
};

/** id → tint, one distinct tint per id (rank order, see header). */
export function assignTherapistTints(ids: Iterable<string>): Map<string, TherapistTint> {
  const sorted = [...new Set(ids)].sort();
  return new Map(sorted.map((id, i) => [id, THERAPIST_TINTS[i % THERAPIST_TINTS.length]!]));
}

/** Fallback for an id outside the assignment (e.g. a since-deactivated clinician). */
function hashTint(id: string): TherapistTint {
  let hash = 0;
  for (let i = 0; i < id.length; i++) hash = (hash * 31 + id.charCodeAt(i)) | 0;
  return THERAPIST_TINTS[Math.abs(hash) % THERAPIST_TINTS.length]!;
}

export function resolveTint(
  tints: Map<string, TherapistTint>,
  id: string,
  isSynthetic: (id: string) => boolean,
): TherapistTint {
  if (isSynthetic(id)) return NEUTRAL_TINT;
  return tints.get(id) ?? hashTint(id);
}

/**
 * Inline style for one calendar chip (P65 #3 — «الألوان مش واضحة ع الموبايل»).
 *
 * The clinician colour now survives EVERY status: it used to apply only to
 * SCHEDULED / CONFIRMED, so once a session started (teal) or finished (grey)
 * the day lost its colours. Status is carried by the `rbc-event-status-*`
 * class instead (outline / fade / red wash in calendar.css), never by
 * replacing the clinician colour. The thick inline-start stripe in the solid
 * swatch is what keeps clinicians apart on a phone, where the dot is hidden.
 * NO_SHOW keeps its red wash (an alarm, not a clinician cue) but still
 * carries the clinician stripe.
 */
export function chipTintStyle(
  tint: TherapistTint,
  status: string | null | undefined,
): { backgroundColor?: string; borderColor?: string; borderInlineStart: string } {
  const stripe = `4px solid ${tint.swatch}`;
  if (status === 'NO_SHOW') return { borderInlineStart: stripe };
  return { backgroundColor: tint.bg, borderColor: tint.border, borderInlineStart: stripe };
}

export const TherapistTintContext = createContext<(id: string) => TherapistTint>(hashTint);

export function useTherapistTint(): (id: string) => TherapistTint {
  return useContext(TherapistTintContext);
}
