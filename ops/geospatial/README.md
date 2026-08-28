# RockDev geospatial pipeline

This directory defines the offline, reproducible build boundary for the Arrábida pilot. Raw LiDAR
and satellite inputs are working data, never canonical Catalog state and never production API
mounts. Run the build only in a reviewed container image that supplies the absolute PDAL, GDAL,
rio-rgbify, Tippecanoe, and PMTiles executable paths declared by the build manifest.

## Reviewed DGT sources

The source review dated 2026-08-28 is recorded in
`evidence/dgt-source-review-2026-08-28.json`. Its SHA-256 is bound to the ready-to-add online
source in `map-source.dgt-ortosat2023.json`. The existing Rockdev Portugal PMTiles archive was
also inspected and fully SHA-256 hashed; its review is in
`evidence/rockdev-vector-review-2026-08-28.json`. `catalog.dgt-live.json` combines those two exact
sources into a schema-valid runtime catalog.

- `dgt-ortosat2023-rgb` is the real DGT OrtoSat2023 true-colour WMS. It is 30 cm Pleiades-Neo
  satellite imagery, covers mainland Portugal, allows anonymous browser viewing, supports
  EPSG:3857, and returns CORS-enabled JPEG tiles. DGT restricts downloadable COGs to eligible
  Portuguese public-administration entities. Rockdev therefore marks it view-only: no offline
  pack, redistribution, or analysis.
- `dgt-lidar-portugal-continental-2024` supplies LAZ plus 0.5 m, 2 m, and 10 m DTM/DSM GeoTIFFs in
  PT-TM06/ETRS89 with Cascais heights. DGT CDD downloads are CC-BY 4.0, so acquired inputs and
  attributed derivatives may be analyzed, redistributed, and packaged offline. The current
  supported acquisition is an authenticated CDD session or the DGT CDD Downloader QGIS plugin,
  in blocks of about 200 km2; DGT has not yet published the promised download API.

Run the credential-free upstream checks before every source review or release:

```sh
npm run validate:geospatial-upstreams -- \
  --manifest /absolute/rockdev/ops/geospatial/upstream-validation.dgt.json
```

The command performs bounded, no-redirect probes of the DGT availability/licence/metadata pages,
OGC collection, WMS capabilities, and one Arrábida JPEG map response. It emits response sizes and
SHA-256 evidence to standard output. It never authenticates to CDD.

`catalog.dgt-live.json` can be loaded directly through `ROCKDEV_MAP_CATALOG_FILE`. To reproduce it,
merge the DGT source into the reviewed immutable vector fallback:

```sh
npm run assemble:map-catalog -- \
  --base /absolute/rockdev/ops/geospatial/base-catalog.rockdev-portugal.json \
  --source /absolute/rockdev/ops/geospatial/map-source.dgt-ortosat2023.json \
  --catalog-version arrabida-dgt-2026-08-28 \
  --generated-at 2026-08-27T23:08:47.000Z \
  --output /absolute/catalog.json
```

The assembler refuses source-ID collisions and existing output files. The resulting catalog can
be loaded through `ROCKDEV_MAP_CATALOG_FILE` or embedded in a deployment manifest.

For the first LiDAR acquisition, import `arrabida-pilot-aoi.geojson` into the CDD portal or QGIS
plugin and request the 0.5 m DTM. The pilot polygon is approximately 96 km2, below the current
per-acquisition limit. Copy the delivered GeoTIFFs into protected build input, replace the input
placeholder in `build-manifest.dgt-arrabida.example.json`, record each file's byte length and
SHA-256, then run the container build. The DGT manifest intentionally omits a satellite GeoTIFF:
the public OrtoSat source is independently integrated as an online-only WMS.

The completed Arrábida release bindings are in
`map-sources.dgt-arrabida-lidar-2026-08-28.json`. They bind the DEM, slope, and contour sources to
the exact built byte lengths and SHA-256 values, the approved DGT review digest, and the zoom
ranges observed in the PMTiles headers. Assemble them with `catalog.dgt-live.json` only for the
matching protected artifact release:

```sh
npm run assemble:map-catalog -- \
  --base /absolute/rockdev/ops/geospatial/catalog.dgt-live.json \
  --source /absolute/rockdev/ops/geospatial/map-sources.dgt-arrabida-lidar-2026-08-28.json \
  --catalog-version arrabida-dgt-lidar-2026-08-28 \
  --generated-at REVIEWED_ISO_TIME \
  --output /absolute/protected-release/catalog.json
```

Before preparing the production deployment manifest, place the Portugal vector archive and all
three LiDAR archives in an owner-private build context using the exact manifest file names. The
production release builder verifies every byte length and SHA-256 before embedding them in the
pinned `rockdev-map-acquisition` image. During closed-ingress bootstrap, the operator-profile
acquisition service exposes those image-backed bytes at
`https://rockdev.topomare.de/acquisition/*.pmtiles`; the steady web tier later proxies the same
internal-only service. The final `https://rockdev.topomare.de/maps/*.pmtiles` URLs remain backed by
the separate writable map-data volume and cannot bootstrap themselves. Run `map-data-init` only
after a bounded range probe at the acquisition URL returns the PMTiles header rather than the web
application's HTML fallback.

## Reproducible artifact flow

The flow is:

1. Review each provider release, coverage polygon, license, offline/cache right, analysis right,
   redistribution right, and checksum. A source without affirmative reviewed rights is omitted.
2. Run `scripts/build-geospatial-artifacts.ts` against immutable LAZ/COPC or provider-derived DTM
   GeoTIFF inputs. Point clouds are ground-classified into a one-metre DTM; reviewed DGT DTM tiles
   are mosaicked and cropped directly. Both paths emit Terrarium DEM, slope raster, and two-metre
   contour PMTiles. An independently licensed satellite GeoTIFF may optionally emit a raster
   PMTiles mosaic; view-only WMS sources are never downloaded by this pipeline.
3. Create the catalog/deployment manifest from the emitted SHA-256 inventory. Hosted catalog
   sources must match acquisition URL, file name, byte length, and digest exactly.
4. Run `scripts/publish-geospatial-map-data.ts` through the production `map-data-init` operator.
   It downloads the four bounded immutable archives, verifies them before publication, and publishes
   `catalog.json` only after all archives are present.
5. Produce normalized 16×16 terrain patches from the same source release. Run
   `scripts/build-terrain-detector-run.ts` with an immutable compact-CNN model and immutable manual
   label set. The output is a content-addressed shadow or auto-create import document.
6. Import a `SHADOW` run, manually review at least 100 predicted candidates, and require at least
   75% precision. An administrator activates that exact source/catalog/model tuple before an
   `AUTO_CREATE` run is admitted. The API still suppresses every historical `BUSTED` site, active
   site, or higher-confidence run candidate within 250 metres.

`deployment-manifest.example.json` is structural documentation. Its `example.test` acquisitions,
checksums, byte sizes, review digests, and opaque subject UUID must be replaced with reviewed
release evidence. Do not deploy the example values.

The runtime remains provider-neutral: adding or replacing satellite/LiDAR providers changes the
versioned catalog manifest, not application code. The public browser sees credential-free map
URLs only; provider acquisition credentials, if ever required, belong outside RockDev and cannot
be embedded in the catalog.
