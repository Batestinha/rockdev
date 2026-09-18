# Discovery learning and CPU execution

The current worker uses the `/internal/v6/rockdev/discovery` lease protocol for source
registration, scans, training and evaluation. Its only native entrypoints are the image-owned
discovery scripts. It does not invoke the former point-patch candidate reranker.

## Independent detectors

| Detector | Input and output | Learning |
| --- | --- | --- |
| Native geometry | Native DTM windows; individual object footprints, low faces with measured crest/base geometry, and cliff-to-apron opportunities | Provides the initial terrain baseline and measured evidence |
| Terrain FCN | Five full-window terrain channels: local elevation residual, slope, relief, roughness and curvature; object centers and four box extents | A small three-level convolutional network, trained from ordinary-use source labels without geometric candidate seeds |
| OWL-ViT bootstrap | Overlapping orthophoto windows; independent rock/object boxes | Pinned open-vocabulary initialization until sufficient visual observations exist |
| MobileNet Faster R-CNN | Overlapping orthophoto windows; independent object boxes | Frozen pretrained MobileNet features, trainable proposal and detection heads, supervised by ordinary-use feedback with unknown pixels masked |

Visual windows default to 256 pixels with 128 pixels of overlap. Learned terrain windows default
to 256 pixels with 32 pixels of overlap. Only windows intersecting the owned scan core are processed;
the prepared halo supplies edge context. Evaluation uses the same overlapping inference windows.
Overlap suppression uses object-box IoU, never a blanket distance around existing candidates.

OWL-ViT weights are pinned to revision `cbc355fb364588351c5d51c7f74465e8e7ec6f72` of
`google/owlvit-base-patch32`. Prompt policy `aerial-rock-v1` uses “a boulder”, “a rock”,
“a large boulder viewed from above” and “a short exposed rock cliff”. Its provisional operating
threshold is **0.03**, established from the Praia da Califórnia validation diagnostic below.
This is an uncalibrated raw detection score, not a probability of a boulder or climbing suitability.
Learned visual and terrain models default to a threshold of 0.35, which their independent
held-out evaluation must qualify before activation.

Visual extent policy `individual-object-extent-v1` marks boxes covering more than 60% of their
source window, or touching at least three window edges, as `OBJECT_EXTENT_UNRESOLVED`.
Edge tolerance is the larger of two pixels and 2% of that dimension. These boxes remain in raw
scan evidence; default individual-object results and quality evaluation exclude them. A resolved
observation takes overlap-suppression precedence over an unresolved observation of the same object.

ML detections do not invent exposed height, face attachment or landing measurements. Visual-only
boulders retain `HEIGHT_UNVERIFIED`; image/FCN low-face proposals additionally retain
`BASE_GEOMETRY_UNVERIFIED` and `FACE_ATTACHMENT_UNVERIFIED`. A qualified 2–10 m short cliff needs
measured or human-verified geometry. Presence, bouldering suitability and access remain distinct.
Geological context and sourced rock behaviour are assessed separately by the API.

## Truth and reproducibility

Each source scene binds a raster artifact, source digest, window, geographic partition, immutable
annotation digest and per-object observation revisions. The worker checks the hashes and rejects
duplicate scene IDs, overlapping raster windows across partitions, or repeated physical objects
across partitions. The API independently assigns the geographic partition and checks staleness.

Accepting or busting a direct candidate and creating or correcting a located physical place
append an observation and queue source-bound feedback. No separate teaching editor or manual
training endpoint remains. The collector checks current observation revisions, source geometry,
spatial partitions and usable pixels. Missing sources wait without keeping the heavy scheduler
busy; source registration wakes waiting feedback. Human-find scans prepare both modalities.

A manual creation matches an existing physical candidate only when exactly one unclaimed
candidate footprint contains its location. A nearby ambiguous candidate (within **5 m**, configurable)
prevents another missed-positive example, while a farther manual creation supplies a new positive.
Distinct nearby physical records remain distinct. Stable object IDs deduplicate observations and
source windows. A correction supersedes feedback and invalidates snapshots that used the old fact.

A location supplies a POINT label. It has no extent-regression target. A retained human footprint
can supply a BOX label. Terrain uses class-specific known masks; partial visual training updates
only annotated-region classification and positive proposal anchors. Explicit absence rejects only
the named class. Neither modality turns unmarked neighboring pixels into negative examples.

Once a class has 50 positive and 50 negative objects across three training areas, one changed
example is enough to schedule training after a configurable cooldown (default **60 minutes**).
Training/evaluation is prioritized ahead of the automatic scan backlog. Independent geographic
TEST feedback supplies the promotion checks described in [evaluation](discovery-evaluation.md);
its locations never update model weights. Evaluation scans full windows without seeded proposals.

Rockfall search areas use a separate positive-outcome ranking path. Defaults are **50 m** minimum
spacing, **50 m** exclusion around direct boulder candidates, and **50 m** for feedback. Distinct
non-Busted boulders created after the area's first prediction count as positives; older places,
short cliffs and tombstones do not. Each find adds 0.04 to that area's ranking, capped at 0.2.
Zero finds is unknown. This is area-outcome reinforcement, not a physical-object training label
or a claim that the source cliff is itself a boulder. Raw receipts remain immutable when search-area
publication is rejected. Admission is decided once when a scan is published, and the release migration
removes unreviewed stored proposals that no longer meet current admission rules. An area can be saved
only as a Search Area, never as a boulder or short cliff.

Administrators can change distances and cooldown under “Learning from ordinary use”; writes
use a revision check and an audit event. Pausing and rollback remain available. Historic source
annotations and receipts are retained as evidence, but their former interactive workflow is gone.

Ordinary scans retain at most 16 object-centered scenes per modality. Priority/human-find scans
retain a regular grid, at most 64 scenes per modality, including places with no predicted object.
Previews and raster references are immutable artifacts; new exports initially contain no human truth.
Five-band RGB/NIR/alpha images use their actual alpha band. Black pixels remain valid image data.

Training checkpoints include parameters, optimizer state, deterministic scene order, progress and
Torch random state. Parameter hashes demonstrate updates; resumed terrain training is tested against
uninterrupted training. Completed models bind their architecture, snapshot and eligible candidate
kinds. Evaluation returns independent primary and incumbent/bootstrap predictions for API matching;
it does not use known annotation boxes as detector proposals or substitute a zero baseline.
Scan, training and evaluation checkpoints also bind the executing image. Local job directories
are scoped by job and image digest; an executable upgrade starts fresh work when the prior
checkpoint came from another image, preserving the earlier receipts and artifacts.

The worker is restricted to one CPU, bounded raster/model reads and one heavy job. ML calls normally
checkpoint after at most 840 seconds; the outer worker preserves stage progress across leases.
Cancellation waits for the child to checkpoint/exit. Model files are downloaded and verified during
image construction; inference runs offline. Artifact directories are mode 0750, files 0640, and
the API receives only group read/traversal access. Work and source directories stay private.

## Verification recorded on 2026-09-14

The isolated development tests used the pinned CPU environment with a cgroup limit of one CPU,
1792 MiB RAM and no swap. They used synthetic training truth; no production observations or models
were created.

* 18 native tests passed, including actual pretrained visual optimization, checkpoint resume,
  independent OWL-baseline evaluation, per-class masks, unseeded full-scene terrain inference,
  artifact/source substitution checks, source-scene export, five-band alpha handling and the
  unresolved-object extent policy.
* The complete native test process took **26.22 s** and peaked at **1013.47 MiB RSS**, using
  private disk-backed temporary storage and no swap.
* The current worker TypeScript build and all nine worker tests passed.
* The subsequent current-source native regression passed **19 tests** in **25.89 s**, with
  **1015.20 MiB combined cgroup peak**. A two-update LiDAR epoch preserved an inactive
  LOW_CLIFF annotation in its frozen snapshot while skipping the scene with no reviewed
  BOULDER coverage; an explicitly reviewed background scene still trained. This run used
  the pinned native environment with a read-only current-source mount.
* A focused source-void regression then passed in **1.96 s** (**434.93 MiB combined peak**):
  a reviewed box wholly within missing LiDAR pixels took no optimizer step, left the
  immutable scene unchanged, and produced the exact same trained parameters as the valid
  scene alone. An entirely unsupervised snapshot checkpointed zero updates and emitted no model.
* Two source-registration tests passed: native DTM and five-band orthophotos become independent
  source modalities, and changed acquisition bytes fail registration.
* A combined Node/Python v5 pilot processed a 100 m beach core from official 25 cm DGT imagery,
  producing 16 image windows, four review scenes and a valid completed receipt in **123.97 s**.
  Combined cgroup peak memory was **1325.1 MiB**. This first run used the initial 0.15 threshold,
  found zero objects and was treated as a failed sensitivity check.
* The final 256/128 image grid processed **25 windows** over the same 100 m core, returned
  **eight independent visual proposals** and retained four review scenes in **156.44 s**.
  Combined Node/Python cgroup peak was **1500.26 MiB**, below the 1792 MiB limit with no swap.
  The main exposed block was localized with a raw score of **0.0675** and a roughly
  **20.6 × 19.8 m** image box. No terrain proposals or human annotation boxes seeded the run.
* The exact production `discovery-native-runtime` Docker stage then passed all **18 native tests**
  in **12.12 s** as numeric UID 62004, with no network, a read-only root, one CPU, 1792 MiB RAM
  and no swap. This includes real pretrained optimization and resumed training.
* That image repeated the beach scan with the final extent policy in **45.80 s**, processing
  **25 windows** with **1208.37 MiB combined cgroup peak** and no swap. It retained **six localized
  boulder proposals**, including the main block at the same **0.0675** score, and marked the two
  broad proposals `OBJECT_EXTENT_UNRESOLVED`. Native process peak RSS was **1010.04 MiB**.
  The image IDs, raw result digest and complete output are bound in the execution receipt.
* A subsequent image derivative with the current checkpoint identity checks passed all **18 native
  tests** in **41.39 s**, with **1067.65 MiB combined cgroup peak** under the same restrictions.
  These checks reject scan, training and evaluation checkpoint reuse across image versions and
  verify that learned detections report their exact model and training-snapshot digests.

The follow-up diagnostic compared the visible main block with a nearby building window using
the same official imagery. The best main-block boxes correctly covered the block:

| Prompt | Main block | Nearby building window | Wider beach context |
| --- | ---: | ---: | ---: |
| a boulder | 0.0409 | 0.0049 | 0.0387 |
| a rock | 0.0540 | 0.0069 | 0.0585 |
| a large boulder viewed from above | 0.0492 | 0.0070 | 0.0475 |
| a building, diagnostic control | 0.0076 | 0.0336 | 0.0182 |

These are raw prompt scores from three diagnostic windows, not precision/recall estimates.
The subsequent seam diagnostic found that a 192 px window with 32 px overlap clipped the large block,
reducing its best score to 0.027. A 256 px context window correctly covered the block at 0.0345–0.0362.
The final image grid therefore uses 128 px overlap, which preserves a 25 m wide object in at least one
whole window at the DGT 25 cm source resolution. Source coverage and available context still matter.
Praia falls in geographic group `EPSG:3763:-17:-28`, assigned to VALIDATION by the API; the inspected
windows must not enter the TEST promotion gate. The screenshot was not converted into training
truth. General bootstrap quality remains unverified until independently reviewed geographic test
data exist; the automatic learned-model quality gate must not be bypassed.

The [source overlay](discovery-california-visual-20260914-native.png),
[vector plot source](discovery-california-visual-20260914.svg) and
[bound execution receipt](discovery-california-visual-20260914.json) retain the final evidence.
Yellow boxes show the six localized proposals; dashed gray boxes preserve the two unresolved
extents as audit evidence. The bootstrap still needs human rejection examples and independent
accuracy evaluation. All proposals retain unverified height. The combined Node/Python proof
used fixture HTTP transport; the subsequent proof tested the production native image stage
with a test-only derivative. Neither is a deployed production API or final worker-image test.
The [earlier worker overlay](discovery-california-visual-20260914.png) remains the record of
the combined execution before the extent policy was added.

The exact image request, source checksums, raw prompt scores/boxes and v5 development receipts are
retained under `/tmp/rockdev-discovery-visual-pilot` in this implementation workspace. The source is
the official DGT `Ortos2025-RGB` WMS, with the native EPSG:3763 request bounds preserved in its
acquisition receipt. The production dependency/model manifests are
`ops/images/discovery-ml.requirements.txt` and `ops/images/discovery-models.json`.
