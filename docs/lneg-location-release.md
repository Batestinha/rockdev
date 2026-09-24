# Location-matched LNEG raster release

The `/v5/rockdev/geology/*` routes use LNEG OGC lithology to select 1:50k, 1:200k, or 1:1M at every point and tile pixel. A raster release is inactive until its originals, printed legends, and map tiles have been retained and checked. The UI reports missing local pixels transparently; it never substitutes a coarser map.

## Source intake

- Use the [LNEG OGC collections](https://ogcapi.lneg.pt/collections?f=html) as the only lithology source. Fetch every page for the matching scale and intersect the complete feature geometries with official printed map footprints. Preserve polygons beyond mainland Portugal where the collection supplies them.
- Reuse the retained [1:50k carta originals](https://geoportal.lneg.pt/pt/dados_abertos/cartografia_geologica/cgp50k). The existing `acquire-lneg-cartas.py` and `complete-lneg-downloads.py` retain official documents and georeferenced ZIPs. The 1:50k official sheet index is acquired by `acquire-lneg-index.py`.
- Acquire all matching official [1:200k sheets](https://geoportal.lneg.pt/dados_abertos/cartografia_geologica/cgp200k) and the [1:1M map](https://geoportal.lneg.pt/pt/dados_abertos/cartografia_geologica/cgp1m). Keep their official image or raster, PDF, printed legend images, download receipt, and rights evidence. LNEG identifies these map datasets as [CC BY 4.0 high-value data](https://geoportal.lneg.pt/pt/dados_abertos/dadoselevadovalor/). A generated world file is georeferencing evidence, not an official original.
- Store each original, georeference report, printed legend image, and derived PNG PMTiles archive under `discovery/artifacts/sha256/<first-two-hex>/<sha256>` in the managed discovery volume. The artifact record contains its byte size and media type. Keep the download URL and acquisition timestamp with each original.

## Release gate

Build a `topomare.rockdev.lneg-raster-release.v1` JSON manifest as defined by `LnegRasterReleaseSchema`. Its maps contain official scale, actual georeferenced footprint, at least three checked control points, measured alignment error, source CRS, rights, original receipts, printed legend images, and the PNG PMTiles archive with its zoom range. The `manifestSha256` is the SHA-256 of the canonical JSON content excluding `id` and `manifestSha256`. The manifest ID is immutable.

Use `scripts/import-lneg-raster-release.ts <absolute-manifest-path> <manifest-file-sha256>` in the operator container. Import verifies every retained artifact hash and raster archive and rejects a map whose footprint has no matching OGC lithology at its scale. Check the release against the full official footprint inventory before adding `--activate`; import alone leaves the previous active release in place. Activation changes only the display release. Previously applied scanning plans and historical carta records remain retained.

## Staging checks

For locations in each scale, at polygon boundaries, sheet seams, islands, and local raster gaps, compare `/v5/rockdev/geology/context` with composite tile pixels and `/v5/rockdev/geology/legends`. Verify all matching maps appear at seams, missing pixels stay transparent, and an OGC failure surfaces as an error. Build a v7 offline pack for a mixed-scale viewport and compare its frozen point context, rendered pixels, and printed map list with the online results at the same observation. Monitor OGC failures and context-to-raster scale mismatches after client cutover.

An active release must not be published until the complete matching official footprint inventory, source rights, hashes, and pixel samples have passed these checks. The codebase has no LNEG source maps checked into Git; this gate depends on the retained data volume.
