import { describe, expect, it } from "vitest";
import { platformOperationId } from "../src/platform-operation.js";

describe("Platform operation projection", () => {
  it.each([
    ["GET", "/v1/rockdev/maps/google-3d/configuration", "rockdev.get.v1.maps.google-3d.configuration"],
    ["POST", "/v1/rockdev/maps/google-3d/starts", "rockdev.post.v1.maps.google-3d.starts"],
    ["POST", "/v1/rockdev/maps/google-3d/observations", "rockdev.post.v1.maps.google-3d.observations"],
    ["POST", "/v1/rockdev/maps/google-3d/tests", "rockdev.post.v1.maps.google-3d.tests"],
  ])("identifies %s %s", (method, path, operation) => {
    expect(platformOperationId(method, path)).toBe(operation);
  });

  it("keeps hierarchy detail on the registered place-detail authorization route", () => {
    const placeId = "018fd3dd-7f55-7c33-b2c7-66c6f7f14d02";
    expect(platformOperationId(
      "GET",
      `/v5/rockdev/places/${placeId}?detailContract=6`,
    )).toBe("rockdev.get.v5.places.by-placeId");
  });
});
