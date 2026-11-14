## RockDB exploration

Places at `DEVELOPMENT_ADVANCED` synchronize automatically to RockDB, together
with necessary parents, climbing details, media and access context. RockDB has
no acceptance or sharing step. Earlier proposal and reviewed-share contracts
remain historical compatibility APIs.

# Rockdev

RockDev is part of **RockSuite**, the collective name for Rockingest,
Rockexplorer, RockDev and RockDB. RockSuite has no separate repository.
The [RockSuite climbing model and delivery contract](https://github.com/Batestinha/rockingest/blob/main/docs/rocksuite-climb-delivery.md)
defines Raw Facts as Rockingest-internal evidence and RockSuite Records as the
assembled shared language. Rockingest enforces the model before delivering one
RockSuite Climb; it never delegates unfinished assembly or correction to the
receiving applications. Genuine omissions remain visible. Its runtime migration
is pending; RockDev remains the editor and
provider of field, photo and drawing workflows for the shared records.

Rockdev is Topomare's development workspace: map and hierarchy UI, sites and boulders, Mergin
field reconciliation/projects, protected working photos, Drawpile authoring, and immutable
proposal generation for RockDB.

It deliberately contains no IAM, Hub, Keycloak, canonical Catalog, Gallery/Piwigo, WABP,
Rockingest, legacy migration tools, or shared Platform runtime.

The important boundaries are:

- browser/bearer authorization is delegated to Platform's strict Rockdev v1 provider;
- sealed Catalog proposals are submitted to RockDB over HTTP, never SQL;
- RockDB reads proposal evidence and exact source bytes through Rockdev's two strict v1 provider
  routes; and
- only the fresh `rockdev` database schema and private working-media stores are local.

See [architecture](docs/architecture.md) for ownership and contract details.

## Development

Install Node.js 22+ dependencies, create private development secret files described by
[the example environment](.env.example), and use:

```sh
docker compose --env-file .env -f ops/development/compose.yaml up --build
```

The development Compose file is intentionally build-oriented and loopback-published. Platform and
RockDB must be reachable at the explicitly configured development origins. Enabling the `drawpile`
profile builds its native, runtime, WASM, server, and browser targets from this checkout through
Compose build contexts; the three toolchain services have zero runtime replicas. It accepts no
pre-existing Drawpile server, native, or browser image. The reviewed browser intentionally keeps
its production origin fixed, so local browser work must route `rockdevdraw.topomare.de` through the
development ingress rather than weakening the Origin contract to `localhost`.

## RockDev offline and mobile

The installable product is named **RockDev**. The browser release is a PWA for Chromium, Gecko, and
WebKit: its application shell is precached, saved field state and protected media are encrypted
at rest behind a device PIN, and field changes retain their original journal identities.
Offline enablement is based on tested browser capabilities rather than a user-agent allowlist.
Safari 17/iOS 17 or newer is required for WebKit offline use, and private browsing remains
unsupported because it cannot guarantee durable protected storage. RockDev has no native mobile
wrapper, app-store package, or signing identity.

Application updates show an explicit **Update Rockdev** action so open forms are not reloaded
unexpectedly. Connected navigation fetches current HTML; offline navigation uses the active
worker's cached shell. Updates preserve encrypted field queues and downloaded maps. Boulder
discovery remains independently switchable online even when its status summary is unavailable.

The primary map is MapLibre inside RockDev. Catalog v4 exposes DGT Ortofotos 2025 and the immutable
Portugal PMTiles map as mutually exclusive basemap choices. The selected basemap never changes due
to zoom, coverage, or connectivity; unavailable Ortofotos leave the neutral background visible.
Physical OSM trail segments (not hiking itineraries), offline trail navigation, direct canvas
markers, Arrábida LiDAR slope and 2 m contours, and regional 10 m/detail 0.5 m Terrarium terrain
remain independent overlays and tools. Locally retained LNEG 1:50,000 sheets and globally smoothed
2 m visualization terrain are display choices. A complete locally retained official CGP50k vector
snapshot supplies point context and qualified partial-cell scanning masks; the raster-only sheet
interpretation remains ineligible for scanning decisions. Analytical terrain tools continue to use raw
detail terrain where covered. Users can also save bounded multi-source PMTiles ranges. Saved areas
retain exact catalog/source versions and use the same place grouping as the connected map. See the
[geospatial build boundary](ops/geospatial/README.md). Historical OrtoSat2023 evidence remains for
v1 compatibility but is not in the active production catalog. Mergin retains field projections
and their provenance. Drawpile opens inside RockDev for
collaborative topo authoring while its native command and export boundaries remain independently
authenticated.

The new field UI remains gated by `VITE_ROCKDEV_OFFLINE_FIELD_ENABLED` and
`ROCKDEV_OFFLINE_SYNC_V9_ENABLED` until the complete live offline journeys pass. Enrollment uses
Platform's signed 30-day device permit; server writes still require current grants. Workspace v12
exports place state, authoritative problem details, drawing bases and revisions from one database
snapshot, verifies its digest, and atomically refreshes the encrypted account workspace. The v9
journal currently supports names, characteristics, geotagged Boulder drafts, positions, stages,
problem details, archive/restore and protected photos attached to saved or newly drafted Boulders.
Captured photo files stay in account-scoped encrypted storage and remain accessible from the
original journal after restart, synchronization, or map removal. Protected uploads have a 1 MiB chunk transport with immutable
part checksums, restart checkpoints and full-file verification. Only the private API can carry
matching parts from an expired authorization into a fresh one; old capabilities stay expired.
Photo operations retain their original batch and operation IDs through transfer retries and lost
commit acknowledgements. Migration 222 binds each fresh immutable upload attempt to that original
actor, Boulder and photo declaration. Canonical offline strokes retain image coordinates and provisional
numbers in that journal. Migrations 223–224 bind those strokes to an immutable attributed native
recording without creating retired batch evidence. A drawing is acknowledged only after an
independently verified revision contains its branch, active problem and assigned number. Original
photo journals cannot be discarded while saved drawings depend on them. The browser and native
preview preserve readable numbers at their display size. Migration 225 binds every operation to its first
account journal. Structural conflicts retain separate recovery entries against the compared revision.
Migration 226 extends protected transfers and native branches to normal photo replacement drafts;
carried problem details, redraws and explicit confirmation remain durable. Publication waits for verified
nonempty redraws and preserves original photo/problem versions. Complete live native replay, replacement
and role journeys remain required before enablement. Workspace v11 and queued v8 identities remain supported;
retired field evidence is preserved. Migration 221 follows the append-only v9 tables in 220 and
widens conflict receipt bounds without changing retained receipts.

Rockdev also produces the verified basemap handoff consumed by the Platform-owned shared map
asset runtime. `npm run prepare:shared-map-assets -- ...` stages one immutable PMTiles v3 archive,
the complete Noto Sans glyph ranges, and the `topomare.map-assets.v1` manifest. Platform verifies
that staged directory and serves it at same-origin `/map-assets/*` URLs for both Rockdev and RockDB;
RockDB does not acquire or rebuild basemap data.

## Production

Production is image-only:

```sh
docker compose --env-file /run/rockdev/release.env \
  -f ops/production/compose.yaml pull
npm run production:validate -- release --env /run/rockdev/release.env
```

Keep the public Mergin and Drawpile routes closed while roles are bootstrapped, append-only
migrations are applied, Mergin is initialized, identities/projects are provisioned, and the
automated release checks run. Open each route after its focused readiness and closed-ingress smoke
pass; no manually assembled acceptance manifest or historical image inventory is a prerequisite.

Every `ROCKDEV_*_IMAGE` must be digest-pinned. Secrets are mode-0600 host files under the absolute,
root-owned mode-0700 `ROCKDEV_PRODUCTION_SECRET_ROOT`; ownership matches each container UID, with
byte-identical copies only where one logical credential crosses UID boundaries. Database role
bootstrap, migrations, and Mergin provisioning are explicit `operator` profile containers; running
the TypeScript provisioning scripts directly on a production host is unsupported.

Platform is the sole public gateway. Rockdev publishes only four fixed host-loopback boundaries:
web `3330`, protected media `3331`, Mergin `3332`, and Drawpile web `3333`. They map to
`rockdev.topomare.de`, `rockdevphotos.topomare.de`, `rockdevmap.topomare.de`, and
`rockdevdraw.topomare.de`; no Platform container joins a Rockdev network.

Start from [the reviewed release environment template](ops/production/release.env.example). The
dependency-free deployment validator rejects missing or mutable runtime images, Drawpile handoff
drift, credential-wiring drift, exposed private services, missing hardening, missing durable state,
and network-authority drift. It does not inspect repository history, prose, old build artifacts, or
manual evidence. The release build commands separately validate only their actual build inputs,
including the vendored Drawpile source used to compile the server and browser.
The API derives the client-credentials endpoint by appending
`/protocol/openid-connect/token` to the canonical issuer and requires its production database URL
to be exactly `rockdev_api@database:5432/rockdev` with no query or fragment.

The Drawpile handoff is exactly `https://rockdevdraw.topomare.de/drawpile-auth/`; the browser page
posts to the Rockdev signer at `/api/v1/drawpile/auth`. The API uses the media gateway service
credential for upload/finalization control, while the Drawpile worker has a separate credential
accepted only by the protected-photo read-authorization route. Export writes retain their distinct
authority.

Release-built Rockdev and Drawpile images use the `ghcr.io/batestinha` namespace. Drawpile server,
browser, native command companion, and replay tools are built from the vendored official 2.3.0 tree
plus Rockdev-owned integration code bound to the same immutable current-source snapshot.

First copy [the Drawpile toolchain input template](ops/production/drawpile-toolchain-build.env.example)
and bind it to the current base commit and exact tracked-and-untracked worktree tree. Build and then publish its strict
`toolchain-inventory.json`:

```sh
npm run build:drawpile-toolchains -- \
  --env /absolute/toolchain-build.env \
  --output /absolute/toolchain-dir
npm run publish:production-release -- \
  --inventory /absolute/toolchain-dir/toolchain-inventory.json \
  --receipts /absolute/new-toolchain-receipts-dir
```

This assembles the native, WASM, and runtime toolchains from digest-pinned public Node and official
Emscripten bases, the inventoried official Drawpile source, and checksum-verified upstream dependency
recipes. No historical Drawpile image or artifact is accepted or needed.

Copy the generated `drawpile-toolchains.env` into
[the release-build input template](ops/production/release-build.env.example), bind it to the same
immutable current-source snapshot, and run:

```sh
npm run build:production-release -- \
  --env /absolute/release-build.env \
  --toolchain-inventory /absolute/toolchain-dir/toolchain-inventory.json \
  --output /absolute/release-dir
```

The build emits Rockdev and Drawpile OCI archives with maximal provenance and SBOMs, derives every
output digest, records the exact toolchain-inventory hash, and writes `runtime-images.env` plus
`runtime-integrity.env`. The latter binds the verifier JS, both native replay tools, and the exact
protocol identity; neither file contains predicted output values. The Drawpile server, native, and
browser compilation steps run with Docker build networking disabled, using only the dependencies
captured in those newly assembled toolchains.
Copy both fragments into the production release environment. The matching publication command
refuses an existing release tag and writes one owner-private receipt per immutable image.

```sh
npm run publish:production-release -- \
  --inventory /absolute/release-dir/inventory.json \
  --receipts /absolute/new-release-receipts-dir
```

## Release completion

The [deployed-feature end-to-end suite](docs/deployed-feature-e2e.md) exercises
candidate imports, source photos, search-area edits and Activity recovery through the
production App and a disposable PostGIS database. Run it with
`npm run test:deployed-e2e -- /absolute/production-build /absolute/new-evidence-directory`.
These journeys and blocked-storage startup checks also run in UI qualification CI.

Google map regressions can be reproduced with `npm run test:google-map-regressions`.
Set `ROCKDEV_TEST_CHROMIUM` if Chromium is not at the runner's default path.
The suite uses real React/MapLibre in Chromium and an isolated Google SDK double;
it does not use live Google accounts, tiles, or production services. It covers
paginated snapshot continuity, stable cluster identities, dense-scene SDK work
budgets, shared symbol graphics, zoom/occlusion visibility, click membership,
hidden 2D rendering, camera handoff, and account/error recovery. Its browser
profile and Vite cache are removed after each run. Live quarterly-SDK performance
and hit-testing are additionally checked as release evidence.

The official Drawpile 2.3.0 source is tracked under `vendor/drawpile/upstream` with a complete
SHA-256 inventory. Release validation requires only that official tree and the digest-bound
Rockdev integration patch; it does not require a separately supplied Drawpile archive, source
image, or prior build artifact.

Repository completion is determined by reproducible automated gates: strict build/typecheck/tests,
migration verification, production-policy validation, disposable Mergin integration, Drawpile
replay/export verification, and coordinated-epoch restore validation. Manual browser, device,
reviewer, receipt-count, and native-resolution comparison ceremonies are operational confidence
activities and do not change repository completion or disable core workers.

Publishing and deployment still require real immutable image digests and operator authorization;
the repository neither predicts those output digests nor treats their absence as a source defect.

The native companion freezes one durable recording cut and returns its hidden filename, byte
length, SHA-256, policy binding, full history interval, and seal timestamp. The export worker opens
only that retained sealed file, validates replay and exact line mappings,
stores seven content-addressed artifacts, signs the bundle, and retries the existing
`PUT /internal/v1/drawpile-export-source/:exportArtifactId` boundary. It receives neither media-
control nor RockDB credentials, and Catalog evidence stays unusable until the immutable source
receipt is bound.

The production operator image also provides `npm run check:production-readiness` (wired as the
`release-readiness` Compose job) to prove exact migration/role state and drained Mergin source and
Drawpile publication ledgers before ingress is opened.

## Shared display preferences

Theme and interface language are shared with the Hub and its other child apps
in the same browser. Each app can change either setting. The default is dark
mode and Portuguese, independent of the operating system or browser language.
The presentation-only `topomare-ui-preferences-v1` cookie is scoped to the Hub
hostname; children are deployed directly under that hostname. It contains no
identity or authorization data. Visible tabs refresh within 1.5 seconds and
background tabs refresh on focus. React pages keep their forms and drafts.
Interface translations preserve user-entered names, messages, and evidence.
Unknown extension metadata falls back to English.
