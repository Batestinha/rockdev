import { describe, expect, it, vi } from "vitest";
import { apiRequest } from "@topomare/rockdev-web-ui";
import { submitPromotionSnapshot } from "../src/promotion-api.js";

vi.mock("@topomare/rockdev-web-ui", () => ({ apiRequest: vi.fn() }));
const id = "00000000-0000-4000-8000-000000000001";
const request = { mutationId: id, expectedSnapshotSha256: "a".repeat(64), expectedAggregateRevision: 4 };
const receipt = { snapshotId: id, snapshotSha256: request.expectedSnapshotSha256,
  catalogProposalId: "00000000-0000-4000-8000-000000000002", catalogState: "SUBMITTED",
  submittedAt: "2026-09-12T10:00:00.000Z", replayed: true };

describe("reviewed place promotion transport", () => {
  it("submits the exact reviewed snapshot and revision to the current place endpoint", async () => {
    const api = vi.mocked(apiRequest); api.mockReset();
    api.mockResolvedValue(new Response(JSON.stringify(receipt), { status: 200 }));
    expect(await submitPromotionSnapshot(id, request)).toEqual(receipt);
    expect(api).toHaveBeenCalledWith(`/v2/rockdev/place-promotion-snapshots/${id}/catalog-submission`, {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(request),
    });
  });
  it.each([{ snapshotId: receipt.catalogProposalId }, { snapshotSha256: "b".repeat(64) }])(
    "rejects a receipt for different reviewed work: %j", async (mismatch) => {
      const api = vi.mocked(apiRequest); api.mockReset();
      api.mockResolvedValue(new Response(JSON.stringify({ ...receipt, ...mismatch }), { status: 200 }));
      await expect(submitPromotionSnapshot(id, request)).rejects.toThrow(/reviewed snapshot/);
      expect(api).toHaveBeenCalledTimes(1);
    },
  );
});
