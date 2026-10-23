# Shared explorer adapter

Rockexplorer owns the map/list workspace, toolbar, common 2D layers and legend,
place symbols, hit chooser, context panels, measurement, location, geographic
results, route planner and guidance. Rockdev supplies its authorized domain
records and editing commands. 3D, discovery, administration and LiDAR remain
Rockdev extensions. Both apps pin the same immutable release tarball.

`/v1/providers/rockdb-explorer/tools/*` serves geographic search, bounded offline
search regions, routes and coordinate context. It requires the existing machine
provider bearer and rejects browser cookies. The geographic service is invoked
without a working-place provider. It cannot return Rockdev working search results.
The navigation inventory and asset endpoints expose only graph datasets in the
published map catalog and verify asset length and SHA-256 before returning bytes.

Catalog import, source provenance, topo publication and LiDAR training rules are
unchanged. Imported reviewed places remain ordinary Rockdev places. Shared UI
code must not import application contracts, read either database, or own credentials.

## Shared layers and access

Rockexplorer 1.2 owns thematic controls, the native vector renderer, rock patterns,
land legends, characteristic tags, display-only trail simplification and parking
symbols. Rockdev retains authoring and provider ownership. Its tests compare the
shared display taxonomy with the domain taxonomy to prevent visual drift.

The machine explorer provider publishes only available public display releases
and reads tiles through the same bounded cache as Rockdev. Parking and authored
free trail sections are viewport-paged context feeds. Approved Catalog snapshots
include problem descriptions and normalized direct characteristics, alongside
approach characteristics and linked parking. Existing immutable revisions,
source-import provenance and LiDAR training inputs retain their ownership.

`compose.explorer-provider.yaml` attaches the existing web gateway to the private
provider network under `rockdev-explorer`, with TLS on container port 8443 and no
published host port. The certificate and key are separate `web` category secrets
owned by UID/GID 101, mode 0600. The listener allows only the explorer machine
provider and Platform's request-authorization endpoint. Rotate its certificate
and the RockDB trust bundle together before expiry. No new gateway service or
cached authorization decision is introduced.

The basemap refresh preserves strict artifact fields and rebinds coverage receipts
when replacing an archive, retaining the previous archive as history. This fixes
repeated refresh failures without changing source data or disabling acquisition.
