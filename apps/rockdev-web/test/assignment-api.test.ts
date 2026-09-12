import { beforeEach, describe, expect, it, vi } from "vitest";
import { createPlaceAssignment, listPlaceAssignments, revokePlaceAssignment } from "../src/assignment-api.js";

const { api } = vi.hoisted(() => ({ api: vi.fn() }));
vi.mock("@topomare/rockdev-web-ui", () => ({ apiRequest: api }));
const id = "10000000-0000-4000-8000-000000000001";
const actor = "10000000-0000-4000-8000-000000000002";
const place = "10000000-0000-4000-8000-000000000003";
const assignment = { assignmentId: id, placeId: place, placeKind: "SECTOR", projectId: "rockdev-field-v2",
  sourceFeatureId: place, actorUserId: actor, assignedAt: "2026-09-12T00:00:00.000Z" };
const request = { assignmentId: id, placeId: place, actorUserId: actor };
const response = (body: unknown) => new Response(JSON.stringify(body), { status: 200 });

describe("current assignment administration transport", () => {
  beforeEach(() => api.mockReset());
  it("reuses reviewed identities after a lost response and rejects crossed mutation acknowledgements", async () => {
    api.mockRejectedValueOnce(new TypeError("Response lost"))
      .mockResolvedValueOnce(response({ assignment, replayed: true }));
    await expect(createPlaceAssignment(request)).rejects.toThrow("Response lost");
    expect((await createPlaceAssignment(request)).replayed).toBe(true);
    expect(api.mock.calls[0]![1].body).toBe(api.mock.calls[1]![1].body);
    expect(api.mock.calls[0]![1].cache).toBe("no-store");
    api.mockResolvedValueOnce(response({ assignment: { ...assignment, placeId: actor }, replayed: false }));
    await expect(createPlaceAssignment(request)).rejects.toThrow(/reviewed request/u);
    api.mockResolvedValueOnce(response({ assignment, replayed: true }));
    await expect(revokePlaceAssignment(id, "Work completed")).rejects.toThrow(/Revocation acknowledgement/u);
    api.mockResolvedValueOnce(response({ assignment: { ...assignment, revokedAt: assignment.assignedAt }, replayed: false }));
    await expect(revokePlaceAssignment(id, "Work completed")).resolves.toMatchObject({ replayed: false });
    expect(api.mock.calls.at(-1)![0]).toBe(`/v2/rockdev/place-field-assignments/${id}/revoke`);
  });

  it("keeps bounded pages tied to filters and rejects secrets or conflicting revocation state", async () => {
    const row = { ...assignment, placeName: "Coastal Sector", assignedBy: actor, status: "ACTIVE", revocation: null };
    const page = { assignments: [row], nextAssignmentId: null };
    api.mockResolvedValueOnce(response(page));
    expect(await listPlaceAssignments({ placeId: place, actorUserId: actor, limit: 1 })).toEqual(page);
    for (const changed of [
      { ...row, actorUserId: place }, { ...row, status: "REVOKED" }, { ...row, credentialSecretRef: "secret://forbidden" },
    ]) {
      api.mockResolvedValueOnce(response({ ...page, assignments: [changed] }));
      await expect(listPlaceAssignments({ placeId: place, actorUserId: actor })).rejects.toThrow();
    }
    api.mockResolvedValueOnce(new Response("x".repeat(1_048_577)));
    await expect(listPlaceAssignments()).rejects.toThrow(/size limit/u);
    await expect(listPlaceAssignments({ limit: 101 })).rejects.toThrow();
    expect(api).toHaveBeenCalledTimes(5);
  });
});
