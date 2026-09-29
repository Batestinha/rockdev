# Immutable geology data releases

LNEG supplies the original mapped polygon units, names, lithologies and scales.
Rockdev supplies normalization, bilingual classification, indexed tiles, a
spatial index, integrity receipts and the compact filtering UI. Actual polygon
coverage determines the release extent, including island units where published;
collection metadata alone does not establish coverage.

## Off-host build

Use Node 22 and the pinned Shapely requirements from
`ops/images/geology-ingestion.requirements.txt`, in an isolated build environment.
Keep the build directory private. From the reviewed repository root:

```sh
python scripts/build-lneg-geology-source.py /absolute/private/build
python scripts/prepare-lneg-geology-coverage.py /absolute/private/build/geology.staging.sqlite
node --import tsx scripts/build-lneg-geology-tiles.ts /absolute/private/build build 4
```

The first two commands use the isolated Python environment. Only acquisition
contacts `https://ogcapi.lneg.pt`; coverage and tile compilation are offline.
Rerunning acquisition verifies receipts and resumes completed pages. Tile
compilation resumes completed packets for the same compiler fingerprint. A
changed compiler clears only mutable staging tiles. A sealed release is verified
and reused. Refreshes use a new build directory and never overwrite a retained
release. Complete coverage, inventory counts and SQLite integrity are required
before `release.json` is created. Both the SQLite file and the original-source
archive are content-addressed artifacts.

Qualify actual tile pixels and context at source boundaries, mixed units and the
reported Sintra view, including cold reads under the API's heap limit. Run the
focused acquisition tests using the same pinned Python environment:

```sh
python -m unittest scripts/test/test_geology_data_build.py
```

## Installation and activation

Build API, web and operator images from clean committed source with SBOMs and
provenance. Build `Dockerfile.geology-data-release` from that digest-qualified
operator, with a `geology-data` named build context containing `release.json`
and `artifacts/`. Retain and review the data image digest, manifest file SHA-256
and independent build evidence before production installation.

Apply the append-only migration through the reviewed operator image's existing
`migrate` service, targeting `231_geology_data_releases.sql`. Use the captured
runtime Compose and owner credential mount; do not execute application scripts
on the host or expose credentials in arguments or logs.

Merge `compose.geology-data.yaml` with the captured runtime Compose, set the
reviewed `ROCKDEV_GEOLOGY_DATA_IMAGE` digest and
`ROCKDEV_GEOLOGY_MANIFEST_SHA256` file checksum, and run only
`geology-data-install`. It verifies both artifacts, the canonical manifest,
inventories, complete sparse tile cover and spatial index before appending the
release and activation. Repeated installation is idempotent. A failed import
does not change the active release. Keep the credential-free import receipt.

Activate the application images through Platform's signed coordinated release
procedure. Qualify map pixels, filters, right-click context, saved offline
polygons and photo replacement on the public stack. Do not enable an unqualified
image. Preserve the configured Google build parameters and scanning pauses.

For a data rollback, append an activation of a previously verified release using
the same reviewed owner boundary. Retain every release and original-source
artifact. Application rollback uses the retained signed image release.
