# Shared exploration and source imports

Rockdev and Rockdb consume the same private release of
[`Batestinha/rockexplorer`](https://github.com/Batestinha/rockexplorer). It owns
the map renderer, outdoor style, artwork, list/tree and revision-bound topo
viewer. Rockdev supplies authoring and discovery overlays; Rockdb supplies
read-only selection, filtering and downloads. The package has no application
credentials, database or storage. Both vendor directories retain the identical
released tarball, its source commit and SHA-256. Update both pins together.

## Source to ordinary working places

The existing projection machine credential also reads Rockdb's bounded
`GET /v1/rockdev-projections/source-facts` feed. Only current public/member
Climbing Ingest facts enter this path. There is no cross-database connection.
The worker commits immutable receipts with its cursor, resumes the same high
watermark after a restart, then materializes subjects in bounded transactions.
Starting at zero backfills the reviewed-fact ledger. Historical v1 proposal
receipts are retained; they are not reinterpreted as reviewed v2 facts.

Each source system/source/subject identity has one deterministic native UUID.
Names or nearby coordinates never merge unrelated places. Missing coordinates
remain null and appear in the list. An area reference cannot locate a boulder.
Imported places use ordinary editing, stages, grouping, collaboration and
offline field operations. A source problem can exist without a photo; attaching
a drawing keeps its UUID. Workspace v16 (HTTP v18) saves those metadata-only
problems and field revisions; older saved workspaces remain readable.

Subsequent source revisions update untouched fields. Local edits survive a
three-way merge, with explicit keep-local/use-source conflict resolution and
immutable audit. Source citations remain inspectable. Withdrawal archives only
untouched records without local work or dependents; it never becomes a negative
terrain label. Rockdev publishes edited records through its existing explicit
approval workflow. The projection carries exact source bindings, so Rockdb
shows one approved native record with its source claims rather than a duplicate.

Independent reviewed boulder positions enter the ordinary positive observation
queue. Uncertain, explicitly imprecise (>10 m), scanner-derived and dependent
claims cannot create independent labels. Scanner lineage is sticky. Point-cloud
ranking uses measured candidate features and the existing fixed geographic
train/validation/test/buffer partitions. A missed positive can retain proposal
evaluation evidence without inventing ranking features or negative terrain.
Withdrawn evidence is excluded from current learning and invalidates dependent
models. Import receipts and historical observations remain immutable.

## Topos and rollout

The rendering producer retains verified route numbers/colors with the PNG
receipt. Both applications bind the legend to that exact photo, drawing,
revision and SHA-256. Rockdb copies verified annotated bytes into its own
storage, presents topos first, and keeps original photos separately. Empty or
pending drawings do not masquerade as ready topos. Migration 340 queues legacy
inked composites for presentation backfill; the new producer must supply its
verified numbering proof before that repair completes.

Deploy the Rockdb API and Platform authorization change first. Apply Rockdev
migrations 336–343 with the operator image, then release its API, web and drawing
producer together. The importer starts when the existing projection token is
configured; inspect `/v1/rockdev/catalog-import/status` and retained conflicts.
Use a coordinated browser refresh before admitting source-created unlocated
containers: older online clients assumed a location. Preserve offline queues
and their original codecs; do not run the historical field-v4 reset procedure.
Rollback application images only after stopping source intake and checking old
client compatibility with retained imported rows. Never drop imported records,
receipts, new migrations or source bindings as a rollback shortcut.

The isolated backend integration runner includes
`services/api/test/catalog-source-import.postgres.ts`. It proves native edits,
late parents, conflict handling, photo attachment/replay, paginated restart,
withdrawal, real point-feature capture and geographic holdouts against PostGIS.
The shared repository's browser fixture checks both adapters together on desktop
and mobile. This release does not move the separate 3D engines into the package.

### Documentary source photo readers (shared 2.15.3)
The full record, short strict Explorer item and offline snapshot retain the
same source/document/subject/evidence identities and original hash of a
documentary photo. The shared public and editor detail cards distinguish the
captioned original from a topo, display its original attribution, and grant
no editing or drawing operation based on it. The import-proposal photo
preview likewise renders a typed documentary photo read-only, with its credit
and accessibility label. Live and offline genuine topo and line processing
remain unchanged. The native drawing import and map geometry/gap contracts
are not changed. Install the new reader across the app/API/export worker
before new strict owner projections; stop the projection on any rollback to
an old strict reader. This does not activate new writer permissions.
