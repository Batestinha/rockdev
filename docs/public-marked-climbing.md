# Marked climbing records in RockDev

`MARKED_PENDING` identifies an owner-authorized public record whose marked readings await a person. RockDev keeps the value, exact mark, reason and source note visible in browse, search, photo, detail and editing paths. Names copied into ancestry carry their own marks. The legacy hidden `PENDING` state keeps its existing editor review action.

The physical cliff mark covers the climb's relation to the named cliff. The association and reason appear in list, details, editing and map context. An independently positioned cliff keeps its own map feature. An unlocated cliff stays unlocated. RockDev does not reuse the marked association as a climb coordinate. Reviewers use per-field confirmation or the normal edit workflow. Confirmation re-reads the exact displayed revision and marked field; a concurrent correction requires refresh.

Source-backed line pending appears next to the affected photos and on the climb. An original photo may remain viewable without the pending ink. Matching stale composite artwork is withheld when the pending state is known, while another verified photo can keep its own artwork. Whole-climb pending applies across its photos. Offline screens retain the owner marks supplied with the saved snapshot. Reconnect for current source status, changed marks or confirmation.

Downloaded search rows preserve the saved record's marks. Breadcrumbs carry the mark for the exact displayed name. Hidden pending records and public records awaiting per-field confirmation both appear in the editor's review filter. Only the public state carries the `MARKED_PENDING` label. The map uses the source record's available point or footprint.

In the details editor, guide classifications and printed grade readings retain their typed source meanings. Edit these statements through the owner as separate information fields. The normalized grade keeps its existing editor and review rules.

## Reader-first release

Pin the same reviewed Rockexplorer artifact used by the owner and RockDB. Record its digest, the RockDev app revision and image identity, and desktop/mobile qualification receipts. Exercise marked search/browse, direct cliff and climb links, a pending photo with a verified sibling photo, and the revision-checked edit workflow. A source-served browser run is useful during development. Use the actual build for release acceptance. Keep new producer delivery disabled until the compatible reader cohort is independently confirmed. To roll back, first stop new deliveries. Keep a compatible reader for already published marks until the owner verifies that the older interface receives safe compatible projections.

Rules 9 / shared package 2.15.1: the older connected RockDev place-search
panel uses the authenticated current editor-place list (the ordinary
/v5/rockdev/places/search endpoint) for RockDev-only queries. The selected
sector's exact map-hold reason and each owner's opaque revision-bound
cursor survive the response and breadcrumb; an unrelated result does not
inherit a map hold. Historical search and offline stored rows remain
compatible. No position or absence is inferred. Import preview also
preserves the pending state of its actual proposed ancestor.

The 2.15.1 editor list can carry either a current owner row or an older saved
place schema. Both strict codecs still validate their original wire values;
the RockDev hierarchy and search now normalize into a single in-memory
projection, omitting only absent optional fields (including explicit
undefined). The current opaque cursor, exact mark and scoped map assessment
survive on the place and each genuine breadcrumb. Offline characteristic
filters restrict matching rows, not ancestry: a filtered-out sector's actual
pending map and name mark remain visible on its matching child. A null point
does not create a pending diagnosis, and a legacy row without an assessment
does not acquire one. The same shared status widget is available in the
hierarchy and old search panel.
