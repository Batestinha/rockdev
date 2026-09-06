import { readFile } from "node:fs/promises";
import { describe, expect, it } from "vitest";

const workspace = await readFile(
  new URL("../src/RockdevWorkspace.tsx", import.meta.url),
  "utf8",
);
const placeApi = await readFile(new URL("../src/place-api.ts", import.meta.url), "utf8");

describe("persistent marker proposals", () => {
  it("uses the active hierarchy endpoint and reloads the hierarchy feed after saving", () => {
    expect(placeApi).toContain("/v2/rockdev/places/marker-proposals");
    expect(workspace).toContain("await createMarkerProposal(mutation)");
    expect(workspace).not.toContain("await createSite(mutation)");
    expect(workspace).toContain("setPlaceReloadVersion((current) => current + 1)");
    expect(workspace).toContain("setSelectedPlaceId(result?.place.placeId)");
  });
});
