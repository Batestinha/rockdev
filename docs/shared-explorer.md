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
