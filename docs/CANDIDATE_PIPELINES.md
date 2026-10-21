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

Discovery separates **Opportunities**, **Sources**, and **LiDAR scanning**. Opportunities
combine the loaded map's machine records and saved search areas; source filters match any
contributor to a fused object. Distance ordering applies only to the loaded viewport.
Source photographs open in an attributed, keyboard-accessible image viewer.

The Sources panel exposes registered `rockdev.admin` operations for source configuration,
enable/disable, updates, and explicit activation. Custom sources accept complete GeoJSON
FeatureCollections (Point or Polygon, including holes; 32 MiB and 200,000 features maximum).
Stable feature IDs or a mapped ID property are required. An unclassified polygon stays an
imported search area until reviewed. Built-in source keys remain stable; custom keys use
`CUSTOM_` followed by 32 hexadecimal characters.

Updates run through the existing resource-admitted dataset-refresh dispatcher. They produce
a durable preview with added/changed/removed/invalid counts and bounded location samples.
Only explicit activation changes the current snapshot. Failed jobs can retry; stale previews
cannot replace a newer snapshot. Disabling a source hides its unreviewed contribution while
retaining reviewed places and previously activated evidence. Each worker attempt owns and
removes its exact temporary directory. Raw import inputs, audit and snapshots remain evidence.

Roll out Platform's registered operations, migration `335_discovery_sources.sql`, and the
Rockdev API/web/operator cohort together. Point the existing dataset-refresh systemd service
at the corresponding Platform release's dispatcher; preserve admission, holds and leases.
For rollback, restore the previous signed application releases and dispatcher pointer, leaving
the additive schema and immutable evidence intact. Back up the migration ledger, pipeline
settings and prior function definitions before applying the migration.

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
