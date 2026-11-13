# Scanner and reviewed spatial facts

Rockingest normalizes climbing sources and owns source approval. RockDB retains
accepted fact revisions and provenance. Rockdev consumes the permission-filtered
HTTP spatial feed and returns explicitly reviewed working facts. Each producer
keeps its own identity and approval history. There is no second source-curation
gate in RockDB and no database credential shared between applications.

## Geography and review

A sector reference point plus recorded boulders without positions is useful
positive area context. It is never an individual boulder coordinate, a field
boundary, an accuracy estimate or an exhaustive inventory. Parking, entrances,
approaches and topo image coordinates retain their separate roles. Unknown CRS,
precision, accuracy and extent stay explicit. Normalized geography binds the
source coordinate representation and the transformation recipe.

Rockdev offers a review preview for a place at any useful development stage.
The immutable snapshot includes its name, discipline, parent, recorded geography,
active characteristics, active problem metadata, protected topo references and
linked parking information. Protected object paths and media bytes are not
published by this fact boundary. Media transfer retains its existing protected
provider workflow.

The reviewer approves the exact payload with current Platform authority. Editing
any included information after preview invalidates it. Sharing a place establishes
a durable identity; subsequent **explicitly reviewed** revisions are delivered
automatically, in order, with idempotent retry. Ordinary working edits do not
publish. Removal and withdrawal produce immutable retractions. Busted or archived places cannot be shared as positive climbing geography; previously shared claims require reviewed withdrawal. Coordinates with an unknown role remain context and do not raise scouting priority. Source visibility
is enforced before feed filtering or counts. Historical facts and their citations
remain distinguishable from current heads.

## Detectors

| Detector | Path | Result | Required evidence |
| --- | --- | --- | --- |
| Steep faces | Direct | Feature | Supported steep surface patches |
| Height discontinuities | Direct | Feature | Adjacent observed local height changes |
| Isolated relief | Direct | Feature | Multiscale prominence in original returns |
| Complex clusters | Direct | Scouting area | Relief and surface-normal variation |
| Rockfall receiving terrain | Environment | Scouting area | Upslope face and connected gentle receiving terrain |

A weathered bedrock detector was removed on 2026-11-12: LiDAR cannot tell bare rock from other terrain (user decision),
so exposed bedrock opportunities come from OpenStreetMap only.

No detector requires a proposal from another. Shared native geometry primitives
are reused, but a cap-only feature may survive an unresolved face or landing.
Direct results can overlap and merge complementary evidence for the same
footprint. Environment prospects retain inferred interpretation and do not assert
individual boulders. Receiving terrain and its source cliff are separate shapes.

Shared evaluation records height preference, face width/continuity, landing
support, concentration, observation confidence and unknown access. Scores rank
prospects; they are not calibrated probabilities or proof of climbing suitability.
There is no hard 10–20 m detection gap. Mandatory source/mask/coverage/ownership,
vegetation and competing-material checks still apply. Unknown geology adds no
confidence. The old scanner remains separately identified in immutable history.

Physical places use the Boulder workflow. Saving a scouting area preserves the
source footprint and exclusion holes as provisional prospect geometry; it cannot
advance to a physical development stage. Raw predictions never enter the reviewed
fact outbox. Scanner ancestry survives human review and later corrections.

## Source context

Interactive context reads use the actual user's credential and are private and
uncached. A separate 15-minute disposable cache reads only the unauthenticated
public feed. Independent public boulder and sector evidence gives an operational
processing cell a secondary priority hint. A reference point stays a point; the
cell is not its inferred field extent. Parking and scanner-derived feedback do
not contribute. Missing, failed, truncated or expired source context never blocks
direct scanning or changes geometric confidence. Priority decisions retain only
fact references and the feed watermark, not private source values.

## Field qualification

All six new detectors start disabled. Qualification uses the existing bounded
EVALUATE lane and native LAZ sources, with shadow receipts that cannot publish
candidates, coverage or community labels. The implementation hash covers the
native detector and shared geometry/I/O modules. Configuration and every detector's
own qualification receipt are frozen into issued work. Disabling a detector
closes publication admission while preserving historical evidence.

Retain a benchmark with `POST /v1/rockdev/scanner-benchmarks` (also available under
scan settings). Cases declare geographic groups and TRAIN, VALIDATION, TEST or
BUFFER partitions, reviewed coverage and independent field annotations. A group
cannot cross partitions. Fully reviewed cases require surveyed geometry, cannot
overlap, and must contain their annotations. Presence points, source-sector
coordinates and scanner descendants cannot become exhaustive field labels.

Queue a case using `POST /v1/rockdev/scanner-detectors/evaluations` with benchmarkId,
caseId, sourceJobId, algorithmSha256 and the selected detector names. The retained
source cell must cover that case. Worker receipts remain source/mask/asset bound.
After completion, submit benchmarkId, detector and jobIds to
`POST /v1/rockdev/scanner-detectors/qualifications`.

A detector passes only with at least 100 independent field positives, 50 reviewed
negatives, five geographic groups, 1 km separation between geographic groups,
and fully reviewed held-out coverage. Precision must reach 90% and recall 80% in
**each** of VALIDATION and TEST. Matching uses footprint IoU of at least 0.5 with
one-to-one matches; the feature or area unit is explicit per detector. Measured
peak RSS must fit 1280 MiB and each native processing window 90 seconds. Failed
receipts retain the reasons. An administrator can enable each passing detector
individually; no all-six gate, source-ingestion prerequisite or provisional
bootstrap exists.

`GET /v1/rockdev/scanner-detectors` returns all gates and their retained evidence.
`POST /v1/rockdev/scanner-detectors/activation` requires detector, enabled,
qualificationSha256 and reason, with current human administrator authority and no
running scan lease. The scan settings panel presents this review and activation.

## Existing field evidence

The image-only operator command `node --import tsx
scripts/export-scanner-field-seeds.ts --output /work/field-seeds.json` exports a
private, bounded seed artifact from Rockdev's own database. It excludes scanner
reviews and preserves manual presence points with unknown accuracy and no object
footprint. The three user-confirmed fields are Figueirinha–Galápos, Praia da
Califórnia and Cabo de Ares. Their reviewed extents and negative coverage are
still absent; neither these assertions nor automatic hierarchy hulls qualify a
detector. No production benchmark or passing receipt is manufactured during
application deployment.

## Cliff discovery

`CLIFF_FACES` is an independent modular detector. It extracts connected steep native point-cloud faces with at least 8 m observed height and 6 m width, without the boulder detector's upper-height or landing gates. Outputs are `POTENTIAL_CLIFF`, with retained geometry uncertainty and explicit unknown climbing suitability, access, material and protection. It creates no route, grade or field confirmation.

Migration 404 adds the candidate kind, a separate qualification identity and immutable review intents/receipts. An authenticated reviewer chooses a sector; the canonical result is a private CLIFF at Potential or Busted stage through the Rockexplorer owner API. A durable intent preserves the exact command if acknowledgement is lost or a newer scan arrives. Scanner-derived reviews do not become independent learning evidence.

Candidate detail/map contract 13 exposes cliff candidates. Older negotiated contracts exclude them or require a client upgrade. The detector remains disabled until its own independent field benchmark passes the existing qualification policy; a boulder qualification cannot activate it. Synthetic fixtures are tests, never production qualification.
