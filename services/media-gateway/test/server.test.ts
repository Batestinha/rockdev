import { createHash } from "node:crypto";
import { canonicalJson } from "@topomare/rockdev-contracts";
import { access, mkdtemp, readdir,rm, unlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it,vi } from "vitest";
import sharp from "sharp";
import type { MediaGatewayConfig } from "../src/config.js";
import { pixelDecoderSha256 } from "../src/decoder.js";
import { CapacityGate, createMediaGatewayServer } from "../src/server.js";
import {uploadProtectedPhotoParts} from "../../../apps/rockdev-web/src/protected-upload.js";

it("queues protected reads while preserving a one-read capacity", async () => {
  const gate = new CapacityGate(1, "read_capacity_exhausted", 3);
  let active = 0;
  let maximumActive = 0;
  const results = await Promise.all(Array.from({ length: 4 }, (_, index) => gate.run(async () => {
    active += 1;
    maximumActive = Math.max(maximumActive, active);
    await new Promise((resolve) => setTimeout(resolve, 5));
    active -= 1;
    return index;
  })));

  expect(results).toEqual([0, 1, 2, 3]);
  expect(maximumActive).toBe(1);
});

it("frees a slot an operation holds past its limit, refusing that caller with a retryable 503", async () => {
  const held: string[] = [];
  const gate = new CapacityGate(1, "finalize_capacity_exhausted", 0, 20, () => held.push("finalize_hold_limit"));
  const hung = gate.run(() => new Promise<never>(() => undefined));
  await expect(gate.run(async () => "blocked")).rejects.toMatchObject({ statusCode: 503 });
  await expect(hung).rejects.toMatchObject({ statusCode: 503 });
  expect(held).toEqual(["finalize_hold_limit"]);
  await expect(gate.run(async () => "next")).resolves.toBe("next");
});

const temporaryDirectories: string[] = [];
const serviceToken = "service-token-that-is-at-least-thirty-two-bytes";
const drawpileReadAuthorizationToken =
  "drawpile-read-token-that-is-at-least-thirty-two-bytes";
const uploadId = "018fd3dd-7f55-7c33-b2c7-66c6f7f14d2a";
const photoId = "018fd3dd-7f55-7c33-b2c7-66c6f7f14d2b";
const revisionId = "018fd3dd-7f55-7c33-b2c7-66c6f7f14d2c";
const now = new Date("2026-08-17T18:00:00.000Z");

afterEach(async () => {
  await Promise.all(temporaryDirectories.splice(0).map((path) => rm(path, { recursive: true })));
});

async function fixture(overrides:Partial<MediaGatewayConfig>={}) {
  const dataRoot = await mkdtemp(join(tmpdir(), "topomare-media-store-"));
  temporaryDirectories.push(dataRoot);
  const bytes = await sharp({
    create: { width: 4, height: 3, channels: 3, background: { r: 150, g: 20, b: 60 } },
  }).png().toBuffer();
  const sha256 = createHash("sha256").update(bytes).digest("hex");
  const config: MediaGatewayConfig = {
    httpHost: "127.0.0.1",
    httpPort: 59090,
    publicOrigin: "https://media.test.invalid",
    rockdevOrigin: "https://rockdev.test.invalid",
    dataRoot,
    serviceToken,
    retentionServiceToken: "retention-service-token-that-is-at-least-thirty-two-bytes",
    merginImportToken: "mergin-import-token-that-is-at-least-thirty-two-bytes",
    merginProtectedPromotionToken:
      "mergin-promotion-token-that-is-at-least-thirty-two-bytes",
    drawpileExportWriteToken: "drawpile-export-token-that-is-at-least-thirty-two-bytes",
    drawpileReadAuthorizationToken,
    rockdbSourceToken: "rockdb-source-token-that-is-at-least-thirty-two-bytes",
    capabilityHmacKey: Buffer.alloc(32, 7),
    pixelDecoderSha256: pixelDecoderSha256(),
    maxUploadBytes: 1_000_000,
    maxPixels: 1_000,
    maxUploadAuthorizationSeconds: 900,
    readAuthorizationSeconds: 300,
    maxConcurrentFinalizations: 2,
    maxConcurrentUploads: 4,
    maxConcurrentReads: 8,
    maxConcurrentSourceWrites: 2,
    ...overrides,
  };
  const server = await createMediaGatewayServer({ config, now: () => now });
  return { server, config, bytes, sha256, dataRoot };
}

function bearerHeaders() {
  return { authorization: `Bearer ${serviceToken}` };
}

describe("protected media gateway", () => {
  it("carries retained parts from an expired authorization only through the private exact-file boundary",async()=>{
    const {server:first,config,dataRoot}=await fixture({maxUploadBytes:2_000_000,maxPixels:600_000});
    const bytes=Buffer.alloc(1_048_576+100,7),sha256=createHash("sha256").update(bytes).digest("hex");
    const declaration={schemaVersion:1,uploadId,stagedObjectKey:`staged/rockdev/${uploadId}`,expectedSha256:sha256,
      expectedByteSize:bytes.length,expectedMimeType:"image/png",expectedWidth:2,expectedHeight:2,
      expiresAt:"2026-08-17T18:10:00.000Z"};
    const authorization=await first.inject({method:"POST",url:"/v1/upload-authorizations",headers:bearerHeaders(),payload:declaration});
    const intent=authorization.json(),url=new URL(intent.uploadUrl),part=bytes.subarray(0,1_048_576);
    expect((await first.inject({method:"PUT",url:`${url.pathname.replace(/content$/u,"chunks/0")}${url.search}`,
      headers:{origin:config.rockdevOrigin,...intent.requiredHeaders,"content-range":`bytes 0-${part.length-1}/${bytes.length}`,
        "x-topomare-chunk-sha256":createHash("sha256").update(part).digest("hex")},payload:part})).statusCode).toBe(200);
    await first.close();
    const restarted=await createMediaGatewayServer({config,now:()=>new Date("2026-08-17T18:11:00.000Z")});
    try{
      expect((await restarted.inject({method:"GET",url:`${url.pathname.replace(/content$/u,"chunks")}${url.search}`,
        headers:{origin:config.rockdevOrigin}})).statusCode).toBe(410);
      const nextId="018fd3dd-7f55-7c33-b2c7-66c6f7f14d3a",otherId="018fd3dd-7f55-7c33-b2c7-66c6f7f14d3b";
      for(const [id,width] of [[nextId,2],[otherId,3]] as const)expect((await restarted.inject({method:"POST",
        url:"/v1/upload-authorizations",headers:bearerHeaders(),payload:{...declaration,uploadId:id,
          stagedObjectKey:`staged/rockdev/${id}`,expectedWidth:width,expiresAt:"2026-08-17T18:20:00.000Z"}})).statusCode).toBe(200);
      const resume=(id:string)=>({method:"POST" as const,url:`/v1/uploads/${id}/resume`,headers:bearerHeaders(),
        payload:{schemaVersion:1,sourceUploadId:uploadId}});
      expect((await restarted.inject({...resume(nextId),headers:{origin:config.rockdevOrigin}})).statusCode).toBe(401);
      expect((await restarted.inject(resume(otherId))).statusCode).toBe(409);
      const resumed=await restarted.inject(resume(nextId));expect(resumed.statusCode).toBe(200);
      expect(resumed.json()).toMatchObject({uploadId:nextId,staged:false,received:[{index:0,sha256:createHash("sha256").update(part).digest("hex")}]});
      expect((await readdir(join(dataRoot,"upload-chunks"))).sort()).toEqual(
        [uploadId,nextId].flatMap(id=>[`${id}.0.bin`,`${id}.0.json`]).sort());
    }finally{await restarted.close();}
  });
  it("lets the browser transfer resume after a received part loses its acknowledgement",async()=>{
    const {server,config}=await fixture({maxUploadBytes:2_000_000,maxPixels:600_000});
    const bytes=await sharp({create:{width:1024,height:512,channels:3,background:{r:150,g:20,b:60}}})
      .png({compressionLevel:0}).toBuffer(),sha256=createHash("sha256").update(bytes).digest("hex");
    const authorized=await server.inject({method:"POST",url:"/v1/upload-authorizations",headers:bearerHeaders(),
      payload:{schemaVersion:1,uploadId,stagedObjectKey:`staged/rockdev/${uploadId}`,expectedSha256:sha256,
        expectedByteSize:bytes.length,expectedMimeType:"image/png",expectedWidth:1024,expectedHeight:512,
        expiresAt:"2026-08-17T18:10:00.000Z"}});
    const {schemaVersion:_version,...intent}=authorized.json();
    const indices:number[]=[];let acknowledgementLost=false;
    const fetchSpy=vi.spyOn(globalThis,"fetch").mockImplementation(async(input,init)=>{
      const url=new URL(input.toString());expect(url.origin).toBe(config.publicOrigin);
      expect(init?.credentials).toBe("omit");expect(init?.referrerPolicy).toBe("no-referrer");
      const response=await server.inject({method:(init?.method??"GET") as "GET"|"PUT",url:url.pathname+url.search,
        headers:{origin:config.rockdevOrigin,...init?.headers},
        ...(init?.body?{payload:Buffer.from(init.body as Uint8Array)}:{})});
      if(init?.method==="PUT"){
        indices.push(Number(url.pathname.split("/").at(-1)));
        if(!acknowledgementLost){acknowledgementLost=true;throw new Error("Acknowledgement lost after the durable write");}
      }
      return new Response(response.body,{status:response.statusCode});
    });
    try{
      await expect(uploadProtectedPhotoParts(intent,bytes)).rejects.toThrow("Acknowledgement lost");
      const progress:Array<[number,number]>=[];
      await uploadProtectedPhotoParts(intent,bytes,{onProgress:(received,total)=>progress.push([received,total])});
      expect(indices).toEqual([0,1]);expect(progress[0]).toEqual([1_048_576,bytes.length]);
      expect(progress.at(-1)).toEqual([bytes.length,bytes.length]);
    }finally{fetchSpy.mockRestore();await server.close();}
  });
  it("resumes exact chunks after restart and lost acknowledgements before verifying the image",async()=>{
    const {server:first,config,dataRoot}=await fixture({maxUploadBytes:2_000_000,maxPixels:600_000});
    const bytes=await sharp({create:{width:1024,height:512,channels:3,background:{r:150,g:20,b:60}}})
      .png({compressionLevel:0}).toBuffer();
    const sha256=createHash("sha256").update(bytes).digest("hex"),chunkSize=1_048_576;
    expect(bytes.length).toBeGreaterThan(chunkSize);
    const authorization=await first.inject({method:"POST",url:"/v1/upload-authorizations",headers:bearerHeaders(),
      payload:{schemaVersion:1,uploadId,stagedObjectKey:`staged/rockdev/${uploadId}`,expectedSha256:sha256,
        expectedByteSize:bytes.length,expectedMimeType:"image/png",expectedWidth:1024,expectedHeight:512,
        expiresAt:"2026-08-17T18:10:00.000Z"}});
    expect(authorization.statusCode).toBe(200);
    const authorized=authorization.json<{uploadUrl:string;requiredHeaders:Record<string,string>}>();
    const url=new URL(authorized.uploadUrl),statusUrl=`${url.pathname.replace(/content$/u,"chunks")}${url.search}`;
    const request=(index:number,body=bytes.subarray(index*chunkSize,Math.min((index+1)*chunkSize,bytes.length)))=>({
      method:"PUT" as const,url:`${url.pathname.replace(/content$/u,`chunks/${index}`)}${url.search}`,
      headers:{origin:config.rockdevOrigin,...authorized.requiredHeaders,
        "content-range":`bytes ${index*chunkSize}-${index*chunkSize+body.length-1}/${bytes.length}`,
        "x-topomare-chunk-sha256":createHash("sha256").update(body).digest("hex")},payload:body});
    expect((await first.inject(request(1))).json()).toMatchObject({staged:false,received:[{index:1}]});
    await first.close();
    const resumed=await createMediaGatewayServer({config,now:()=>now});
    try{
      const before=await resumed.inject({method:"GET",url:statusUrl,headers:{origin:config.rockdevOrigin}});
      expect(before.statusCode).toBe(200);expect(before.json()).toMatchObject({staged:false,received:[{index:1}]});
      expect((await resumed.inject({...request(0),headers:{...request(0).headers,"content-range":"bytes 1-2/3"}})).statusCode).toBe(422);
      expect((await resumed.inject({...request(0),headers:{...request(0).headers,"x-topomare-chunk-sha256":"a".repeat(64)}})).statusCode).toBe(422);
      const duplicate=await Promise.all([resumed.inject(request(0)),resumed.inject(request(0))]);
      expect(duplicate.map(result=>result.statusCode)).toEqual([200,200]);
      expect(duplicate[1]!.json()).toMatchObject({staged:true,received:[{index:0},{index:1}]});
      expect((await resumed.inject(request(0,Buffer.alloc(chunkSize)))).statusCode).toBe(409);
      const rejectedCap=await resumed.inject({method:"GET",url:statusUrl.replace(/cap=[^&]+/u,`cap=${"a".repeat(43)}`),headers:{origin:config.rockdevOrigin}});
      expect(rejectedCap.statusCode).toBe(403);
      const finalized=await resumed.inject({method:"POST",url:`/v1/uploads/${uploadId}/finalize`,headers:bearerHeaders(),
        payload:{schemaVersion:1,uploadId,stagedObjectKey:`staged/rockdev/${uploadId}`}});
      expect(finalized.statusCode).toBe(200);expect(finalized.json()).toMatchObject({sha256,width:1024,height:512});
      expect(await readdir(join(dataRoot,"upload-chunks"))).toEqual([]);
    }finally{await resumed.close();}
  });
  it("authorizes, stores, verifies, promotes, replays, and reads exact image bytes", async () => {
    const { server, bytes, sha256, config } = await fixture();
    const expiresAt = "2026-08-17T18:10:00.000Z";
    const authorization = await server.inject({
      method: "POST",
      url: "/v1/upload-authorizations",
      headers: bearerHeaders(),
      payload: {
        schemaVersion: 1,
        uploadId,
        stagedObjectKey: `staged/rockdev/${uploadId}`,
        expectedSha256: sha256,
        expectedByteSize: bytes.length,
        expectedMimeType: "image/png",
        expectedWidth: 4,
        expectedHeight: 3,
        expiresAt,
      },
    });
    expect(authorization.statusCode).toBe(200);
    const authorized = authorization.json<{
      uploadUrl: string;
      requiredHeaders: Record<string, string>;
    }>();
    const uploadUrl = new URL(authorized.uploadUrl);

    const preflight = await server.inject({
      method: "OPTIONS",
      url: `${uploadUrl.pathname}${uploadUrl.search}`,
      headers: {
        origin: "https://rockdev.test.invalid",
        "access-control-request-method": "PUT",
        "access-control-request-headers":
          "content-type,x-topomare-content-sha256,x-topomare-upload-id",
      },
    });
    expect(preflight.statusCode).toBe(204);
    expect(preflight.headers["access-control-allow-origin"]).toBe("https://rockdev.test.invalid");

    const uploaded = await server.inject({
      method: "PUT",
      url: `${uploadUrl.pathname}${uploadUrl.search}`,
      headers: {
        origin: "https://rockdev.test.invalid",
        ...authorized.requiredHeaders,
        "content-length": String(bytes.length),
      },
      payload: bytes,
    });
    expect(uploaded.statusCode).toBe(204);

    const completeRequest = {
      method: "POST" as const,
      url: `/v1/uploads/${uploadId}/finalize`,
      headers: bearerHeaders(),
      payload: { schemaVersion: 1, uploadId, stagedObjectKey: `staged/rockdev/${uploadId}` },
    };
    const completed = await server.inject(completeRequest);
    expect(completed.statusCode).toBe(200);
    expect(completed.json()).toMatchObject({
      schemaVersion: 1,
      uploadId,
      stagedObjectKey: `staged/rockdev/${uploadId}`,
      objectKey: `sha256/${sha256.slice(0, 2)}/${sha256}`,
      sha256,
      byteSize: bytes.length,
      mimeType: "image/png",
      width: 4,
      height: 3,
      pixelDecoderSha256: pixelDecoderSha256(),
    });
    expect((await server.inject(completeRequest)).json()).toEqual(completed.json());
    const terminalPut = await server.inject({
      method: "PUT",
      url: `${uploadUrl.pathname}${uploadUrl.search}`,
      headers: {
        origin: "https://rockdev.test.invalid",
        ...authorized.requiredHeaders,
      },
      payload: bytes,
    });
    expect(terminalPut.statusCode).toBe(404);
    expect(terminalPut.headers["access-control-allow-origin"])
      .toBe("https://rockdev.test.invalid");

    const readAuthorization = await server.inject({
      method: "POST",
      url: `/v1/photos/${photoId}/read-authorizations`,
      headers: bearerHeaders(),
      payload: {
        schemaVersion: 1,
        photoId,
        objectKey: `sha256/${sha256.slice(0, 2)}/${sha256}`,
        sha256,
      },
    });
    expect(readAuthorization.statusCode).toBe(200);
    expect((await server.inject({
      method: "POST",
      url: `/v1/photos/${photoId}/read-authorizations`,
      headers: { authorization: `Bearer ${drawpileReadAuthorizationToken}` },
      payload: {
        schemaVersion: 1,
        photoId,
        objectKey: `sha256/${sha256.slice(0, 2)}/${sha256}`,
        sha256,
      },
    })).statusCode).toBe(200);
    expect((await server.inject({
      method: "POST",
      url: "/v1/upload-authorizations",
      headers: { authorization: `Bearer ${drawpileReadAuthorizationToken}` },
      payload: {},
    })).statusCode).toBe(401);
    const readUrl = new URL(readAuthorization.json<{ url: string }>().url);
    const read = await server.inject({ url: `${readUrl.pathname}${readUrl.search}`,
      headers:{origin:config.rockdevOrigin} });
    expect(read.statusCode).toBe(200);
    expect(read.headers['access-control-allow-origin']).toBe(config.rockdevOrigin);
    expect(read.headers['access-control-allow-credentials']).toBeUndefined();
    expect(read.headers['access-control-expose-headers']).toBe('etag');
    const foreignRead=await server.inject({url:`${readUrl.pathname}${readUrl.search}`,
      headers:{origin:'https://foreign.invalid'}});
    expect(foreignRead.headers['access-control-allow-origin']).toBeUndefined();
    expect(read.headers["content-type"]).toBe("image/png");
    expect(read.rawPayload).toEqual(bytes);
    readUrl.searchParams.set("cap", "A".repeat(43));
    const rejectedRead=await server.inject({url:`${readUrl.pathname}${readUrl.search}`,
      headers:{origin:config.rockdevOrigin}});
    expect(rejectedRead.statusCode).toBe(403);
    expect(rejectedRead.headers['access-control-allow-origin']).toBe(config.rockdevOrigin);

    const compositeAuthorization = await server.inject({
      method: "POST",
      url: `/v1/composites/${revisionId}/read-authorizations`,
      headers: bearerHeaders(),
      payload: {
        schemaVersion: 1,
        photoId,
        revisionId,
        objectKey: `sha256/${sha256.slice(0, 2)}/${sha256}`,
        sha256,
      },
    });
    expect(compositeAuthorization.statusCode).toBe(200);
    const compositeUrl = new URL(compositeAuthorization.json<{ url: string }>().url);
    expect(compositeUrl.pathname).toBe(`/v1/composite-objects/${sha256}`);
    const compositeRead = await server.inject({
      url: `${compositeUrl.pathname}${compositeUrl.search}`,
      headers:{origin:config.rockdevOrigin},
    });
    expect(compositeRead.statusCode).toBe(200);
    expect(compositeRead.rawPayload).toEqual(bytes);
    expect(compositeRead.headers['access-control-allow-origin']).toBe(config.rockdevOrigin);
    expect((await server.inject({url:`${compositeUrl.pathname}${compositeUrl.search}`,
      headers:{origin:'https://foreign.invalid'}})).headers['access-control-allow-origin']).toBeUndefined();
    compositeUrl.searchParams.set("revisionId", uploadId);
    expect((await server.inject({
      url: `${compositeUrl.pathname}${compositeUrl.search}`,
    })).statusCode).toBe(403);
    await server.close();
  });

  it("persists exact replay evidence across a service restart", async () => {
    const { server, config, bytes, sha256, dataRoot } = await fixture();
    const expiresAt = "2026-08-17T18:10:00.000Z";
    const authorizedResponse = await server.inject({
      method: "POST",
      url: "/v1/upload-authorizations",
      headers: bearerHeaders(),
      payload: {
        schemaVersion: 1,
        uploadId,
        stagedObjectKey: `staged/rockdev/${uploadId}`,
        expectedSha256: sha256,
        expectedByteSize: bytes.length,
        expectedMimeType: "image/png",
        expectedWidth: 4,
        expectedHeight: 3,
        expiresAt,
      },
    });
    const authorized = authorizedResponse.json<{ uploadUrl: string; requiredHeaders: Record<string, string> }>();
    const uploadUrl = new URL(authorized.uploadUrl);
    await server.inject({
      method: "PUT",
      url: `${uploadUrl.pathname}${uploadUrl.search}`,
      headers: { origin: config.rockdevOrigin, ...authorized.requiredHeaders },
      payload: bytes,
    });
    const request = {
      method: "POST" as const,
      url: `/v1/uploads/${uploadId}/finalize`,
      headers: bearerHeaders(),
      payload: { schemaVersion: 1, uploadId, stagedObjectKey: `staged/rockdev/${uploadId}` },
    };
    const first = await server.inject(request);
    await server.close();
    const restarted = await createMediaGatewayServer({ config, now: () => now });
    expect((await restarted.inject(request)).json()).toEqual(first.json());
    await restarted.close();
    await unlink(join(dataRoot, "objects", "sha256", sha256.slice(0, 2), sha256));
    const operationalErrors: string[] = [];
    const corrupt = await createMediaGatewayServer({
      config,
      now: () => now,
      reportOperationalError: (code) => operationalErrors.push(code),
    });
    const corruptReplay = await corrupt.inject(request);
    expect(corruptReplay.statusCode).toBe(503);
    expect(corruptReplay.json()).toEqual({ error: "storage_unavailable" });
    expect(operationalErrors).toEqual(["storage_integrity_failure"]);
    await corrupt.close();
  });

  it("fails closed on bearer, origin, capability, declaration, and byte mismatches", async () => {
    const { server, bytes, sha256 } = await fixture();
    expect((await server.inject({
      method: "POST",
      url: "/v1/upload-authorizations",
      payload: {},
    })).statusCode).toBe(401);
    expect((await server.inject({
      method: "POST",
      url: "/v1/upload-authorizations",
      headers: { "content-type": "application/json" },
      payload: Buffer.alloc(100_000, 0x20),
    })).statusCode).toBe(401);
    const response = await server.inject({
      method: "POST",
      url: "/v1/upload-authorizations",
      headers: bearerHeaders(),
      payload: {
        schemaVersion: 1,
        uploadId,
        stagedObjectKey: `staged/rockdev/${uploadId}`,
        expectedSha256: sha256,
        expectedByteSize: bytes.length,
        expectedMimeType: "image/png",
        expectedWidth: 4,
        expectedHeight: 3,
        expiresAt: "2026-08-17T18:10:00.000Z",
      },
    });
    const url = new URL(response.json<{ uploadUrl: string }>().uploadUrl);
    const rejectedCapability = await server.inject({
      method: "PUT",
      url: `${url.pathname}${url.search}`,
      headers: {
        origin: "https://hostile.test.invalid",
        "content-type": "image/png",
        "x-topomare-content-sha256": sha256,
        "x-topomare-upload-id": uploadId,
      },
      payload: bytes,
    });
    expect(rejectedCapability.statusCode).toBe(403);
    expect(rejectedCapability.headers["access-control-allow-origin"]).toBeUndefined();
    url.searchParams.set("cap", "A".repeat(43));
    const rejectedExactOrigin = await server.inject({
      method: "PUT",
      url: `${url.pathname}${url.search}`,
      headers: {
        origin: "https://rockdev.test.invalid",
        "content-type": "image/png",
        "x-topomare-content-sha256": sha256,
        "x-topomare-upload-id": uploadId,
      },
      payload: bytes,
    });
    expect(rejectedExactOrigin.statusCode).toBe(403);
    expect(rejectedExactOrigin.headers["access-control-allow-origin"])
      .toBe("https://rockdev.test.invalid");
    await server.close();
  });

  it("never promotes bytes that do not decode as their declared raster type", async () => {
    const { server, config, dataRoot } = await fixture();
    const bytes = Buffer.from("not a PNG", "utf8");
    const sha256 = createHash("sha256").update(bytes).digest("hex");
    const authorization = await server.inject({
      method: "POST",
      url: "/v1/upload-authorizations",
      headers: bearerHeaders(),
      payload: {
        schemaVersion: 1,
        uploadId,
        stagedObjectKey: `staged/rockdev/${uploadId}`,
        expectedSha256: sha256,
        expectedByteSize: bytes.length,
        expectedMimeType: "image/png",
        expectedWidth: 4,
        expectedHeight: 3,
        expiresAt: "2026-08-17T18:10:00.000Z",
      },
    });
    const authorized = authorization.json<{
      uploadUrl: string;
      requiredHeaders: Record<string, string>;
    }>();
    const uploadUrl = new URL(authorized.uploadUrl);
    expect((await server.inject({
      method: "PUT",
      url: `${uploadUrl.pathname}${uploadUrl.search}`,
      headers: { origin: "https://rockdev.test.invalid", ...authorized.requiredHeaders },
      payload: bytes,
    })).statusCode).toBe(204);
    const finalizeRequest = {
      method: "POST",
      url: `/v1/uploads/${uploadId}/finalize`,
      headers: bearerHeaders(),
      payload: { schemaVersion: 1, uploadId, stagedObjectKey: `staged/rockdev/${uploadId}` },
    } as const;
    const finalized = await Promise.all([
      server.inject(finalizeRequest),
      server.inject(finalizeRequest),
    ]);
    expect(finalized.map((response) => response.statusCode)).toEqual([422, 422]);
    const rejectionBodies = finalized.map((response) => response.json<{
      error: string;
      rejectionReceipt: Record<string, unknown>;
      rejectionReceiptSha256: string;
    }>());
    expect(rejectionBodies[0]).toEqual(rejectionBodies[1]);
    expect(rejectionBodies[0]).toMatchObject({
      error: "image_decode_rejected",
      rejectionReceipt: {
        schemaVersion: 1,
        uploadId,
        stagedObjectKey: `staged/rockdev/${uploadId}`,
        expectedSha256: sha256,
        observedSha256: sha256,
        observedByteSize: bytes.length,
        reason: "image_decode_rejected",
      },
    });
    expect(rejectionBodies[0]!.rejectionReceiptSha256).toBe(
      createHash("sha256")
        .update(canonicalJson(rejectionBodies[0]!.rejectionReceipt), "utf8")
        .digest("hex"),
    );
    expect((await server.inject(finalizeRequest)).json()).toEqual(rejectionBodies[0]);
    await expect(access(join(dataRoot, "staged", uploadId))).resolves.toBeUndefined();
    await expect(access(join(dataRoot, "authorizations", `${uploadId}.json`)))
      .rejects.toMatchObject({ code: "ENOENT" });
    await server.close();
    const restarted = await createMediaGatewayServer({ config, now: () => now });
    expect((await restarted.inject(finalizeRequest)).json()).toEqual(rejectionBodies[0]);
    await restarted.close();
  });

  it("purges only an exact reviewed target through the dedicated retention credential", async () => {
    const { server, bytes, sha256 } = await fixture();
    const authorization = await server.inject({
      method: "POST",
      url: "/v1/upload-authorizations",
      headers: bearerHeaders(),
      payload: {
        schemaVersion: 1,
        uploadId,
        stagedObjectKey: `staged/rockdev/${uploadId}`,
        expectedSha256: sha256,
        expectedByteSize: bytes.length,
        expectedMimeType: "image/png",
        expectedWidth: 4,
        expectedHeight: 3,
        expiresAt: "2026-08-17T18:10:00.000Z",
      },
    });
    const authorized = authorization.json<{
      uploadUrl: string;
      requiredHeaders: Record<string, string>;
    }>();
    const uploadUrl = new URL(authorized.uploadUrl);
    await server.inject({
      method: "PUT",
      url: `${uploadUrl.pathname}${uploadUrl.search}`,
      headers: { origin: "https://rockdev.test.invalid", ...authorized.requiredHeaders },
      payload: bytes,
    });
    const finalized = await server.inject({
      method: "POST",
      url: `/v1/uploads/${uploadId}/finalize`,
      headers: bearerHeaders(),
      payload: { schemaVersion: 1, uploadId, stagedObjectKey: `staged/rockdev/${uploadId}` },
    });
    const object = finalized.json<{
      objectKey: string;
      byteSize: number;
      mimeType: "image/png";
      width: number;
      height: number;
      verifiedAt: string;
    }>();
    const cleanupRequestId = "018fd3dd-7f55-7c33-b2c7-66c6f7f14d2c";
    const payload = {
      schemaVersion: 1,
      cleanupRequestId,
      leaseToken: "018fd3dd-7f55-7c33-b2c7-66c6f7f14d2e",
      workerInstanceId: "018fd3dd-7f55-7c33-b2c7-66c6f7f14d2f",
      leaseExpiresAt: "2026-08-17T18:05:00.000Z",
      targetBindingSha256: "a".repeat(64),
      target: {
        kind: "PROTECTED_OBJECT",
        blobId: "018fd3dd-7f55-7c33-b2c7-66c6f7f14d2d",
        storageKey: object.objectKey,
        sha256,
        byteSize: object.byteSize,
        mimeType: object.mimeType,
        width: object.width,
        height: object.height,
        verifiedAt: object.verifiedAt,
      },
    };
    expect((await server.inject({
      method: "POST",
      url: `/v1/media-cleanup/${cleanupRequestId}/purge`,
      headers: bearerHeaders(),
      payload,
    })).statusCode).toBe(401);
    const purgeRequest = {
      method: "POST" as const,
      url: `/v1/media-cleanup/${cleanupRequestId}/purge`,
      headers: {
        authorization:
          "Bearer retention-service-token-that-is-at-least-thirty-two-bytes",
      },
      payload,
    };
    const purged = await server.inject(purgeRequest);
    expect(purged.statusCode).toBe(200);
    expect(purged.json()).toMatchObject({
      cleanupRequestId,
      targetBindingSha256: "a".repeat(64),
      outcome: "DELETED",
      sha256,
    });
    expect((await server.inject(purgeRequest)).json()).toEqual(purged.json());
    const mismatched = await server.inject({
      ...purgeRequest,
      payload: { ...payload, targetBindingSha256: "b".repeat(64) },
    });
    expect(mismatched.statusCode).toBe(409);
    await server.close();
  });
});
