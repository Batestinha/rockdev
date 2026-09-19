# Geological discovery reference

This reference describes potential discovery, not the integrity or climbing suitability of any exposure. “Generally viable” means this lithology must not be filtered out by name. Rock behavior is separate evidence. Current geological screening happens before prediction, and only excludes an entirely unsuitable cell under the [scan admission policy](discovery-progress-and-imagery.md#scan-admission-and-controls). Candidate-level geological rejection has been removed.

The executable reference is in `packages/contracts/src/rockdev-geology.ts`. Mixed units retain every identified constituent and their original descriptions; representative lithology is not an exhaustive composition.

## Lithologies

| Rock type | Portuguese name | Discovery treatment | Behavior and evidence to inspect |
| --- | --- | --- | --- |
| Granite | Granito | Generally viable | Massiveness, joints and weathering; decomposed matrix may retain corestones. |
| Granodiorite | Granodiorito | Generally viable | Joint spacing and coherent block size. |
| Tonalite | Tonalito | Generally viable | Joint spacing and coherent block size. |
| Diorite | Diorito | Generally viable | Alteration, joints and weathering. |
| Gabbro | Gabro | Generally viable | Alteration and fracture density. |
| Norite | Norito | Generally viable | Alteration and fracture density. |
| Anorthosite | Anortosito | Generally viable | Coherent exposed blocks. |
| Dolerite / diabase | Dolerito / diabásio | Generally viable | Jointed intrusive bodies and weathering. |
| Syenite | Sienito | Generally viable | Coherence and joint spacing. |
| Monzonite | Monzonito | Generally viable | Coherence and joint spacing. |
| Basalt | Basalto | Generally viable | Massive lava differs from loose volcanic debris. |
| Andesite | Andesito | Generally viable | Coherence, weathering and jointing. |
| Dacite | Dacito | Generally viable | Coherence, weathering and jointing. |
| Rhyolite | Riolito | Generally viable | Flow banding and fractures. |
| Trachyte | Traquito | Generally viable | Coherent lava or intrusive exposures. |
| Phonolite | Fonólito | Generally viable | Coherent lava or intrusive exposures. |
| Aplite | Aplito | Condition-dependent | Body dimensions and weathering. |
| Pegmatite | Pegmatito | Condition-dependent | Body size and crystal-scale weathering. |
| Peridotite | Peridotito | Condition-dependent | Alteration and fractures. |
| Dunite | Dunito | Condition-dependent | Alteration and fractures. |
| Pyroxenite | Piroxenito | Condition-dependent | Alteration and fractures. |
| Welded tuff / ignimbrite | Tufo soldado / ignimbrito | Condition-dependent | Retain explicit welding and coherence evidence. |
| Consolidated tuff | Tufo consolidado | Condition-dependent | Consolidation is variable; loose ash is a deposit context. |
| Volcanic breccia | Brecha vulcânica | Condition-dependent | Clast attachment and matrix coherence. |
| Agglomerate | Aglomerado vulcânico | Condition-dependent | Clast attachment and matrix coherence. |
| Vesicular / scoriaceous lava | Lava vesicular / escoriácea | Condition-dependent | Coherent lava differs from loose scoria. |
| Obsidian / volcanic glass | Obsidiana / vidro vulcânico | Generally poor prospects | Brittle fractures and sharp surfaces; no lithological veto. |
| Quartzite | Quartzito | Generally viable | Jointing and coherent block size. |
| Metasandstone | Metarenito | Generally viable | Bedding, cleavage and weathering. |
| Metagreywacke | Metagrauvaque | Generally viable | Bedding, cleavage and weathering. |
| Gneiss | Gnaisse | Generally viable | Banding and fractures. |
| Migmatite | Migmatito | Generally viable | Banding and fractures. |
| Amphibolite | Anfibolito | Generally viable | Coherence and fractures. |
| Granulite | Granulito | Generally viable | Coherence and fractures. |
| Eclogite | Eclogito | Generally viable | Coherence and fractures. |
| Hornfels | Corneana | Generally viable | Coherence and local jointing. |
| Schist | Xisto | Condition-dependent | Massive and fissile schist require different behavior evidence. |
| Phyllite | Filito | Condition-dependent | Cleavage, fissility and weathering. |
| Slate | Ardósia | Condition-dependent | Cleavage orientation and thickness. |
| Marble | Mármore | Condition-dependent | Coherence, surface texture and weathering. |
| Serpentinite | Serpentinito | Condition-dependent | Massive bodies differ from sheared or altered rock. |
| Metaconglomerate | Metaconglomerado | Condition-dependent | Matrix coherence, deformation and cleavage. |
| Metabreccia | Metabrecha | Condition-dependent | Matrix coherence, deformation and cleavage. |
| Sandstone / gritstone | Arenito | Generally viable | Cementation, porosity, weathering and moisture sensitivity; not loose sand. |
| Arkose | Arcose | Condition-dependent | Cementation and feldspar weathering. |
| Greywacke | Grauvaque | Generally viable | Bed thickness, coherence and weathering. |
| Conglomerate | Conglomerado | Condition-dependent | Clasts must remain attached to a coherent matrix. |
| Sedimentary breccia | Brecha sedimentar | Condition-dependent | Cementation and clast attachment. |
| Limestone | Calcário | Generally viable | Bedding, coherence, porosity and weathering. |
| Dolostone | Dolomito | Generally viable | Bedding, coherence and weathering. |
| Calcarenite | Calcarenito | Condition-dependent | Porosity and cementation. |
| Calcirudite | Calcirrudito | Condition-dependent | Porosity and cementation. |
| Coquina | Calcário conquífero | Condition-dependent | Shell attachment and cementation. |
| Travertine | Travertino | Condition-dependent | Dense bodies differ from fragile porous deposits. |
| Calcareous tufa | Tufo calcário | Condition-dependent | Porosity, cementation and thickness. |
| Siltstone | Siltito | Condition-dependent | Coherent beds differ from friable or thinly bedded material. |
| Mudstone / claystone / argillite | Argilito | Condition-dependent | Consolidated rock differs from loose mud or clay. |
| Shale | Folhelho | Condition-dependent | Fissility, weathering and bed thickness. |
| Marl | Marga | Generally poor prospects | Variable coherence and competent interbeds; no lithological veto. |
| Chalk | Cré | Generally poor prospects | Coherence and harder interbeds; no lithological veto. |
| Chert / flint | Sílex | Condition-dependent | Large coherent bodies differ from small nodules. |
| Jasper | Jaspe | Condition-dependent | Body dimensions and fracturing. |
| Massive vein quartz | Quartzo filoniano | Condition-dependent | Body dimensions and fragmentation. |
| Silcrete | Silcrete | Condition-dependent | Thick coherent duricrust differs from thin crust. |
| Ferricrete | Ferricrete | Condition-dependent | Thick coherent duricrust differs from thin crust. |
| Calcrete | Calcrete | Condition-dependent | Thickness, cementation and coherence. |
| Hard ironstone | Rocha ferruginosa | Condition-dependent | Thickness, cementation and coherence. |
| Gypsum | Gesso | Generally poor prospects | Often weak or soluble; no lithological veto. |
| Anhydrite | Anidrite | Generally poor prospects | Solubility and local condition; no lithological veto. |
| Rock salt | Sal-gema | Generally poor prospects | Solubility and local condition; no lithological veto. |
| Lignite / coal-rich rock | Lignito / rocha carbonosa | Generally poor prospects | Preserve competent interbeds; no lithological veto. |

## Boulder-bearing deposits and geomorphic contexts

| Context | Portuguese terms | Interpretation |
| --- | --- | --- |
| Talus / rockfall apron | Talude de detritos / depósito de queda de blocos | Positive block-discovery evidence; lithology remains independent. |
| Colluvium / slope deposit | Coluvião / depósito de vertente | May contain transported blocks. |
| Alluvium / river deposit | Aluvião / depósito fluvial | May contain transported blocks unrelated to bedrock. |
| Terrace / gravel deposit | Terraço / cascalheira | Retain constituent materials and observed block sizes. |
| Glacial till / moraine | Till / moreia | May contain erratics and large boulders. |
| Beach / coastal deposit | Praia / depósito costeiro | A beach or sand label cannot veto blocks. |
| Weathering mantle / saprolite | Manto de alteração / saibro | May retain coherent corestones. |
| Loose volcanic deposit | Depósito vulcânico solto | May contain coherent lava blocks or bombs. |
| Verified unsuitable-only context | Contexto exclusivamente inadequado verificado | Requires traceable affirmative evidence; never assigned from a deposit name. |

## Behavior and control states

Record massiveness, fracture/joint density, weathering, cementation, cleavage/foliation, porosity, block-forming potential and moisture sensitivity independently as LOW / MEDIUM / HIGH / UNKNOWN. Each observation carries source, source digest, method, date where known, scope (OBJECT / EXPOSURE / UNIT), strength and uncertainty. Conflicting equally supported observations remain unknown to the ranker. Moisture sensitivity does not imply a current wet/dry observation.

Artificial origin, unspecified composition, mixed units, missing coverage and conflicting evidence are control states. They are not lithologies. Artificial-structure exclusions are independent of the geological gate.

The former object-level gate required traceable explicit UNSUITABLE context, complete material characterization, and no contrary evidence. Its historical evidence and contracts remain readable, but current candidate projections return NO_VETO with GEOLOGY_SCREENED_BEFORE_SCAN. Admission now checks complete cell coverage before prediction; a beach, alluvium, or poor rock-name label alone remains insufficient. Ranking and field observations remain independent of admission.

Ranking is separate: observed or map-described behavior can alter the score; an evidenced talus context supplies a positive discovery signal. Unobserved lithological behavior is never silently filled with defaults. Lithology features are retained for contextual learning without unconditional name-based bonuses.

## Sources and scale

Names follow the [BGS Rock Classification Scheme](https://www.bgs.ac.uk/technologies/bgs-rock-classification-scheme/). Local behavior and weathering determine useful exposures; the [BMC sandstone guidance](https://www.thebmc.co.uk/en/sandston-bouldering-font-best-practice) explains why moisture matters for some sandstone settings. These tables are Rockdev discovery classifications, not classifications published by those organizations.

LNEG harmonized [1:50,000 metadata](https://sig.lneg.pt/metadados/catalog/search/resource/details.page?uuid=23ffa8e0-5e40-4479-bb19-671ac85dca7e), [1:200,000 metadata](https://sig.lneg.pt/metadados/catalog/search/resource/details.page?uuid=b2e7fda4-38a7-4d3e-bc35-f0c5050e5578), and [1:1,000,000 metadata](https://sig.lneg.pt/metadados/catalog/search/resource/details.page?uuid=653d668d-f8f9-4f4d-87e2-23a09fbdc26c) identify vector geology and CC BY 4.0 terms, verified on 2026-09-14. Rights belong to the exact dataset, not every LNEG product. In the Praia da Califórnia pilot extent, the harmonized 50k and 200k query results are empty; 1M provides broad mixed-unit context. No object-scale material conclusion is inferred from its colors or boundaries.

A subsequent [Lisbon 1:50,000 vector import](evidence/lneg-lisbon-50k-receipt.json) covers `[-9.20, 38.68, -9.08, 38.78]` with 242 valid units. Two source rings required PostGIS polygonal repair; the receipt binds the original geometries, hashes, area checks and exact import packet. At `[-9.14, 38.72]` point context now selects a 1:50,000 unit. At `[-9.05, 38.48]` in Arrábida, LNEG publishes the 1:50,000 Setúbal sheet image but its harmonized vector service has no unit, so point context still selects 1:1,000,000. The sheet image and vector point evidence are identified separately in the map menu.

The [retained mainland 1M acquisition receipt](evidence/lneg-mainland-1m-receipt.json) covers the query extent `[-9.6, 36.8, -6.0, 42.3]`: 2,208 units, 25 source/rights receipts and a 25,120,547-byte import packet. Its descriptions identify 34 entries from the lithology dictionary. Object-scale map assessments remain **NO_VETO**; whole-cell admission is recorded separately. This broad mainland source complements the retained beach queries; it does not imply coverage of the islands or knowledge of individual objects.

Two upstream units, `CGP1M:7023` and `CGP1M:7313`, contain ring self-intersections. Their separately versioned packet uses [PostGIS ST_MakeValid](https://postgis.net/docs/ST_MakeValid.html), retaining polygon components and preserving each original geometry and both geometry hashes. Measured area did not change for either repair, and no lower-dimensional components were discarded. All 2,208 resulting geometries passed actual PostGIS validation. The raw acquisition remains intact. One other source ring has 28,169 vertices; the geology importer preserves it under a 250,000-total-vertex unit bound instead of introducing artificial source boundaries. The packet cap is 32 MiB.

Acquisition is reproducible with `node scripts/acquire-geological-context.mjs CGP1M -9.6 36.8 -6.0 42.3 OUTPUT.json`. It retains original source descriptions and receipts; the importer independently checks topology and never silently repairs source data. Any topology normalization must be a separately versioned, reviewable packet like the retained example. None of the acquisition or validation steps activates a source in a production database.

The complete packet also passed the real `importDiscoveryGeologySnapshot` service and an unchanged replay in an isolated outer-rollback PostGIS transaction. With the full installer dependency graph loaded, the 512 MiB/no-swap/one-CPU scope peaked at 373.32 MiB: reading and parsing took 0.61 seconds, import 13.10 seconds, replay 3.70 seconds, and the complete proof 18.66 seconds. All 2,208 stored geometries were valid and all derived gates remained NO_VETO. Loading inactive units emitted one activation event; replay preserved its epoch and created no duplicate rows. The final rollback independently verified zero retained proof snapshots, units, or events. No installer budget increase is required by this packet. These measurements cover the installer process; PostgreSQL runs in its separately budgeted database service. The reproducible harness is `scripts/tests/discovery-geology-import-proof.ts`, and its full receipt is embedded in the mainland source receipt above.
