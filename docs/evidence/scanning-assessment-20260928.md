# Scanning assessment — 2026-09-28

This records the assessment before the user requested image scanner retirement.
The current implementation is described in [LiDAR discovery](../LIDAR_DISCOVERY.md).

## Conclusion

Both detector paths have completed genuine production work and published retained
outputs. Neither currently processes new cells: the national processing control
is paused. Imagery remains a bootstrap review path, and neither detector has a
completed accuracy evaluation in production. Successful execution does not
establish reliable boulder detection or climbing suitability.

This assessment reads production state without changing controls, issuing work,
or activating models. It combines source review, historical native receipts,
current database reads, a bounded upstream inventory request and isolated tests.
It does not qualify fresh inference with today's deployed worker image or a new
authenticated DGT download.

## Production state

Reads were captured on 2026-09-28 between 21:33 and 21:39 UTC. The live application
source is `420663a`; the reviewed checkout is
`1b746f20b2bb02f37dcedc504add43903441ff39`.

| Measure | LiDAR | Imagery |
| --- | --- | --- |
| Completed scan jobs | 806 | 12 |
| Queued scan jobs | 545 | 180 |
| Retained map publication versions | 558 | 12 |
| Distinct published cells | 356 | 7 |
| Latest completed scan, UTC | September 20, 13:55:57 | September 20, 00:00:37 |
| Current engine | Terrain geometry | OWL-ViT bootstrap |
| Activated trained models | 0 | 0 |

Job and publication counts include repeated policy runs; they are not counts of
unique surveyed locations. Queued jobs include historical work that is not
eligible under the current selection and controls.

MAINLAND national processing has been paused since September 20 at 14:00:35 UTC.
AZORES and MADEIRA are also paused. The automatic scanning flag and revision 4
scanning plan are enabled, but the separate national pause still prevents scans
and source registration. No scan job is currently eligible. Learning controls
are individually unpaused; that does not override national processing controls.

The active Arrábida/Sesimbra stage contains 585 cells: 165 SCANNED, 214
UNAVAILABLE with `VERIFIED_NO_USABLE_DATA`, and 206 PENDING. Of the pending cells,
62 report `REQUIRED_INPUT_UNRESOLVED`, one reports `REQUIRED_SCAN_PENDING`, and
143 have no reason populated. Verified unavailable cells are not execution
failures. The precise missing input for the 62 pending cells was not established
by the retained cell read; this report does not infer it from old plan notes.

Seventeen completed acquisition receipts retain 22,676,570,154 source bytes.
The acquisition plan has 17 completed and 1,532 queued cells. The registered
inventory contains six LiDAR and three imagery sources, including five LiDAR
and two imagery sources linked to acquisition receipts. These are limited
source holdings, not nationwide input coverage.

## LiDAR path

The worker prepares native 0.5 m DGT MDT terrain rasters, then performs geometric
height, slope and connected-base analysis. The optional learned terrain branch
requires an activated model; none is present.

A retained September 20 scan receipt for job
`83f931b5-39d2-57c7-bd38-4f47c153d088` shows a completed GEOMETRY run with 16
windows, 1,048,576 valid core pixels and 102 proposals. Worker wall time was
19.79 seconds and reported peak memory was 491.18 MiB. Its frozen policy is
`discovery-v5.8`: boulders and short cliffs have a 2–10 m height range; apron
source faces must exceed 20 m.

This proves actual native geometry execution and source-bound results. It does
not show recall, precision, exposed rock material or suitability for climbing.
The effective read currently admits 2,452 boulder, 24,732 low-cliff and 917
cliff-to-apron leads; those counts are not verified detections.

[DGT's data specification](https://www.dgterritorio.gov.pt/atividades/cartografia/cartografia-topografica/modelos-digitais)
distinguishes MDT ground terrain from the LAS/LAZ point cloud and MDS surface
model. MDT excludes vegetation, buildings and artificial above-ground structures.
Inference: the terrain-only representation may lose useful individual-object
shape information, depending on ground classification and raster interpolation.
Known boulders must be checked against the actual inputs before claiming that
these rasters preserve their shapes adequately.

## Imagery path

The native path prepares RGB and validity masks, scans overlapping windows,
retains resumable checkpoints and binds results to the issued source and worker
image. RGB preparation handles NIR and alpha separately.

A retained September 20 scan receipt for job
`827ad293-0048-5d56-bddf-cc1cd590dd95` shows a completed OWL-ViT run: all 289
windows completed, producing 26 hypotheses. It used 256-pixel windows with
128-pixel overlap and a score threshold of 0.03. Worker wall time was 280.92
seconds and reported peak memory was 1,066.47 MiB. Eight object extents remained
unresolved; height verification was explicitly pending. Scores are not calibrated
probabilities of rock presence.

All 234 retained raw visual hypotheses have unknown height. The effective read
contains 102 standalone VISUAL objects, all excluded by the bootstrap review
gate, sometimes also by unresolved extent or unverified boulder height. This is
intentional admission policy, not proof that imagery failed to execute. They
remain provisional review leads. One admitted object has both LIDAR and VISUAL
evidence, with geometry selected as the primary evidence.

There are two annotation revisions, zero frozen training snapshots and zero
completed discovery evaluations. Neither modality has a registered trained model
or activation. The evaluation/promotion machinery exists, but production has
not established detector accuracy through it.

## Runtime and upstream limits

The sampled native receipts name historical worker image
`sha256:2766942e0d391e538d964be8c3aae9aeaf42fda2177aba6981a6e449fd09f4aa`.
The currently retained signed terrain worker is
`sha256:b7eda2d2b34f40475bf502ed5768a84e750f06fa2dd7d7ed4dd98be55922e35b`,
whose source label is `b0a338c2af6e65f7b903abcc5c3e2eb794e7b8e8`.
Historical successful receipts must not be represented as a fresh live run of
that image.

A bounded GET from production to the DGT CDD collections endpoint returned
HTTP 200 with an 81,062-byte JSON response in approximately 51 ms. This establishes
inventory reachability during the assessment. It does not establish current
authenticated download access or the separate orthophoto WMS service's health.

## Verification

All 113 focused isolated tests passed:

| Suite | Passed |
| --- | --- |
| Terrain worker contracts and execution | 14 |
| DGT acquisition security and provider inventory | 18 |
| API scan validation, evaluation and geology geometry | 27 |
| Python terrain, input preparation, source inspection, publication and masks | 54 |

The Python suite uses actual numerical/raster processing and publication
derivatives. The final command was:

```sh
PYTHONPATH=scripts TMPDIR=/dev/shm \
  /home/sidecar/.cache/rockdev-python-gate/bin/python -m unittest \
  scripts/test/test_discover_terrain.py \
  scripts/test/test_prepare_discovery_cell.py \
  scripts/test/test_prepare_discovery_imagery.py \
  scripts/test/test_inspect_discovery_source.py \
  scripts/test/test_publish_discovery_map.py \
  scripts/test/test_scan_policy_mask.py
```

Earlier failures are retained: the default host Python lacked numpy; an initial
run in the existing gate environment passed 53/54 because the map publisher
correctly refused the local disk's less-than-20% free-space reserve. The final
54/54 run used private tmpfs with sufficient space. No reserve guard was disabled
or mocked. That local storage condition is not evidence of production exhaustion.

Private evidence is under
`/home/sidecar/rockdev-release-artifacts-20260927/scanning-assessment-20260928/`.

| Evidence | SHA-256 |
| --- | --- |
| `state.json` | `744b2e6869cc8d8f0fd2fef4b51f9c2760642cf65237d17b4ebf250abf6e8554` |
| `diagnostics.json` | `bb6a4c8d4beeb856d9cb918cf209f3a9a70563967c30fc2a111f24ce01b3e86d` |
| `acquisition.json` | `7242a4e33c702bb570ace32e70975e66c9ae706c851e197f7dedd750e7a58120` |
| `fusion-and-inputs.json` | `2bab4918374ca03f8fecea33a937da060f5d659d9d88d12e3f7fb1832f0d25fe` |
| `native-tests.log` | `547c224bfec56cde59e86a7280082621fef0036aaaed09c057d022626e4ba83d` |
| `native-tests-tmpfs.log` | `9061402cf9fd215cd4c53a0fd0e1678da907126cf54a7eb92b047c830b1d32a2` |

## Work needed to qualify the stack

1. Reconcile the national pause with the intended scanning operation and resolve
   the required input gaps in the selected stage.
2. Run a small paired LiDAR/imagery cell through fresh acquisition, today's worker,
   receipt validation and map publication when processing is authorized to resume.
3. Review known boulders, short cliffs and explicit negatives across geographically
   separated areas; measure misses and false detections through the existing
   evaluation contract.
4. Complete imagery extent, presence and height verification and gather sufficient
   annotations for a qualified trained model.

The existing pause was preserved throughout this assessment.
