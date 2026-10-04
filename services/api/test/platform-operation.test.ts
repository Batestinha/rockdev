import { describe, expect, it } from "vitest";
import { platformOperationId } from "../src/platform-operation.js";

describe("Platform operation projection", () => {
  it("keeps hierarchy detail on the registered place-detail authorization route", () => {
    const placeId = "018fd3dd-7f55-7c33-b2c7-66c6f7f14d02";
    expect(platformOperationId(
      "GET",
      `/v5/rockdev/places/${placeId}?detailContract=6`,
    )).toBe("rockdev.get.v5.places.by-placeId");
  });
});
