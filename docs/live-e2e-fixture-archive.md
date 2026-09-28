# Archive a completed live Rockdev E2E place

The live browser suite creates a labeled direct Boulder with protected photos,
Drawpile drawings, and audit receipts. The ordinary "delete mistaken place"
action correctly refuses it because the media must be retained. After the
Chromium, Firefox, and mobile gates finish, archive the test problem through
the public app. Then run `scripts/live-e2e-fixture-stage.mjs` with the private
cohort directory, contributor role, Boulder ID, browser, and new evidence
directory. It completes the public Platform login and stage transition to
`BUSTED`, then refreshes and confirms the stage and standalone placement.
Confirm its active problem count is zero and record its current revision.

For a fixture with several test problems, pass `--archive-problems true` and
`--name` with its exact labeled name to
archive each active problem through the public app before the stage transition.
The browser checks the exact labeled Boulder, records each lifecycle
receipt, and stops after at most 50 problems. Complete the field journeys before
using this cleanup option. Its ordinary Busted transition removes automatic
group membership; the browser verifies the resulting standalone placement
before the signed operator runs.

Migration `219_live_e2e_fixture_archive_receipts.sql` adds an immutable Rockdev
archive receipt. Deploy it only through the signed source-bound operator image.
The image-only command `scripts/archive-live-e2e-fixture.ts` accepts `plan` and
`apply`. Both require the exact cohort UUID, Boulder UUID, creating Platform
subject UUID, labeled name, and aggregate revision. `apply` also requires the
SHA-256 printed by `plan`. Use the production `migrate` one-shot service with
its signed operator image and owner database secret, overriding only its
command. Keep the arguments and plan output in the private operator record.

The command rejects any place that is not the exact direct `Rockdev E2E` record
created by that subject, a BUSTED v2 Boulder, or already revision-matched. It
also requires at least one retained protected photo and archived problem, no
active problem or field/Drawpile editor lease, and no promotion or Catalog
submission. It archives the Boulder without deleting the photo, drawing,
Mergin, or audit records and commits the immutable receipt in the same
transaction. It does not read the Platform database. A replay returns only the
receipt for the same exact cohort and actor.

After `apply`, check the archived place in Browse using an authenticated live
session, refresh, and confirm its media and drawing receipts remain available
through the archived view. Only then retire the machine test cohort through
Platform's unattended E2E host runner. If any precondition fails, keep the
fixture active for diagnosis; do not use direct SQL to bypass the procedure.

Use `scripts/live-e2e-fixture-stage.mjs --verify-archived true --name LABEL`
with the same exact place, contributor, credentials and new evidence directory
for that readback. It checks the retained standalone stage through place details,
selects Archived in Browse, opens the exact row's media, and decodes its protected
preview. The detail contract retains the Busted stage; Browse reports the separate
archive state. This verification mode does not transition or restore the fixture.

## Field photo captures without problems

A geotagged offline photo capture can legitimately create a labeled Boulder
without a problem. For that fixture, pass the explicit
`--evidence-kind PHOTO_WITHOUT_PROBLEMS` to both `plan` and `apply`.
The tool counts all problem records across its protected photos, including
archived records, and requires that count to be zero. The ordinary mode still
requires an archived problem. Both modes retain the exact creator, cohort,
label, revision, BUSTED stage, photo, lease, promotion, and submission checks.

The explicit mode and zero count are bound into its plan hash and immutable
receipt. Receipt replay requires the same evidence kind. Existing ordinary
plans and receipt hashes retain their contract and fields. No migration is
needed. Deploy the updated operator image through the coordinated procedure
before using this mode; do not use SQL to bypass it.
