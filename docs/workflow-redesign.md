# RockDev workflow and organization redesign — 19 October 2026

This change addresses the October 2026 UI audit: draft loss, broken return navigation, misleading RockDB publication behaviour, cumbersome field workflows and controls without a clear home. RockDB receives the matching projection v2 changes on its own branch.

## Where things live

| Surface | Holds |
|---|---|
| **Explore** | Map and List (switched inside Explore), search, the Filters drawer, and List quick views: All places, Recently edited, Development started/advanced, Needs photos, Incomplete topos. |
| **My work** | Unfinished drafts from every editor plus the device draft registry; Needs attention, To do, Recent work and OSM contributions from the server work feed. |
| **Paths** | Trails, Approaches and OSM contributions. Opened from a sector, Back returns to that sector. |
| **Discovery** | Opens on Candidates; Scans, Activity and Coverage follow. Scanner readiness sits behind details; detector configuration is in Administration. |
| **Offline** | Save area offline, saved areas, saved-work status and device protection. |
| **Activity** (header) | Needs attention, Running and Recent across scans, device sync, RockDB delivery and drawing verification. Each entry opens its owning task. |
| **Preferences** (account area) | Language and theme, map defaults, device protection, mobile data — each labelled with where it applies. |
| **Administration** (account area) | Providers and diagnostics; Shared appearance; Geographic grouping; Datasets and acquisition; Discovery configuration. Old `adminView=map-behavior`/`acquisition` links still resolve. |

Add is an action (Add boulder / Mark scouting area), not a destination. The position source — map, my location, photo or coordinates — is chosen inside the task.

**Filters** is the single home for what results include (type, stage, characteristics, archive), with a labelled map-only visibility section and removable applied-filter chips. **Map & layers** groups overlays by purpose (Paths & access, Environment, Analysis). A **map toolbar** holds Locate, Route, Measure and Inspect; context-menu entries are shortcuts to the same tools.

## Workflows

- **Drafts.** The OSM surveyed point is retained across view switches, task closure and reload in an account-scoped, device-encrypted registry (`workspace-draft-registry.ts`). Explicit Discard removes it; a failed device write is shown and the tab warns before unload.
- **Save area offline.** One action prepares, downloads, verifies and installs the area, then optionally saves protected photos. The retained request (`rockdev-area-flow-v2:<actor>`) resumes after reload or reconnection without new jobs or reinstalling verified packs. Storage shortfall, mobile data and partial photo failures are reported with targeted retries. "Available offline" appears only after the selected pack is installed.
- **Topo authoring.** Add problem creates a draft and opens drawing directly. The editor shows the photo's problems and the selected problem's details beside the canvas. Switching problems closes and verifies the current drawing first; a pending verification keeps the next problem closed.
- **Approaches** use names and route numbers; path identifiers and arrival coordinates are under Technical details.
- **OSM contributions** show Saved in Rockdev → Exact changes reviewed → Approved → Published to OSM.

## RockDB publication

Publication readiness is an explicit, audited curator decision, independent of development stage:

- A curator can approve a place at any active stage; approval includes later edits until publishing is stopped.
- Stage changes never start publication. Busted, archived, deleted, retired and quarantined places are excluded; restoring a withdrawn place needs a new approval.
- Approval covers the place, its parents as context, media, problems and access. Descendants and siblings need their own approval.
- The RockDB tab separates approval from confirmed delivery (Not published, Pending publication, Published, Updates pending, Delivery failed, Withdrawn) and links to the exact source-scoped RockDB record.

Until cutover the producer keeps the stage-based rule (`policy: STAGE_ADVANCED`); curators can pre-approve places in the meantime.

### Cutover runbook

Preconditions: RockDB migration `031_rockdev_projection_v2_cutover.sql` and its v2/cutover/status routes are deployed; this Rockdev build (migration `329_publication_readiness.sql`) is deployed; the five new Rockdev routes are registered in Platform's operation catalogue.

```
npm run cutover:catalog-projection -- status
npm run cutover:catalog-projection -- pause
ROCKDEV_PROJECTION_CUTOVER_CONFIRMED=1 npm run cutover:catalog-projection -- cutover
```

`cutover` fences RockDB against further v1 deliveries, backfills approvals only for roots in the snapshot RockDB confirmed, retains the undelivered v1 backlog as superseded evidence, and switches the producer to v2. The first v2 snapshot records the skipped revisions. Every step can be re-run; rollback keeps the approval gate.

Production cutover ran on 2026-10-19 at 09:22 UTC (cutover `db825f24-8e43-4de9-8e04-9f0e5cb00167`): RockDB fenced at confirmed v1 revision 5, two confirmed roots were backfilled as approvals, no v1 backlog was superseded, and the first v2 snapshot (revision 6) was accepted.

## Qualification

Recorded in the hand-off report for this change. Native Drawpile rendering, physical devices, assistive technology and the live end-to-end scripts were not run.
