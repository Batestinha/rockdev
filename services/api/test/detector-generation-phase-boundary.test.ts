import { describe, expect, it, vi } from "vitest";
import { createServer } from "../src/server.js";
import { RockdevLnegShadowService } from "../src/rockdev/lneg-shadow-service.js";

const token = "detector-import-phase-boundary-token-0001";
const profileId = "018fd3dd-7f55-7c33-b2c7-66c6f7f14d31";
const snapshotId = "018fd3dd-7f55-7c33-b2c7-66c6f7f14d32";

describe("detector-generation migration-phase boundary", () => {
  it("idles work retrieval and rejects v4 reads and mutations while disabled", async () => {
    const query = vi.fn(() => {
      throw new Error("disabled detector-generation route reached the database");
    });
    const access = {
      runAuthorized: vi.fn(async (_request, operation) => operation({
        topomareUserId: "018fd3dd-7f55-7c33-b2c7-66c6f7f14d01",
        permissionKey: "rockdev.admin",
      })),
    };
    const server = createServer({
      pool: { query } as never,
      access: access as never,
      catalogProposals: { submit: vi.fn() } as never,
      catalogEvidenceToken: "catalog-evidence-service-token-000001",
      detectorImport: {
        token,
        subjectUserId: "018fd3dd-7f55-7c33-b2c7-66c6f7f14d02",
      },
      featureFlags: {
        spatialEpoch: false,
        dgtAcquisition: false,
        detectorGeneration: false,
        lnegExperiment: false,
      },
    });
    const authorization = { authorization: `Bearer ${token}` };

    try {
      for (const url of [
        "/internal/v1/rockdev/detector-generation-jobs/next",
        "/internal/v1/rockdev/manual-boulder-feature-work/next",
      ]) {
        const response = await server.inject({ method: "GET", url, headers: authorization });
        expect(response.statusCode).toBe(204);
      }

      for (const url of [
        "/internal/v1/rockdev/manual-boulder-feature-evidence",
        "/internal/v1/rockdev/detector-generation-job-events",
        "/internal/v1/rockdev/detector-generation-runs",
        "/internal/v2/rockdev/detector-models",
      ]) {
        const response = await server.inject({
          method: "POST",
          url,
          headers: authorization,
          payload: {},
        });
        expect(response.statusCode).toBe(503);
        expect(response.json()).toEqual({ error: "detector_generation_disabled" });
      }

      for (const url of [
        "/internal/v2/rockdev/detector-training-snapshots/latest",
        `/internal/v2/rockdev/detector-training-snapshots/${snapshotId}`,
      ]) {
        const response = await server.inject({ method: "GET", url, headers: authorization });
        expect(response.statusCode).toBe(503);
        expect(response.json()).toEqual({ error: "detector_generation_disabled" });
      }

      for (const url of [
        ...["status","sources","runs","models","training-snapshots"].map(name => `/v3/rockdev/detector/${name}`),
        "/v3/rockdev/detector/generation-profiles",
        `/v3/rockdev/detector/generation-profiles/${profileId}`,
      ]) {
        const response = await server.inject({
          method: "GET",
          url,
          headers: { authorization: "Bearer opaque-platform-access-token" },
        });
        expect(response.statusCode).toBe(503);
        expect(response.json()).toEqual({ error: "detector_generation_disabled" });
      }
      for (const url of [
        "/v3/rockdev/detector/reviews",
        `/v3/rockdev/detector/candidates/${profileId}/evidence-uploads`,
        `/v3/rockdev/detector/evidence-uploads/${snapshotId}/complete`,
      ]) {
        const response = await server.inject({ method: "POST", url,
          headers: { authorization: "Bearer opaque-platform-access-token" }, payload: {} });
        expect(response.statusCode).toBe(503);
        expect(response.json()).toEqual({ error: "detector_unavailable" });
      }
      expect(query).not.toHaveBeenCalled();
    } finally {
      await server.close();
    }
  });

  it("keeps tuning separately disabled and rejects retired URLs and caller-supplied actors", async () => {
    const query = vi.fn(() => { throw new Error("invalid tuning route reached the database"); });
    const options = {
      pool: { query } as never,
      access: { runAuthorized: vi.fn(async (_request, operation) => operation({ topomareUserId: profileId, permissionKey: "rockdev.admin" })) } as never,
      catalogProposals: { submit: vi.fn() } as never,
      catalogEvidenceToken: "catalog-evidence-service-token-000001",
      detectorImport: { token, subjectUserId: profileId },
      detectorTuning: { token: "dedicated-tuning-service-token-000001", imageDigest: `sha256:${"d".repeat(64)}` },
      featureFlags: { spatialEpoch: true, dgtAcquisition: false, detectorGeneration: true, lnegExperiment: false },
    };
    expect(() => createServer({ ...options, detectorTuning: { ...options.detectorTuning, token } })).toThrow("independent credential");
    const disabled = createServer(options);
    const headers = { authorization: "Bearer opaque-platform-access-token" };
    const prefix = `/v3/rockdev/detector/generation-profiles/${profileId}`;
    const url = `${prefix}/tuning-status`, policyUrl = `${prefix}/tuning-policy-revisions`;
    try {
      for (const request of [{ method: "GET" as const,url }, { method: "GET" as const,url:`${prefix}/tuning-history` }, { method:"POST" as const,url:policyUrl,payload:{} }]) {
        const result = await disabled.inject({ ...request,headers });
        expect(result.statusCode).toBe(503); expect(result.headers["cache-control"]).toBe("no-store");
      }
      expect((await disabled.inject({ method:"GET",url:`/v2/rockdev/detector/areas/${profileId}/tuning`,headers })).statusCode).toBe(404);
      for (const retired of [`/v3/rockdev/detector/areas/${profileId}/tuning`, "/v2/rockdev/detector-generation-profiles",
        `/v2/rockdev/detector-generation-profiles/${profileId}`]) {
        expect((await disabled.inject({ method:"GET",url:retired,headers })).statusCode).toBe(404);
      }
      const internal = "/internal/v1/rockdev/detector-tuning/source-work";
      for (const credential of [undefined, "opaque-platform-access-token", token, options.catalogEvidenceToken]) {
        const response = await disabled.inject({ method: "GET", url: internal,
          ...(credential ? { headers: { authorization: `Bearer ${credential}` } } : {}) });
        expect(response.statusCode).toBe(401); expect(response.headers["cache-control"]).toBe("no-store");
      }
      const serviceHeaders = { authorization: `Bearer ${options.detectorTuning.token}` };
      const claimBody = { claimId: snapshotId, imageDigest: options.detectorTuning.imageDigest };
      expect((await disabled.inject({ method: "POST", url: "/internal/v1/rockdev/detector-tuning/claims", headers: serviceHeaders,
        payload: claimBody })).statusCode).toBe(204);
      expect((await disabled.inject({ method: "POST", url: "/internal/v1/rockdev/detector-tuning/claims", headers: serviceHeaders,
        payload: { ...claimBody, actor: { kind: "SERVICE", name: "forged" } } })).statusCode).toBe(400);
      for (const [method, path] of [["POST", "claims"], ["GET", `jobs/${profileId}/training`], ["POST", `jobs/${profileId}/heartbeat`], ["POST", `jobs/${profileId}/receipts`]] as const) {
        expect((await disabled.inject({ method, url: `/internal/v1/rockdev/detector-tuning/${path}`, headers,
          ...(method === "POST" ? { payload: {} } : {}) })).statusCode).toBe(401);
      }
      expect((await disabled.inject({ method: "GET", url: `/internal/v1/rockdev/detector-tuning/jobs/${profileId}/training?claimId=${snapshotId}&partition=HOLDOUT`, headers: serviceHeaders })).statusCode).toBe(400);
      expect((await disabled.inject({ method: "POST", url: `/internal/v1/rockdev/detector-tuning/jobs/${profileId}/receipts`, headers: serviceHeaders,
        payload: { claimId: snapshotId, canonicalReceipt: "{}", accepted: true } })).statusCode).toBe(400);
      expect((await disabled.inject({ method: "POST", url: `/internal/v1/rockdev/detector-tuning/jobs/${profileId}/heartbeat`, headers: serviceHeaders,
        payload: { claimId: snapshotId, eventId: profileId, expectedEventId: profileId, expectedRevision: 1, completedTrials: 0, phase: "TRAINING", leaseUntil: "2099-01-01T00:00:00Z" } })).statusCode).toBe(400);
      expect((await disabled.inject({ method: "GET", url: internal, headers: serviceHeaders })).statusCode).toBe(204);
      expect((await disabled.inject({ method: "GET", url: `${internal}?holdout=true`, headers: serviceHeaders })).statusCode).toBe(400);
      expect((await disabled.inject({ method: "POST", url: internal.replace("source-work", "source-coverage"), headers: serviceHeaders,
        payload: { canonicalReceipt: "{}", actor: { kind: "SERVICE", name: "forged" } } })).statusCode).toBe(400);
      expect((await disabled.inject({ method: "POST", url: internal.replace("source-work", "source-coverage"), headers,
        payload: { canonicalReceipt: "{}" } })).statusCode).toBe(401);
    } finally { await disabled.close(); }
    const enabled = createServer({ ...options,featureFlags:{ ...options.featureFlags,detectorTuning:true } });
    try {
      for (const [method, retired] of [
        ["GET", "/internal/v1/rockdev/detector-rollout-evidence"],
        ["GET", "/v1/rockdev/detector-status"],
        ["GET", "/v1/rockdev/detector-sources"],
        ["GET", `/v1/rockdev/detection-provenance?siteIds=${profileId}`],
        ["GET", `/v1/rockdev/detector-candidates/${profileId}/provenance`],
        ["POST", "/v1/rockdev/detector-source-approvals"],
        ["GET", "/v1/rockdev/detector-review-queue"],
        ["GET", "/v1/rockdev/detector-candidates"],
        ["POST", "/v1/rockdev/detector-reviews"],
        ["POST", "/v1/rockdev/detector-adjudications"],
        ["POST", "/v1/rockdev/detector-corrections"],
        ["POST", "/v1/rockdev/detector-activations"],
        ["POST", `/v1/rockdev/detector-runs/${profileId}/continuations`],
        ["POST", "/v2/rockdev/detector-reviews"],
        ["POST", `/v1/rockdev/detector-candidates/${profileId}/evidence-uploads`],
        ["POST", `/v1/rockdev/detector-evidence-uploads/${snapshotId}/complete`],
        ["GET", "/internal/v1/rockdev/detector-jobs/next"],
        ["GET", "/internal/v1/rockdev/detector-training-snapshots/latest"],
        ["GET", `/internal/v1/rockdev/detector-training-snapshots/${snapshotId}`],
        ["POST", "/internal/v1/rockdev/detector-sources"],
        ["POST", "/internal/v1/rockdev/detector-feature-batches"],
        ["POST", "/internal/v1/rockdev/detector-job-events"],
        ["POST", "/internal/v1/rockdev/detector-runs"],
        ["POST", "/internal/v1/rockdev/detector-models"],
      ] as const) {
        expect((await enabled.inject({ method, url: retired, headers,
          ...(method === "POST" ? { payload: {} } : {}) })).statusCode).toBe(404);
      }
      for (const name of ["status","sources","runs","models","training-snapshots"]) {
        const url = `/v3/rockdev/detector/${name}`;
        expect((await enabled.inject({method:"GET",url})).statusCode).toBe(401);
        const response=await enabled.inject({method:"GET",url:`${url}?areaPlaceId=${profileId}&holdout=true`,headers});
        expect(response.statusCode).toBe(400);expect(response.headers["cache-control"]).toBe("no-store");
        const authorizationCall=vi.mocked(options.access.runAuthorized).mock.calls.at(-1)!;
        expect(authorizationCall[0].permissionKey).toBe(name === "status" ? "rockdev.view" : "rockdev.admin");
      }
      const rollout="/internal/v3/rockdev/detector-rollout-evidence";
      expect((await enabled.inject({method:"POST",url:rollout,headers,payload:{}})).statusCode).toBe(401);
      expect((await enabled.inject({method:"POST",url:rollout,headers:{authorization:`Bearer ${token}`},payload:{}})).statusCode).toBe(400);
      const continuation = `/v3/rockdev/detector/runs/${profileId}/continuations`;
      expect((await enabled.inject({ method:"POST", url:continuation, payload:{} })).statusCode).toBe(401);
      for (const payload of [{ reason:"Missing mutation" }, { mutationId:snapshotId,reason:"Forged actor",actor:{kind:"SERVICE",name:"forged"} }]) {
        expect((await enabled.inject({ method:"POST",url:continuation,headers,payload })).statusCode).toBe(400);
      }
      const review = { schemaVersion: 3, candidateId: profileId, label: "UNSURE" };
      const reviewUrl = "/v3/rockdev/detector/reviews";
      expect((await enabled.inject({ method: "POST", url: reviewUrl, payload: review })).statusCode).toBe(401);
      for (const payload of [
        { ...review, schemaVersion: 2 },
        { ...review, potential: 2 },
        { ...review, actor: { kind: "PLATFORM_USER", subject: snapshotId } },
      ]) {
        const response = await enabled.inject({ method: "POST", url: reviewUrl, headers, payload });
        expect(response.statusCode).toBe(400);
        expect(response.headers["cache-control"]).toBe("no-store");
      }
      expect((await enabled.inject({ method:"GET",url })).statusCode).toBe(401);
      expect((await enabled.inject({ method:"GET",url:`${url}?holdout=true`,headers })).statusCode).toBe(400);
      expect((await enabled.inject({ method:"GET",url:`${prefix}/tuning-history?beforeActivationRevision=0`,headers })).statusCode).toBe(400);
      expect((await enabled.inject({ method:"POST",url:policyUrl,headers,payload:{
        mutationId:snapshotId,expectedRevision:0,enabled:true,reason:"Missing activation revision",
      } })).statusCode).toBe(400);
      expect((await enabled.inject({ method:"POST",url:policyUrl,headers,payload:{
        mutationId:snapshotId,expectedRevision:0,expectedActivationRevision:0,enabled:true,reason:"Enable",actor:{ kind:"SERVICE",name:"forged" },
      } })).statusCode).toBe(400);
      expect(query).not.toHaveBeenCalled();
    } finally { await enabled.close(); }
  });
  it("gates current LNEG administration and binds execution to the fresh authorized actor", async () => {
    const query=vi.fn(()=>{throw new Error("invalid LNEG request reached the database");});
    const runAuthorized=vi.fn(async (_request,operation)=>operation({topomareUserId:profileId,permissionKey:"rockdev.admin"}));
    const options={pool:{query} as never,access:{runAuthorized} as never,catalogProposals:{submit:vi.fn()} as never,
      catalogEvidenceToken:"catalog-evidence-service-token-000001",
      featureFlags:{spatialEpoch:true,dgtAcquisition:false,detectorGeneration:true,lnegExperiment:false}};
    const headers={authorization:"Bearer opaque-platform-access-token"};
    const disabled=createServer(options),prefix="/v3/rockdev/detector";
    try {
      expect((await disabled.inject({method:"GET",url:`${prefix}/lneg-status`,headers})).json()).toEqual({enabled:false});
      for (const request of [
        {method:"GET" as const,url:`${prefix}/lneg-shadow-experiments`},
        {method:"GET" as const,url:`${prefix}/lneg-training-inputs`},
        {method:"GET" as const,url:`${prefix}/lneg-context-feature-batches`},
        {method:"GET" as const,url:`${prefix}/lneg-training-inputs/${snapshotId}`},
        {method:"POST" as const,url:`${prefix}/lneg-training-inputs`,payload:{}},
        {method:"POST" as const,url:`${prefix}/lneg-training-inputs/${snapshotId}/run`,payload:{}},
      ]) {
        const response=await disabled.inject({...request,headers});
        expect(response.statusCode).toBe(503);expect(response.headers["cache-control"]).toBe("no-store");
      }
      expect((await disabled.inject({method:"POST",url:`${prefix}/lneg-candidate-context-derivations`,headers,payload:{}})).statusCode).toBe(404);
    } finally {await disabled.close();}
    const enabled=createServer({...options,featureFlags:{...options.featureFlags,lnegExperiment:true}});
    const run=vi.spyOn(RockdevLnegShadowService.prototype,"runExperiment").mockResolvedValue({replayed:false} as never);
    try {
      expect((await enabled.inject({method:"GET",url:`${prefix}/lneg-shadow-experiments`})).statusCode).toBe(401);
      expect((await enabled.inject({method:"GET",url:`${prefix}/lneg-shadow-experiments?limit=51`,headers})).statusCode).toBe(400);
      expect((await enabled.inject({method:"POST",url:`${prefix}/lneg-shadow-experiments`,headers,payload:{schemaVersion:1}})).statusCode).toBe(400);
      const url=`${prefix}/lneg-training-inputs/${snapshotId}/run`;
      expect((await enabled.inject({method:"POST",url,headers,payload:{actorUserId:snapshotId}})).statusCode).toBe(400);
      const response=await enabled.inject({method:"POST",url,headers,payload:{}});
      expect(response.statusCode).toBe(201);expect(response.headers["cache-control"]).toBe("no-store");
      expect(run).toHaveBeenCalledExactlyOnceWith(profileId,snapshotId);
      expect(runAuthorized.mock.calls.at(-1)![0]).toMatchObject({permissionKey:"rockdev.admin"});
      expect(query).not.toHaveBeenCalled();
    } finally {run.mockRestore();await enabled.close();}
  });

});
