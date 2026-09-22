import { expect, it } from "vitest";
import { DatabaseSync } from "node:sqlite";
import { verifyCommandIdentity, postgresJsonbText, sha256Hex } from "../src/identity.js";
import { routeFixture } from "./fixtures.js";
import { canonicalJson } from "@topomare/rockdev-contracts";

export function renameFixture() {
  const route = routeFixture();
  const { brushPolicy: _, ...original } = route.outboxPayload;
  const renameId = "018fd3dd-7f55-7c33-b2c7-66c6f7f14d28";
  const payload = { ...original, renameId, newLabel: "South ridge", newLayerName: "R000001 South ridge", idempotencyKey: `drawpile-rename:${renameId}` };
  return { payload, request: { ...payload, schemaVersion: 1, commandTopic: "drawpile.route_layer.rename", payloadSha256: sha256Hex(postgresJsonbText(payload)), drawpileSessionUlid: route.request.drawpileSessionUlid, drawpileLayerId: 2 } };
}

function renameResponse(request: ReturnType<typeof renameFixture>["request"]) {
  return { schemaVersion: 1, status: "succeeded", commandTopic: request.commandTopic,
    idempotencyKey: request.idempotencyKey, payloadSha256: request.payloadSha256,
    drawingDocumentId: request.drawingDocumentId, drawpileSessionUlid: request.drawpileSessionUlid,
    lineId: request.lineId, renameId: request.renameId, semanticLayerId: request.semanticLayerId,
    stableCode: request.stableCode, layerName: request.layerName, newLayerName: request.newLayerName,
    drawpileLayerId: request.drawpileLayerId, verification: { serverRelease: "2.3.0", protocolVersion: "25.1",
      layerIdentityUnchanged: true, artworkUnchanged: true, accessPolicyUnchanged: true, durableSynchronized: true } };
}

it("binds rename identity to old/new titles, durable layer and current session", () => {
  const { request, payload } = renameFixture();
  const identity = verifyCommandIdentity(request);
  expect(identity.payloadJsonbText).toBe(postgresJsonbText(payload));
  expect(verifyCommandIdentity(request).identitySha256).toBe(identity.identitySha256);
  for (const change of [{ newLayerName: "wrong" }, { layerName: "wrong" }, { renameId: request.lineId }, { newLabel: "wrong" }, { drawpileLayerId: 0 }, { extraneous: true }]) {
    expect(() => verifyCommandIdentity({ ...request, ...change })).toThrow();
  }
  expect(verifyCommandIdentity({ ...request, drawpileLayerId: 3 }).identitySha256).not.toBe(identity.identitySha256);
});

import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DurableCommandStore } from "../src/store.js";
import { DrawpileCommandProcessor } from "../src/processor.js";
import { provisionFixture } from "./fixtures.js";
import { DrawpileRouteLayerRenameAgentRequestSchema, DrawingRevisionRequestSchema } from "@topomare/rockdev-contracts";

it("retains historical layer creation evidence after the native title is retitled", async () => {
  const root = await mkdtemp(join(tmpdir(), "revision-layer-evidence-"));
  const store = await DurableCommandStore.open(root);
  try {
    const route = routeFixture();
    expect(route.request.layerName).not.toBe(route.request.stableCode);
    const identity = verifyCommandIdentity(route.request);
    store.recordOrLoad(identity);
    store.complete(identity, 200, route.response);
    const line = {
      problemId: route.request.lineId,
      stableCode: route.request.stableCode,
      semanticLayerId: route.request.semanticLayerId,
      drawpileLayerId: String(route.response.drawpileLayerId),
      metadataRevision: 1,
    };
    const revision = DrawingRevisionRequestSchema.parse({
      schemaVersion: 1,
      idempotencyKey: `drawing-revision:${route.request.drawingDocumentId}:1`,
      drawingDocumentId: route.request.drawingDocumentId,
      drawpileSessionUlid: route.request.drawpileSessionUlid,
      requestedAt: "2026-09-22T12:00:00.000Z",
      activeLines: [line], retainedLines: [{ ...line, active: true }],
    });
    expect(store.hasRevisionLayerEvidence(revision)).toBe(true);
    expect(store.revisionLayerNames(revision)?.get(line.problemId)).toBe(route.request.layerName);
    const { request: rename, payload: renamePayload } = renameFixture();
    const renameIdentity = verifyCommandIdentity(rename);
    store.recordOrLoad(renameIdentity);
    store.complete(renameIdentity, 200, renameResponse(rename));
    expect(store.revisionLayerNames(revision)?.get(line.problemId)).toBe(rename.newLayerName);
    const legacyTitle = `${line.stableCode} ${line.stableCode}`;
    const legacyPayload = { ...renamePayload, newLabel: line.stableCode, newLayerName: legacyTitle };
    const legacyRequest = { ...rename, newLabel: line.stableCode, newLayerName: legacyTitle,
      payloadSha256: sha256Hex(postgresJsonbText(legacyPayload)) };
    const legacyReceipt = { ...renameResponse(rename), newLayerName: legacyTitle,
      payloadSha256: legacyRequest.payloadSha256 };
    const database = new DatabaseSync(join(root, "commands.sqlite"));
    try {
      const requestJson = canonicalJson(legacyRequest);
      const receiptJson = canonicalJson(legacyReceipt);
      database.prepare(`UPDATE commands SET identity_json=?,identity_sha256=?,payload_sha256=?,
        result_json=?,result_sha256=? WHERE idempotency_key=?`).run(requestJson,
        sha256Hex(requestJson), legacyRequest.payloadSha256, receiptJson,
        sha256Hex(receiptJson), rename.idempotencyKey);
    } finally { database.close(); }
    expect(store.revisionLayerNames(revision)?.get(line.problemId)).toBe(legacyTitle);
    expect(store.hasRevisionLayerEvidence({
      ...revision,
      retainedLines: [{ ...revision.retainedLines[0]!, drawpileLayerId: "99" }],
    })).toBe(false);
  } finally { store.close(); await rm(root, { recursive: true, force: true }); }
});

it("retains creation receipts and replays renamed receipts after durable restart", async () => {
  const root = await mkdtemp(join(tmpdir(), "rename-agent-"));
  let store = await DurableCommandStore.open(root);
  try {
    const provision = await provisionFixture();
    const route = routeFixture();
    for (const fixture of [provision, route]) {
      const identity = verifyCommandIdentity(fixture.request);
      store.recordOrLoad(identity); store.complete(identity, 200, fixture.response);
    }
    const request = DrawpileRouteLayerRenameAgentRequestSchema.parse(renameFixture().request);
    const response = renameResponse(request);
    let calls=0;
    const runner = { renameRouteLayer: async()=>{ calls++; return response; } };
    let processor = new DrawpileCommandProcessor(store, {} as never, {} as never, runner as never, 2);
    const results = await Promise.all([processor.process(request),processor.process(request)]);
    expect(results[0]).toEqual({statusCode:200,body:response}); expect(results[1]).toEqual(results[0]); expect(calls).toBe(1);
    store.close(); store = await DurableCommandStore.open(root);
    processor = new DrawpileCommandProcessor(store, {} as never, {} as never, runner as never, 2);
    expect(await processor.process(request)).toEqual(results[0]); expect(calls).toBe(1);
    expect(store.recordOrLoad(verifyCommandIdentity(route.request)).result).toEqual(route.response);
    await expect(processor.process({...request,drawpileLayerId:3})).rejects.toThrow(/another command identity/);
  } finally { store.close(); await rm(root,{recursive:true,force:true}); }
});

it("does not dispatch native rename before successful creation or with another session/layer", async()=>{
  for(const setup of ["unprovisioned","uncreated","wrong-layer","wrong-session"]){
    const root=await mkdtemp(join(tmpdir(),"rename-precondition-"));const store=await DurableCommandStore.open(root);
    try{
      if(setup!=="unprovisioned"){
        const p=await provisionFixture();const id=verifyCommandIdentity(p.request);store.recordOrLoad(id);store.complete(id,200,p.response);
      }
      if(setup.startsWith("wrong")){
        const r=routeFixture();const id=verifyCommandIdentity(r.request);store.recordOrLoad(id);store.complete(id,200,r.response);
      }
      let calls=0;const processor=new DrawpileCommandProcessor(store,{} as never,{} as never,{renameRouteLayer:async()=>{calls++;}} as never,2);
      const request={...renameFixture().request,...(setup==="wrong-layer"?{drawpileLayerId:3}:{}),...(setup==="wrong-session"?{drawpileSessionUlid:"01j5a7b8c9d0e1f2g3h4jkmnpr"}:{})};
      expect(await processor.process(request)).toMatchObject({statusCode:409,body:{code:"document_unavailable"}});expect(calls).toBe(0);
    }finally{store.close();await rm(root,{recursive:true,force:true});}
  }
});

import { DatabaseSync } from "node:sqlite";
it("upgrades a pre-rename SQLite store without rewriting completed creation receipts",async()=>{
 const root=await mkdtemp(join(tmpdir(),"rename-upgrade-"));
 let store=await DurableCommandStore.open(root);
 try{
  const route=routeFixture();const identity=verifyCommandIdentity(route.request);
  store.recordOrLoad(identity);store.complete(identity,200,route.response);store.close();
  const database=new DatabaseSync(join(root,"commands.sqlite"));
  const sql=(database.prepare("SELECT sql FROM sqlite_schema WHERE name='commands'").get() as {sql:string}).sql;
  const oldSql=sql.replace(/\s*'drawpile.route_layer.rename',/u,"");
  database.exec("DROP INDEX commands_provision_evidence; ALTER TABLE commands RENAME TO prior_commands;");
  database.exec(oldSql);database.exec("INSERT INTO commands SELECT * FROM prior_commands; DROP TABLE prior_commands;");database.close();
  store=await DurableCommandStore.open(root);
  expect(store.recordOrLoad(identity).result).toEqual(route.response);
  expect(store.recordOrLoad(verifyCommandIdentity(renameFixture().request)).state).toBe("PENDING");
 }finally{store.close();await rm(root,{recursive:true,force:true});}
});
