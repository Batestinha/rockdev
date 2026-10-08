import { afterEach,beforeEach,describe,expect,it,vi } from "vitest";
import { apiRequest } from "@topomare/rockdev-web-ui";

vi.mock("@topomare/rockdev-web-ui", () => ({ apiRequest: vi.fn() }));
const id = "00000000-0000-4000-8000-000000000001";
const request = { mutationId: id, expectedSnapshotSha256: "a".repeat(64), expectedAggregateRevision: 4 };
const receipt = { snapshotId: id, snapshotSha256: request.expectedSnapshotSha256,
  catalogProposalId: "00000000-0000-4000-8000-000000000002", catalogState: "SUBMITTED",
  submittedAt: "2026-09-12T10:00:00.000Z", replayed: true };

describe.each([{shared:'false',version:3},{shared:'true',version:6}])("reviewed place promotion transport v$version", ({shared,version}) => {
  beforeEach(()=>{vi.resetModules();vi.stubEnv('VITE_ROCKDEV_SHARED_APPROACHES_ENABLED',shared);});
  afterEach(()=>vi.unstubAllEnvs());
  it("submits the exact reviewed snapshot and revision to the current place endpoint", async () => {
    const {submitPromotionSnapshot}=await import('../src/promotion-api.js');
    const api = vi.mocked(apiRequest); api.mockReset();
    api.mockResolvedValue(new Response(JSON.stringify(receipt), { status: 200 }));
    expect(await submitPromotionSnapshot(id, request)).toEqual(receipt);
    expect(api).toHaveBeenCalledWith(`/v${version}/rockdev/place-promotion-snapshots/${id}/catalog-submission`, {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(request),
    });
  });
  it.each([{ snapshotId: receipt.catalogProposalId }, { snapshotSha256: "b".repeat(64) }])(
    "rejects a receipt for different reviewed work: %j", async (mismatch) => {
      const {submitPromotionSnapshot}=await import('../src/promotion-api.js');
      const api = vi.mocked(apiRequest); api.mockReset();
      api.mockResolvedValue(new Response(JSON.stringify({ ...receipt, ...mismatch }), { status: 200 }));
      await expect(submitPromotionSnapshot(id, request)).rejects.toThrow(/reviewed snapshot/);
      expect(api).toHaveBeenCalledTimes(1);
    },
  );
});
