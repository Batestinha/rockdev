# Discovery storage retention

The detector keeps immutable source descriptions, scan receipts, candidate evidence,
prepared rasters needed for publication, published map products and useful checkpoints.
These are separate from disposable working files.

After a job's completed receipt is acknowledged, the worker removes its working
directory. Retained artifacts have independent content-addressed hard links, so
removing a working link preserves the result. A checkpoint or running job is never
eligible. The API records authorization before removal and an immutable completion
receipt afterward; interrupted deletion resumes against the original file inventory.
Unexpected files, changed inodes and symlinks stop cleanup.

Raw orthophoto inputs expire once all issued scans using their shared checksum are
terminal. Pending registration and active work keep their inputs. The acquisition
worker uses the existing immutable raw-object retention ledger and checksum-verified
reacquisition path. LiDAR inputs remain subject to the managed-data pressure policy.
Publication uses retained scan rasters and does not require raw orthophotos to remain.

National map imagery uses the same online mosaic everywhere, including Arrábida.
The 2025 DGT detail service falls back to the 2018 DGT service. No regional imagery,
terrain, slope or contour archives are required by the application or deployment.
The national vector map, trails, routing shards and visualization DSM remain local.
LNEG 1:50,000 originals, display derivatives, printed legends and the complete
official CGP50k vector snapshot are retained locally in content-addressed releases.
Application and offline-pack reads do not depend on the LNEG public service.

Rendered delivery tiles form a separate 128 GiB cache. Cache admission removes
unpinned tiles unused for seven days, oldest first, and respects the 20% disk reserve.
Catalogue retirement clears obsolete cached tiles through recorded removal actions.
Offline packs keep their own bounded store and expiry ledger.

For an existing installation, run the image-owned `retire-local-map-rasters.mjs`
with reviewed before/after manifests during the coordinated release, then run the
detector's `--retention-only` mode and `cleanup-completed-orthophotos.ts --root … --apply`
under the shared heavy-work lock. The first operation validates retained national
artifacts and refuses unfinished offline packs. These operations preserve historical
manifests and receipts and report reclaimed physical bytes, accounting for hard links.

This policy bounds disposable working data. Published results, evidence, database
growth and retained release images still require capacity monitoring and a separate
decision before archival or deletion.
