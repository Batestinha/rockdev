import { describe, expect, it, vi } from "vitest";
import { RockdevPhotoService } from "../src/rockdev/photo-service.js";

const actor = "018fd3dd-7f55-7c33-b2c7-66c6f7f14d01";
const boulderId = "018fd3dd-7f55-7c33-b2c7-66c6f7f14d02";
const photoId = "018fd3dd-7f55-7c33-b2c7-66c6f7f14d03";

describe("root Boulder media", () => {
  it("exposes an archived Boulder only for an explicit history read and disables writes", async () => {
    const query = vi.fn(async (statement: string, values?: unknown[]) => {
      if (statement.includes("AS scope_kind")) return { rows: values?.[1] === true
        ? [{ scope_kind: "BOULDER", available: false }] : [] };
      if (statement.includes("FROM rockdev.boulders AS boulder")) {
        expect(values?.[3]).toBe(true);
        return { rows: [{ id: boulderId, parent_place_id: null, name: "Archived root", notes: null,
          source_kind: "DIRECT", created_at: new Date("2026-09-19T12:00:00Z"), archived_at: new Date() }] };
      }
      if (statement.includes("FROM rockdev.photo_submissions AS submission") ||
          statement.includes("FROM rockdev.subject_characteristics")) return { rows: [] };
      throw new Error(`unexpected query: ${statement}`);
    });
    const service = new RockdevPhotoService({ query } as never,
      { check: vi.fn(async () => ({ allowed: true })) } as never);
    await expect(service.listPlaceMedia(actor, boulderId)).rejects.toMatchObject({ code: "place_not_found" });
    await expect(service.listPlaceMedia(actor, boulderId, {}, { includeArchived: true })).resolves.toMatchObject({
      placeId: boulderId, acceptsNewBoulderMedia: false,
      capabilities: { canAddPhoto: false, canDrawTopo: false }, boulders: [{ id: boulderId }],
    });
  });

  it("lists a parentless Boulder with a boolean availability", async () => {
    const query = vi.fn(async (statement: string) => {
      if (statement.includes("AS scope_kind")) {
        expect(statement).toMatch(/boulder\.parent_place_id IS NULL\s+OR NOT rockdev\.v2_place_has_blocked_ancestor/u);
        return { rows: [{ scope_kind: "BOULDER", available: true }] };
      }
      if (statement.includes("FROM rockdev.boulders AS boulder")) return { rows: [{
        id: boulderId, parent_place_id: null, name: "Root Boulder", notes: null,
        source_kind: "DIRECT", created_at: new Date("2026-09-19T12:00:00Z"),
      }] };
      if (statement.includes("FROM rockdev.photo_submissions AS submission")) return { rows: [] };
      if (statement.includes("FROM rockdev.subject_characteristics")) return { rows: [] };
      throw new Error(`unexpected query: ${statement}`);
    });
    const service = new RockdevPhotoService(
      { query } as never,
      { check: vi.fn(async () => ({ allowed: true })) } as never,
    );

    await expect(service.listPlaceMedia(actor, boulderId)).resolves.toMatchObject({
      placeId: boulderId,
      acceptsNewBoulderMedia: true,
      boulders: [{ id: boulderId, photos: [] }],
    });
  });

  it("authorizes reading a photo on a parentless Boulder", async () => {
    const query = vi.fn(async (statement: string) => {
      if (statement.includes("SELECT blob.object_key")) {
        expect(statement).toMatch(/boulder\.parent_place_id IS NULL\s+OR NOT rockdev\.v2_place_has_blocked_ancestor/u);
        return { rows: [{ object_key: "protected/photo.jpg", sha256: "a".repeat(64) }] };
      }
      return { rows: [] };
    });
    const client = { query, release: vi.fn() };
    const service = new RockdevPhotoService(
      { connect: vi.fn(async () => client) } as never,
      { check: vi.fn(async () => ({ allowed: true })) } as never,
      { authorizeRead: vi.fn(async () => ({
        url: "https://media.example/photo.jpg",
        expiresAt: "2026-09-19T12:15:00Z",
      })) } as never,
    );

    await expect(service.authorizePhotoRead(actor, photoId)).resolves.toMatchObject({
      sha256: "a".repeat(64),
    });
  });
});
