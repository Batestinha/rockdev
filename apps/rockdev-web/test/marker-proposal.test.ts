import { readFile } from "node:fs/promises";
import { describe, expect, it } from "vitest";

const workspace = await readFile(
  new URL("../src/RockdevWorkspace.tsx", import.meta.url),
  "utf8",
);
const placeApi = await readFile(new URL("../src/place-api.ts", import.meta.url), "utf8");

describe("persistent marker proposals", () => {
  it("keeps the Region wrapper while the browser uses point proposals and reloads the hierarchy", () => {
    expect(placeApi).toContain("/v2/rockdev/places/marker-proposals");
    expect(placeApi).toContain("/v2/rockdev/places/point-proposals");
    expect(workspace).toContain('await createPointProposal({ ...common, kind: "REGION" })');
    expect(workspace).not.toContain("await createSite(mutation)");
    expect(workspace).toContain("setPlaceReloadVersion((current) => current + 1)");
    expect(workspace).toContain("setSelectedPlaceId(createdPlace?.placeId)");
  });
});
