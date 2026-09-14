# Boulder discovery delivery plan

Implementation began **2026-09-14 18:26 UTC**. Target: an integrated, verified pilot release within
12 hours (2026-09-15 06:26 UTC). This target does not substitute for passing acceptance checks.
Baseline commit: `354741658534a4cea48334bef895f43825de09e4`.

## Milestones and ownership

| Milestone | Target elapsed | Deliverable | Status |
| --- | --- | --- | --- |
| 1. Lock implementation | 30 min | Isolated checkout, plan, shared contracts and fixtures, file ownership | Delivered |
| 2. Establish feasibility | 2 h | Source access, bounded CPU inference/training, build path, geological import | Verification in progress |
| 3. Map usability | 4 h | Names/POIs, differentiated search, hillshade controls and building volumes | Pending |
| 4. Integrated capability | 8 h | Three candidate kinds, independent visual discovery, geology, annotations, learning and UI | Pending |
| 5. Verify and release | 12 h | Pilot/offline/migration verification, fixes, current-path cutover and background queues | Pending |

Three parallel coding agents are authorized. Map agent owns map/search/rendering/offline assets;
geology agent owns geological ingestion and native geometric detection; learning agent owns native
ML and worker dispatch. Root owns shared contracts, migrations, API registration, workspace/review
integration, scheduling/activation and release. Shared files must have one writer. Integrate
continuously; reserve the last four hours for verification and corrections.

Reuse existing leases, acquisition, immutable snapshots, reviews, PostGIS, map tiles and search
components. No separate model-management platform, inference server or duplicate neural inference.
Use the existing CPUs, one heavy job at a time, within a verified combined 1 CPU / 1792 MiB worker
budget, with bounded windows and resumable checkpoints. Prioritize requested areas before national
background processing. Model quality depends on real labels; full national scans are ongoing work.

## Geological model and asymmetric gate

Keep lithology, boulder-bearing deposits/geomorphic context, rock behaviour, and detector control
states separate. Preserve constituent lithologies in mixed units and original Portuguese terms.

The geological filter has exactly two outputs:

* **REJECT**: strong, traceable evidence establishes an applicable **UNSUITABLE** context.
* **NO_VETO**: every other case, including missing, mixed, conflicting or inconclusive information.

NO_VETO adds no score, confirms neither a boulder nor climbing suitability, and never bypasses
independent detection/geometry checks. Lithology and behaviour cannot themselves veto. Specific,
separately evidenced signals (such as talus) can influence ranking. Conflicting object evidence
prevents an unsuitable-only conclusion. A deposit name or coarse map alone is insufficient.
Artificial-structure exclusions have their own reason family, separate from geology.

### Lithology reference

“Generally viable” means do not filter this lithology out; it is not a claim of sound climbing rock.

| Rock types | Discovery treatment |
| --- | --- |
| Granite, granodiorite, tonalite, diorite | Generally viable |
| Gabbro, norite, anorthosite, dolerite/diabase | Generally viable |
| Syenite, monzonite | Generally viable |
| Basalt, andesite, dacite, rhyolite, trachyte, phonolite | Generally viable |
| Quartzite, metasandstone, metagreywacke | Generally viable |
| Gneiss, migmatite, amphibolite, granulite, eclogite, hornfels | Generally viable |
| Sandstone, gritstone, greywacke | Generally viable; behaviour matters |
| Limestone, dolostone | Generally viable; behaviour matters |
| Aplite, pegmatite | Condition-dependent |
| Peridotite, dunite, pyroxenite, serpentinite | Condition-dependent |
| Welded tuff/ignimbrite, consolidated non-welded tuff | Condition-dependent; retain welding/cementation evidence |
| Volcanic breccia, agglomerate, coherent scoriaceous lava | Condition-dependent |
| Schist, phyllite, slate | Condition-dependent; distinguish massive and fissile |
| Marble, metaconglomerate, metabreccia | Condition-dependent |
| Arkose, conglomerate, sedimentary breccia | Condition-dependent |
| Calcarenite, calcirudite, coquina, travertine, calcareous tufa | Condition-dependent |
| Siltstone, mudstone, claystone, argillite, shale | Condition-dependent; consolidated rock is not loose sediment |
| Chert, flint, jasper, massive vein quartz | Condition-dependent |
| Silcrete, ferricrete, calcrete, hard ironstone | Condition-dependent |
| Obsidian and other volcanic glass | Generally poor prospects; no lithological veto |
| Marl, chalk, gypsum, anhydrite, rock salt | Generally poor prospects; no lithological veto |
| Lignite and coal-rich rock | Generally poor prospects; preserve competent interbeds |

### Boulder-bearing deposits and geomorphic contexts

| Context | Interpretation |
| --- | --- |
| Talus/rockfall aprons | Strong positive discovery signal; does not determine block lithology |
| Colluvium/slope deposits | Potential transported blocks |
| Alluvium/river deposits | May contain transported blocks unrelated to bedrock |
| Terraces/gravel | Assess constituents and block sizes |
| Glacial till/moraines | Potential boulders and erratics |
| Beaches/coastal deposits | May contain fallen/transported blocks; beach or sand label cannot veto |
| Weathering mantles/saprolite | May contain coherent corestones |
| Loose volcanic deposits | May contain coherent lava blocks/bombs |
| Verified unsuitable-only context | May reject with strong evidence and no contradictory object evidence |

Artificial origin, missing coverage, unknown classification, mixed composition and conflicting
evidence are control states, not rock types. Behaviour attributes are massiveness, fracture/jointing,
weathering, cementation, cleavage/foliation, porosity, block-forming potential and moisture sensitivity.
Each has an unknown value, source, uncertainty, and OBJECT/EXPOSURE/UNIT scope; distinguish measured,
observed, map-described and inferred priors. Current moisture observations are separately dated.
Massive/friable sandstone and massive/fissile schist must yield different ranking features. Neither
rock type nor a map image proves cementation, porosity, integrity or present moisture.

Acquire bounded, versioned LNEG vector snapshots into local PostGIS; retain IDs, descriptions,
constituents, mapping frame, scale, coverage, dates, rights and checksums. Prefer finer available
sources; 1:1M is broad context. Detailed vector coverage is missing at the beach; do not manufacture
it from raster colours. Reviewed 38-B interpretation may supplement it. Licensing is source-specific
(harmonized 50k and 1M metadata currently specify CC BY 4.0). No live LNEG dependency for inference.

Sources: https://geoportal.lneg.pt/pt/dados_abertos/cartografia_geologica/;
https://www.bgs.ac.uk/technologies/bgs-rock-classification-scheme/;
https://www.thebmc.co.uk/en/sandston-bouldering-font-best-practice

## Detection and learning

* BOULDER: individual exposed objects, approximately 2 m minimum height where measurable.
* CLIFF_TO_APRON: competent source cliffs and possible downslope boulder accumulations.
* LOW_CLIFF: attached face with actual toe-to-crest height 2–5 m and gentle base. Defaults: face
  slope >=45 degrees, base >=3 m along and 3 m outward, mean slope <=10 degrees, p90 <=15 degrees,
  no detected base step >0.5 m. A low section of a tall cliff is not a short cliff. Missing crest/base
  is uncertain, not a fabricated measurement. Base material is distinct from face geology.

Use bounded native terrain windows, multiscale background removal, prominence and segmentation.
Borrow bounded processing/relief ideas from https://github.com/LoganJonesDevelopment/mn-rock-finder
with MIT attribution; do not inherit river/regional filters or coarse object suppression.
Independent fully convolutional terrain discovery must find unseeded objects. Bootstrap independent
visual discovery using OWL-ViT; train Faster R-CNN MobileNetV3 from reviewed labels in one pinned CPU
PyTorch/torchvision/Transformers worker. Keep independent evidence and visual-only candidates with
height unverified. Deduplicate by physical identity/footprint, not 12 m or 250 m blanket suppression.

Human observations separate presence, kind, behaviour, bouldering suitability, access and base
suitability. Immutable revisions, assisted per-modality annotation and fully reviewed visual windows
prevent unlabelled neighbours becoming negatives. Terrain losses mask unknown areas. Nearby/repeated
objects and overlapping scenes share geographic partitions. Remove inappropriate proximity-based
exclusion of human examples. Automatic exclusions/predictions are not human truth.

Initial training readiness: 50 positives + 50 negatives across 3 training areas, per modality/class.
Then weekly training after 25 eligible changed examples. Checkpoints/retries preserve progress.
Independent full-scene evaluation predictions support API-recomputed metrics, automatic promotion,
pause and rollback. Corrections invalidate stale inputs/models. Promotion targets: 100 held-out
source-visible boulders across 5 areas, recall >=85%, precision >=60%, improved F2, no overall recall
regression. Report by candidate kind/context; do not promote underrepresented classes.

## Map, search, interfaces and replacement

Names, street labels and POIs default on across basemaps/2D/3D; independent controls, decluttering,
bundled fonts/icons, offline support. Search Portugal including Madeira/Azores using a local OSM
index, with All / Rockdev / Places & POIs scopes, visibly separate origins, independent cursors,
accent/alias/typo matching and downloaded offline coverage. Rockdev lifecycle/kind/archive filters
affect only Rockdev results. Typing does not hide unrelated map features. Geographic selection never
creates a Rockdev record or training truth. Include cancellation, partial errors, keyboard use, Locate.

Decouple hillshade (off on photos by default), display terrain at 1x, improve edge-preserving display
derivation and validate nodata/coastal seams. Keep analysis native and separate. Use matte extruded
buildings grounded on bare earth, level roofs, recorded heights or clearly identified 6 m estimates.

Replace LiDAR candidates with Discovery candidates: three glyphs/toggles, measurements/uncertainty,
modality evidence, separate geology/context/behaviour details, rejection reasons and review controls.
Object rejection and explicit area exclusions remain separate. Scores are not presented as calibrated
probabilities without calibration. Offscreen selections offer Locate. Include learning status/pause/
rollback and assisted annotations without blocking ordinary recording.

Use /v5/rockdev/detector and /v5/rockdev/search, one current worker protocol, map/offline contracts and
applicable Mergin projections. Append-only migrations and one-time offline queue migration preserve
immutable history. Remove superseded affected routes, workers, flags, compatibility branches and UI
paths at coordinated cutover. Do not change IAM or canonical Catalog ownership.

## Acceptance and delivery evidence

* Real Praia da Califórnia crops, boulders on sand, all three kinds and urban exclusions.
* Unknown/mixed contexts and poor lithology alone NO_VETO; strong unsuitable context REJECT.
* Talus contributes discovery evidence without inventing lithology; behaviour changes ranking.
* Independent visual and unseeded learned terrain discovery; conservative object association.
* Both modality training cycles alter parameters, resume checkpoints, prevent unknown-negative and
  geographic leakage; failed/stale evaluation cannot activate.
* Short-cliff boundaries, tall faces, uncertain crests, base obstacles, native tile seams/nodata.
* Search accents, islands, homonyms, distinct origin groups, filters, offline network-disabled reload.
* Fixed-camera beach/town rendering, independent labels/hillshade/buildings, identified estimates.
* Focused tests then required full type/build/release/integration checks in isolation, migration
  rehearsal, resource measurement, coordinated release and no superseded active paths.

Each milestone records code delivered, checks/evidence, measured effort, limitations and remaining
work. Never mark completion based only on the clock. National background inference and further human
label collection continue through the implemented operational workflows.

## Delivery log

* 18:26 UTC: Implementation started. Local clean repository matches deployed baseline; isolated
  worktree created at /home/sidecar/rockdev-discovery on feat/boulder-discovery.

## Delivery log

- 2026-09-14: isolated `feat/boulder-discovery` checkout from the deployed baseline; three agents assigned distinct ownership. Shared v5 discovery contracts and immutable database structures established. This document is the first reviewable milestone.
- Native DGT terrain pilot independently locates the large Praia da Califórnia block as a single footprint. Adjacent blocks remain distinct. Full pilot: 103 boulder proposals, 476 short-cliff proposals and 2 cliff-to-apron proposals before urban filtering. These counts establish execution, not detection accuracy.
- Official DGT orthophoto and LNEG geological source acquisition verified. CPU inference and a real visual optimizer update fit the chosen memory budget; checkpoint/resume and held-out evaluation checks are continuing.
- Isolated PostGIS checks verify source/lease binding, half-open cell ownership, geometry validation, neighbouring-object retention, source-face/base distinctions and asymmetric geology. Production remains on the baseline until integrated acceptance checks pass.
