# Shared explorer adapter

Rockexplorer owns the map/list workspace, toolbar, common 2D layers and legend,
place symbols, hit chooser, context panels, measurement, location, geographic
results, route planner and guidance. Rockexplorer also owns canonical climbing
records and their rules; Rockdev transports authorized editing commands.
3D, discovery, administration, LiDAR and native drawing/field services remain
Rockdev extensions. Both apps pin the same immutable 1.13.4 release tarball.

`/v2/rockdev/geographic-search` forwards the original viewer's authorized query
to Rockexplorer geography `/v2/search`, also used by RockDB. Both map and list
show the shared Places & POIs results beside climbing results. The existing
machine provider routes remain compatibility transports for geographic tools;
they do not own a separate search index or climbing model.
The navigation inventory and asset endpoints expose only graph datasets in the
published map catalog and verify asset length and SHA-256 before returning bytes.

Rockingest supplies reviewed evidence directly to the climbing owner. Native
photos and topos reference the same canonical IDs used by the viewer. LiDAR
training consumes independently established places from both sources and
development, including bounded approximate area evidence. Shared UI code must
not import application contracts, read either database, or own credentials.

## Shared layers and access

Rockexplorer owns thematic controls, the native vector renderer, rock patterns,
land legends, characteristic tags, display-only trail simplification and parking
symbols. Rockdev retains editor workflows and native artifact providers. Its tests compare the
shared display taxonomy with the domain taxonomy to prevent visual drift.

The machine map provider publishes available display releases and reads tiles
through a bounded cache. Parking, approaches, problem descriptions and direct
characteristics come from canonical owner records. Historical Catalog snapshots
remain evidence; former publication gates return 410 after the authority cutover.

The production Compose manifest attaches the existing web gateway to the private
provider network under `rockdev-explorer`, with TLS on container port 8443 and no
published host port. The certificate and key are separate `web` category secrets
owned by UID/GID 101, mode 0600. The listener allows only the explorer machine
provider and Platform's request-authorization endpoint. Rotate its certificate
and the RockDB trust bundle together before expiry. No new gateway service or
cached authorization decision is introduced.

The basemap refresh preserves strict artifact fields and rebinds coverage receipts
when replacing an archive, retaining the previous archive as history. This fixes
repeated refresh failures without changing source data or disabling acquisition.

### Ownership completion, 6 November 2026

Rockexplorer owns access commands and sharing decisions as well as the
climbing record. Rockdev's access contracts re-export the owner schemas. Native
photos, Drawpile render generations, source topos, offline fields and Mergin
projections bind to canonical place/problem IDs; the specialist replica never
authorizes a human read or edit. Migrations 366–377 preserve native evidence and
provenance while removing dependencies on legacy canonical rows. The sharing
panel reads the owner's effective audience and links directly to RockDB.

Regions are roots, areas belong to regions, sectors belong to areas, and physical
places belong to sectors. The owner rejects skipped levels and nested sectors,
including edits to archived history. Display outlines contain their members and
child outlines; sibling outlines yield to neighbours without moving place pins.

Qualification includes owner-only upload/replacement, source topo admission,
original-credential offline edits, service-only Mergin echoes, preserved render
numbering and inherited privacy. Production Compose requires separate editor
and replica credentials; the existing provider trust bundle must include the
climbing owner's CA. Deployment and live acceptance are tracked in
Rockexplorer's `docs/climbing-core.md` and the retained release receipts.

Offline exports assemble the requested workspace before validating its complete
public schema. Intermediate compatibility versions do not repeatedly validate
and copy the national payload. Original-credential checks, inherited validation
and the final snapshot hash remain mandatory. The shared search surface compacts
empty climbing results to keep geographic results visible on mobile.

## Sport, trad and multi-pitch editing

The pinned 1.14.0 owner artifact adds cliffs, routes and pitches. Sector and cliff overview panels create routes; the route editor saves an ordered pitch sequence and its changes as one optimistic owner batch. Shared pitches are references to their original route. The editor retains source grades, French conversion ranges, protection, gear, length, belays, walking segments and rappel steps. Cliff and route media use native drawing bindings to the same owner identities.

Native migration 405 extends media bindings to cliffs/routes and line bindings to routes/pitches while retaining lifecycle, replacement and immutable render proof checks. Topos containing roped lines publish typed V2 references; boulder presentations remain V1. Reader upgrades precede new writers. Legacy Mergin field schemas keep their established meaning; roped authoring uses the owner editor.

### Pending source geography (Rules 9 reader qualification)

The owner may have a verified named physical cliff, while the original
cliff position or sector guide map still needs review. RockDev shows the
separate typed pending status and its retained reason on the shared detail,
map, browse/search, editor and supported saved-record paths. A route with
position processing opens its own record rather than relabelling its
parent location. Adjacent records share only the sector's map status from
the owner projection, not another route's position work. Independent
parking, paths, photographs, drawings and existing geometry remain visible.
A missing point or map alone does not mean pending work or verified absence.
The UI does not clear the status merely because a person opens an editor,
and does not mutate owner review or acceptance rules.

This is a private reader qualification requiring the matching immutable
Rockexplorer package. Both consumers must read the new shape before any
owner/producer gate is enabled; offline status is limited to downloaded
owner evidence, never reconstructed from missing local data.
