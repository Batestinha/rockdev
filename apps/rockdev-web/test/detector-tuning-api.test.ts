import { beforeEach, describe, expect, it, vi } from "vitest";
import { apiRequest } from "@topomare/rockdev-web-ui";
import { loadTuningStatus, loadTuningHistory, reviseTuningPolicy } from "../src/detector-generation-api.js";
import { continueDetectorRun, listDetectorSources } from "../src/detector-administration-api.js";

vi.mock("@topomare/rockdev-web-ui", () => ({ apiRequest: vi.fn() }));
const profileId = "00000000-0000-4000-8000-000000000001", areaId = "00000000-0000-4000-8000-000000000002";
const mutationId = "00000000-0000-4000-8000-000000000003";
const request = { mutationId, expectedRevision: 2, expectedActivationRevision: 7, enabled: true, reason: "Resume with new observations" };
const policy = { id: mutationId, areaPlaceId: areaId, revision: 3, enabled: true, reason: request.reason,
  actor: { kind: "PLATFORM_USER", subject: profileId }, createdAt: "2026-09-12T12:00:00.000Z", manualActivationId: null };
const acknowledgement = { profileId, activationRevision: 7, policy, replayed: true };
const response = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
const api = vi.mocked(apiRequest);
beforeEach(() => api.mockReset());

describe("profile-scoped tuning transport", () => {
  it("retries the exact reviewed mutation after an uncertain response, without adopting a newer revision", async () => {
    api.mockRejectedValueOnce(new TypeError("Lost response")).mockResolvedValueOnce(response(acknowledgement));
    await expect(reviseTuningPolicy(profileId, request)).rejects.toThrow("Lost response");
    expect(await reviseTuningPolicy(profileId, request)).toEqual(acknowledgement);
    for (const [path, init] of api.mock.calls) {
      expect(path).toBe(`/v3/rockdev/detector/generation-profiles/${profileId}/tuning-policy-revisions`);
      expect(init).toMatchObject({ cache: "no-store", method: "POST" });
      expect(JSON.parse(init!.body as string)).toEqual(request);
    }
    expect(api.mock.calls[0]![1]!.body).toBe(api.mock.calls[1]![1]!.body);
    api.mockResolvedValueOnce(response({ error: "tuning_activation_conflict" }, 409));
    await expect(reviseTuningPolicy(profileId, request)).rejects.toMatchObject({ status: 409 });
    expect(api).toHaveBeenCalledTimes(3);
  });

  it("rejects crossed acknowledgements and caller-supplied actors", async () => {
    for (const mismatch of [{ profileId: areaId }, { activationRevision: 8 }, { policy: { ...policy, enabled: false } }]) {
      api.mockResolvedValueOnce(response({ ...acknowledgement, ...mismatch }));
      await expect(reviseTuningPolicy(profileId, request)).rejects.toThrow(/reviewed policy/u);
    }
    await expect(reviseTuningPolicy(profileId, { ...request, actor: policy.actor } as never)).rejects.toThrow();
    expect(api).toHaveBeenCalledTimes(3);
  });

  it("uses bounded current status/history reads and rejects another profile or raw truth fields", async () => {
    const status = { schemaVersion: 1, contract: "topomare.rockdev.detector-tuning-status.v1", profileId, areaPlaceId: areaId,
      activeProfileId: profileId, activationRevision: 7, policy, readiness: null, blockedReasons: ["SOURCE_COVERAGE_REQUIRED"], currentCycle: null };
    api.mockResolvedValueOnce(response(status));
    expect(await loadTuningStatus(profileId)).toEqual(status);
    api.mockResolvedValueOnce(response({ ...status, profileId: areaId }));
    await expect(loadTuningStatus(profileId)).rejects.toThrow(/another profile/u);
    api.mockResolvedValueOnce(response({ ...status, holdout: [{ point: [1, 2] }] }));
    await expect(loadTuningStatus(profileId)).rejects.toThrow();
    const history = { schemaVersion: 1, contract: "topomare.rockdev.detector-tuning-history.v1", profileId, areaPlaceId: areaId,
      cycles: [], nextJobId: null, activations: [], nextActivationRevision: null };
    api.mockResolvedValueOnce(response(history));
    expect(await loadTuningHistory(profileId, { beforeJobId: mutationId, beforeActivationRevision: 7 })).toEqual(history);
    expect(api.mock.calls.at(-1)![0]).toBe(`/v3/rockdev/detector/generation-profiles/${profileId}/tuning-history?beforeJobId=${mutationId}&beforeActivationRevision=7`);
    api.mockResolvedValueOnce(new Response("x".repeat(1_048_577)));
    await expect(loadTuningStatus(profileId)).rejects.toThrow(/size limit/u);
  });

  it("keeps current creation retries identical and rejects a crossed run acknowledgement", async () => {
    const request={mutationId,reason:"Complete the retained run"};
    const batch={batchId:mutationId,runId:profileId,actor:policy.actor,createdSectorIds:[areaId],suppressedCount:0,remainingCount:0,replayed:true};
    api.mockRejectedValueOnce(new TypeError("Lost response")).mockResolvedValueOnce(response(batch));
    await expect(continueDetectorRun(profileId,request)).rejects.toThrow("Lost response");
    expect(await continueDetectorRun(profileId,request)).toEqual(batch);
    expect(api.mock.calls[0]![1]!.body).toBe(api.mock.calls[1]![1]!.body);
    expect(api.mock.calls[0]![0]).toBe(`/v3/rockdev/detector/runs/${profileId}/continuations`);
    api.mockResolvedValueOnce(response({...batch,runId:areaId}));
    await expect(continueDetectorRun(profileId,request)).rejects.toThrow(/another run/u);
    await expect(continueDetectorRun(profileId,{...request,actor:policy.actor} as never)).rejects.toThrow();
    expect(api).toHaveBeenCalledTimes(3);
  });

  it("binds source pages to the requested Area and cursor without sending undefined query values", async () => {
    const source={sourceRegistrationId:mutationId,sourceReleaseId:profileId,areaPlaceId:areaId,areaName:"Test Area",
      areaGeometryRevision:1,provider:"fixture",dataset:"terrain",manifestSha256:"a".repeat(64),registeredBy:policy.actor,
      registeredAt:policy.createdAt,approvedAt:policy.createdAt,current:true,artifacts:[]};
    api.mockResolvedValueOnce(response({sources:[source],nextSourceId:null}));
    expect((await listDetectorSources({areaPlaceId:areaId,beforeSourceId:undefined})).sources).toEqual([source]);
    expect(api.mock.calls[0]![0]).toBe(`/v3/rockdev/detector/sources?areaPlaceId=${areaId}`);
    for (const query of [{areaPlaceId:profileId},{areaPlaceId:areaId,beforeSourceId:mutationId}]) {
      api.mockResolvedValueOnce(response({sources:[source],nextSourceId:null}));
      await expect(listDetectorSources(query)).rejects.toThrow(/Area or cursor/u);
    }
  });
});
