import { describe, expect, it } from "vitest";
import { resolvePlaceCreationName } from "../src/place-creation-name.js";

const mutationId = "12345678-1234-4123-8123-123456789abc";

describe("place creation names", () => {
  it("keeps and trims a supplied working name", () => {
    expect(resolvePlaceCreationName({
      kind: "BOULDER", mutationId, name: "  The Block  ", longitude: -9.090439, latitude: 38.440131,
    })).toBe("The Block");
  });

  it("names a located place from its kind and coordinates when omitted", () => {
    expect(resolvePlaceCreationName({
      kind: "BOULDER", mutationId, longitude: -9.090439, latitude: 38.440131,
    })).toBe("Boulder 38.440131, -9.090439");
  });

  it("names an unlocated place from its kind and stable draft identifier", () => {
    expect(resolvePlaceCreationName({ kind: "BOULDER", mutationId, name: "   " }))
      .toBe("Boulder 12345678");
  });
});
