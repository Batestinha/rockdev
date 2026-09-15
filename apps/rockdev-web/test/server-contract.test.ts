import { describe, expect, it } from "vitest";
import { z } from "zod";
import { parseServerContract, ServerContractError } from "../src/server-contract.js";

describe("responses from a changed Rockdev deployment", () => {
  const workspace = z.object({ formats: z.object({ mapPack: z.literal(4) }).strict() }).strict();

  it("accepts the current format without altering the response", () => {
    const value = { formats: { mapPack: 4 } };
    expect(parseServerContract(workspace, value, "workspace data")).toEqual(value);
  });

  it.each([3, 5])("rejects incompatible map-pack format %s with a concise recovery message", (mapPack) => {
    let error: unknown;
    try { parseServerContract(workspace, { formats: { mapPack } }, "workspace data"); }
    catch (caught) { error = caught; }
    expect(error).toBeInstanceOf(ServerContractError);
    expect((error as Error).message).toBe("This page cannot read the current workspace data. Update Rockdev and try again.");
    expect((error as Error).cause).toBeInstanceOf(z.ZodError);
    expect((error as Error).message).not.toContain("invalid_literal");
  });

  it("keeps strict terrain validation without dumping a union error into the page", () => {
    const terrain = z.union([
      z.object({ kind: z.literal("TERRAIN"), algorithm: z.literal("BILATERAL_V2") }).strict(),
      z.object({ kind: z.literal("IMAGERY"), archiveUrl: z.string().url() }).strict(),
    ]);
    expect(() => parseServerContract(terrain, { kind: "TERRAIN", algorithm: "GAUSSIAN_V1" }, "map data"))
      .toThrow("This page cannot read the current map data. Update Rockdev and try again.");
  });
});
