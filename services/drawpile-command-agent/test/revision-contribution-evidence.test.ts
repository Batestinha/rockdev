import {mkdtemp,rm} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {expect,it} from "vitest";
import {DrawingRevisionRequestSchema,DrawpileTopoContributionAgentRequestSchema,
  DrawpileTopoContributionAgentResponseSchema,drawpileContributionLayerName} from "@topomare/rockdev-contracts";
import {DurableCommandStore} from "../src/store.js";
import {postgresJsonbText,sha256Hex,verifyCommandIdentity} from "../src/identity.js";
import {routeFixture} from "./fixtures.js";

it("requires the retained native replay receipt for each attributed checkpoint branch after restart",async()=>{
  const directory=await mkdtemp(join(tmpdir(),"revision-contribution-evidence-"));
  let store=await DurableCommandStore.open(directory);
  try{
    const route=routeFixture(),identity=verifyCommandIdentity(route.request);
    store.recordOrLoad(identity);store.complete(identity,200,route.response);
    const contributionId="318fd3dd-7f55-7c33-b2c7-66c6f7f14d20",actorUserId="418fd3dd-7f55-7c33-b2c7-66c6f7f14d20";
    const payload={contributionId,lineId:route.request.lineId,drawingDocumentId:route.request.drawingDocumentId,
      idempotencyKey:`drawpile-contribution:${contributionId}`};
    const command=DrawpileTopoContributionAgentRequestSchema.parse({...payload,schemaVersion:1,
      commandTopic:"drawpile.topo_contribution.replay",payloadSha256:sha256Hex(postgresJsonbText(payload)),
      drawpileSessionUlid:route.request.drawpileSessionUlid,semanticLayerId:route.request.semanticLayerId,
      stableCode:route.request.stableCode,actorUserId,baseResetStartId:1,baseHistoryPosition:10,
      backgroundPixelSha256:"b".repeat(64),recordingSha256:"c".repeat(64),recordingByteSize:100,
      layerName:drawpileContributionLayerName(route.request.stableCode,actorUserId,contributionId),
      replayPolicy:"ATTRIBUTED_IMMUTABLE_BRUSH_BRANCH_V1",recordingReadAuthorization:{contributionId,
        sha256:"c".repeat(64),byteSize:100,url:"https://recordings.test/fixture",expiresAt:"2026-09-28T01:00:00Z"}});
    const branch={contributionId,lineId:command.lineId,actorUserId,recordingSha256:command.recordingSha256,
      layerName:command.layerName,drawpileLayerId:3,replayPolicy:command.replayPolicy};
    const line={problemId:command.lineId,stableCode:command.stableCode,semanticLayerId:command.semanticLayerId,
      drawpileLayerId:String(route.response.drawpileLayerId),metadataRevision:1};
    const request=DrawingRevisionRequestSchema.parse({schemaVersion:1,idempotencyKey:"drawing-revision:test-contribution",
      drawingDocumentId:command.drawingDocumentId,drawpileSessionUlid:command.drawpileSessionUlid,
      requestedAt:"2026-09-28T01:00:00Z",activeLines:[line],retainedLines:[{...line,active:true}],
      attributedContributions:[branch]});
    expect(store.revisionLayerNames(request)).toBeUndefined();
    const commandIdentity=verifyCommandIdentity(command);store.recordOrLoad(commandIdentity);
    expect(store.revisionLayerNames(request)).toBeUndefined();
    const receipt=DrawpileTopoContributionAgentResponseSchema.parse({...payload,schemaVersion:1,status:"succeeded",
      commandTopic:command.commandTopic,payloadSha256:command.payloadSha256,drawpileSessionUlid:command.drawpileSessionUlid,
      actorUserId,recordingSha256:command.recordingSha256,layerName:command.layerName,drawpileLayerId:3,replayedMessageCount:4,
      verification:{serverRelease:"2.3.0",protocolVersion:"25.1",recordingDigestVerified:true,
        baseSessionAndResetMatched:true,laterLiveHistoryAccepted:true,brushMessagesOnly:true,
        contributionLayerImmutable:true,durableSynchronized:true}});
    store.complete(commandIdentity,200,receipt);
    store.close();store=await DurableCommandStore.open(directory);
    expect(store.revisionLayerNames(request)?.get(command.lineId)).toBe(route.request.layerName);
    for(const changed of [{...branch,recordingSha256:"d".repeat(64)},{...branch,drawpileLayerId:4}])
      expect(store.revisionLayerNames({...request,attributedContributions:[changed]})).toBeUndefined();
  }finally{store.close();await rm(directory,{recursive:true,force:true});}
});
