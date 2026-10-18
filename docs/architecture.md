# Rockdev architecture

Rockdev owns the development map, sites and boulders, reconciled Mergin field observations,
protected working photos, Drawpile documents/exports, and immutable Catalog proposal snapshots.
It does not own people, grants, browser sessions, or published climbing data.

## External boundaries

- Platform authorizes each browser or bearer request through
  `topomare.platform.rockdev-request-authorization.v1`. The API obtains its dedicated service
  token with OAuth client credentials for the sole `topomare-api` audience.
- Detector-source machine approval uses a second, Platform-held delegation credential. Rockdev
  forwards it only for the exact v2 approval route together with source UUID, manifest digest, and
  reason digest. Platform checks its release-bound expiry and exact grant, appends its own audit,
  and returns request-bound evidence; Rockdev retains only the opaque machine subject and decision
  evidence with its immutable approval. The credential cannot authorize any other Rockdev action.
- RockDB accepts sealed proposals over HTTP. Rockdev has no RockDB database credential and no
  Catalog tables.
- RockDB obtains proposal evidence at
  `POST /internal/v1/catalog-evidence/:proposalId` using
  `topomare.rockdev.catalog-evidence.v1`.
- RockDB obtains exact source bytes at
  `POST /internal/v1/catalog-source/:objectKey` using
  `topomare.rockdev.catalog-source.v1`. The path value is the exact copy-request UUID; the response
  is raw bytes plus a request-bound receipt.

All provider payloads are strict and versioned. Canonical SHA-256 values use Unicode-scalar key
ordering, ordered arrays, finite numbers with expanded exponents, and strict Unicode.

## Local state

The fresh database contains only the `rockdev` schema. Topomare user UUIDs are opaque audit and
ownership subjects; no local user or entitlement table exists. Active Mergin account/project
memberships are local projections needed to attribute sequential field changes. Drawpile aliases,
working media, snapshots, audit events, and outbox records remain Rockdev domain data.

Protected objects and source artifacts are separate append-only namespaces in the media gateway.
The evidence provider describes immutable database evidence; the source provider independently
rehashes bytes and binds its receipt to RockDB's exact copy request.

Encrypted device workspaces contain only the authenticated subject's current Platform-projected
field assignments, cached Rockdev records, bounded map ranges, protected media, and immutable
outbound batches. The server stores no device PIN and recreates no Platform user or grant table.
Every offline batch is bound to one opaque actor subject, device UUID, monotonic device sequence,
exact Mergin project/base version, object digest, and operation set. Platform leases the publisher
a request-bound 120-second Mergin credential; the lease is never returned to the browser or stored
in Rockdev state.

MapLibre is the single location UI. The API exposes a provider-neutral, versioned map catalog whose
sources carry coverage, attribution, reviewed rights, immutable release identity, and offline/
analysis policy. Normal connected and offline-capable imagery rendering uses the range-served,
hosted PMTiles archive derived from Rockdev's reviewed 25 cm Arrábida master; nested DGT WMS
metadata remains provenance rather than a browser tile path. Portugal Vector and Ortofotos are
separate, mutually exclusive basemap stacks. A user's valid selection remains stable across camera
and connectivity changes; Ortofotos below their minimum zoom or outside Arrábida expose only the
neutral map background and an availability notice. Historical OrtoSat2023 remains readable only
through catalog-v1 normalization. Both basemap stacks and independent overlays stay resident;
selection changes hide every base layer before exposing the chosen namespace. The MapLibre instance
is reconstructed only for a new catalog version, preserving camera, markers, candidates, and tools
across ordinary toggles. The browser is a map-first workspace: interaction modes alter the existing
MapLibre container and cursor only, preserving its camera and terrain state. A compact command bar,
360 px desktop tool rail, 720 px details drawer, responsive map-first
stack, and continuous map-edge attribution keep controls from displacing or covering the canvas.
Authenticated CC-BY 4.0 DGT CDD LiDAR inputs feed regional/detail Terrarium DEMs, slope, and 2 m
contours. A pinned OSM snapshot feeds physical trail ways and an offline routing graph without
hiking-route relations. The browser supports trail-aware navigation and direct canvas markers.
Catalog archives are read from one reproducible map volume; encrypted workspace v3 retains exact
catalog/source versions while preserving v1/v2 unlock compatibility.
Mergin remains the sequential field-sync/provenance engine beneath that UI. Drawpile remains the
collaborative topo engine: Rockdev embeds its web client, preserves immutable photo backgrounds and
semantic route layers, and keeps native control, recording, verification, and publication behind
separate service boundaries.

Terrain detection consumes approved Area-bound sources and immutable v4
CLIFF_TOE_APRON_V1 jobs. Every candidate retains generation evidence and normalized
16×16 slope, roughness, local-relief and curvature channels. Current policy-2 field
reviews require protected photo and GPS evidence for decisive labels, without
numeric potential. Positive reviews create or adopt a Sector and a field-confirmed
Boulder/photo; negative reviews retain a 250 m suppression. Historical evidence
and physical media remain governed by their immutable and retention ledgers.

Compact-CNN training uses current candidate labels and eligible manual Boulder
evidence, with at least 300 examples and 60 per class. An immutable 2 km spatial
split separates training and holdout. The development trainer publishes its model
and canonical receipt through the dedicated current boundary. An independent v4
shadow can activate the exact Area/source-bound model only at 100 predicted
holdout positives and 75% precision. Generation-profile tuning cannot establish
this eligibility, and activating a profile never queues automatic creation.

Eligible CNN activation queues an AUTO_CREATE job for the current active profile.
The API scores its retained channels with the fixed 0.35 heuristic, 0.5 CNN and
0.55 ensemble thresholds. Current negative, busted, existing-place and prior
promotion evidence suppresses targets within 250 m. Each immutable batch creates
at most 100 POTENTIAL_UNVISITED Sectors; authenticated current continuations finish
remaining work with exact mutation replay. These proposals retain service creation
attribution and the authenticated job requester's separate field-publication
identity. Existing Mergin authorization and recovery checks apply. Stale model
evidence blocks further automatic work without altering completed batches.

Work is the default browser view. Fresh workspace capabilities expose Admin for
source registration, profile actions, tuning and bounded source/run/model/snapshot
history. These browser reads use `/v3/rockdev/detector/**`; map availability comes
from current candidates and never requires an epoch-1 bootstrap run. Retired status,
source-list, source-approval and Site-provenance browser URLs have no aliases.

## Execution model

Production uses only digest-pinned images from `ops/production/compose.yaml`. Migrations, role
bootstrap, and Mergin account/project provisioning run as explicit operator-profile containers;
there is no supported production host runner. `ops/development/compose.yaml` is the explicit local
build workflow and may use local secret files and loopback ports.

The Platform-owned public ingress consumes Rockdev's four fixed host-loopback publications and
never joins a Rockdev network. It keeps the two same-origin browser boundaries distinct: `/api/*` is stripped and
sent to the Rockdev API, while `/platform-api/*` is stripped and sent to Platform's browser-session
API. Rockdev never implements or proxies Platform login, callback, session, or logout logic through
its domain API. The Rockdev web image forwards only the exact Catalog evidence provider path to the
API without stripping it; its service-token check remains the authority for that provider request.

No production service may mount repository source. Persistent Postgres, media, Mergin, and
Drawpile volumes are independently backed up and restored as one release epoch. The public map
volume is reproducible from its strict acquisition/catalog manifest and exact PMTiles digests, and
is verified separately from protected epoch state.

## Release assembly

Development and production Compose include separate Mergin PostgreSQL, Redis, initialization,
Gunicorn, Celery worker/beat, immutable-version intake, and attachment workers. Drawpile uses
separate browser/WebSocket, native-control, command-control, auth, and export-publication networks;
the outbox worker shares no network with the Drawpile server, and the export worker receives neither
media-control nor RockDB credentials.

Export requests reserve the eventual bundle identity, snapshot the active semantic line set, and
queue one durable native freeze. The companion binds that contract into the server-side seal and
returns the immutable recording filename, digest, policy binding, history interval, and timestamp.
The verifier opens only that sealed file, atomically binds the signed bundle and seven immutable
artifacts, and publishes the exact PNG through the existing source CAS boundary. A verifier failure
leaves editing frozen and exposes only a stable sanitized code.

The release builds server, native, replay, and browser targets from the complete vendored official
Drawpile 2.3.0 source tree plus Rockdev-owned integration code. Automated source, protocol,
integration, export, and restore checks are the repository acceptance boundary. Optional physical
client and browser exercises may be run for deployment confidence but do not gate the source tree.

## Paths and OpenStreetMap contributions

Approaches and independent trails use the same editor. Following mapped paths,
drawing, and selecting a continuous GPS/GPX segment create ordered sections;
changing tools includes the current section, and Save includes active points.
Trail and approach names are nullable. “Unnamed trail” and “Unnamed approach”
are display labels, never canonical names or OSM tags.

An approach remains an itinerary made of mapped and newly recorded sections.
New physical or unverified sections become reusable trail records in the same
transaction. Off-path movement stays in the itinerary without becoming a trail.
References pin section revisions and optional traversal fractions. Updating a
section does not silently move another approach. Source ancestry is immutable.

The current transports are trails v2, shared access v4, offline workspace v16,
and trail sync v13. Domain/receipt envelopes retain their existing versions:
queued mutation IDs, bytes, hashes and receipts must never be rewritten. Old
read/edit transports return an explicit upgrade response when new path data
cannot be represented. Historical sync requests remain replayable.

OSM candidates have a separate review and publication lifecycle from Catalog.
They retain field evidence, edition-specific source permissions, exact proposed
changes, upstream versions, review hashes, changeset receipts and linked OSM
identities. A review cannot approve Google-derived geometry or silently remove
its ancestry. Unknown source permissions require an explicit curator decision.
Raw tracks remain in the account-bound encrypted browser vault; only selected
continuous geometry is shared, with pauses and gaps preserved.

Individual contribution candidates support surveyed points, new paths and tag
corrections while preserving existing geometry and unrelated tags. Connected
path bundles additionally retain shared junctions, split ways and update affected
foot/hiking route members. Unsupported complex relations require a full OSM
editor. Lost acknowledgements require exact changeset reconciliation and are
never retried as new uploads.

Platform owns one application-scoped, encrypted OSM account for RockDev.
Designated human curators publish through that account; they do not connect
personal OSM accounts. Every lease retains its individual Topomare actor and
exact review hash. Contributions pin the public OSM identity used for the upload.
Either currently authorized curator may reconcile that shared account's uncertain
upload, preserving the original publisher and recording the reconciler in the
immutable events. Historical personal-account uploads retain their original
actor boundary. Public status contains no editing credentials.

Publication creates retained OSM bindings; a path becomes OSM-backed only after
verification against an activated, successfully published map refresh. Missing,
changed or locally revised paths keep their RockDev references and provenance.
