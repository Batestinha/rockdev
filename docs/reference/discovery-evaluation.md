# Discovery learning evaluation

The API recomputes promotion metrics from predictions bound to a frozen source/annotation snapshot.
It requires every selected held-out scene exactly once, with the retained model, baseline,
thresholds and source checksums. A worker's claimed aggregate accuracy is not a promotion input.

## Geographic separation

Source registration assigns a deterministic partition from the native CRS and a 5 km spatial
group. The same group is used across LiDAR and imagery. The API rejects source windows within
100 m of an existing window in another partition. Frozen snapshots also reject a physical object
or spatial group appearing in more than one partition; the Python consumer additionally rejects
overlapping windows from the same raster across partitions. Independent coverage counts spatial
groups, so renaming a scene's display area cannot increase the coverage count.

## Object counting

Positive objects and true positives use stable physical object IDs. An object found in at least
one of its evaluated source observations contributes one true positive. Repeated overlapping
views cannot turn 20 physical positives into the 100 required for promotion.

Explicitly rejected objects also count once across observations. Anonymous false detections can
be associated when they share the exact retained raster checksum: window offsets place their
boxes in that raster's global pixel frame, and intersection over union must meet the frozen
matching threshold. The association uses one representative footprint per raster to avoid
merging a chain of nearby objects. Later explicit identity can join previously anonymous
observations. Additional detections of the same object within a single scene still count as
extra false positives.

Anonymous errors in different raster artifacts remain separate because the frozen learning
scene does not retain a common geographic transform for cross-artifact association. This can
conservatively overcount a repeated background error. Explicit shared object identity can still
associate it across artifacts. Counts should not be described as perfectly deduplicated physical
objects for unannotated background across independent raster artifacts.

Unreviewed background is unknown. A prediction becomes a false positive only in a fully reviewed
scene, inside an explicitly reviewed region, or when it matches an explicit negative for that
same candidate class. A negative low-cliff label alone does not establish that a boulder is absent.

POINT feedback is matched by whether an independently inferred object box contains the observed
location; a marker's pixel extent is not ground truth. BOX evidence retains IoU matching. A
detection overlapping both an accepted point and a busted point still incurs a false positive.
Precision describes reviewed locations, not the unobserved national background. Geographic
separation prevents training leakage but does not remove the selection bias of ordinary-use data.

## Promotion conditions

Promotion uses TEST feedback from ordinary use. Every modeled candidate class requires:

- At least 100 distinct positive objects across five spatial groups.
- At least 50 explicit negative objects when using partial feedback windows.
- Recall at least 85% and precision at reviewed locations at least 60%.
- Correct rejection of at least 80% of explicitly busted objects for partial feedback.
  This prevents an always-positive detector passing because accepts outnumber busts.
- No recall or F2 regression against the incumbent baseline.

Overall F2 must improve strictly, and overall recall must not fall. Precision is
`TP / (TP + FP)`, recall is `TP / (TP + FN)`, and F2 is
`5 TP / (5 TP + 4 FN + FP)`. Each class is checked independently, so a gain for boulders cannot
hide degraded short-cliff performance. An unchanged model does not pass by replaying equal scores.

Human corrections invalidate affected snapshots and model activations. The isolated PostGIS
tests exercise ordinary place feedback, current observation revisions, geographic separation,
and recorded-boulder relocation while retaining the original evidence. The dedicated evaluation
tests cover physical-object deduplication, shared-raster false detections, baseline binding,
unknown background, independent coverage and per-class promotion checks.
