import { describe, expect, it } from "vitest";
import { applyFeatureTierUpdate, hasAllowedFeatureTiers } from "../src/feature-policy.js";

const provisioned = [0, 0, 0, 0, 0, 0, 0, 2, 2, 2, 0, 2];

describe("Drawpile feature policy", () => {
  it("retains unrelated tiers when an old scoped Move update uses 255", () => {
    const update = [255, 2, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255];
    const effective = applyFeatureTierUpdate(provisioned, update);
    expect(effective).toEqual([0, 2, 0, 0, 0, 0, 0, 2, 2, 2, 0, 2]);
    expect(hasAllowedFeatureTiers(effective)).toBe(true);
    expect(provisioned[1]).toBe(0);
  });

  it("accepts the provisioned policy and only the scoped Move variant", () => {
    expect(hasAllowedFeatureTiers(provisioned)).toBe(true);
    expect(hasAllowedFeatureTiers([0, 2, 0, 0, 0, 0, 0, 2, 2, 2, 0, 2])).toBe(true);
    expect(hasAllowedFeatureTiers([0, 2, 2, 0, 0, 0, 0, 2, 2, 2, 0, 2])).toBe(false);
    expect(hasAllowedFeatureTiers(applyFeatureTierUpdate(undefined, Array(12).fill(255)))).toBe(false);
  });
});
