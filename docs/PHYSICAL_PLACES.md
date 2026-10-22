# Candidate review and physical places

## Current presentation

Markers use the illustrated artwork in `src/assets/place-artwork/` in the shared `Batestinha/rockexplorer` repository, drawn on a
white plate whose ring colour identifies the type. MapLibre, Google 3D, Cesium and side panels
share one drawing module (`place-artwork.ts`) and its SVG twin. The corner badge still shows the
machine or human review stage.

| Marker | Used for |
| --- | --- |
| Boulder | Every direct candidate, whichever pipeline proposed it (scanner boulders, climbing features and retained short cliffs, espeleoPT caves, OSM stones, rocks and cave entrances), and every saved boulder |
| Rock cluster | Search-area candidates from the complex-clusters detector, and saved areas reviewed from them |
| Rockfall receiving area | Receiving-terrain candidates, retained `CLIFF_TO_APRON` proposals and saved areas reviewed from them |
| Exposed bedrock | Weathered-bedrock detector areas and OSM `natural=bare_rock`, and saved areas reviewed from them |
| Boulder under a magnifying glass | A search area someone drew by hand. It is not a candidate and has its own legend entry and filter |

From about zoom 15, area candidates also draw their footprint with exclusion holes. Boulders
created inside a search area raise its ranking; see [candidate pipelines](CANDIDATE_PIPELINES.md).

The material below records the earlier field-v4 rollout, including its retired
short-cliff controls and grouping rules. It is historical release evidence, not
the specification for today's UI or activation procedure.

## Historical field-v4 rollout

Clicking a scanning candidate opens its evidence and review panel.

| Control or information | Purpose |
| --- | --- |
| Candidate shape and badge | The silhouette identifies a boulder, short cliff or rockfall search location. **Potential · Machine** means the scan proposed it. **Potential · Human** means a person saved it for development. |
| Ranking score | Orders scan suggestions; it is not a probability or a climbing-quality rating. |
| Locate on map / navigation | Centers the map on the candidate or plans an approach to its coordinates. |
| Height, slope and base measurements | Shows the measured geometry and uncertainty. A rockfall candidate's height describes its source cliff. |
| Geology | Shows source-backed geological context and any exclusion. “No veto” contributes no extra confidence. |
| Detection evidence | Lists the contributing scans and opens their imagery or terrain location. |
| Place name, place stage, Save as development place | Saves the reviewed candidate in Places and keeps its detection provenance. There is no stage-reason input. |
| Photos & topos — optional | Save a boulder with any number of photos or without one, then add photos later from the saved place. A saved photo can become the immutable background for named Drawpile route layers and a verified topo export. |
Acceptance, busting and qualifying manual creation supply learning feedback automatically.
The former source-teaching editor, source-marking endpoints and manual training action have
been removed. Source windows are prepared automatically where registered coverage exists.
Locations teach presence or absence without pretending that a guessed outline is measured.
Nearby candidate matching and rockfall distances are configurable in discovery administration.

Boulders and short cliffs keep their physical silhouette through every stage.
The smaller badge shows Potential · Human, early development, advanced development
or Busted. A manually created object defaults to Boulder and offers Short cliff.
Both use the same physical-place record, with a retained physical subtype.

Selecting Potential · Human, early or advanced development records that the
physical object exists. Busted records absence. These decisions have their own
immutable provenance and do not pretend to be photo or imagery observations.
Later source or field evidence recording absence makes a linked object Busted;
presence restores a Busted object to Potential · Human. Positive evidence keeps
an existing early or advanced stage. Uncertain evidence does not change its stage.

Rockfall from an adjacent cliff is a **search area**, not an individual object.
It supports Potential · Human and Busted, evidence inspection and navigation.
It has neither the individual-object field form nor source-teaching action.
Individual boulders found there are recorded separately. Later non-Busted boulder creations
within 50 m (configurable) count as positive feedback for the prediction. Short cliffs, older
records and unvisited areas supply no positive count; zero finds is not a negative label.
Rockfall search suggestions are admitted once when a scan is published: they are spaced 50 m apart
and excluded within 50 m of direct boulder candidates by default. The release migration removes
unreviewed stored suggestions that fail these rules or the current source-height rule. Search areas
can also be created manually and cannot contain other places.

Regions, Areas and Sectors use the stage icon with an R/A/S identifier. Their
stage is calculated from unique, non-Busted physical descendants: advanced only
when more than half are advanced, otherwise early. Manually grouped Potential
objects count as nonadvanced votes. Counts are shown with the group.

Two or more early/advanced objects connected through neighbours within 50 m form
an automatic Sector. Potential and Busted objects cannot form, join or bridge
automatic sectors. Moves and stage changes update membership; retained sectors
keep their identity using greatest member overlap and then age. Manual membership,
splits, merges and drawn boundaries stay fixed. Qualifying new neighbours can
still join a manual sector within its boundary. Curator grouping controls apply
to directly managed places; native field records retain their source authority.

## Release boundary

Current contracts are Places/detail v4, candidate review HTTP v7, offline workspace
v8, offline sync v5 and field-v4. Earlier offline codecs and immutable native
evidence remain readable. Old browser queues must finish with their original
field project before cutover; they are never silently rewritten.

The coordinated release includes Rockdev API/web/workers, the distinct field-v4
project and route, and Platform's matching review/physical-command authorization.
Retain old projects, media, audit, projections and receipts. Production execution
uses immutable images. Recheck that there are no active place records before this
initial cutover; a populated older installation needs a separate reviewed data
migration for inherited stages and previously saved cliff Regions.

Run `scripts/check-physical-field-cutover.ts` in the operator image with its
private `ROCKDEV_DATABASE_URL_FILE`, first before the maintenance window and
again after stopping ingress and field workers. Every count must be zero.
Synchronize devices and verify the old native project's version against its
reconciled cursor before closing its writer membership; a server check cannot
inspect drafts on disconnected devices. Back up the Rockdev database and the
changed project/configuration state. Apply migrations, provision the separate
field-v4 project, reconcile its empty native template, then activate its route.
Include migration 146: it updates the existing retirement fence to field-v4 and
offline-v5. Older client writes remain rejected; existing audit and provisioning
checks allow only closing old projects, memberships and routes.
Old projects, immutable records and backups remain retained. Restore the old
route and application images only after closing new field work if rollback is
needed; migrations and new native history are not deleted.
