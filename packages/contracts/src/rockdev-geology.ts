import { z } from "zod";
import { IsoDateTimeSchema, Sha256Schema } from "./common.js";

export const ROCKDEV_GEOLOGY_REFERENCE_VERSION = "2026-09-14.1";

/** Discovery priors, never a statement of climbing safety or a geological veto. */
export const LithologyTreatmentSchema = z.enum(["GENERALLY_VIABLE", "CONDITIONAL", "GENERALLY_POOR"]);
type Treatment = z.infer<typeof LithologyTreatmentSchema>;
export interface LithologyReference {
  id: string; name: string; portuguese: string; aliases: readonly string[];
  treatment: Treatment; considerations: string;
}
const rock = (id: string, name: string, portuguese: string, treatment: Treatment,
  considerations: string, aliases: string[] = []): LithologyReference =>
  ({ id, name, portuguese, aliases, treatment, considerations });
const viable = "GENERALLY_VIABLE", conditional = "CONDITIONAL", poor = "GENERALLY_POOR";
export const ROCKDEV_LITHOLOGY_REFERENCE: readonly LithologyReference[] = [
  rock("granite", "Granite", "Granito", viable, "Massiveness, joints and weathering; decomposed matrix may retain corestones."),
  rock("granodiorite", "Granodiorite", "Granodiorito", viable, "Joint spacing and coherent block size."),
  rock("tonalite", "Tonalite", "Tonalito", viable, "Joint spacing and coherent block size."),
  rock("diorite", "Diorite", "Diorito", viable, "Alteration, joints and weathering.", ["quartz diorite"]),
  rock("gabbro", "Gabbro", "Gabro", viable, "Alteration and fracture density."),
  rock("norite", "Norite", "Norito", viable, "Alteration and fracture density."),
  rock("anorthosite", "Anorthosite", "Anortosito", viable, "Coherent exposed blocks."),
  rock("dolerite", "Dolerite / diabase", "Dolerito / diabásio", viable, "Jointed intrusive bodies and weathering.", ["diabase", "diabásio", "dolerito"]),
  rock("syenite", "Syenite", "Sienito", viable, "Coherence and joint spacing."),
  rock("monzonite", "Monzonite", "Monzonito", viable, "Coherence and joint spacing."),
  rock("basalt", "Basalt", "Basalto", viable, "Massive lava differs from loose volcanic debris."),
  rock("andesite", "Andesite", "Andesito", viable, "Coherence, weathering and jointing."),
  rock("dacite", "Dacite", "Dacito", viable, "Coherence, weathering and jointing."),
  rock("rhyolite", "Rhyolite", "Riolito", viable, "Flow banding and fractures."),
  rock("trachyte", "Trachyte", "Traquito", viable, "Coherent lava or intrusive exposures."),
  rock("phonolite", "Phonolite", "Fonólito", viable, "Coherent lava or intrusive exposures."),
  rock("aplite", "Aplite", "Aplito", conditional, "Body dimensions and weathering."),
  rock("pegmatite", "Pegmatite", "Pegmatito", conditional, "Body size and crystal-scale weathering."),
  rock("peridotite", "Peridotite", "Peridotito", conditional, "Alteration and fractures."),
  rock("dunite", "Dunite", "Dunito", conditional, "Alteration and fractures."),
  rock("pyroxenite", "Pyroxenite", "Piroxenito", conditional, "Alteration and fractures."),
  rock("welded_tuff", "Welded tuff / ignimbrite", "Tufo soldado / ignimbrito", conditional, "Retain explicit welding and coherence evidence.", ["welded ignimbrite", "tufo soldado", "ignimbrito soldado"]),
  rock("tuff", "Consolidated tuff", "Tufo consolidado", conditional, "Consolidation is variable; loose ash is a deposit context.", ["tufo", "tuff"]),
  rock("volcanic_breccia", "Volcanic breccia", "Brecha vulcânica", conditional, "Clast attachment and matrix coherence."),
  rock("agglomerate", "Agglomerate", "Aglomerado vulcânico", conditional, "Clast attachment and matrix coherence."),
  rock("vesicular_lava", "Vesicular / scoriaceous lava", "Lava vesicular / escoriácea", conditional, "Coherent lava differs from loose scoria.", ["vesicular lava", "scoriaceous lava", "lava vesicular", "lava escoriácea"]),
  rock("obsidian", "Obsidian / volcanic glass", "Obsidiana / vidro vulcânico", poor, "Brittle fractures and sharp surfaces; no lithological veto.", ["volcanic glass", "vidro vulcânico", "obsidiana"]),
  rock("quartzite", "Quartzite", "Quartzito", viable, "Jointing and coherent block size."),
  rock("metasandstone", "Metasandstone", "Metarenito", viable, "Bedding, cleavage and weathering."),
  rock("metagreywacke", "Metagreywacke", "Metagrauvaque", viable, "Bedding, cleavage and weathering."),
  rock("gneiss", "Gneiss", "Gnaisse", viable, "Banding and fractures."),
  rock("migmatite", "Migmatite", "Migmatito", viable, "Banding and fractures."),
  rock("amphibolite", "Amphibolite", "Anfibolito", viable, "Coherence and fractures."),
  rock("granulite", "Granulite", "Granulito", viable, "Coherence and fractures."),
  rock("eclogite", "Eclogite", "Eclogito", viable, "Coherence and fractures."),
  rock("hornfels", "Hornfels", "Corneana", viable, "Coherence and local jointing."),
  rock("schist", "Schist", "Xisto", conditional, "Massive and fissile schist require different behavior evidence."),
  rock("phyllite", "Phyllite", "Filito", conditional, "Cleavage, fissility and weathering."),
  rock("slate", "Slate", "Ardósia", conditional, "Cleavage orientation and thickness."),
  rock("marble", "Marble", "Mármore", conditional, "Coherence, surface texture and weathering."),
  rock("serpentinite", "Serpentinite", "Serpentinito", conditional, "Massive bodies differ from sheared or altered rock."),
  rock("metaconglomerate", "Metaconglomerate", "Metaconglomerado", conditional, "Matrix coherence, deformation and cleavage."),
  rock("metabreccia", "Metabreccia", "Metabrecha", conditional, "Matrix coherence, deformation and cleavage."),
  rock("sandstone", "Sandstone / gritstone", "Arenito", viable, "Cementation, porosity, weathering and moisture sensitivity; not loose sand.", ["gritstone"]),
  rock("arkose", "Arkose", "Arcose", conditional, "Cementation and feldspar weathering.", ["arenito arcósico", "arkosic sandstone"]),
  rock("greywacke", "Greywacke", "Grauvaque", viable, "Bed thickness, coherence and weathering.", ["graywacke"]),
  rock("conglomerate", "Conglomerate", "Conglomerado", conditional, "Clasts must remain attached to a coherent matrix."),
  rock("sedimentary_breccia", "Sedimentary breccia", "Brecha sedimentar", conditional, "Cementation and clast attachment."),
  rock("limestone", "Limestone", "Calcário", viable, "Bedding, coherence, porosity and weathering."),
  rock("dolostone", "Dolostone", "Dolomito", viable, "Bedding, coherence and weathering.", ["dolomite rock", "rocha dolomítica"]),
  rock("calcarenite", "Calcarenite", "Calcarenito", conditional, "Porosity and cementation."),
  rock("calcirudite", "Calcirudite", "Calcirrudito", conditional, "Porosity and cementation."),
  rock("coquina", "Coquina", "Calcário conquífero", conditional, "Shell attachment and cementation."),
  rock("travertine", "Travertine", "Travertino", conditional, "Dense bodies differ from fragile porous deposits."),
  rock("calcareous_tufa", "Calcareous tufa", "Tufo calcário", conditional, "Porosity, cementation and thickness."),
  rock("siltstone", "Siltstone", "Siltito", conditional, "Coherent beds differ from friable or thinly bedded material."),
  rock("mudstone", "Mudstone / claystone / argillite", "Argilito", conditional, "Consolidated rock differs from loose mud or clay.", ["claystone", "argillite"]),
  rock("shale", "Shale", "Folhelho", conditional, "Fissility, weathering and bed thickness."),
  rock("marl", "Marl", "Marga", poor, "Variable coherence and competent interbeds; no lithological veto."),
  rock("chalk", "Chalk", "Cré", poor, "Coherence and harder interbeds; no lithological veto."),
  rock("chert", "Chert / flint", "Sílex", conditional, "Large coherent bodies differ from small nodules.", ["flint"]),
  rock("jasper", "Jasper", "Jaspe", conditional, "Body dimensions and fracturing."),
  rock("vein_quartz", "Massive vein quartz", "Quartzo filoniano", conditional, "Body dimensions and fragmentation.", ["vein quartz"]),
  rock("silcrete", "Silcrete", "Silcrete", conditional, "Thick coherent duricrust differs from thin crust."),
  rock("ferricrete", "Ferricrete", "Ferricrete", conditional, "Thick coherent duricrust differs from thin crust."),
  rock("calcrete", "Calcrete", "Calcrete", conditional, "Thickness, cementation and coherence."),
  rock("ironstone", "Hard ironstone", "Rocha ferruginosa", conditional, "Thickness, cementation and coherence.", ["ironstone"]),
  rock("gypsum", "Gypsum", "Gesso", poor, "Often weak or soluble; no lithological veto."),
  rock("anhydrite", "Anhydrite", "Anidrite", poor, "Solubility and local condition; no lithological veto."),
  rock("rock_salt", "Rock salt", "Sal-gema", poor, "Solubility and local condition; no lithological veto.", ["halite"]),
  rock("lignite", "Lignite / coal-rich rock", "Lignito / rocha carbonosa", poor, "Preserve competent interbeds; no lithological veto.", ["lignite", "coal-rich rock", "lignito"]),
];
const knownLithologyIds = new Set(ROCKDEV_LITHOLOGY_REFERENCE.map(rock => rock.id));
export const LithologyIdSchema = z.string().min(1).max(120).refine(id => knownLithologyIds.has(id),
  "Expected a reference lithology; deposits, artificial origin and unknown composition belong to separate fields");

export const GeomorphicContextKindSchema = z.enum(["TALUS", "COLLUVIUM", "ALLUVIUM", "TERRACE",
  "GLACIAL_TILL", "BEACH", "WEATHERING_MANTLE", "LOOSE_VOLCANIC", "VERIFIED_UNSUITABLE_ONLY"]);
export const ROCKDEV_DEPOSIT_CONTEXT_REFERENCE = [
  { kind: "TALUS", name: "Talus / rockfall apron", portuguese: "Talude de detritos / depósito de queda de blocos", interpretation: "Positive block-discovery evidence; lithology remains independent." },
  { kind: "COLLUVIUM", name: "Colluvium / slope deposit", portuguese: "Coluvião / depósito de vertente", interpretation: "May contain transported blocks." },
  { kind: "ALLUVIUM", name: "Alluvium / river deposit", portuguese: "Aluvião / depósito fluvial", interpretation: "May contain transported blocks unrelated to bedrock." },
  { kind: "TERRACE", name: "Terrace / gravel deposit", portuguese: "Terraço / cascalheira", interpretation: "Retain constituent materials and observed block sizes." },
  { kind: "GLACIAL_TILL", name: "Glacial till / moraine", portuguese: "Till / moreia", interpretation: "May contain erratics and large boulders." },
  { kind: "BEACH", name: "Beach / coastal deposit", portuguese: "Praia / depósito costeiro", interpretation: "A beach or sand label cannot veto blocks." },
  { kind: "WEATHERING_MANTLE", name: "Weathering mantle / saprolite", portuguese: "Manto de alteração / saibro", interpretation: "May retain coherent corestones." },
  { kind: "LOOSE_VOLCANIC", name: "Loose volcanic deposit", portuguese: "Depósito vulcânico solto", interpretation: "May contain coherent lava blocks or bombs." },
  { kind: "VERIFIED_UNSUITABLE_ONLY", name: "Verified unsuitable-only context", portuguese: "Contexto exclusivamente inadequado verificado", interpretation: "Requires traceable affirmative evidence; never assigned from a deposit name." },
] as const;

export const GeologicalEvidenceSchema = z.object({
  evidenceId: z.string().min(1).max(160), sourceId: z.string().min(1).max(160), sourceSha256: Sha256Schema,
  method: z.enum(["FIELD_OBSERVATION", "OBJECT_ANALYSIS", "MAP_DESCRIPTION", "REVIEWED_INTERPRETATION", "INFERRED_PRIOR"]),
  scope: z.enum(["OBJECT", "EXPOSURE", "UNIT"]), strength: z.enum(["STRONG", "LIMITED", "UNKNOWN"]),
  description: z.string().min(1).max(4000), observedAt: IsoDateTimeSchema.nullable(),
  scaleDenominator: z.number().int().positive().nullable(), uncertainty: z.string().min(1).max(1000),
}).strict();
export type GeologicalEvidence = z.infer<typeof GeologicalEvidenceSchema>;
export const RockBehaviorAttributeSchema = z.enum(["MASSIVENESS", "FRACTURE_JOINTING", "WEATHERING", "CEMENTATION",
  "CLEAVAGE_FOLIATION", "POROSITY", "BLOCK_FORMING_POTENTIAL", "MOISTURE_SENSITIVITY"]);
export const RockBehaviorObservationSchema = z.object({
  attribute: RockBehaviorAttributeSchema, value: z.enum(["LOW", "MEDIUM", "HIGH", "UNKNOWN"]),
  evidence: GeologicalEvidenceSchema,
}).strict();
export const GeologicalContextSchema = z.object({
  kind: GeomorphicContextKindSchema,
  suitability: z.enum(["POTENTIALLY_BOULDER_BEARING", "CONDITIONAL", "UNSUITABLE", "UNKNOWN"]),
  target: z.enum(["OBJECT", "SOURCE_FACE", "BASE"]),
  completeMaterialCharacterization: z.boolean(),
  evidence: z.array(GeologicalEvidenceSchema).min(1).max(32),
}).strict();
export const GeologicalAssessmentSchema = z.object({
  lithologies: z.array(z.object({id: LithologyIdSchema, originalTerm: z.string().min(1).max(1000),
    treatment: LithologyTreatmentSchema, evidence: GeologicalEvidenceSchema}).strict()).max(64),
  contexts: z.array(GeologicalContextSchema).max(64),
  behavior: z.array(RockBehaviorObservationSchema).max(128),
  composition: z.enum(["SINGLE", "MIXED", "UNSPECIFIED"]),
  coverage: z.enum(["COVERED", "MISSING", "BOUNDARY_UNCERTAIN"]),
  conflictingObjectEvidence: z.boolean(),
}).strict();
export type GeologicalAssessment = z.infer<typeof GeologicalAssessmentSchema>;
export type GeologicalContext = z.infer<typeof GeologicalContextSchema>;
export type RockBehaviorObservation = z.infer<typeof RockBehaviorObservationSchema>;
export const GeologicalGateDecisionSchema = z.object({
  decision: z.enum(["REJECT", "NO_VETO"]), reasonCodes: z.array(z.string().max(160)).max(16),
  evidenceIds: z.array(z.string().max(160)).max(128), scoreContribution: z.literal(0),
}).strict();

/** The only geological hard gate. Neither rock names nor missing data can veto. */
export function resolveGeologicalGate(assessment: GeologicalAssessment,
  target: "OBJECT" | "SOURCE_FACE" | "BASE" = "OBJECT"): z.infer<typeof GeologicalGateDecisionSchema> {
  const none = (reason: string) => ({ decision: "NO_VETO" as const, reasonCodes: [reason], evidenceIds: [], scoreContribution: 0 as const });
  if (assessment.coverage !== "COVERED") return none("GEOLOGY_COVERAGE_INCONCLUSIVE");
  if (assessment.composition !== "SINGLE" || assessment.conflictingObjectEvidence) return none("GEOLOGY_MIXED_OR_CONFLICTING");
  const contexts = assessment.contexts.filter(c => c.target === target);
  if (!contexts.length || contexts.some(c => c.suitability !== "UNSUITABLE")) return none("GEOLOGY_CONTEXT_NOT_UNSUITABLE_ONLY");
  const ids = contexts.flatMap(c => c.completeMaterialCharacterization ? c.evidence.filter(e =>
    e.strength === "STRONG" && e.scope !== "UNIT" && e.method !== "INFERRED_PRIOR" &&
    e.method !== "MAP_DESCRIPTION" && (e.scaleDenominator === null || e.scaleDenominator <= 50_000)).map(e => e.evidenceId) : []);
  if (!ids.length) return none("GEOLOGY_EVIDENCE_INSUFFICIENT");
  return { decision: "REJECT", reasonCodes: ["GEOLOGY_EXPLICIT_UNSUITABLE_CONTEXT"], evidenceIds: [...new Set(ids)], scoreContribution: 0 };
}

/** Explicit evidence features for ranking/training; NO_VETO itself has no feature/bonus. */
export function geologicalRankingFeatures(assessment: GeologicalAssessment): Record<string, number> {
  const features: Record<string, number> = {};
  for (const rock of ROCKDEV_LITHOLOGY_REFERENCE) features[`lithology.${rock.id}`] = assessment.lithologies.some(l =>
    l.id === rock.id && l.evidence.method !== "INFERRED_PRIOR" && l.evidence.strength !== "UNKNOWN") ? 1 : 0;
  features["lithology.known"] = Object.values(features).some(v => v === 1) ? 1 : 0;
  for (const attribute of RockBehaviorAttributeSchema.options) {
    const observations = assessment.behavior.filter(b => b.attribute === attribute && b.value !== "UNKNOWN" &&
      b.evidence.method !== "INFERRED_PRIOR" && b.evidence.strength !== "UNKNOWN");
    const scopeOrder = { OBJECT: 0, EXPOSURE: 1, UNIT: 2 };
    observations.sort((a, b) => scopeOrder[a.evidence.scope] - scopeOrder[b.evidence.scope] ||
      (a.evidence.strength === "STRONG" ? -1 : 0) - (b.evidence.strength === "STRONG" ? -1 : 0) ||
      (b.evidence.observedAt ?? "").localeCompare(a.evidence.observedAt ?? "") || a.evidence.evidenceId.localeCompare(b.evidence.evidenceId));
    const best = observations[0];
    const peers = best ? observations.filter(o => o.evidence.scope === best.evidence.scope && o.evidence.strength === best.evidence.strength &&
      o.evidence.observedAt === best.evidence.observedAt) : [];
    const known = best && new Set(peers.map(o => o.value)).size === 1;
    features[`behavior.${attribute}.known`] = known ? 1 : 0;
    features[`behavior.${attribute}.value`] = known ? ({ LOW: 0, MEDIUM: 0.5, HIGH: 1, UNKNOWN: 0 }[best.value]) : 0;
  }
  features["context.TALUS"] = assessment.contexts.some(c => c.kind === "TALUS" && c.suitability !== "UNSUITABLE" &&
    c.evidence.some(e => e.strength !== "UNKNOWN" && e.method !== "INFERRED_PRIOR")) ? 1 : 0;
  return features;
}

/** Bounded initial ranking adjustment from evidence, separate from the geological gate. */
export function geologicalRankingAdjustment(assessment: GeologicalAssessment): number {
  const f = geologicalRankingFeatures(assessment);
  const weights: Partial<Record<z.infer<typeof RockBehaviorAttributeSchema>, number>> = {
    MASSIVENESS: .06, FRACTURE_JOINTING: -.04, WEATHERING: -.06, CEMENTATION: .06,
    CLEAVAGE_FOLIATION: -.04, POROSITY: -.02, BLOCK_FORMING_POTENTIAL: .08,
  };
  let adjustment = (f["context.TALUS"] ?? 0) * .1;
  for (const [key, weight] of Object.entries(weights)) if (f[`behavior.${key}.known`] === 1)
    adjustment += ((f[`behavior.${key}.value`] ?? .5) - .5) * 2 * weight;
  // Moisture sensitivity is retained as a feature; it does not invent present moisture.
  return Math.max(-.2, Math.min(.2, adjustment));
}

const normalize = (s: string) => s.normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase().replace(/[^a-z0-9]+/gu, " ").trim();
const affirmedDescriptor = (text: string, pattern: RegExp): boolean => [...text.matchAll(new RegExp(pattern.source, "gu"))].some(match => {
  const prefix = text.slice(0, match.index).split("|").at(-1) ?? "";
  // Negated descriptions supply no positive observation. Do not infer the
  // opposite behavior either: "not well cemented" need not mean friable.
  return !/\b(no|not|without|lacks?|lacking|nao|sem|ausencia de)(?:\s+[a-z0-9]+){0,3}\s*$/u.test(prefix);
});
/** Return all matched constituents, never just the representative map label. */
export function classifyLithologyTerms(description: string): LithologyReference[] {
  const text = ` ${normalize(description)} `;
  const matches = ROCKDEV_LITHOLOGY_REFERENCE.flatMap(item => [...item.name.split("/"), ...item.portuguese.split("/"), ...item.aliases]
    .map(normalize).filter(term => term.length >= 3).flatMap(term =>
      [...text.matchAll(new RegExp(`\\b${term}s?\\b`,"gu"))].map(match => ({item,term,start:match.index,end:match.index+match[0].length}))));
  // Specific terms (e.g. calcareous tufa, metaconglomerate) must not acquire unrelated generic constituents.
  // A separately named generic constituent elsewhere in a mixed unit remains.
  const specific = matches.filter(a => !matches.some(b => b.item.id !== a.item.id && b.term.length > a.term.length && b.start<=a.start && b.end>=a.end));
  return ROCKDEV_LITHOLOGY_REFERENCE.filter(item => specific.some(m => m.item.id === item.id));
}

/** Normalize original unit descriptions without elevating a map label to object truth. */
export function assessGeologicalMapUnit(input: {
  unitId: string; sourceId: string; sourceSha256: string; description: string;
  representativeLithology: string; scaleDenominator: number;
}): GeologicalAssessment {
  const evidence: GeologicalEvidence = {
    evidenceId: `${input.unitId.slice(0,156)}:map`, sourceId: input.sourceId, sourceSha256: input.sourceSha256,
    method: "MAP_DESCRIPTION", scope: "UNIT", strength: "LIMITED", description: (input.description || input.representativeLithology || "Unspecified geological unit").slice(0,4000),
    observedAt: null, scaleDenominator: input.scaleDenominator,
    uncertainty: `Generalized geological map at 1:${input.scaleDenominator}, unit ${input.unitId}; does not characterize an individual object. Full source description is retained with the unit.`,
  };
  const lithologies = classifyLithologyTerms(`${input.description}; ${input.representativeLithology}`).map(rock => ({
    id: rock.id, originalTerm: (input.description || input.representativeLithology).slice(0,1000), treatment: rock.treatment, evidence,
  }));
  const text = `${input.description} | ${input.representativeLithology}`.normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase()
    .replace(/[.!?;\n]/gu, " | ").replace(/[^a-z0-9|]+/gu, " ").trim();
  const patterns: Array<[z.infer<typeof GeomorphicContextKindSchema>, RegExp]> = [
    ["TALUS", /\b(talus|scree|rockfall|queda de blocos|depositos de blocos)\b/u],
    ["COLLUVIUM", /\b(colluvi\w*|coluvi\w*|depositos de vertente)\b/u],
    ["ALLUVIUM", /\b(alluvi\w*|aluvi\w*|depositos fluviais)\b/u],
    ["TERRACE", /\b(terrace\w*|terraco\w*|cascalheir\w*)\b/u],
    ["GLACIAL_TILL", /\b(till|morain\w*|moreia\w*|depositos glaciarios)\b/u],
    ["BEACH", /\b(beach\w*|praia\w*|depositos costeiros|areias litorais)\b/u],
    ["WEATHERING_MANTLE", /\b(saprolit\w*|saibro|manto de alteracao|weathering mantle)\b/u],
    ["LOOSE_VOLCANIC", /\b(loose ash|cinzas soltas|lapilli|tephra|tefra)\b/u],
  ];
  const contexts: GeologicalContext[] = patterns.filter(([, pattern]) => affirmedDescriptor(text, pattern)).map(([kind]) => ({
    kind, suitability: kind === "TALUS" ? "POTENTIALLY_BOULDER_BEARING" : "CONDITIONAL",
    target: "OBJECT", completeMaterialCharacterization: false, evidence: [evidence],
  }));
  const behavior: RockBehaviorObservation[] = [];
  const descriptors: Array<[z.infer<typeof RockBehaviorAttributeSchema>, "LOW" | "HIGH", RegExp]> = [
    ["MASSIVENESS", "HIGH", /\b(massive rocks?|massive sandstone|massive schist|rochas? macic[oa]s?|arenitos? macicos?|xistos? macicos?)\b/u],
    ["MASSIVENESS", "LOW", /\b(friable|friavel|friaveis|desagregad[oa]s?|incoerentes?)\b/u],
    ["FRACTURE_JOINTING", "HIGH", /\b(highly fractured|muito fraturad[oa]s?|intensamente fraturad[oa]s?)\b/u],
    ["WEATHERING", "HIGH", /\b(highly weathered|deeply weathered|muito alterad[oa]s?|fortemente alterad[oa]s?)\b/u],
    ["CEMENTATION", "HIGH", /\b(well cemented|bem cimentad[oa]s?|fortemente cimentad[oa]s?)\b/u],
    ["CEMENTATION", "LOW", /\b(poorly cemented|weakly cemented|mal cimentad[oa]s?|pouco cimentad[oa]s?)\b/u],
    ["CLEAVAGE_FOLIATION", "HIGH", /\b(fissile|fissil|fisseis|strong cleavage|clivagem intensa|fortemente foliad[oa]s?)\b/u],
    ["POROSITY", "HIGH", /\b(highly porous|muito poros[oa]s?|elevada porosidade)\b/u],
    ["BLOCK_FORMING_POTENTIAL", "HIGH", /\b(large coherent blocks|grandes blocos coerentes|blocos metricos)\b/u],
    ["MOISTURE_SENSITIVITY", "HIGH", /\b(weakens when wet|water sensitive|sensivel a agua)\b/u],
  ];
  for (const [attribute, value, pattern] of descriptors) if (affirmedDescriptor(text, pattern)) behavior.push({ attribute, value, evidence });
  return GeologicalAssessmentSchema.parse({ lithologies, contexts, behavior,
    composition: lithologies.length > 1 ? "MIXED" : lithologies.length === 1 ? "SINGLE" : "UNSPECIFIED",
    coverage: "COVERED", conflictingObjectEvidence: false });
}
