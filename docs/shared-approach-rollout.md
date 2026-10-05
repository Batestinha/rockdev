# Shared approach rollout

The coordinated contracts are workspace 13, sync 10, map pack 9, access 2,
Catalog proposal 5 and Catalog access feature 4. Older snapshots and journals
remain immutable. Historical map packs never mount routing files.

## Gates

1. Verify the Platform operation inventory and deploy RockDB migrations through
   `024_convert_historical_sector_approaches.sql`. Keep publication receipts and
   previous images. Verify Catalog v5 capabilities and a curator round trip.
2. Deploy RockDev migrations through
   `252_product_place_quarantine.sql` and the matching APIs and
   workers. Keep shared authoring disabled while checking
   migrations, authorizations, topo verification and immutable images.
3. Build the original-node OSM export using the reviewed digest-pinned
   geospatial image, including Pyosmium 4.3.1. Run
   `scripts/build-approach-network.ts` in the operator image with the absolute
   export root, map store root and reviewed PBF SHA-256. Trail rendering remains
   independent of these authoring artifacts.
   National network storage is bounded at 8 GiB and 20,000 shards. Each shard
   remains bounded at 16 MiB and registration reads one shard at a time. The
   original-node mainland/island export exceeds the former 2 GiB total limit;
   browser search and per-shard memory limits remain unchanged.
4. Review a registration operation matching
   `ApproachNetworkRegistrationSchema`. It identifies the source commit/tree,
   manifest, build receipt and PBF digests. Keep `activateSharedApproaches` false
   for initial registration. Use the existing production Compose file plus
   `ops/production/compose.approach-network.yaml`, the digest-pinned operator
   image, reviewed operation file and its SHA-256. The container reads the owner
   credential privately and verifies every shard before registration.
5. Complete fresh and upgrade PostGIS checks, v13/v10/v9 compatibility,
   authorization, network, saved approach and publication checks. Retain the
   actual compatibility receipt. A new explicit registration operation can set
   `selectForAuthoring` and `activateSharedApproaches` true with that receipt's
   SHA-256 and the exact previous network release. Activation converts legacy
   writes made since migration and fences further legacy writes atomically.
   Deploy the matching PWA with `VITE_ROCKDEV_SHARED_APPROACHES_ENABLED=true`
   and the API with `ROCKDEV_OFFLINE_SYNC_V10_ENABLED=true`.
6. Production builds require `VITE_ROCKDEV_DRAWPILE_MODAL_ENABLED=true`; the
   release verifier also rejects compiled new-tab launch behavior, and deployment
   validation requires the matching web image label. Verify parent/frame/SW
   isolation, exact authentication origins, Google 3D, MapLibre, protected media,
   workers and PWA checks pass. Verify real native readiness and disconnection.
7. Restart the complete general RockDev E2E run against the final integrated
   release. Previous E2E runs are historical evidence, not final acceptance.

## Retained history

Valid Sector routes retain their native identity and exact saved coordinates.
Boulder routes remain visible as historical records. Explicit Sector
reassignment retains the original parking and vertices, appends Free endpoint
connectors when needed, and records the source digest and original mutation.
Authored characteristics require review for the reassigned path.

Converted approaches keep their original globally unique Catalog binding and
its legacy namespace. Acknowledged retirement proposals disappear from new
publication reviews. Historical Catalog ratings with missing observation
metadata expose that absence; new proposals require authored evidence.

## Rollback

Retain previous digest-qualified images and every referenced network release.
Disable shared-approach authoring before restoring a compatible release. Keep
v10 journals and their original receipts encrypted for later replay; do not
rewrite them as v9 or remove their pinned network artifacts. Applied database
migrations, accepted identities and retired records remain retained.
