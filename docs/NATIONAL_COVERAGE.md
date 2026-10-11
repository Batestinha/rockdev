# National coverage implementation

This is the historical national-coverage delivery record. The current discovery release,
its replacements and verification requirements are documented in
[the discovery plan](plans/boulder-discovery.md) and
[the current release procedure](../ops/discovery/README.md).

The working branch is `feat/national-coverage`, based on the exact production
commit `f3d65e2a73c9d8d523beece7490dc844707e9ef5`.

The approved scope is mainland Portugal, Madeira (including Selvagens) and the Azores. Place
hierarchies are optional groupings, never acquisition or processing boundaries.
Official orthophotography is delivered as one coverage-aware mosaic with local
caching. Source rights, acquisition dates, horizontal and vertical references,
resolution and availability remain visible. Copernicus GLO-30 is a visualization
DSM, not LiDAR or an input to the fine terrain detector.

National detection uses stable 2 km metric cells with processing halos,
source/profile/algorithm digests, resumable work and deterministic ownership.
The output is reviewable candidates; saving a place remains a human action.
Existing field evidence requirements and model quality gates remain in force.
Processing rotates between eligible territories, honors explicit priority and
ages queued work. It retains the existing single-heavy-job host admission.

Default storage budgets are 128 GiB for evictable tiles, 512 GiB for managed
geodata and a 20% free bulk-storage reserve. Evidence and active inputs are
pinned. Online browsing and selected offline packs do not require any places.
Historical contracts and snapshots remain readable; deployed SQL is append-only.

## Outdoor display and navigation release

The outdoor display source is an immutable OSM PMTiles archive with its own
versioned feature contract. Catalog v5 selects that archive for detailed ways,
land cover, water, infrastructure, boundaries and POIs; Protomaps supplies general
geographic context. Renderers suppress overlapping legacy detail. Catalog v4 and
existing offline packs retain their original readers. Existing DGT terrain and
100/50/10 m contours remain the elevation sources; island elevation acquisition is
outside this release. Aerial imagery remains the initial view. Plain omits
contours, hillshade and textures while retaining shared ways and POIs.

Ferrostar controls foreground guidance, with route previews, progress, arrival,
location-quality handling and rerouting. The private Valhalla service computes
online walking, cycling and car routes. RouteWasm computes routes and reroutes in
a browser worker from the separately verified OPFS graph. Native Valhalla 3.9.1
graph tiles are qualified against the pinned RouteWasm 4.0.0 engine on Chrome and
Firefox. No display geometry is used as a routable graph or analytical input.
Background guidance pauses when the page is hidden; the interface tells users to
keep Rockdev visible and waits for a fresh location before resuming.

Map-pack v12 optionally includes the complete Portugal navigation graph so routes
can cross the selected display extent. Its download size is shown before request.
This release uses approximately 579 MB for that graph, including all hierarchy
levels and mainland, Madeira and Azores coverage. Runtime and graph hashes, version,
coverage and byte inventory are bound by the pack and deployment-v6 contracts.
Partial or corrupt downloads do not become ready. Legacy packs remain usable with
their available data and show whether navigation data is present.

POI preferences use authenticated `/v4/rockdev/map-preferences` GET/PATCH requests.
Each actor's category mutations queue locally and are acknowledged independently;
retries cannot replay an old choice over newer accepted changes. Nature is the
initial category, including natural springs and viewpoints. Services are opt-in,
and an intentionally empty selection remains empty. New packs contain every POI
category. All original symbols, textures, fonts and legend resources are available
offline. Renderer classification, SAC colors and pictograms share one contract;
Google's native line API uses solid lines and exposes the complete mapped tags on
selection.

Build display and routing outputs independently with `extract-outdoor-features.py`,
`build-outdoor-display.ts` and `build-navigation-bundle.ts`. Bind their separate
receipts to one OSM snapshot using `prepare-outdoor-deployment.ts`; keep all previous
archives and retired routing receipts. `prepare-navigation-image.ts` verifies the
same bundle and reproduces the bounded native configuration. A full v6 release
build requires `--navigation-config` pointing to the original receipt-bound native
configuration. Apply append-only migrations 277 and 278,
then publish the image-only API, web, map-pack worker, operator, acquisition and
navigation images through the signed host release system. The host's navigation
allowlist transition precedes the application cutover. Preserve the previous signed
release, catalog, manifest, runtime configuration and generated security overlay;
rollback restores that matching set before the previous application is reloaded.
Run host builds through `topomare-guarded-build` with the expected growth reservation.

Qualification covers real offline/cold-start route generation and rerouting on a
Pixel 7a and Galaxy S9 in Chrome and Firefox, plus recorded location playback for
guidance. It does not represent a live walking GPS or background-navigation test.
Renderer fixtures exercise camera retention, picking, decluttering and existing
decode budgets; real archive views cover Arrábida, Sintra, Lisbon, Estrela and islands
at overview/close scales with vector and aerial backgrounds.

## Execution record

- Local branch `feat/national-coverage` is based on the exact production head.
  Remote history was incomplete, so a shallow checkout was used.
- Dispatcher probe and API image packaging fixed; focused regression passes.
- Map catalog v4, coverage metadata/control API and panel, unified orthophoto
  delivery, bounded LRU cache, WMS axis handling and reprojection implemented.
  Mosaic/provider fixtures and catalog loader tests pass (11 tests).
- Copernicus terrain build finished: 11,277 tiles, 443,657,218 bytes, SHA-256
  `498ca647449762f20e6b8948af187be0e573eb68dd6e5236b24d391cb720a998`.
  Receipt and inputs retained outside Git in `rockdev-national-artifacts/terrain`.
- Portugal OSM snapshot `2026-09-12T20:21:58Z` exported into 236 bounded shards,
  1,572,456 physical ways, 718,830,531 bytes including seam overlap. The initial
  single-file export hit its bound and is incomplete; it is not a usable input.
- Migrations 059/060/061 add national delivery/control state, optional parents,
  standalone Boulder lifecycle/media admission and a distinct field-v3 target.
  Existing source registrations, v2 project templates and immutable receipts remain.
- Standalone creation, replay, tree/viewport/browse, lifecycle, proposal snapshot
  and optional grouping pass against an isolated local PostgreSQL container.
- Field-v3 projection/extraction fixture passes; 107 existing Mergin/contract
  regressions pass. Full typecheck passed earlier; rerun after current changes.
- Still to finish: national artifact/catalog publication, routing shards, extent
  offline packs/workspaces/sync-v4, national source acquisition and detector jobs,
  spatial profile/training applicability and suppression, full validation and rollout.
- No production mutation or deployment has taken place yet.

## Current national pipeline work

- National trail PMTiles completed and passed the PMTiles verifier: 210,630,949
  bytes, SHA-256 `f5ef3afe5b02ab68cb5785beba39b12715d5c17071d714d17665e91964e4c398`.
  Real vector tiles decode into trail/junction features for Porto, Funchal and
  Ponta Delgada. Routing uses 236 geographic shards, 777,254,463 bytes in total;
  seam routing tests pass. Browser routing cache is capped at 128 MiB.
- `prepare-national-map-deployment.ts` produced a validated 246-artifact v4
  manifest in `rockdev-national-artifacts/national-map`; catalog revision is
  `national-e09b0d7cc38866b49a3d1e31a5fe1499`. New artifacts occupy 1,431,542,630
  bytes. Eight retained map artifacts must still be populated in the release
  acquisition context. Digest, receipt and DSM-purpose tampering were rejected.
- Map elevation/profile sampling can use the national visualization DSM with
  explicit surface-model and datum labels. Analytical terrain selection remains
  separate and never treats Copernicus as fine LiDAR.
- Migration 062 and national detector contracts/service/worker add immutable
  source/profile geography, 2 km metric cells, pause/priority/aging/territory
  rotation, renewable leases, checksum-bound ACQUIRE/PREPARE/SCAN/PUBLISH stages,
  and resumable publication. Dispatcher now includes this queue.
- `CLIFF_TOE_APRON_GRID_V2` preserves V1 thresholds and heuristic families, but
  bounds connected-component statistics/seeding to 64 m world blocks and uses
  local-rank suppression instead of unbounded greedy suppression chains. A
  derived halo covers all dependencies (512 m at the default profile).
  V1 remains unchanged for historical runs. Independent adjacent raster windows
  produced identical nonempty candidate/evidence output in EPSG 3763/5014/5015/
  5016. This is a versioned algorithm change, not a claim that V1 and V2 are equal.
- National field review uses the existing pixel-verified protected-photo upload
  pipeline and live GPS/time/distance rules. Positive reviews retain a label;
  they do not create places. Negative and blocked-place suppression retain the
  established 250 m radius. Candidate evidence and review records are immutable.
- The isolated PostgreSQL scheduler test passes: no parent places, paused work,
  territory rotation, stale-lease rejection, resumed stages and digest-bound
  publication. API/worker/web typechecks passed before the latest small UI edits;
  scripts typecheck also passed. Existing worker, tile, routing and field fixtures
  passed after adapting the worker's expected national polling endpoint.
- Preserved Arrábida DGT inventory: 412 verified 0.5 m native DTM tiles,
  6,352,668,089 bytes, metric bounds [-95441,-140000,-66000,-121000]. A real cell
  (-38,-66), using 16 source tiles, produced 188 proposals. The hillshade review
  shows proposals along cliff/terrace toes; they remain field-review candidates.
  Smoke files are in `rockdev-national-artifacts/detector-smoke`.
- Still required: national automatic source discovery/acquisition beyond the
  preserved bootstrap, source/geography-based training/manual examples/model
  activation, extent offline packs and workspace/sync contracts, field-v3
  provisioning, fresh/upgrade/role migration checks, cache crash/budget checks,
  complete regression validation, built-image probe and coordinated rollout.
- 060/061/062 changed after applying to the owned local fixture. Reset that
  isolated database and apply all migrations cleanly before final validation;
  never rewrite deployed migration history. All territory controls in the local
  test database are left paused between probes. No production data or deployment
  has been changed.

## Provider verification

- DGT 2025 RGB WMS capabilities respond successfully and support EPSG:3857.
- Madeira 2023 QGIS WMS capabilities respond successfully and advertise CRS:84
  and EPSG:5016. Web Mercator tiles therefore need reprojection.
- On 2026-09-14 all nine Azores WMS services returned decoded 256-pixel imagery
  from strongsidecar. The catalog enables their official CRS:84 endpoints and
  uses the coverage bounds advertised by each service. Runtime provider health
  handles temporary outages; an old HTTP 403 must not permanently disable them.
- São Miguel overlays the separate 2021 Lagoa do Fogo layer on the 2024 island
  layer. Its title and coverage note identify both dates; the mixed mosaic does
  not claim a single acquisition date. Samples inside and outside Fogo matched
  their respective 2021 and 2024 layers.
- Azores non-commercial attribution requirements match the user's selected use.
- The Geofabrik Portugal extract includes both archipelagos.

Imagery delivery queues normal viewport bursts, deduplicates identical requests,
and limits rendering to four concurrent jobs with at most 128 pending tiles.
Cache hits do not wait for providers. DGT's HTTPS service was timing out during
the 2026-09-14 investigation; retained imagery still loads, but uncached mainland
coverage depends on the official service recovering. Provider failure must not
be cached as an empty successful tile.

## Validation and rollout

Use fixtures and isolated PostgreSQL for automated tests. Provider smoke tests
are separate read-only checks. Build image artifacts, verify the probe in the
API image, then deploy through the existing coordinated release boundary.
Activate gradual processing only after representative mainland and island
outputs have been inspected. Never fabricate coverage or create dummy Areas.

## Offline and packaging checkpoint (2026-09-14)

- Workspace v7, sync v4 and bootstrap v4 support national maps without a field
  project, and ordered standalone field edits when a field-v3 project is ready.
  Historical workspace/sync/project readers and retained bytes remain intact.
- Migrations 063–065 retain immutable offline receipts, national download plans
  and publication evidence, and permit the distinct field-v3 route after the
  existing projection/backfill gates. Fresh local migrations through 065 and
  restricted-role offline integration passed. Final fresh/upgrade runs remain.
- Extent downloads freeze the catalog and rights, bound tiles and routing, verify
  PMTiles, and publish a digest-addressed portable-v3 bundle through a resumable
  worker. Browser import verifies the bundle before opening it. The old portable
  formats remain readable. Imagery uses the shared national mosaic implementation.
- A real Funchal pack completed: 9,567,232 bytes, terrain/trails/routing, SHA-256
  e6d8d5ca40dd9ea56eb5cfb21d9e6e2318cd58fb3661a3240babe195395cebfd.
  Evidence is retained in rockdev-national-artifacts/pack-smoke.
- Whole-repository typecheck passes. A root-level Vitest run passed 667 tests;
  its remaining failures include four outdated client route/detail expectations
  and suites requiring their normal workspace cwd or Node test runner. Run the
  package scripts for final regression acceptance.
- Still required: shared host admission for downloads, browser atomic-mount and
  request binding, imagery/crash/storage verification, national discovery and
  source/geography training, field-v3 provisioning, full validation and rollout.
  No production data or deployment has been changed.

## Recovery and compatibility checkpoint (2026-09-14, 03:20 Lisbon)

- Browser bundle import now recomputes the admitted plan from the exact catalog,
  rejects crossed status/request identities, validates every file before map
  publication, and replaces the previous mounted map/routing set. A failed
  routing-cache replacement retains the previous usable set. Import/transport
  tests pass. Workspace-v7 advertises 57 maximum bundle entries including its
  manifest; standalone root IDs have the same 50,000-place contract bound.
- A real Porto Ortofotos pack completed after recovery from a missing pure-hash
  function grant: 3,142,656 bytes, SHA-256
  `9b5f95d2e33f77afa724192b953ae388ba1d292e9b3ada304af5e8de522704e7`.
  `imagery-pack-smoke/receipt.json` retains its binding; the decoded z15 Porto
  tile was visually inspected. Migrations 066–067 bind publication to every
  immutable file receipt and grant only the required pure digest functions.
- Restricted-role cache tests pass for LRU eviction, pins, counted partial-file
  recovery, replacement accounting, and symlink refusal. Online images remain
  available when optional cache/health storage fails. The map initializer sets
  the writable cache directory to the API identity; archives remain read-only.
- Map downloads now use the `heavy` profile, the standard one-step environment
  flag, and a bounded egress connection. Shared-host profile changes live in
  `/home/sidecar/platform-national-host`, based on production Platform commit
  `8ec2533c290250acde892c54cf871dc2068cc87b`; dispatcher tests pass. The prepared
  `national-host-profile.json` is based on the actual live profile, preserves
  its host-specific differences, and adds only `rockdev-map-pack` (768 MiB,
  1800 seconds). Its digest is
  `c6946ea9cfa1bd608501d3c594f61ad555c057514166a8dc760b1ebc10c0fe9f`.
  Do not replace it with the repository example profile. Central renderer/apply
  and signed release activation remain to be performed. Broader Platform
  contract tests have existing fixture problems (live private gateway lookup
  and stale default Compose configuration); focused dispatcher tests pass.
- New promotion seals use a distinct place-promotion.v3 contract through v3
  routes. Original v2 snapshot shapes, seals and readers are preserved.
  Standalone creation/grouping/lifecycle and v3 snapshot integration passes.
  Container creation with a non-default offline lifecycle requires transition
  authority. Historical feeds exclude descendants of known incompatible roots.
- Whole-repository typecheck passed before these last cache/deployment edits;
  API/web/scripts checkpoint typechecks and current field tests pass. Deployment
  checks passed before the final cache ownership and egress changes; rerun them.
- Still required: national source discovery, source/geography manual examples
  and training/model gates, full 412-tile bootstrap, source retention/LRU,
  field-v3 native template provisioning, selected-pack expiry/crash role tests,
  final fresh/populated upgrade checks, image builds and coordinated rollout.
  No production deployment/domain mutation has occurred.

## National acquisition and learning checkpoint (2026-09-14, 06:00 Lisbon)

- Migrations through 078 implement geographic manual examples, immutable
  corrections, training and activation gates, bounded prediction work,
  acquisition plans, raw-byte retention, candidate-to-place provenance and
  field-v3 template publication. An unsure visit can be followed by a decisive
  visit without replacing the first observation. The candidate-place trigger
  qualifies PostGIS objects under its restricted search path.
- National training and ranking integration passes using the restricted API
  role: frozen spatial evidence, independently recomputed holdout metrics,
  explicit activation, prediction binding and replay, human place creation,
  immutable correction history and rejection of models with withdrawn evidence.
  These are synthetic test fixtures; no trained model is deployed.
- Acquisition/retention integration passes for atomic source registration,
  pause, backlog limits, lease rejection, source checksums, active-input pins,
  lost eviction acknowledgements, exact original-policy reacquisition and replay.
- Native GIS image validation passed 36 tests. New native learning tests passed
  in all four metric coordinate systems, including nodata and content-addressed
  acquired sources. A real NumPy training result matched the independent
  TypeScript holdout evaluator. Scripts/workspace tests pass; the web suite has
  115 passing tests. Deployment and seed checks pass 44 tests.
- The final map inventory has 246 SHA-256 verified artifacts, including all
  eight retained regional archives. The independent trail rebuild matched all
  944 shard artifacts and both rendering inputs. Use `national-map-final`.
- The 657-file national detector seed contains 7,087,833,995 bytes. Manifest
  SHA-256 is `84ef6e372fe7578e8f220e8a4a09962a89491070717296f48eea7fcaedc78acb`;
  source manifest is `03a3f91f4c8e5f21b8cda99faaa941dc2fa39cc309e253d9d2a0fb323aee7272`;
  profile is `3a94899f-5b07-5375-a05e-c7e75d9fac9e` and algorithm digest is
  `cbe67013ab9237349aaed8dd63b38bddcdb11c3336e4ae4dbb9a3e89f5b93953`.
  Python assembly was independently validated by the strict Node contracts.
  Both data files and the seed receipt publish atomically and support replay.
- An image-owned, read-only DGT probe verified eight mainland samples and one
  unavailable sample. Signed object URLs rejected HEAD; a one-byte GET range
  succeeded and now supplies the bounded size for records lacking `file:size`.
  The reviewed routes are CDD `/dgt-be/v1/download/` and
  `https://stor-002.a.acnca.pt:9000/lidar/`. The route receipt contains no
  credentials, cookies or signed URLs.
- Native Mergin CE acceptance passed on an isolated internal network: create
  the distinct field-v3 project, publish three template files at v1, verify
  exact downloaded bytes, replay without another push and extract the empty
  field-v3 GeoPackage. Its native manifest digest is
  `1b2e63a958ce922d1723c8fd7efbcb0a1610f36ca1de95cb3ba6bf8f6b79f24e`.
- Fresh and populated production-058 upgrade acceptance passed all 79 migration
  ledger entries and preserved the original columns of historical evidence
  byte-for-byte. Runtime roles can delete only the evictable tile cache.
  Repeated retained test databases exhausted the original 768 MiB tmpfs. The
  owned local PostgreSQL fixture now uses a persistent test volume. Acceptance
  passed there with an independent fresh clone for all seven integration suites.
- Restricted map-worker recovery acceptance passes on both sides of bundle
  rename, changed-byte rejection, seven-day expiry and a lost unlink
  acknowledgement. Publication and lifecycle evidence remains immutable.
- The final algorithm passed a native HTTP worker-to-API-to-PostgreSQL run on
  cell (-38,-66): all four stage receipts, 188 candidates and 188 feed entries.
  Run digest is `8ef6815747b7981995219bbde903d2beb1cc44eaab3a8330c8e351f244db63ab`.
  Retained evidence is in `detector-final-mu0s6o41/receipt.json`.
- Still required: final image builds and signed coordinated
  rollout, host map-pack admission, seed/bootstrap and production field-v3
  route activation. Production deployment and domain data are unchanged.

## Release packaging checkpoint

- Sharp is pinned to 0.35.4 with libheif 1.23.2 for the maintainer's
  GHSA-rgj7-g3m4-5g8c fix. The executable pixel known answer is unchanged;
  the version-bound decoder manifest SHA-256 is now
  `92e7108cdffa41c5a4e465a2f12088bc529a50aa58b2879b140cacf6022c1759`.
  Set `ROCKDEV_PIXEL_DECODER_SHA256` to the digest verified in the built image.
  Pixel tests (2), media tests (70), Mergin attachment tests (24), Drawpile
  command tests (25), and national imagery/cache tests (9) pass. Historical
  source receipts retain their original decoder evidence.
- The seed image sets data files to 0400 during COPY and then changes directory
  search permissions only. This preserves the 0500/0400 access contract without
  creating another data layer for file permission changes.
- Real retained base-vector tiles decoded for Porto, Funchal, Ponta Delgada and
  Selvagem Grande. The reviewed host renderer changes exactly the profile and
  RockDev heavy-security overlay; apply those verified differences under the
  heavy-work lock rather than rerunning the full host bootstrap.
- Signing uses the existing `diogo-local-migration` key on DESKTOP-KGCBJ2J in
  namespace `topomare-local-release-v1`. That desktop was offline during image
  preparation; a request to bring it online is pending. Do not replace host trust.
