# Leads

A **lead** is a stable geographical hypothesis: "there may be a boulder here", "this ground may hold boulders",
"there may be a cliff here". What used to be shown as opportunities are leads. This page describes the model, how the
existing discovery data becomes leads, and what the service guarantees.

## What a lead is made of

| Thing | Table | Meaning |
|---|---|---|
| Lead | `rockdev.leads` | The hypothesis and its identity. Target (boulder or cliff), scope (one object or an area), geometry with positional uncertainty, state, resolution. |
| Evidence | `rockdev.lead_evidence` | One immutable record from a detector, an import or a person. Carries the source's own identity for the thing (`source_key`) and a content hash. |
| Link | `rockdev.lead_evidence_links` | Which lead a piece of evidence supports, and whether its source is still in use. |
| Finding | `rockdev.lead_findings` | What a person (or the catalogue of climbing records) determined on a day. |
| Resolution receipt | `rockdev.lead_resolutions` | Every change of resolution, with its basis. The newest one in force is the lead's resolution. |
| Discovery | `rockdev.lead_discoveries` | A climbing place that came out of a lead. An area can have many. |
| Assessment | `rockdev.lead_assessments` | One reading of the evidence, with its algorithm and what it could not tell. |
| Identity event | `rockdev.lead_identity_events` | Created, merged, absorbed, split, removed, evidence attached. |
| Match | `rockdev.lead_matches` | Two leads, or a lead and a climbing place, that may be the same thing. Only a person settles one. |

Evidence is separate from identity. Several detectors, imports and reports can support one lead, and a lead keeps
its identity when a dataset or a detector version is replaced: the old evidence stays, marked `SUPERSEDED`.

The five dimensions are independent:

- **Target** — `BOULDER` or `CLIFF`.
- **Scope** — `OBJECT` or `AREA`.
- **Source** — every source with evidence in use (`leads.sources`).
- **Geometry** — a point, polygon or multipolygon, with `uncertainty_metres`. `NULL` means unknown, never zero.
- **Resolution** — `OPEN`, `CONFIRMED`, `ALREADY_KNOWN`, `COMPLETED` or `BUSTED`.

`state` says whether the lead is supported at all: `ACTIVE` (evidence in use), `SUPERSEDED` (only evidence of
replaced datasets, detector versions or switched-off sources is left), `REMOVED` (taken away on request, never
revived), `MERGED` (continues under another identity).

A finding never closes a lead. `INCONCLUSIVE`, `INACCESSIBLE` and `PARTIAL` visits are history. A recorded absence
takes the lead out of the default view (`excluded`) and leaves it open; busting is its own, explicit act.

## Reconciliation

`reconcileEvidence` (`services/api/src/rockdev/lead-reconciliation.ts`) decides which lead new evidence supports:

1. **The source's own identity first.** Evidence with the `source_key` of earlier evidence joins the same lead,
   whatever edition it came in and wherever the source now places it.
2. **Then geography**, among leads of the same target and scope. Objects: within both positional uncertainties
   (an unknown one counts as ten metres; never under five metres or over a hundred). Areas: by how much of the
   smaller boundary the two share. Things that one edition of one source lists separately stay separate.
3. **Otherwise a new lead.** Anything unclear (several candidates, or close but not clearly the same) becomes a new
   lead plus pending matches for a person.

A dismissed lead (busted or removed) absorbs evidence for the same thing and stays dismissed, so rescanning or
re-importing never recreates it. A climbing place nearby is never taken as the same object: it is offered as a
`NEARBY_PLACE` match and changes nothing until a person answers.

Merging keeps every identity: the absorbed leads stay as rows in state `MERGED`, their findings, receipts and
history are read together with the survivor's, and an old link to an absorbed lead opens the survivor. Splitting
moves chosen evidence to a new lead; both record that they were one, and the pair is marked as decided different.

## Assessment

`assessLead` (`packages/contracts/src/rockdev-lead-assessment.ts`) reads a lead dimension by dimension: existence,
classification, size (height, area, slope), geology, climbability, accessibility, novelty relative to known
climbing, and the evidence itself. Each part names its reasons as codes. What nothing states is `null` and listed
under `unknown`; nothing about climbing quality or access is inferred from geography alone. Accessibility is
unknown until approach information exists for the place.

The default order (`ranking.default`) is existence × quality × novelty, weighted down by how much is unknown.
Unknown factors count as neutral and are named in `ranking.assumed`. Leads can also be ordered by confidence,
distance, height, area, potential, accessibility and uncertainty.

For migrated leads, existence takes the score of the qualified discovery pipeline (after its own learning) and
combines it with any other independent source or report.

## How the existing data becomes leads

Migration `424_leads.sql` is additive. The discovery and opportunity tables stay the writers of scanner output,
imports and the outcomes recorded through today's screens. Triggers on them only queue the affected discovery
object. The API projects queued objects in the background (`LeadProjection`, off unless
`ROCKDEV_LEAD_PROJECTION=enabled`): `rockdev.lead_project` copies what is new, `rockdev.lead_refresh` derives the
lead, and the assessment is rewritten when its basis changed.

| Existing data | Becomes |
|---|---|
| `discovery_objects` | Leads with the same id (`legacy_object_id`) |
| `discovery_candidates` | Evidence with the same id; payloads and footprints stay where they are and are referenced |
| `candidate_pipelines`, `discovery_scanner_revisions` | `lead_detector_registrations` (view) |
| `candidate_import_snapshots`, `discovery_sources` | `lead_dataset_editions` (view) |
| `discovery_jobs` (scans) and their receipts | `lead_processing_history` (view) |
| `discovery_context_assessments`, `discovery_object_assessments` | Historical assessment rows (compact, by reference) |
| `discovery_observations` and their withdrawals | Findings and finding withdrawals |
| `opportunity_consumptions` | Resolution receipts: busted, converted, first find |
| `discovery_place_reviews`, `cliff_candidate_reviews`, `discovery_boulder_links` | Resolution receipts |
| `discovery_place_matches` | An `ALREADY_KNOWN` receipt marked `AUTOMATIC_CONTAINMENT`, plus a pending match so a person confirms or undoes it |
| `opportunity_provenance_outbox` | Discoveries |
| `discovery_candidate_removals` | Lead state `REMOVED` and an identity event with the reason |

Which evidence is in use follows the opportunity map's own rule: the current scanner revision and the active
snapshot of each enabled import source. When a revision, a snapshot or a source switch changes, the affected
objects are queued and their leads follow.

Everything the projection writes is keyed by the row it copies, so running it again changes nothing. Removed
candidates stay removed: a lead with a removal is `REMOVED` whatever evidence arrives later.

### Reconciliation report

`GET /v1/rockdev/leads/migration` returns the report of the last run; an administrator can ask for a fresh one.
It lists the source counts, the identities, what is active, the outcomes, the geometry and the provenance, and a
list of checks, each with an expected and an actual number. Among them: every object has a lead, every candidate
is evidence, every outcome left a receipt, no removed lead is active, and the set of opportunities the map shows
today is exactly the set of migrated leads that are open or busted with evidence in use.

## Routes

All under `/v1/rockdev/leads`. Identifiers of discovery objects and candidates are accepted wherever a lead is
named, so existing links keep working.

| Route | Permission |
|---|---|
| `GET /` (viewport, filters, order, pages), `GET /:id`, `GET /matches`, `GET /migration` | `rockdev.view` |
| `POST /` (report a lead), `POST /:id/findings`, `POST /findings/:id/withdrawal` | `rockdev.location.create` |
| `POST /:id/merge`, `POST /:id/split`, `POST /matches/:id/decision` | `rockdev.curate` |
| `POST /migration` | `rockdev.admin` |

A viewport read returns only open, active, not excluded leads. Busted (`busted=true`), otherwise resolved
(`resolved=true`), excluded and superseded leads are each asked for by name.

Every write carries a `mutationId`. The same mutation gets the same answer however often it arrives; the same
identifier with a different request, or from a different person, is refused. Merge and split require the revision
the person read; a finding may carry one.

## Progressive exploration

An area lead holds many discoveries. Nothing about exploring an area is inferred from anything else:

| Measure | Where it comes from | When nothing states it |
|---|---|---|
| Data coverage | the installed datasets | `UNKNOWN` |
| Detector processing coverage | the detectors' processing receipts | `UNKNOWN` |
| Human searched coverage | patches people record | `UNKNOWN`, never zero |
| Confirmed discoveries | climbing places created inside the area | 0 |

The dossier returns the four under `exploration`. Data and processing coverage are stated as unknown until the
detection work measures them per lead; they are not guessed from the lead having been detected.

**Discoveries.** With `ROCKDEV_PROGRESSIVE_AREAS=enabled`, a boulder created or imported inside an open area lead
(through the editor or a Rockingest delivery: the replica consumer sees both) is recorded in `rockdev.area_discoveries`
with the evidence as it stood, the place is handed its discovery origin, and the lead stays open. No consumption is
written. With the switch off the first find closes the area as before.

**Searched ground.** `POST /v1/rockdev/leads/:id/searched` records a drawn patch or the whole area, with who recorded
it, when it was searched and the lead and exploration revision it was recorded against. The caller names the patch, so
a patch drawn offline keeps its identity. The share is the union of the patches in force clipped to the lead's shape as
it stands now (`rockdev.lead_refresh_exploration`): overlapping patches count once, an overhang and a hole of the shape
never count. Only the person who recorded a patch withdraws it
(`POST /v1/rockdev/leads/searched/:id/withdrawal`); it stays in the history. A find, a finding, a GPS track or a visit
never records searched ground.

**Completing, busting, reopening.** `POST /v1/rockdev/leads/:id/resolution` with the revision the person saw.
`COMPLETED` is for areas and keeps findings, discoveries and searched ground. `BUSTED` records the negative outcome on
the lead and makes no climbing place; it is final. `OPEN` takes a completion back and starts the next exploration
(`explorationRevision`). Each writes one receipt in `rockdev.lead_resolutions` naming the receipt it follows.

**The outcome in force.** `rockdev.opportunity_outcomes` holds, per discovery object, whether it is closed, busted or
open again. It is filled from the consumption receipts and kept by triggers on new receipts and on the resolutions
above. The opportunity map and lists read it where they read the receipts before, so both show the same thing.

**Reopening first-find closures.** `rockdev.lead_reopen_first_finds` gives every area lead that only a first find had
closed one `PROGRESSIVE_REOPEN` receipt that names the first-find receipt; the receipt's identity comes from the
object, so a second run adds nothing. The consumption receipts are not changed, the places stay related to the lead,
and searched ground stays unknown. Busted leads, directly confirmed leads and removed objects are not touched. The
background projection does it when the switch is on.

**Search areas people create** belong to RockExplorer and follow the same rules there (rockexplorer
`docs/discovery-leads.md`). `GET /v1/rockdev/search-areas` lists them from RockDev's copy with discoveries and
searched ground; busted and completed areas are each asked for by name (`busted=true`, `completed=true`).
`POST /v1/rockdev/search-areas/:id/exploration` sends a step (searched patch, whole area, withdrawal, complete,
reopen) to the owner; busting uses the existing stage route.

## Not yet moved

Confirming, busting and completing still go through the opportunity routes, whose writes the projection follows.
They move to the lead routes together with progressive exploration, so that each outcome has one writer at a time.
