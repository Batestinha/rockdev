import { beforeEach, describe, expect, it, vi } from "vitest";
import { archiveEvidence, archivePhoto, archiveRetirements } from "../src/legacy-archive-api.js";

const { api } = vi.hoisted(() => ({ api: vi.fn() }));
vi.mock("@topomare/rockdev-web-ui", () => ({ apiRequest: api }));
const id = "10000000-0000-4000-8000-000000000001";
const other = "10000000-0000-4000-8000-000000000002";
const at = "2026-09-12T00:00:00.000Z";
const sha = "a".repeat(64);
const row = { key: `PHOTO:${id}`, kind: "PHOTO", id, occurredAt: at, actorUserId: null,
  fields: [{ label: "Blob digest", value: sha }], photoId: id, retirementId: other };
const response = (body: unknown) => new Response(JSON.stringify(body));

describe("read-only legacy archive transport", () => {
  beforeEach(() => api.mockReset());
  it("binds evidence pages, identities and protected image digests to each requested scope", async () => {
    const page = { category: "MEDIA", retirementId: other, records: [row], nextKey: null };
    api.mockResolvedValueOnce(response(page));
    expect(await archiveEvidence({ category: "MEDIA", retirementId: other })).toEqual(page);
    expect(api.mock.calls[0]![1]).toMatchObject({ cache: "no-store", redirect: "error" });
    const review = { ...row, key: `DETECTOR_REVIEW_V4:${id}`, kind: "DETECTOR_REVIEW_V4", photoId: null,
      retirementId: null, fields: [{ label: "Note", value: "\u{1f9d7}".repeat(2_000) }] };
    api.mockResolvedValueOnce(response({ category: "DETECTOR", retirementId: null, records: [review], nextKey: review.key }));
    await expect(archiveEvidence({ category: "DETECTOR" })).resolves.toMatchObject({ records: [review] });
    for (const changed of [{ ...page, retirementId: id }, { ...page, nextKey: `PHOTO:${other}` },
      { ...page, records: [{ ...row, key: `PHOTO:${other}` }] },
      { ...page, records: [{ ...row, objectKey: "private-key" }] }]) {
      api.mockResolvedValueOnce(response(changed));
      await expect(archiveEvidence({ category: "MEDIA", retirementId: other })).rejects.toThrow();
    }
    api.mockResolvedValueOnce(response({ url: "https://media.example.test/photo?cap=ephemeral", sha256: sha, expiresAt: at }));
    await expect(archivePhoto(other, id, sha)).resolves.toMatchObject({ sha256: sha });
    expect(api.mock.calls.at(-1)![0]).toBe(`/v2/rockdev/legacy-archive/retirements/${other}/photos/${id}/read-authorization`);
    api.mockResolvedValueOnce(response({ url: "https://media.example.test/photo", sha256: "b".repeat(64), expiresAt: at }));
    await expect(archivePhoto(other, id, sha)).rejects.toThrow(/another image/u);
  });

  it("bounds input and response bytes and keeps private server errors out of the UI", async () => {
    await expect(archiveRetirements({ limit: 101 })).rejects.toThrow();
    await expect(archiveRetirements({ q: "x".repeat(201) })).rejects.toThrow();
    expect(api).not.toHaveBeenCalled();
    api.mockResolvedValueOnce(new Response("x".repeat(3_145_729)));
    await expect(archiveRetirements()).rejects.toThrow(/size limit/u);
    api.mockResolvedValueOnce(new Response("private-provider-error", { status: 503 }));
    await expect(archiveRetirements()).rejects.toThrow("Archive request failed (503).");
    api.mockResolvedValueOnce(new Response(new Uint8Array([0xc0, 0xaf])));
    await expect(archiveRetirements()).rejects.toThrow();
  });
});
