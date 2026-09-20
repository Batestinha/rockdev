import { describe, expect, it } from "vitest";
import { deriveTopoLayerLabel, RockdevLineCreateRequestSchema } from "../src/index.js";

const base = {
  mutationId: "10000000-0000-4000-8000-000000000001",
  problemName: "South Arete",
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
