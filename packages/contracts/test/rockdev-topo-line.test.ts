import { describe, expect, it } from "vitest";
import { deriveTopoLayerLabel, RockdevLineCreateRequestSchema } from "../src/index.js";

const base = {
  mutationId: "10000000-0000-4000-8000-000000000001",
  problemName: "South Arete",
  observedAt:"2026-09-21T10:00:00.000Z",
  characteristics:[],
};

describe("topo line creation", () => {
  it("accepts a problem name without a separate layer label", () => {
    expect(RockdevLineCreateRequestSchema.safeParse({
      ...base, description: "Crux on the second move.",
    }).success).toBe(true);
  });
  it("derives a bounded layer label from a long problem name without splitting Unicode", () => {
    expect(deriveTopoLayerLabel("  South Arete  " )).toBe("South Arete");
    expect(deriveTopoLayerLabel("a".repeat(119) + "😀" + "b")).toBe("a".repeat(119));
  });
  it("requires a nonblank description", () => {
    expect(RockdevLineCreateRequestSchema.safeParse({...base,label:"South Arete"}).success).toBe(false);
    expect(RockdevLineCreateRequestSchema.safeParse({...base,label:"South Arete",description:"   "}).success).toBe(false);
  });
  it("accepts unique problem characteristics and rejects approach characteristics",()=>{
    const valid={...base,description:"Start sitting, top out on the arete."};
    expect(RockdevLineCreateRequestSchema.safeParse({...valid,characteristics:[
      {key:"LANDING",valueSchemaVersion:1,value:{stars:2}},
      {key:"HIGHBALL",valueSchemaVersion:1,value:{heightMetres:6}},
    ]}).success).toBe(true);
    expect(RockdevLineCreateRequestSchema.safeParse({...valid,characteristics:[
      {key:"APPROACH_SAFETY",valueSchemaVersion:1,value:{stars:3}},
    ]}).success).toBe(false);
  });
  it("allows only paired Font grades", () => {
    const valid={...base,description:"Start sitting, top out on the arete."};
    expect(RockdevLineCreateRequestSchema.safeParse({...valid,gradeSystem:"Font",gradeValue:"6A"}).success).toBe(true);
    expect(RockdevLineCreateRequestSchema.safeParse({...valid,gradeSystem:"V",gradeValue:"V3"}).success).toBe(false);
    expect(RockdevLineCreateRequestSchema.safeParse({...valid,gradeValue:"6A"}).success).toBe(false);
  });
});
