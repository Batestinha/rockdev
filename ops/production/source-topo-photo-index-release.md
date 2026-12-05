# Source-owned native photo publication: release and rollback

Scope: the native RockDev API render and provider-proof boundary, plus the
ordinary signed RockDev operator migration. No owner, RockDB, source importer,
web SDK, media gateway, Drawpile verifier, feature flag, or automatic-import
permission changes. Preserve the current signed parent release and existing
2.15.2 web/SDK outputs. This rule is not an autonomous reader promotion.

## Honest current/historical media boundaries

- Canonical public Catalog/RockDev use the owner's current composed snapshot.
  RockDev's canonical specialist snapshot joins **both** current presented
  native photos and current verified drawing revisions; a new verified
  generation must advance the native provider before the owner can refresh.
- The native current media proof route now also requires current photo
  membership (PHOTO or TOPO). An active retained original or verified old
  drawing cannot be newly attested current merely because its bytes remain.
  The independently authorized historical exact provider byte route
  deliberately does not require current membership: a previous source
  edition or frozen owner proof can reopen exact retained bytes.
- The public RockDev media route resolves an exact media digest through
  the owner using the viewer's original authority; catalog-managed bytes
  are inline, specialist native bytes issue a signed protected-gateway URL.
  The Catalog normal API authorizes the same current owner digest, then may
  copy genuine native bytes into its content-addressed media store.
- Owner-aware public detail and map panels use shared RecordView/current
  media. Native photo ordering uses the owner record's current provider
  media and verifies numbering against the current presentation.
- Native author/editor topography listings, offline workspaces, and protected
  original photo reads deliberately retain editable and historical originals.
  Their preview/line-completion claims use only the current presented
  drawing revision; absent old presentation remains not currently verified.
  No destructive archive/delete/drawing reset was added. Legacy Catalog
  projection (used without a shared climbing owner) remains unchanged; it
  does not publish canonical RockExplorer owner media.

## Stock normal validation and signed deployment sequence

1. Review the external engineer candidate and preserve the current signed
   active release and its exact rollback receipt. Before applying 421,
   prepare and stock-validate both an upgrade set (new API + compatible
   operator/421) and a separately signed **post-schema rollback set**
   (old immutable API + same compatible new operator/421; all other
   signed roles and flags unchanged). The historical complete rollback
   set is valid only before the schema cut. Use the ordinary
   RockDev backend qualification workflow on the reviewed commit/SDK pin:
   .github/workflows/backend-qualification.yml. It now exercises the
   real full schema migration sequence through 420, standalone concurrent
   prebuild, ordinary 421 migration and immutable verification; focused
   unit and disposable PostgreSQL regressions cover conflict, valid/no-op,
   populated refusal before prebuild and another ordinary writer during
   concurrent construction. No production credentials in CI.
2. Build the normal exact source-bound RockDev API and operator using
   the existing immutable base/pinned SDK and normal production build/
   signing machinery (scripts/build-production-release.mjs and
   scripts/publish-production-release.mjs). Only two role changes are
   required for this feature: ROCKDEV_API_IMAGE and ROCKDEV_OPERATOR_IMAGE.
   The full operator must include all immutable prior migration files,
   the normal runner/readiness and prebuild script; do not reuse an older
   operator image that cannot understand migration 421. Preserve unchanged
   SDK, web, Drawpile and other signed roles. A linked candidate image
   reusing existing immutable layers is acceptable only if its emitted API
   files, exact complete migration tree/operator runtime and pinned source
   commit/labels are verified against the tested candidate, then admitted
   by the stock signed validators. Do not infer dependency equivalence.
3. Stage **reviewed candidate operator** only, without starting the new API.
   In the normal production configuration compare the exact live signed
   migration ledger to every predecessor file through
   420_discovery_import_evidence_object_index.sql. The prebuild refuses an
   unknown hash, any missing predecessor, or an already recorded 421
   without the exact valid index. Never manufacture an applied migration
   or jump an older chain. The deployment validator admits the new exact
   approved target 421_source_topo_import_photo_index.sql and preserves the
   existing offline-compatibility flag and all other guards.
4. Obtain the Strongsidecar heavy-work lane and normal pressure/storage
   guard before the potentially substantial concurrent index build;
   use the signed candidate operator image, approved owner DB secret file,
   exact normal stock Compose project/config and existing operator profile.
   The commands below use the existing migrate role's immutable image,
   secret mount, network and security boundary, not a new DB user.
   Existing DB bootstrap is already complete; --no-deps prevents restarting
   unrelated roles. With the candidate signed environment reviewed but
   current API still running:

       docker compose ... --profile operator run --no-deps --rm migrate scripts/prebuild-source-topo-photo-index.ts plan
       docker compose ... --profile operator run --no-deps --rm migrate scripts/prebuild-source-topo-photo-index.ts build
       docker compose ... --profile operator run --no-deps --rm migrate scripts/prebuild-source-topo-photo-index.ts plan

   Preserve each JSON receipt. The exact case enters ABSENT -> VALID,
   or returns already VALID/no-op, with ledgerApplied false before
   admission. Build uses **CREATE INDEX CONCURRENTLY IF NOT EXISTS**
   outside a transaction with the same session advisory migration lock,
   bounded lock/statement timeout, exact intended table/column/predicate
   and PostgreSQL validity/ready/live checks. No image body reads or
   blocking CREATE INDEX against a populated production table.
5. Run the ordinary target-421 migration (stock migrate command, signed
   env ROCKDEV_MIGRATION_TARGET=421_source_topo_import_photo_index.sql).
   It checks the existing exact valid prebuild without issuing CREATE INDEX
   or acquiring a heavy write lock. A genuinely empty fresh schema may
   create the empty index inside the migration transaction; a populated
   schema without the valid prebuild refuses. Normal migration ledger
   writes its immutable SQL SHA only after validation. Then run the
   existing verify-migrations plus release-readiness; both now require
   the exact usable index as well as the ledger entry. Plan now reports
   ledgerApplied true. Confirm ordinary query plan can use the exact
   photo-ID index with a bounded candidate-photo probe; do not poll scans.
6. Only after these verified schema/readers gates and independent W
   private current/historical proof, stage the signed two-role release,
   retain current app/worker compatibility, and activate through the
   stock signed deployment path. Record actual old/new health and
   native current snapshot proof; keep all old owner deliveries and
   historical media proofs immutable. No mass re-render or direct owner
   snapshot rewrite; normal renderer rechecks places in bounded batches
   and promotes only a newly verified generation.

## Interrupted prebuild or rollback

If a concurrent command is interrupted, query the exact named index with
the operator plan. A conflicting same-name object is **not** removed.
An exact matching invalid index from an unrecorded migration is deliberately
not silently replaced. After confirming no active concurrent build and
reviewing the exact receipt, use the explicit same signed operator:

    docker compose ... --profile operator run --no-deps --rm migrate scripts/prebuild-source-topo-photo-index.ts drop-invalid

This only drops a definition-identical invalid/unrecorded index, using
DROP INDEX CONCURRENTLY IF EXISTS, never a valid or ledger-applied index.
Retain the failure and cleanup receipt; retry build in a new guarded lane.
A successful valid prebuild may remain safely if activation is postponed.

If the API release is rolled back after migration 421, keep the valid
additive index and recorded migration. Do not restore the old migration
target behind the actual ledger or run the older operator which lacks 421.
Keep the newly signed compatible operator/target (or a separately
reviewed rollback operator that recognizes identical 421); restore the prior
exact API runtime only, preserving all owner/source/presentation histories.
The earlier stale-photo public behavior remains a known product failure
until the corrected normal render/provider refresh; do not call rollback
qualification. Never manipulate the migration ledger or native generation
SQL to undo an already acquired receipt.
