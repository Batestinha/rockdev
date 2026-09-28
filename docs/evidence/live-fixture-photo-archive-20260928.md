# Archive a completed photo capture fixture — 2026-09-28

The outside-area field-photo cohort fixture has a protected photo and no
problem. The existing archive mode deliberately requires an archived problem.
An explicit photo-without-problems mode now requires zero total problems,
including archived problems, across all of its photos. All other exact
identity and evidence checks remain. Its plan and immutable receipt bind the
mode and count; replay with another mode is rejected. Ordinary plan and
receipt fields remain unchanged, with no migration.

The isolated PostGIS test applied all 228 migrations and passed ordinary
archive actor, changed-plan, replay, retention and immutable-receipt checks.
It rejected the photo mode for a fixture with an archived problem and rejected
the default mode for a photo capture without problems. The explicit photo
mode archived its fixture, retained its photo, returned the original receipt
on replay, and rejected replay under the default mode. Script type checking
and browser helper syntax checking passed.

The first isolated setup lacked the runtime operator database role and its
migration stopped at 030. Those failed logs remain. The standard isolated
runtime roles were prepared, then migration and integration succeeded. No
production SQL writes or migrations were used for this check.

The updated operator has not been deployed or used on cohort fixtures yet.
Cleanup awaits the remaining field browser qualification.

| Evidence | SHA-256 |
| --- | --- |
| `photo-fixture-archive-test.migrations-r2.log` | `a6c8ec7eb121f670e5ed1c715bbf7e7739bcfcc28c09ca5910513dc051ba08be` |
| `photo-fixture-archive-test.integration-r2.log` | `2d1073b640bcdd9defe081c03cb0355cb409475b1f01f8a12f7e665640e46d8d` |
| `photo-fixture-archive-test.typecheck.log` | `c29ccce5807742de9470faa0aed878f98f834c67d8c2cad7c23c530fd78c6685` |
