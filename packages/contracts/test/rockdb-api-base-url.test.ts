import { describe, expect, it } from "vitest";
import { RockdbApiBaseUrlSchema, RockdbServiceOriginSchema } from "../src/common.js";

describe("RockDB API base URL", () => {
  it("supports the public /api mount and direct container origin", () => {
    expect(RockdbApiBaseUrlSchema.parse("https://rockdb.topomare.de/api"))
      .toBe("https://rockdb.topomare.de/api");
    expect(RockdbApiBaseUrlSchema.parse("http://rockdb-api:3000"))
      .toBe("http://rockdb-api:3000");
    expect(RockdbServiceOriginSchema.safeParse("https://rockdb.topomare.de/api").success)
      .toBe(false);
  });

  it.each([
    "https://rockdb.topomare.de/review",
    "https://rockdb.topomare.de/api/",
    "https://rockdb.topomare.de/api?token=secret",
    "https://user:password@rockdb.topomare.de/api",
    "http://rockdb.topomare.de/api",
  ])("rejects noncanonical API base %s", (value) => {
    expect(RockdbApiBaseUrlSchema.safeParse(value).success).toBe(false);
  });
});
