import { describe, expect, it } from "vitest";
import { assessGeologicalMapUnit, classifyLithologyTerms, GeologicalAssessmentSchema, geologicalRankingAdjustment,
  geologicalRankingFeatures, resolveGeologicalGate, ROCKDEV_LITHOLOGY_REFERENCE,
  type GeologicalAssessment, type GeologicalEvidence } from "./rockdev-geology.js";

const evidence: GeologicalEvidence = { evidenceId: "field-1", sourceId: "survey", sourceSha256: "a".repeat(64),
  method: "FIELD_OBSERVATION", scope: "OBJECT", strength: "STRONG", description: "Surveyed fine sediment only; no coherent blocks.",
  observedAt: "2026-09-14T00:00:00Z", scaleDenominator: null, uncertainty: "Complete surveyed object footprint." };
const empty = (): GeologicalAssessment => ({ lithologies: [], contexts: [], behavior: [], composition: "SINGLE", coverage: "COVERED", conflictingObjectEvidence: false });
const unsuitable = (): GeologicalAssessment => ({ ...empty(), contexts: [{ kind: "VERIFIED_UNSUITABLE_ONLY", suitability: "UNSUITABLE",
  target: "OBJECT", completeMaterialCharacterization: true, evidence: [evidence] }] });

describe("asymmetric geological context gate", () => {
  it("requires affirmative applicable unsuitable-only evidence and never awards NO_VETO points", () => {
    expect(resolveGeologicalGate(unsuitable())).toEqual({ decision: "REJECT", reasonCodes: ["GEOLOGY_EXPLICIT_UNSUITABLE_CONTEXT"], evidenceIds: ["field-1"], scoreContribution: 0 });
    expect(resolveGeologicalGate(empty()).decision).toBe("NO_VETO");
    expect(resolveGeologicalGate(unsuitable(), "SOURCE_FACE").decision).toBe("NO_VETO");
    expect(geologicalRankingAdjustment(empty())).toBe(0);
  });
  it("does not veto poor lithology, fractures, unknown or mixed data", () => {
    for (const change of [{ composition: "MIXED" }, { composition: "UNSPECIFIED" }, { coverage: "MISSING" },
      { coverage: "BOUNDARY_UNCERTAIN" }, { conflictingObjectEvidence: true }] as const)
      expect(resolveGeologicalGate({ ...unsuitable(), ...change }).decision).toBe("NO_VETO");
    const poor = empty();
    poor.lithologies = [{ id: "gypsum", originalTerm: "gesso", treatment: "GENERALLY_POOR", evidence }];
    poor.behavior = [{ attribute: "WEATHERING", value: "HIGH", evidence }];
    expect(resolveGeologicalGate(poor).decision).toBe("NO_VETO");
  });
  it("does not turn deposit labels, coarse maps, unit priors or incomplete characterization into a veto", () => {
    for (const override of [{ method: "MAP_DESCRIPTION" }, { scope: "UNIT" }, { method: "INFERRED_PRIOR" },
      { strength: "LIMITED" }, { scaleDenominator: 1_000_000 }] as const) {
      const a = unsuitable(); a.contexts[0]!.evidence = [{ ...evidence, ...override }];
      expect(resolveGeologicalGate(a).decision).toBe("NO_VETO");
    }
    const a = unsuitable(); a.contexts[0]!.completeMaterialCharacterization = false;
    expect(resolveGeologicalGate(a).decision).toBe("NO_VETO");
    a.contexts.push({ kind: "BEACH", suitability: "CONDITIONAL", target: "OBJECT", completeMaterialCharacterization: false, evidence: [evidence] });
    expect(resolveGeologicalGate(a).decision).toBe("NO_VETO");
  });
  it("keeps talus separate from rock types and supplies specific positive evidence", () => {
    const a = empty(); a.contexts.push({ kind: "TALUS", suitability: "POTENTIALLY_BOULDER_BEARING", target: "OBJECT", completeMaterialCharacterization: false, evidence: [evidence] });
    expect(resolveGeologicalGate(a).decision).toBe("NO_VETO");
    expect(geologicalRankingFeatures(a)["context.TALUS"]).toBe(1);
    expect(geologicalRankingAdjustment(a)).toBeGreaterThan(0);
    expect(ROCKDEV_LITHOLOGY_REFERENCE.some(r => /talus|alluvium|unknown|mixed|artificial/u.test(r.id))).toBe(false);
    expect(GeologicalAssessmentSchema.safeParse({...a,lithologies:[{id:"alluvium",originalTerm:"aluvião",treatment:"CONDITIONAL",evidence}]}).success).toBe(false);
  });
});

describe("rock behavior evidence", () => {
  it("differentiates massive/friable sandstone and massive/fissile schist without changing the gate", () => {
    for (const id of ["sandstone", "schist"]) {
      const massive = empty(); massive.lithologies = [{ id, originalTerm: id, treatment: "CONDITIONAL", evidence }];
      massive.behavior = [{ attribute: "MASSIVENESS", value: "HIGH", evidence }, { attribute: "CEMENTATION", value: "HIGH", evidence }];
      const friable = { ...massive, behavior: [{ attribute: "MASSIVENESS" as const, value: "LOW" as const, evidence },
        { attribute: "CLEAVAGE_FOLIATION" as const, value: "HIGH" as const, evidence }] };
      expect(geologicalRankingAdjustment(massive)).toBeGreaterThan(geologicalRankingAdjustment(friable));
      expect(resolveGeologicalGate(friable).decision).toBe("NO_VETO");
    }
  });
  it("preserves unknowns and contradictions rather than inventing observed behavior from priors", () => {
    const a = empty();
    a.behavior = [{ attribute: "POROSITY", value: "HIGH", evidence: { ...evidence, method: "INFERRED_PRIOR" } }];
    expect(geologicalRankingFeatures(a)["behavior.POROSITY.known"]).toBe(0);
    a.behavior = [{ attribute: "MASSIVENESS", value: "HIGH", evidence }, { attribute: "MASSIVENESS", value: "LOW", evidence: { ...evidence, evidenceId: "other" } }];
    expect(geologicalRankingFeatures(a)["behavior.MASSIVENESS.known"]).toBe(0);
    expect(GeologicalAssessmentSchema.safeParse(a).success).toBe(true);
  });
  it("preserves multiple lithologies and does not confuse loose sand with sandstone", () => {
    expect(classifyLithologyTerms("Xistos e grauvaques, com quartzitos").map(r => r.id).sort()).toEqual(["greywacke", "quartzite", "schist"]);
    expect(classifyLithologyTerms("areia e argila")).toEqual([]);
    expect(classifyLithologyTerms("arenitos e calcários").map(r => r.id)).toEqual(["sandstone", "limestone"]);
    expect(classifyLithologyTerms("metaconglomerate").map(r => r.id)).toEqual(["metaconglomerate"]);
    expect(classifyLithologyTerms("Sandstone and claystone").map(r=>r.id)).toEqual(["sandstone","mudstone"]);
    expect(classifyLithologyTerms("welded tuff").map(r=>r.id)).toEqual(["welded_tuff"]);
    expect(classifyLithologyTerms("welded tuff and tuff").map(r=>r.id)).toEqual(["welded_tuff","tuff"]);
    expect(new Set(ROCKDEV_LITHOLOGY_REFERENCE.map(r => r.id)).size).toBe(ROCKDEV_LITHOLOGY_REFERENCE.length);
  });
  it("does not discard constituents hidden by a representative label or infer sandstone behavior", () => {
    const a = assessGeologicalMapUnit({unitId:"cgp:1",sourceId:"lneg",sourceSha256:"a".repeat(64),
      description:"Arenitos, calcários, margas e dolomitos",representativeLithology:"sandstone",scaleDenominator:1_000_000});
    expect(a.lithologies.map(r => r.id).sort()).toEqual(["dolostone","limestone","marl","sandstone"]);
    expect(a.behavior).toEqual([]);
    expect(resolveGeologicalGate(a).decision).toBe("NO_VETO");
    expect(geologicalRankingAdjustment(a)).toBe(0);
    expect(geologicalRankingFeatures(a)["lithology.sandstone"]).toBe(1);
  });
  it("extracts described rock behavior and talus without promoting unit evidence to object observations", () => {
    const a = assessGeologicalMapUnit({unitId:"cgp:2",sourceId:"lneg",sourceSha256:"a".repeat(64),
      description:"Massive sandstone, well cemented, with talus",representativeLithology:"sandstone",scaleDenominator:50_000});
    expect(a.contexts[0]!.kind).toBe("TALUS");
    expect(a.behavior.map(b => b.attribute)).toContain("CEMENTATION");
    expect(a.behavior.every(b => b.evidence.scope === "UNIT" && b.evidence.method === "MAP_DESCRIPTION")).toBe(true);
    expect(resolveGeologicalGate(a).decision).toBe("NO_VETO");
  });
  it("does not convert negated descriptors into positive context or behavior evidence", () => {
    const a = assessGeologicalMapUnit({unitId:"negative-description",sourceId:"lneg",sourceSha256:"a".repeat(64),
      description:"Sandstone not well cemented; no talus. Arenitos não são maciços; sem clivagem intensa.",
      representativeLithology:"sandstone",scaleDenominator:50_000});
    expect(a.behavior).toEqual([]); expect(a.contexts).toEqual([]);
    expect(geologicalRankingAdjustment(a)).toBe(0);
  });
  it("keeps long source descriptions and unit identifiers inside the assessment display bounds", () => {
    const unitId="mapped-unit-"+"x".repeat(185);
    const a=assessGeologicalMapUnit({unitId,sourceId:"lneg",sourceSha256:"a".repeat(64),
      description:"Sandstone; "+"description ".repeat(1000)+"; limestone",representativeLithology:"",scaleDenominator:50_000});
    expect(a.lithologies.map(item=>item.id).sort()).toEqual(["limestone","sandstone"]);
    expect(a.lithologies.every(item=>item.originalTerm.length<=1000&&item.evidence.description.length<=4000&&item.evidence.evidenceId.length<=160)).toBe(true);
    expect(a.lithologies[0]!.evidence.uncertainty).toContain(unitId);
  });
});
