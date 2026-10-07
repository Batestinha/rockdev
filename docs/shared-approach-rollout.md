# Shared approach rollout

The coordinated entry-free contracts are workspace 14, sync 11, map pack 10,
Rockdev access 3, Catalog proposal/capabilities 6, Catalog access feature 5 and
Sector access 5. Map-pack v9 remains bound to the historical workspace 13
shape; older snapshots, packs and journals remain immutable. Historical map
packs never mount routing files.

## Gates

1. Verify the Platform operation inventory and deploy RockDB migrations through
   `027_entry_free_shared_access.sql`. Keep publication receipts and previous
   images. Verify Catalog v6 capabilities, Sector-access v5 reads and a curator
   round trip before switching Rockdev authoring.
2. Deploy RockDev migrations through
   `267_map_pack_v10_entry_free_workspace.sql` and the matching APIs and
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
5. Complete fresh and upgrade PostGIS checks, workspace v14/sync v11/map-pack
   v10 plus retained workspace v13/sync v10/map-pack v9 compatibility,
   authorization, network, saved approach and publication checks. Retain the
   actual compatibility receipt. A new explicit registration operation can set
   `selectForAuthoring` and `activateSharedApproaches` true with that receipt's
   SHA-256 and the exact previous network release. Activation converts legacy
   writes made since migration and fences further legacy writes atomically.
   Deploy the matching PWA with `VITE_ROCKDEV_SHARED_APPROACHES_ENABLED=true`
   and the API with `ROCKDEV_OFFLINE_SYNC_V10_ENABLED=true`. Confirm new
   publication snapshots use Rockdev promotion v6 and RockDB proposal v6;
   Rockdev promotion v5 writes must return `upgrade_required`.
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
v10 journals and their original receipts encrypted for explicit reviewed v11
recovery; do not rewrite them as v9 or remove their pinned network artifacts.
Applied database migrations, accepted identities and retired records remain
retained.
