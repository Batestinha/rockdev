import { createHash } from "node:crypto";
import {mkdtemp,writeFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import { describe, expect, it, vi } from "vitest";
import { DrawingRevisionCheckpointSchema,drawpileContributionLayerName } from "@topomare/rockdev-contracts";
import {
  DrawingRevisionProducerService,
  ProtectedRevisionMediaPublisher,
} from "../src/revision-producer.js";

const png = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAYAAABytg0kAAAACXBIWXMAAAPoAAAD6AG1e1JrAAAAEUlEQVQImWMQ1Y38D8IMMAYAM+YGaW/gw7sAAAAASUVORK5CYII=",
  "base64",
);
const pngSha256 = createHash("sha256").update(png).digest("hex");
const request = {
  schemaVersion: 1 as const,
  idempotencyKey: "drawing-revision:018fd3dd-7f55-7c33-b2c7-66c6f7f14d20:7",
  drawingDocumentId: "018fd3dd-7f55-7c33-b2c7-66c6f7f14d20",
  drawpileSessionUlid: "01j5a7b8c9d0e1f2g3h4jkmnpq",
  requestedAt: "2026-09-21T12:00:00.000Z",
  activeLines: [],
  retainedLines: [],
};
const result = {
  schemaVersion: 1 as const,
  idempotencyKey: request.idempotencyKey,
  drawingDocumentId: request.drawingDocumentId,
  drawpileSessionUlid: request.drawpileSessionUlid,
  requestedAt: request.requestedAt,
  cutResetStartId: 7,
  cutHistoryPosition: 12,
  recordingPrefixSha256: "a".repeat(64),
  activeLines: [],
  retainedLines: [],
  renderedObjectKey: `sha256/${pngSha256.slice(0, 2)}/${pngSha256}`,
  renderedPngSha256: pngSha256,
  renderedPngByteSize: png.length,
  verificationResult: { checkpointNonce: "b".repeat(64) },
  verifiedAt: "2026-09-21T12:00:01.000Z",
};

describe("drawing revision crash and replay boundaries", () => {
  it('retains the verified route numbering with the exact PNG publication receipt',async()=>{
    const root=await mkdtemp(join(tmpdir(),'rockexplorer-producer-test-'));
    try{
      await writeFile(join(root,'preview.png'),png);
      const line={problemId:'118fd3dd-7f55-7c33-b2c7-66c6f7f14d20',stableCode:'R000001',semanticLayerId:'218fd3dd-7f55-7c33-b2c7-66c6f7f14d20',drawpileLayerId:'257',metadataRevision:4};
      const numbering={boulderId:request.drawingDocumentId,revision:2,offset:0};
      const revision={...request,numbering,activeLines:[line],retainedLines:[{...line,active:true}]};
      const {requestedAt:_,numbering:_numbering,...identity}=revision;
      const checkpoint=DrawingRevisionCheckpointSchema.parse({...identity,checkpointNonce:'b'.repeat(64),
        recordingFileName:`.topomare-export-${request.drawpileSessionUlid}-${'b'.repeat(64)}.dprec`,recordingByteSize:1024,
        recordingSha256:'c'.repeat(64),policyBindingSha256:'d'.repeat(64),resetStartId:1,firstHistoryPosition:0,historyPosition:10,
        sealedAt:'2026-09-21T12:00:01.000Z',linePresentations:[{problemId:line.problemId,layerName:'R000001 R000001'}],
        provisionEvidence:{sessionAlias:'topo-0000000000000000001',photoLayerId:1,backgroundBlobSha256:'e'.repeat(64),backgroundPixelSha256:'f'.repeat(64),adminDescriptionSha256:'a'.repeat(64),bootstrapContractSha256:'b'.repeat(64)},
        verification:{durableSynchronized:true,editingFrozen:false,exactActiveLineMapping:true}});
      const presentation={schemaVersion:6,policy:'ROCKSUITE_TOPO_V2',numbering,palette:['#ff00e3'],defaultColor:'#ff00e3',
        routes:[{lineId:line.problemId,number:1,labelColor:'#ff00e3',labelDrawn:true,startPosition:[10,90]}]};
      const save=vi.fn(),releaseRevision=vi.fn();
      const producer=new DrawingRevisionProducerService({checkpointRevision:vi.fn().mockResolvedValue(checkpoint),releaseRevision},
        {verify:vi.fn().mockResolvedValue({artifacts:[{kind:'PNG',object_key:'preview.png',byte_size:png.length,sha256:pngSha256}],
          bundle:{manifest:{presentation,background:{blobSha256:'e'.repeat(64)},activeLineIds:[line.problemId]},activeLineMappingVerified:true,activeLinePixelCounts:{[line.problemId]:12},photoLayerBottomVerified:true,
            routeBrushPolicyVerified:true,manifestSha256:'d'.repeat(64),verificationSignature:'fixture',verifiedAt:result.verifiedAt}})},
        {publish:vi.fn().mockResolvedValue({objectKey:result.renderedObjectKey,byteSize:png.length})} as never,
        {load:vi.fn().mockResolvedValue(undefined),save,markReleased:vi.fn()},root);
      const rendered=await producer.reconcile(revision);
      expect(rendered.renderedPngSha256).toBe(pngSha256);
      expect(rendered.verificationResult.presentation).toEqual(presentation);
      expect(rendered.verificationResult.background).toEqual({blobSha256:'e'.repeat(64)});
      expect(rendered.verificationResult.activeLineIds).toEqual([line.problemId]);
      expect(save).toHaveBeenCalledWith(revision,rendered);expect(releaseRevision).toHaveBeenCalledOnce();
      expect(releaseRevision.mock.calls[0]![0]).not.toHaveProperty('numbering');
    }finally{await rm(root,{recursive:true,force:true});}
  });
  it("verifies the layer title returned by the durable checkpoint", async () => {
    const line = { problemId: "118fd3dd-7f55-7c33-b2c7-66c6f7f14d20",
      stableCode: "R000001", semanticLayerId: "218fd3dd-7f55-7c33-b2c7-66c6f7f14d20",
      drawpileLayerId: "257", metadataRevision: 4 };
    const contributionId="318fd3dd-7f55-7c33-b2c7-66c6f7f14d20",actorUserId="418fd3dd-7f55-7c33-b2c7-66c6f7f14d20";
    const contribution={contributionId,actorUserId,lineId:line.problemId,recordingSha256:"1".repeat(64),
      drawpileLayerId:258,layerName:drawpileContributionLayerName(line.stableCode,actorUserId,contributionId),
      replayPolicy:"ATTRIBUTED_IMMUTABLE_BRUSH_BRANCH_V1" as const};
    const revision = { ...request, activeLines: [line], retainedLines: [{ ...line, active: true }],
      attributedContributions:[contribution] };
    const nonce = "b".repeat(64);
    const { requestedAt: _requestedAt, ...checkpointIdentity } = revision;
    const checkpoint = DrawingRevisionCheckpointSchema.parse({ ...checkpointIdentity,
      checkpointNonce: nonce,
      recordingFileName: `.topomare-export-${revision.drawpileSessionUlid}-${nonce}.dprec`,
      recordingByteSize: 1024, recordingSha256: "c".repeat(64),
      policyBindingSha256: "d".repeat(64), resetStartId: 1,
      firstHistoryPosition: 0, historyPosition: 10,
      sealedAt: "2026-09-21T12:00:01.000Z",
      linePresentations: [{ problemId: line.problemId, layerName: "R000001 R000001" }],
      provisionEvidence: { sessionAlias: "topo-0000000000000000001", photoLayerId: 1,
        backgroundBlobSha256: "e".repeat(64), backgroundPixelSha256: "f".repeat(64),
        adminDescriptionSha256: "a".repeat(64), bootstrapContractSha256: "b".repeat(64) },
      verification: { durableSynchronized: true, editingFrozen: false,
        exactActiveLineMapping: true },
    });
    const verifier = { verify: vi.fn().mockRejectedValue(new Error("stop after claim")) };
    const producer = new DrawingRevisionProducerService(
      { checkpointRevision: vi.fn().mockResolvedValue(checkpoint), releaseRevision: vi.fn() },
      verifier, { publish: vi.fn() } as never,
      { load: vi.fn().mockResolvedValue(undefined), save: vi.fn(), markReleased: vi.fn() },
      "/unused",
    );
    await expect(producer.reconcile(revision)).rejects.toThrow("stop after claim");
    expect(verifier.verify.mock.calls[0]?.[0].line_set[0]).toMatchObject({
      lineId: line.problemId, stableCode: line.stableCode, layerName: "R000001 R000001",
    });
    expect(verifier.verify.mock.calls[0]?.[0].contribution_set).toEqual([contribution]);
    checkpoint.attributedContributions=[];
    await expect(producer.reconcile(revision)).rejects.toThrow("retained inventory");
    expect(verifier.verify).toHaveBeenCalledTimes(1);
  });

  it("accepts an idempotent media finalization after authorization reports a terminal upload", async () => {
    const requests: string[] = [];
    const fetchImplementation = vi.fn(async (input: string | URL | Request) => {
      const url = new URL(String(input));
      requests.push(url.pathname);
      if (url.pathname === "/v1/upload-authorizations") {
        return new Response(JSON.stringify({ error: "upload_terminal" }), {
          status: 409,
          headers: { "content-type": "application/json" },
        });
      }
      if (url.pathname.endsWith("/finalize")) {
        return new Response(JSON.stringify({
          schemaVersion: 1,
          objectKey: `sha256/${pngSha256.slice(0, 2)}/${pngSha256}`,
          sha256: pngSha256,
          byteSize: png.length,
          mimeType: "image/png",
          width: 2,
          height: 2,
        }), { status: 200, headers: { "content-type": "application/json" } });
      }
      throw new Error("unexpected media request");
    });
    const publisher = new ProtectedRevisionMediaPublisher(
      "http://media-gateway:59090",
      "https://rockdevphotos.topomare.de",
      "https://rockdev.topomare.de",
      "media-token-that-is-long-enough-for-tests",
      2_000,
      fetchImplementation as typeof fetch,
    );

    await expect(publisher.publish({
      uploadId: "018fd3dd-7f55-7c33-b2c7-66c6f7f14d30",
      bytes: Buffer.from(png),
      sha256: pngSha256,
    })).resolves.toEqual({
      objectKey: `sha256/${pngSha256.slice(0, 2)}/${pngSha256}`,
      byteSize: png.length,
    });
    expect(requests).toEqual([
      "/v1/upload-authorizations",
      "/v1/uploads/018fd3dd-7f55-7c33-b2c7-66c6f7f14d30/finalize",
    ]);
  });

  it("recovers an expired upload authorization with a fresh upload ID", async () => {
    const oldId = "018fd3dd-7f55-7c33-b2c7-66c6f7f14d30";
    let newId = "";
    const requests: string[] = [];
    const fetchImplementation = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const path = new URL(String(input)).pathname;
      requests.push(`${init?.method}:${path}`);
      if (path === "/v1/upload-authorizations") {
        const declaration = JSON.parse(String(init?.body)) as { uploadId: string };
        if (declaration.uploadId === oldId) return new Response(JSON.stringify({ error: "storage_conflict" }), {
          status: 409, headers: { "content-type": "application/json" },
        });
        newId = declaration.uploadId;
        return new Response(JSON.stringify({ uploadUrl: `https://rockdevphotos.topomare.de/v1/uploads/${newId}/content`,
          uploadMethod: "PUT", requiredHeaders: {} }), {
          status: 200, headers: { "content-type": "application/json" },
        });
      }
      if (path === `/v1/uploads/${oldId}/finalize`) return new Response(JSON.stringify({ error: "upload_not_finalizable" }), {
        status: 409, headers: { "content-type": "application/json" },
      });
      if (path === `/v1/uploads/${newId}/content`) return new Response(null, { status: 204 });
      if (path === `/v1/uploads/${newId}/finalize`) return new Response(JSON.stringify({
        objectKey: `sha256/${pngSha256.slice(0, 2)}/${pngSha256}`,
        sha256: pngSha256, byteSize: png.length, mimeType: "image/png", width: 2, height: 2,
      }), { status: 200, headers: { "content-type": "application/json" } });
      throw new Error(`unexpected media request: ${path}`);
    });
    const publisher = new ProtectedRevisionMediaPublisher(
      "http://media-gateway:59090", "https://rockdevphotos.topomare.de",
      "https://rockdev.topomare.de", "media-token-that-is-long-enough-for-tests",
      2_000, fetchImplementation as typeof fetch,
    );

    await expect(publisher.publish({ uploadId: oldId, bytes: Buffer.from(png), sha256: pngSha256 }))
      .resolves.toEqual({ objectKey: `sha256/${pngSha256.slice(0, 2)}/${pngSha256}`,
        byteSize: png.length });
    expect(newId).not.toBe(oldId);
    expect(requests).toEqual([
      "POST:/v1/upload-authorizations", `POST:/v1/uploads/${oldId}/finalize`,
      "POST:/v1/upload-authorizations", `PUT:/v1/uploads/${newId}/content`,
      `POST:/v1/uploads/${newId}/finalize`,
    ]);
  });

  it("releases a retained checkpoint after a crash without rendering or publishing again", async () => {
    const commands = {
      checkpointRevision: vi.fn(),
      releaseRevision: vi.fn().mockResolvedValue(undefined),
    };
    const verifier = { verify: vi.fn() };
    const media = { publish: vi.fn() };
    const receipts = {
      load: vi.fn().mockResolvedValue({ result, released: false }),
      save: vi.fn(),
      markReleased: vi.fn().mockResolvedValue(undefined),
    };
    const producer = new DrawingRevisionProducerService(
      commands, verifier, media as never, receipts, "/unused",
    );

    await expect(producer.reconcile(request)).resolves.toEqual(result);
    expect(commands.releaseRevision).toHaveBeenCalledWith(request, "b".repeat(64));
    expect(receipts.markReleased).toHaveBeenCalledWith(request);
    expect(commands.checkpointRevision).not.toHaveBeenCalled();
    expect(verifier.verify).not.toHaveBeenCalled();
    expect(media.publish).not.toHaveBeenCalled();
  });
});
