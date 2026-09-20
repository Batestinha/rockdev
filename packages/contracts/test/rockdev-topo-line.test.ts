import { describe, expect, it } from "vitest";
import { deriveTopoLayerLabel, RockdevLineCreateRequestSchema } from "../src/index.js";

const base = {
  mutationId: "10000000-0000-4000-8000-000000000001",
  problemName: "South Arete",
  safety: { fallZone: 2, crashpadCount: null, sitpadCount: null },
};

describe("topo line creation", () => {
  it("accepts a route name without a separate layer label", () => {
    expect(RockdevLineCreateRequestSchema.safeParse({
      ...base, description: "Crux on the second move.",
    }).success).toBe(true);
  });
  it("derives a bounded layer label from a long route name without splitting Unicode", () => {
    expect(deriveTopoLayerLabel("  South Arete  " )).toBe("South Arete");
    expect(deriveTopoLayerLabel("a".repeat(119) + "😀" + "b")).toBe("a".repeat(119));
  });
  it("requires a nonblank description", () => {
    expect(RockdevLineCreateRequestSchema.safeParse({
      ...base, label: "South Arete",
    }).success).toBe(false);
    expect(RockdevLineCreateRequestSchema.safeParse({
      ...base, label: "South Arete", description: "   " ,
    }).success).toBe(false);
  });
});


describe("problem safety validation", () => {
  const valid = { ...base, description: "Start sitting, top out on the arete." };
  it("requires an explicit fall-zone assessment", () => {
    const { safety, ...missing } = valid;
    expect(RockdevLineCreateRequestSchema.safeParse(missing).success).toBe(false);
    expect(RockdevLineCreateRequestSchema.safeParse({ ...valid, safety: { ...safety, fallZone: undefined } }).success).toBe(false);
  });
  it.each([1, 2, 3])("accepts fall-zone rating %s and optional counts", (fallZone) => {
    expect(RockdevLineCreateRequestSchema.safeParse({ ...valid, safety: { fallZone, crashpadCount: null, sitpadCount: null } }).success).toBe(true);
    expect(RockdevLineCreateRequestSchema.safeParse({ ...valid, safety: { fallZone, crashpadCount: 3, sitpadCount: 1 } }).success).toBe(true);
  });
  it.each([0, 4, 1.5, "2"])("rejects an invalid rating %s", (fallZone) => {
    expect(RockdevLineCreateRequestSchema.safeParse({ ...valid, safety: { ...base.safety, fallZone } }).success).toBe(false);
  });
  it.each([0, -1, 1.5, "2", Number.MAX_SAFE_INTEGER + 1])("rejects invalid pad counts %s", (count) => {
    for (const key of ["crashpadCount", "sitpadCount"]) {
      expect(RockdevLineCreateRequestSchema.safeParse({ ...valid, safety: { ...base.safety, [key]: count } }).success).toBe(false);
    }
  });
  it("allows only paired Font grades", () => {
    expect(RockdevLineCreateRequestSchema.safeParse({ ...valid, gradeSystem: "Font", gradeValue: "6A" }).success).toBe(true);
    expect(RockdevLineCreateRequestSchema.safeParse({ ...valid, gradeSystem: "V", gradeValue: "V3" }).success).toBe(false);
    expect(RockdevLineCreateRequestSchema.safeParse({ ...valid, gradeValue: "6A" }).success).toBe(false);
  });
});
