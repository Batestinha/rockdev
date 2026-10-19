# Shared approach rollout

## Approach effort, difficulty and exposure

Approach cards show path distance, estimated total ascent and descent, and the
highest known SAC grade. Rockdev-authored physical sections retain the same
`sac_scale` vocabulary as imported OSM sections. The details show distance in
each grade and explicitly ungraded distance; a short difficult section is never
averaged away. Follow sections resolve their retained network manifest and shard
hashes. Missing, inconsistent or unavailable evidence stays ungraded.

Elevation follows the actual retained polyline, including intermediate rises and
descents. The browser samples unexaggerated Terrarium heights from a covering DTM whose rights allow analysis,
preferring analytical terrain and identifying display-terrain estimates. Samples
use at least 10 m spacing or the source's native resolution, at most 2,048 points
and 128 terrain tiles, with a three-sample median and a 3 m noise threshold.
Source version, archive digest, vertical datum, spacing and coverage remain
visible in the details. Invalid tiles, footprint holes, unavailable offline
terrain or any missing height withhold both whole-path totals. These values are
estimates; they do not become authored observations or stored climbing facts.

Exposure is an explicit human observation (`LOW`, `MODERATE`, `HIGH`, or unknown),
independent of SAC. Saving it requires review of the complete path and binds the
observation to its geometry revision, actor and time. Changes to shared geometry
leave the observation visible but needing review. A notes-only edit does not
reconfirm exposure or older steepness/safety ratings. Editors retain the revision
they opened, so a concurrent path change cannot silently confirm a newer route.
Offline edits use the same model, conflict checks and replay receipts.

The optional observation is retained in Rockdev working records and immutable
component revisions. Historical payloads are not rewritten and existing safety
ratings are not converted. It is not added to the independently versioned RockDB
Catalog proposal contract: that projection still emits only its existing fields.
Deploy matching API and web builds together; old strict clients do not understand
new observation fields. This branch does not deploy a release or modify migrations.

`npm run test:approach-metrics` covers the shared model, terrain PNG sampling,
offline projection/recovery, current place filters and browser behavior at mobile
and desktop sizes in both themes. The browser reads a real, synthetic PMTiles
hill through the ordinary range transport and verifies totals become unknown
when its middle contains nodata. `scripts/tests/path-network-postgres.ts` covers
persisted exposure, replay, stale revisions and shared SAC changes. The backend
qualification gate runs both commands; see [backend qualification](backend-qualification.md).

## Connected path editor (migrations 326–327)

The **Approach Paths & Trails** surface hosts trail drawing, sector approach
paths and OSM review. Names are optional. Each physical section has stable
junction nodes and its own tags and difficulty; approaches retain ordered
references to those sections. Joining between vertices inserts an explicit
junction on the selected path. Splitting a section or editing its facts updates
saved users atomically and appends their history. Unknown legacy references
require repair instead of moving an approach entry silently.

New or geometrically edited approaches must end on the owning sector border.
Parking attachment is optional; an attached approach starts at the exact parking
location. Older off-border paths remain readable with a repair indicator. A
sector boundary change is flagged for review instead of moving saved geometry.

Deploy the Platform operation catalogue before the RockDev API/web/operator and
`327_automatic_path_names.sql`. Current transports are trails v3, access v5,
offline workspace v17 and batches v14. Retained v15 workspace and v12 journal
envelopes are unchanged; older direct authoring writes return an upgrade
response before mutating connected records. Complete shared sections are included
in new offline downloads.

The OSM contribution bundle reviews connected ways, shared nodes and affected
hiking relations together. Exact upstream versions, tags, source permissions and
approval hashes bind publication. Uncertain uploads are reconciled before any
new attempt. Complex relations can be handed to an external editor using the
retained public geometry or exact `.osc` review. Production uploads remain
disabled until sandbox acceptance; machine test accounts receive no curator
or OSM publication permissions.

Weekly OSM publication stages matches against the same PBF used by the selected
approach network. Only a verified match in an active, successfully published
dataset suppresses the duplicate RockDev section. Local edits after publication,
missing ways, changed geometry/tags and rolled-back datasets retain the RockDev
representation. Promotion never removes section identities or approach geometry.

Validate with `scripts/tests/path-network-postgres.ts`, the path-network contract
tests and `ROCKDEV_TEST_AUTHORED_TRAILS=1` production-bundle browser checks. Then
use the documented Platform machine-account launcher for live browser acceptance.
Retain the preceding signed releases and a narrow schema/data backup. After
connected edits exist, recovery requires a compatible editor; never rewrite
historical receipts to make an older editor accept them.

The coordinated entry-free contracts are workspace 14, sync 11, map pack 10,
Rockdev access 3, Catalog proposal/capabilities 6, Catalog access feature 5 and
Sector access 5. Map-pack v9 remains bound to the historical workspace 13
shape; older snapshots, packs and journals remain immutable. Historical map
packs never mount routing files.

## Gates

1. Verify the Platform operation inventory and deploy RockDB migrations through
   `027_entry_free_shared_access.sql`. Keep publication receipts and previous
   images. Verify Catalog v6 capabilities, Sector-access v5 reads and a curator
   round trip before switching Rockdev authoring.
2. Deploy RockDev migrations through
   `267_map_pack_v10_entry_free_workspace.sql` and the matching APIs and
   workers. Keep shared authoring disabled while checking
   migrations, authorizations, topo verification and immutable images.
3. Build the original-node OSM export using the reviewed digest-pinned
   geospatial image, including Pyosmium 4.3.1. Run
   `scripts/build-approach-network.ts` in the operator image with the absolute
   export root, map store root and reviewed PBF SHA-256. Trail rendering remains
   independent of these authoring artifacts.
   National network storage is bounded at 8 GiB and 20,000 shards. Each shard
   remains bounded at 16 MiB and registration reads one shard at a time. The
   original-node mainland/island export exceeds the former 2 GiB total limit;
   browser search and per-shard memory limits remain unchanged.
4. Review a registration operation matching
   `ApproachNetworkRegistrationSchema`. It identifies the source commit/tree,
   manifest, build receipt and PBF digests. Keep `activateSharedApproaches` false
   for initial registration. Use the existing production Compose file plus
   `ops/production/compose.approach-network.yaml`, the digest-pinned operator
   image, reviewed operation file and its SHA-256. The container reads the owner
   credential privately and verifies every shard before registration.
5. Complete fresh and upgrade PostGIS checks, workspace v14/sync v11/map-pack
   v10 plus retained workspace v13/sync v10/map-pack v9 compatibility,
   authorization, network, saved approach and publication checks. Retain the
   actual compatibility receipt. A new explicit registration operation can set
   `selectForAuthoring` and `activateSharedApproaches` true with that receipt's
   SHA-256 and the exact previous network release. Activation converts legacy
   writes made since migration and fences further legacy writes atomically.
   Deploy the matching PWA with `VITE_ROCKDEV_SHARED_APPROACHES_ENABLED=true`
   and the API with `ROCKDEV_OFFLINE_SYNC_V10_ENABLED=true`. Confirm new
   publication snapshots use Rockdev promotion v6 and RockDB proposal v6;
   Rockdev promotion v5 writes must return `upgrade_required`.
6. Production builds require `VITE_ROCKDEV_DRAWPILE_MODAL_ENABLED=true`; the
   release verifier also rejects compiled new-tab launch behavior, and deployment
   validation requires the matching web image label. Verify parent/frame/SW
   isolation, exact authentication origins, Google 3D, MapLibre, protected media,
   workers and PWA checks pass. Verify real native readiness and disconnection.
7. Restart the complete general RockDev E2E run against the final integrated
   release. Previous E2E runs are historical evidence, not final acceptance.

## Retained history

Valid Sector routes retain their native identity and exact saved coordinates.
Boulder routes remain visible as historical records. Explicit Sector
reassignment retains the original parking and vertices, appends Free endpoint
connectors when needed, and records the source digest and original mutation.
Authored characteristics require review for the reassigned path.

Converted approaches keep their original globally unique Catalog binding and
its legacy namespace. Acknowledged retirement proposals disappear from new
publication reviews. Historical Catalog ratings with missing observation
metadata expose that absence; new proposals require authored evidence.

## Rollback

Retain previous digest-qualified images and every referenced network release.
Disable shared-approach authoring before restoring a compatible release. Keep
v10 journals and their original receipts encrypted for explicit reviewed v11
recovery; do not rewrite them as v9 or remove their pinned network artifacts.
Applied database migrations, accepted identities and retired records remain
retained.

Blank approach and parking names receive a retained sector label and per-kind number; blank trail names use the nearest active Gazetteer locality within 50 km. Numbers are allocated transactionally, survive name clearing, and are never recycled. Existing explicit names and immutable receipts are preserved. Offline parking drafts display “Parking pending sync” until the server allocates their final name. Generated names are RockDev labels only; OSM `name` still requires separately verified real-world name evidence. Approach and parking labels render in MapLibre, Cesium and Google 3D.

Retiring a trail removes its sections from nearby join choices only when no live trail or approach still uses them. Historical heads and immutable revisions remain readable; unowned OSM imports remain reusable.

Draft restoration is fenced by the current edit generation. Discard invalidates pending restore/autosave reads and queues the encrypted tombstone after pending writes. Run `node scripts/tests/trail-draft-race-browser.mjs ABSOLUTE_OUTPUT_DIRECTORY` for the delayed-read browser regression; the compiled workspace test also reloads and unlocks after discard.

Discard also waits for the encrypted tombstone to commit before removing the drawing from the UI. Immediate reload after the editor clears must retain that deletion; a slow storage write must keep the drawing and confirmation visible until completion.
