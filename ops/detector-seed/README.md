# Detector artifact seeding and model lifecycle

Detector source and model bytes enter production only through separate immutable seed images. The
seed process has no network, reads and writes sequentially with an 8 MiB buffer, verifies exact
byte sizes and SHA-256 digests, fsyncs files and parent directories, and refuses a conflicting
destination. Production never mounts a development source directory.

## Reviewed source image

Prepare the image context on the same encrypted development filesystem as the protected source
artifacts. The preparer uses hard links so validating the 4,613,384,025-byte COG does not create a
second local copy. Run only one preparation or seed operation at a time.

```sh
install -d -m 0700 /absolute/protected/detector-source-context
install -m 0600 "$PWD/ops/detector-seed/arrabida-bootstrap-v3.job.json" \
  /absolute/protected/arrabida-bootstrap-v3.job.json
npm run prepare:detector-source-seed -- \
  --source-manifest /absolute/protected/arrabida-source-manifest.json \
  --lidar-cog /absolute/protected/arrabida-lidar-analysis-v2.cog.tif \
  --land-aoi /absolute/protected/arrabida-land.geojson \
  --access-ways /absolute/protected/arrabida-access-ways-v1.geojson \
  --bootstrap-job /absolute/protected/arrabida-bootstrap-v3.job.json \
  --output /absolute/protected/detector-source-context
docker buildx build --pull --provenance=true --sbom=true \
  --build-context detector_source_seed=/absolute/protected/detector-source-context \
  --build-arg ROCKDEV_NODE_IMAGE=node@sha256:REVIEWED \
  --file ops/detector-seed/Containerfile.source \
  --tag registry.example/rockdev-detector-source-seed:REVIEWED --push .
```

Record the registry-resolved digest as `ROCKDEV_DETECTOR_SOURCE_SEED_IMAGE`. The context preparer
accepts only this reviewed release:

- source release `81b5b6d3-a4c1-4814-8c68-9457708ae616`;
- source manifest SHA-256 `56ad6f122b1488a603b42ac0c605f8b62a5cfa2405b481700b3bea982f68a051`;
- LiDAR COG size `4613384025` and SHA-256
  `c3e4b31d2af3c37063aac7a804860d2faf3628df34eb970d2e59aeefe94a8866`;
- land AOI size `377445` and SHA-256
  `40e16eac6d791519e12c57d40f01346d16dda77be2d431e8734704a95bb7fc92`.
- access-way artifact size `2734083` and SHA-256
  `fa31a441b147af0f3f9cf19857a7f204e34daa79023745042d1aa6e03dbc88fb`.

The source seed includes the reviewed bootstrap job: 2 m analysis resolution, 0.35 heuristic
threshold, 12 m separation, 5,000-candidate cap, `HEURISTIC_BOOTSTRAP`, and `SHADOW`. It contains no
model or fabricated label file. The same seed carries the reviewed EPSG:3763 access-way artifact
required by detector source v2 and v4 generation jobs; it remains separate from the legacy v3
bootstrap source registration.

## Approval and bootstrap

Run `detector-data-init` and `detector-source-seed`, then start the compatible API and worker. The
worker verifies the source artifacts sequentially and registers their exact bindings. It stops at
`AWAITING_SOURCE_APPROVAL` without running the candidate generator. A `rockdev.admin` reviewer uses
the source view and v2 approval endpoint to approve the exact registered manifest digest. A
Platform release may instead carry one independently authenticated, expiring machine delegation
bound to the same source UUID, manifest digest, and review-reason digest. The Platform one-shot
approver calls the same v2 endpoint; both Platform and Rockdev retain request-bound audit evidence,
and the machine credential is rejected on every other route. The next worker pass
generates/imports the bootstrap run and its bounded feature batches. Do not declare
`FIELD_REVIEW` until `detector-rollout-readiness` validates an approved source, a successful local
worker receipt, at least one boulder candidate, and complete 16×16 feature rows.

## Development-only training and model image

Training starts only when the API exposes an immutable eligible snapshot. The trainer reads pages
through the independently authenticated HTTP boundary; it never receives a database credential.
Run it in the reviewed geospatial development image with a private token file and an empty
mode-0700 output directory:

```sh
python scripts/train-terrain-detector.py \
  --api-origin https://rockdev.internal.example \
  --token-file /absolute/private/detector-import-token \
  --snapshot-id SNAPSHOT_UUID \
  --snapshot-version 2 \
  --output /absolute/protected/model-context \
  --tree-sha256 REVIEWED_64_HEX_TREE_DIGEST \
  --trainer-image-digest sha256:REVIEWED_64_HEX_IMAGE_DIGEST \
  --trained-at 2030-01-01T12:00:00.000Z \
  --source-release-id 81b5b6d3-a4c1-4814-8c68-9457708ae616
docker buildx build --pull --provenance=true --sbom=true \
  --build-context detector_model_seed=/absolute/protected/model-context \
  --build-arg ROCKDEV_NODE_IMAGE=node@sha256:REVIEWED \
  --file ops/detector-seed/Containerfile.model \
  --tag registry.example/rockdev-detector-model-seed:REVIEWED --push .
```

The trainer emits canonical model and training-receipt JSON, a publication envelope, a dependent
CNN shadow job, and a model seed manifest. Run the model seed image once against the detector
volume, then let the worker publish and validate the shadow run. Activation is automatic only at
100 or more predicted holdout positives and precision of at least 0.75. Activation publishes the
dependent `AUTO_CREATE` job; it does not rewrite the shadow job or historical snapshots.

There is intentionally no model image or `ACTIVE` claim in a source-only rollout. Genuine field
evidence must reach the snapshot and activation gates first.

## Stage validation

Run the operator-profile readiness container with the strongest stage actually proven:

```sh
ROCKDEV_DETECTOR_ROLLOUT_STAGE=SEEDED rockdev_compose run --rm --no-deps detector-rollout-readiness
ROCKDEV_DETECTOR_ROLLOUT_STAGE=FIELD_REVIEW rockdev_compose run --rm detector-rollout-readiness
ROCKDEV_DETECTOR_ROLLOUT_STAGE=ACTIVE rockdev_compose run --rm detector-rollout-readiness
```

`SEEDED` checks exact source files and the immutable seed receipt. `FIELD_REVIEW` additionally
checks database registration/approval, bootstrap job and worker receipts, boulder candidates, and
feature completeness. `ACTIVE` additionally requires a model seed receipt, eligible training
receipt, active model, successful shadow receipt, and successful automatic-run receipt.
