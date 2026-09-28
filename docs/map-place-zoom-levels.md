# Named place zoom levels

Both renderers and the map-node viewport API use `buildMapNodesV1`. Saved
workspace snapshots run the same function locally after applying filters.

| Visible container through this zoom | Next level above it | Explore zoom |
| --- | --- | --- |
| Region: 12.60469 | Area | 13 |
| Area: 14.84809 | Sector | 15 |
| Sector: 16.85221 | Boulder | 17 |

These boundaries come from the user's three screenshots. Both renderers use
the camera URL's five decimal precision to avoid floating point drift. Footprint size,
child separation and the retained legacy `revealChildrenAtZoom` field do
not change these presentation levels. Filters can show a chosen kind without
its excluded ancestors; unparented drafts remain visible.

Place feeds contain named `PLACE` nodes only. Numbered map clusters are
reserved for scan candidates. The v1 `COUNT_GROUP` read variant is retained
for compatibility and for a tap-only overlap chooser; it is never rendered
as a numbered place cluster. Tapping coincident named markers opens an
accessible list and fans letter/icon markers with leader lines. Selecting a
place preserves the camera; Explore children and Show on map move it.

Viewport filtering happens after hierarchy traversal. If a container's label
is outside the viewport but one of its descendants is inside, its named
marker uses the first visible descendant as its display anchor. The original
place identity and footprint remain intact.

Geographic assignment distances are separate global administration settings;
see [Geographic container distances](geographic-container-distances.md).
