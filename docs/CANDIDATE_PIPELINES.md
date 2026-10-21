# Candidate pipelines

A discovery candidate is one pipeline's evidence about a physical object
(`rockdev.discovery_objects`). The LiDAR scanner is one pipeline; imported
datasets are others. Review, place creation and the map treat them alike.

| Pipeline | Source | Produces | Default |
| --- | --- | --- | --- |
| `LIDAR_SCANNER` | Scan jobs and receipts | Direct candidates and search areas | Enabled |
| `ESPELEO_PT` | `https://espeleopt.com/data/caves.kml` | Caves and unexplored "Potencial" sites as boulder leads | Disabled |
| `OSM_FEATURES` | Geofabrik Portugal PBF, `scripts/extract-osm-candidates.py` | `stone`, `rock`, `cave_entrance` as boulder leads; `bare_rock` as exposed-bedrock areas | Disabled |

The Default column is the migration seed. Production currently has `ESPELEO_PT` and `OSM_FEATURES` enabled.

## Storage

- `rockdev.candidate_pipelines` holds each pipeline's label policy, default score, attribution and enabled flag.
- Imported records arrive as immutable `candidate_import_snapshots`. The newest row in
  `candidate_import_activations` is current. Re-importing the same source bytes is idempotent.
- Imported candidates have `job_id` NULL, `modality='EXTERNAL'`, their snapshot and record key.
  A record that keeps its key and stays within 50 m keeps its physical object across snapshots.
- `discovery_current_evidence_read` is the union of scanner evidence (unchanged rules) and the
  current snapshot of each enabled pipeline. Scanner evidence wins over imports for one object;
  the fused row lists `importPipelines`. Imports have no scan freshness, revision or height gate.
- Direct records within 15 m of an object of the same kind join it, so an OSM cave entrance and
  the espeleoPT record for the same cave are one object.

## Training labels

`rockdev.discovery_object_label_policy` keeps imported leads from teaching the scanner:

- An object with only imported evidence yields no labels.
- An object with both yields presence only through co-located `POINT_CLOUD_V1` evidence, never
  absence and never a missed-detection example. Aerial LiDAR cannot see into a cave.

## Search-area feedback

`rockdev.discovery_area_found_boulders` counts non-Busted, non-archived, non-quarantined boulders
created after the area: inside the footprint (holes excluded) for polygon areas, or within
`rockfallFeedbackRadiusMetres` of a retained rockfall point. Each adds `areaFindIncrement`
(0.04) to the score, up to `areaFindCap` (0.2). Saved search areas report the same count.

## Operating

```
ROCKDEV_CANDIDATE_IMPORT_DATABASE_URL=… npx tsx scripts/import-candidate-pipeline.ts status
… espeleopt [--file caves.kml] --actor <uuid>
… osm --features candidates.geojsonl --receipt receipt.json --actor <uuid>
… enable ESPELEO_PT --actor <uuid>
```

espeleoPT states no licence and withholds coordinates of vulnerable caves. Ask its maintainers
before enabling that pipeline in production. OSM data is © OpenStreetMap contributors (ODbL).

A browser toggle for pipelines needs a Platform integration-catalogue operation; until then the
operator command is the control.

## Isolation

An import does not take `rockdev:physical-place-groups`. Place creation and editing keep that
lock. Staging commits a few hundred records at a time under `rockdev:candidate-import:<pipeline>`
only. Activation writes the current-snapshot row and commits. Covered places are then queued in
batches of 200 under `rockdev:candidate-requeue`, which serializes imports with each other and
releases each batch before the next. A place created while that runs queues itself from the
boulder trigger. Enabling or hiding a pipeline commits the setting first, then uses the same
short requeue.

The operator job is `docker run` on the existing `rockdev_backend` network. It is not a Compose
service of project `rockdev` and it is not in `topomare-rockdev.slice`, so a Rockdev reload does
not wait for it. Container verification also ignores Compose one-off jobs (`com.docker.compose.oneoff=True`)
that an older launcher still labels as project `rockdev`. Host IO emergency remains a separate
gate: a busy disk can still delay a release, and the import does not raise that threshold.
