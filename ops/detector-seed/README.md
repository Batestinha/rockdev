# Current detector source seeding and model lifecycle

Production source bytes enter through a reviewed immutable seed image. Current
jobs are queued through the API; the worker has no disk job inbox. Models and
canonical training receipts are published through the authenticated current
model boundary and retained in Rockdev. Model-seed images and epoch-1 bootstrap
jobs are retired.

A new workspace may deploy with `ROCKDEV_DETECTOR_ROLLOUT_STAGE=UNCONFIGURED`
and no seed image or registration setting. Keep the tuner disabled by default.
Run `detector-data-init` to prepare its empty source directory. After a reviewed
Area/source binding exists, include `ops/production/compose.detector-seed.yaml`
with the core Compose file and configure the exact image, registration and
`SEEDED` stage. Deployment validation then enforces the complete seed boundary.

## Prepare a reviewed source image

Use a strict `RockdevDetectorSourceV2RegistrationRequest` JSON file containing the
reviewed Area UUID, geometry revision, source release, all four artifact names,
sizes and digests, approval time, and physical access evidence. The same file can
be submitted in the Admin source view. The geospatial release must already exist
and the Area/source binding must remain current.

Prepare the context beside the protected source artifacts on the same encrypted
filesystem. The preparer validates the source manifest's release/COG/AOI bindings,
reads each artifact sequentially and hard-links it into the context. It emits a
content-bound registration file and a source-only v2 seed manifest. Run one
preparation or seed operation at a time.

```sh
install -d -m 0700 /absolute/protected/detector-source-context
npm run prepare:detector-source-seed -- \
  --registration /absolute/protected/reviewed-registration.json \
  --source /absolute/protected/detector-artifacts \
  --output /absolute/protected/detector-source-context
docker buildx build --pull --provenance=true --sbom=true \
  --build-context detector_source_seed=/absolute/protected/detector-source-context \
  --build-arg ROCKDEV_NODE_IMAGE=node@sha256:REVIEWED \
  --file ops/detector-seed/Containerfile.source \
  --tag registry.example/rockdev-detector-source-seed:REVIEWED --push .
```

Set `ROCKDEV_DETECTOR_SOURCE_SEED_IMAGE` to the registry-resolved image digest and
`ROCKDEV_DETECTOR_SOURCE_REGISTRATION` to the preparer's `registrationFile` value.
The image runs without a network as UID 62004, verifies sizes and SHA-256 values
using an 8 MiB buffer, fsyncs files/directories, and publishes without overwriting
an existing destination. Exact retries retain the same files and receipt.

Run `detector-data-init` and `detector-source-seed`. The current release requires
migration 055; applying it does not activate the client cutoff or feature flags.
After the coordinated current-client cutoff, register the reviewed source in
Admin, choose it for a generation profile, and queue a current shadow scan.
The independent machine-delegated DGT approval contract keeps its exact v2 scope.

## Current development-only training

Run the deterministic trainer in the reviewed geospatial development image against
an eligible current snapshot. It uses a scoped API credential and preserves its
canonical output files. Add `--publish` to submit through the current model boundary:

```sh
python scripts/train-terrain-detector.py \
  --api-origin https://rockdev.internal.example \
  --token-file /absolute/private/detector-import-token \
  --snapshot-id SNAPSHOT_UUID \
  --output /absolute/protected/model-output \
  --tree-sha256 REVIEWED_64_HEX_TREE_DIGEST \
  --trainer-image-digest sha256:REVIEWED_64_HEX_IMAGE_DIGEST \
  --trained-at 2030-01-01T12:00:00.000Z \
  --publish
```

The output directory must already exist and be private. The trainer emits model,
training-receipt and publication JSON. Publication verifies the retained snapshot,
spatial split, counts and digests. It does not create an epoch-1 job, seed manifest,
or activation. Queue a current SHADOW through `/v3/rockdev/detector/runs` after
publication. A completed independent shadow activates the bound CNN only when its
retained holdout receipt passes the 100-prediction/75%-precision gate, then queues
one current automatic job if the Area has an active profile. Native-image and
release acceptance remain required.

If publication needs retrying, use `--publication-file /absolute/private/publication-RECEIPT_SHA.json`
with `--api-origin` and `--token-file`. This resubmits the retained publication without
training again or changing its files. Do not include the training options in a retry.

## Stage validation

Run the read-only operator container at the strongest stage actually proven:

```sh
ROCKDEV_DETECTOR_ROLLOUT_STAGE=SEEDED rockdev_compose run --rm --no-deps detector-rollout-readiness
ROCKDEV_DETECTOR_ROLLOUT_STAGE=FIELD_REVIEW rockdev_compose run --rm detector-rollout-readiness
ROCKDEV_DETECTOR_ROLLOUT_STAGE=ACTIVE rockdev_compose run --rm detector-rollout-readiness
```

`SEEDED` verifies the exact registration, four source files and v2 seed receipt.
`FIELD_REVIEW` also requires a matching current approved Area/source binding,
a completed v4 shadow scan with candidates and complete features, and its exact
local worker receipt, run and native output. `ACTIVE` adds a current eligible CNN
publication, its independent activation shadow and a completed automatic run
with matching local receipts. The report includes remaining batch candidates;
Admin can continue them in batches of up to 100 Sectors.

Readiness uses the dedicated detector credential at
`POST /internal/v3/rockdev/detector-rollout-evidence`. It binds the request to the
complete reviewed registration and reads one consistent database snapshot. Old
rollout URLs, artifact manifests and epoch-1 receipts cannot establish readiness.
Historical files remain retained. Run these full artifact checks at source/release
integration milestones; focused implementation tests use the existing simulated
service and small artifact fixtures.
