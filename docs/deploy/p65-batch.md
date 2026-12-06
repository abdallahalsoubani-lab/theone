# P65 batch — clinic feedback of 06/12 (4 items, one deploy)

No migration. No new dependency. size-limit 799.66 / 800 kB (baseline 797.63).

| #   | Item                                            | What shipped                                                                                                                                                                                                                              |
| --- | ----------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | Back buttons                                    | `components/navigation/BackButton.tsx` (server link, `data-theone-back`) + `NavigationTracker` (layout: in-app history stack, click interception, `window.theoneGoBack` for form Cancels). Patient-file tab in `?tab=`.                   |
| 2   | Arrival alert to therapists                     | Code was live since P62; alerts go only to clinicians WITH a phone. Admin → Users now flags clinicians without a phone and can send a test WhatsApp through the same path (`sendStaffTestWhatsappAction`, audited `STAFF_TEST_WHATSAPP`). |
| 3   | Calendar colours on mobile                      | `chipTintStyle` (colour in every status + 4px stripe), reordered palette, `ClinicianLegend`.                                                                                                                                              |
| 4   | Edit one appointment without cancelling the day | `EditPatientDayModal` → `updatePatientDayAction` → `updatePatientDay` (services.ts); loader `lib/appointments/patient-day.ts`.                                                                                                            |

## size-limit lesson (read before adding client code)

The first cut was +25 kB: a small new client import placed in many forms is
COPIED into every shared chunk those forms land in, and removing a `Link`
import from a form re-split its chunk group (+5 kB). What fixed it: the back
control is a SERVER component (plain `<a>`), the one client piece lives in
the root layout, and forms call `window.theoneGoBack` instead of importing a
hook. Bisect with `pnpm exec next build --no-lint && pnpm size-limit`.

## After deploy (owner / clinic)

- Admin → Users: every therapist/doctor marked «بلا رقم» needs a phone, then
  «إرسال واتساب تجريبي» to confirm it arrives.
