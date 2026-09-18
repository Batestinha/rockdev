# Native discovery pilot: Praia da Califórnia

Verified on 2026-09-14 against preserved DGT terrain and a matching official orthophoto.
The main beach block in the reported problem is now a direct **BOULDER** proposal. It is not
represented only by a nearby possible rockfall apron.

![Native object footprints on DGT orthophotography](evidence/praia-california-native.png)

Cyan outlines are geometric proposals. The main outline follows the large block visible in the
orthophoto; adjoining small proposals retain separate footprints. Imagery: Direção-Geral do
Território, Ortofotos 25 cm Portugal Continental 2025, CC BY 4.0. The illustration is a geospatial
plot over the official image; the image's appearance was not changed. Its request, affine bounds,
source digests, candidate geometry and code digest are retained in the
[pilot receipt](evidence/praia-california-native-receipt.json).

## What changed

The current entrypoint is `scripts/discover-terrain.py`. It reads bounded native terrain windows
prepared by `scripts/prepare-national-detector-cell.py`; preparation preserves 0.5 m pixels and
the original manifest digest. It has no dependency on the previous proposal-only model pipeline.

* Objects use 2/4/8 m multiscale morphological background removal, local topographic summits and
  marker watershed. Touching basins merge when a subsidiary peak rises less than 1 m above their
  connecting ridge. This joins the uneven top of one block without a blanket distance exclusion
  around nearby objects. Exposed-height estimates use the surrounding base ring.
* Short attached faces require an actual toe and crest, height 2–10 m, face slope at least 45° and
  a contiguous 3×3 m base. Base mean slope must be at most 10°, p90 at most 15°, and observed step
  at most 0.5 m. Unresolved crests are not assigned a fabricated short height.
* Rockfall search locations require a measured source cliff strictly above 20 m, then inspect
  connected gentle receiving ground at its toe or along D8 descent below it. The base must
  provide at least 9 m² of observed ground at no more than 18° slope, including a resolved
  2×2 m core; the bounded search extends 12 m around its anchor. Roughness ranks opportunities
  without vetoing smooth bases. Actual source-face and connected-base polygons remain separate
  for geological and artificial-surface checks. This is a plausible location to find boulders,
  distinct from directly detected boulder and short-cliff candidates.

All branches retain source metadata, footprints, measured quantities and review flags. Scores
are heuristic ranking values. They are not calibrated probabilities.

## Measured run

| Item | Result |
| --- | --- |
| Native source | DGT June 2024 MDT, tiles 115165 and 116165, EPSG:3763, 0.5 m |
| Owned core | `[-84480, -135936, -83456, -135424]`, 1,024×512 m |
| Preparation halo | 256 m |
| Valid core coverage | 99.9692% |
| Internal processing | 32 windows; maximum 4,000,000 cells per window |
| Raw proposals before publication checks | 103 objects, 476 short-face segments, 2 aprons |
| Native subprocess wall time | 236.22 s on the contended development host |
| CPU time | 177.28 s user + 7.20 s system; one numerical thread |
| Peak resident memory | 198,316 KiB, about 193.7 MiB |
| Main block footprint | 336.5 m² |
| Main block height estimate | 8.759 m; uncertainty not calibrated |
| Output checks | All 581 footprints valid; all candidate points within their footprints; current run schema accepted |

The main block's height is an estimate from a 2.5D ground model and its surrounding base. Vegetated
or sloping ground can affect it. The uncertainty field remains null with an explicit uncalibrated
flag; pixel spacing is not misrepresented as vertical accuracy. This block is an object proposal,
not a 2–10 m short-cliff proposal or a statement of climbing suitability.

The raw counts include town structures and unresolved material hypotheses. They are not a recall
or precision estimate. Publication independently applies verified artificial-surface checks and
the asymmetric geological gate. The geometric benchmark does not establish the combined memory
budget of the worker, visual model and API, which needs its separate execution measurement.

## Issued API and worker verification

The [retained issued-job proof](evidence/discovery-issued-lidar-proof.json) exercises the current
source registration, authenticated claim, actual native worker, strict publication, candidate,
source-scene, status and coverage boundaries against isolated PostGIS. It uses one real 512 m
grid cell, `[-83968, -136192, -83456, -135680]`, and the verified preserved DGT rasters. All database
fixtures roll back afterward. The image identity is explicitly a local development binding
fixture; this run does not claim production container verification.

That complete worker pass took **48.12 seconds**, with **739.86 MiB** cgroup peak memory and one
CPU. Native geometry took 38.72 seconds. Publication retained 176 raw proposals: 56 boulders,
119 short cliffs and one cliff-to-apron candidate. Fusion produced 168 current objects, and two
complete source windows were retained for human review. The obvious beach block contains the
reference point at native coordinates `[-83600, -135880]`; its footprint is 336.5 m² and its
estimated height is 8.759 m. Height uncertainty remains uncalibrated and its material remains
unverified. This is a boulder proposal, with the separate 2–10 m rule still applied to short cliffs.

The available raw raster covers 62.5% of that coastal cell. The remaining part is unresolved in
this bounded proof; no terrain or training labels are invented there. Successful processing and
an API response are not a precision, recall, geological suitability or complete-coverage claim.
The executable proof is `scripts/tests/discovery-issued-native.ts`; it keeps the actual issued
requests, publications and API responses under its explicitly configured private proof root.

The [independent visual issued-job proof](evidence/discovery-issued-visual-proof.json) also finds
that block using the official 2025 orthophoto at 0.25 m. The complete actual worker pass took
**368.32 seconds**. Its OWL-ViT inference stage took 295.65 seconds across 289 windows; the native
container peaked at 1,110.50 MiB. The reported worker sum of native and Node resident memory was
1,123.34 MiB. To avoid pressure from unrelated development work, the real API and worker stayed
local under a 512 MiB / 0.1 CPU cap while native execution used a qualified isolated container on
strongsidecar under a 1,280 MiB / 0.9 CPU cap: 1,792 MiB and one CPU combined. Exact input files,
actual base image identity, current native source hashes and output bytes are retained. This is a
development container proof with a read-only source mount, separate from final release provenance.

The visual run published 12 boulder and 15 short-cliff hypotheses, and retained 18 review scenes.
The ordinary map exposes the 12 boulder proposals; the short-cliff hypotheses remain withheld
because visual appearance alone does not establish their height or base measurements. The main
block has a resolved 431.26 m² bounding footprint and an uncalibrated ranking score of 0.0700.
Height is explicitly unknown. Its actual candidate, ordinary-map and source-scene API responses
passed verification, together with completed processing status and rejection of a receipt bearing
the wrong worker image. The source covers 46.875% of this cell; this is not a whole-cell accuracy
or coverage claim. A previous local-venv attempt produced a genuine partial checkpoint before a
test-harness pause error; its HTTP evidence is retained separately. The successful container run
started fresh with its own image identity and did not reuse or rewrite that checkpoint.

## Geology and tests

For the bounded beach query `[-9.12, 38.425, -9.075, 38.455]`, the reviewed harmonized LNEG 50k and
200k vectors returned no units. The 1M vector returned five broad mixed geological units, retaining
sandstone, limestone, dolostone, marl and mudstone constituents where described. These descriptions
supply broad context and **NO_VETO**; they cannot establish the absence of an individual block on
sand. Dataset scale, coverage, original terms, rights and source checksums are retained in the
import packets. The [geology reference](bouldering-geology.md) separates lithology, deposits,
behavior and detector controls.

Eleven native tests cover adjacent distinct objects, a block with multiple summits, deep saddles,
native nodata, winding tall cliffs, 2–10 m face boundaries, missing crests, obstructed bases, aprons,
half-open window ownership and source-digest binding. Three preparation tests check native pixel
preservation, bounds, corrupt/path-traversal inputs and refusal of the old profile protocol.
Contract and importer tests cover geological evidence and bounded acquisition. Real PostGIS tests
verify mapped/mixed NO_VETO, strong applicable UNSUITABLE rejection, base/face separation, street
and building exclusions, uncertain road buffers, nearby object identity, receipt binding and
invalid/out-of-bounds geometries. Their immutable fixtures are rolled back after each test.

The actual freeze service was exercised with 101 physical objects across three independently
assigned training areas. It rejects insufficient negatives and insufficient areas, freezes current
map context for both predicted objects and human-marked misses, leaves uncovered objects unknown,
and retains immutable human revisions through subsequent corrections. Verified field context
continues to govern a geological veto while mapped talus remains available for ranking/reporting.

The [release source and scene admission proof](evidence/discovery-release-source-wiring-proof.json)
rechecks all three exact seed assets and both genuine completed native receipts against the current
scan contracts. Under the actual `rockdev_api` database role, both source registrations queue the
same single 512 m beach cell. The original half-metre interior margins leave registered geography
covering 62.2805% for LiDAR and 46.7408% for imagery; native pixels cover 62.5% and 46.875% respectively.
All 42 produced scene coordinates are valid, and the existing coverage rule retains 2 LiDAR and
18 visual windows. No national terrain or imagery coverage is inferred from this seed.

Scene admission now binds the source ID and CRS, native pixel resolution, north-up transform,
window extent and its derived map boundary. SCAN receipts additionally bind raster origin and
dimensions to the corresponding completed run and require the retained raster artifact in the
receipt. A one-centimetre geometric tolerance accommodates numeric reprojection and GeoJSON
rounding; shifted pixels, zero resolution and inconsistent bounds are rejected without repair.
Twelve focused tests cover these checks, two-modality physical annotation agreement, runtime
database grants and the full frozen-training-context workflow. The real retained scene replay
passed after the change, with every database write rolled back.

HTTP/PostGIS evidence tests also exercise upload completion, exact photo/object/observer/visit
binding, material rejection and a later mixed-context correction. The external protected-media
verification response is a fixture; the upload intent, media binding, immutable observations,
geological assessment and transaction rollback are real. Current place-service tests create and
relocate human boulders, verify both modalities queue retained source windows, and confirm that
source acquisition itself creates no human training labels. Model-reconciliation tests verify
that a visual activation supersedes only obsolete visual scan work and queues one replacement.
The [evaluation reference](discovery-evaluation.md) documents geographic separation, repeated
object counting, independent per-class promotion checks, and the remaining cross-raster
background-association limitation.

The current DGT acquisition path also accepts the actual ORTOS-2025 five-band source. The
[retained original profile review](evidence/dgt-rgb-profile-review.json) binds the original
`464-4` COG and acquisition receipt by checksum, with [actual GDAL metadata](evidence/dgt-ortho-464-4-gdalinfo.json).
Acquisition, source inspection and preparation accept only named Byte RGB, RGBA, RGB-NIR or
RGB-NIR-Alpha layouts in that order. Preparation takes bands 1–3 for RGB and uses explicit alpha
or the native dataset mask for validity. NIR remains in the immutable original and cannot become
opacity; undefined, reordered and non-Byte extra bands are rejected.

The [actual-source pixel proof](evidence/dgt-ortho-original-rgb-proof.json) verified all 166,011,463
original bytes, inspected the five-band source and prepared a 64 m crop at its native 0.25 m
resolution. RGB pixels and alpha validity matched the original exactly. This took 4.60 seconds
and 149.15 MiB peak memory in a bounded development container. Sixteen acquisition-agent tests
and eight inspection/preparation tests passed, including zero-valued NIR, opaque black RGB and
an internal validity mask. No source bytes, production records or issued work receipts changed.

Reviewing more source-visible objects and human field observations remains necessary to estimate
detector quality. See the [upstream repository assessment](mn-rock-finder-assessment.md) for the
useful processing ideas and their limits.
