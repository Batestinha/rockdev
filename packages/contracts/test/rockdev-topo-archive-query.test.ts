import { describe, expect, it } from "vitest";
import { RockdevPlaceMediaQueryV4Schema } from "../src/rockdev-topo.js";

describe("v6 media archive query", () => {
  it("parses explicit false and true without treating the false string as truthy", () => {
    expect(RockdevPlaceMediaQueryV4Schema.parse({ includeArchived: "false" }).includeArchived).toBe(false);
    expect(RockdevPlaceMediaQueryV4Schema.parse({ includeArchived: "true" }).includeArchived).toBe(true);
    expect(RockdevPlaceMediaQueryV4Schema.parse({}).includeArchived).toBe(false);
    expect(RockdevPlaceMediaQueryV4Schema.safeParse({ includeArchived: "maybe" }).success).toBe(false);
  });
});
