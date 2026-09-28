import { describe, expect, it } from "vitest";
import { DrawingRevisionRequestSchema } from "../src/drawing-revision.js";
import {drawpileContributionLayerName} from "../src/drawpile-command-agent.js";

const active = {
  problemId: "118fd3dd-7f55-7c33-b2c7-66c6f7f14d20",
  stableCode: "R004",
  semanticLayerId: "218fd3dd-7f55-7c33-b2c7-66c6f7f14d20",
  drawpileLayerId: "257",
  metadataRevision: 3,
};
const request = {
  schemaVersion: 1 as const,
  idempotencyKey: "drawing-revision:test-retained-selection",
  drawingDocumentId: "318fd3dd-7f55-7c33-b2c7-66c6f7f14d20",
  drawpileSessionUlid: "01j5a7b8c9d0e1f2g3h4jkmnpq",
  requestedAt: "2026-09-22T00:00:00.000Z",
  activeLines: [active],
  retainedLines: [
    { ...active, active: true },
    {
      problemId: "418fd3dd-7f55-7c33-b2c7-66c6f7f14d20",
      stableCode: "R005",
      semanticLayerId: "518fd3dd-7f55-7c33-b2c7-66c6f7f14d20",
      drawpileLayerId: "258",
      metadataRevision: 5,
      active: false,
    },
  ],
};

describe("drawing revision retained inventory", () => {
  it("keeps old requests exact and binds attributed branch identities to retained lines",()=>{
    expect(DrawingRevisionRequestSchema.parse(request)).not.toHaveProperty("attributedContributions");
    const contributionId="618fd3dd-7f55-7c33-b2c7-66c6f7f14d20",actorUserId="718fd3dd-7f55-7c33-b2c7-66c6f7f14d20";
    const contribution={contributionId,lineId:active.problemId,actorUserId,recordingSha256:"a".repeat(64),
      drawpileLayerId:259,layerName:drawpileContributionLayerName(active.stableCode,actorUserId,contributionId),
      replayPolicy:"ATTRIBUTED_IMMUTABLE_BRUSH_BRANCH_V1"};
    const next={...request,attributedContributions:[contribution]};
    expect(DrawingRevisionRequestSchema.parse(next)).toEqual(next);
    for(const changed of [{...contribution,lineId:actorUserId},{...contribution,drawpileLayerId:257},
      {...contribution,drawpileLayerId:1},{...contribution,layerName:"R004 fake"},
      {...contribution,actorUserId:active.problemId}])
      expect(()=>DrawingRevisionRequestSchema.parse({...request,attributedContributions:[changed]})).toThrow();
    expect(()=>DrawingRevisionRequestSchema.parse({...request,attributedContributions:[contribution,contribution]})).toThrow();
  });
  it("keeps archived layers while selecting only active layers for the composite", () => {
    expect(DrawingRevisionRequestSchema.parse(request)).toEqual(request);
    const retainedArchived = request.retainedLines[1]!;
    const archived = {
      problemId: retainedArchived.problemId,
      stableCode: retainedArchived.stableCode,
      semanticLayerId: retainedArchived.semanticLayerId,
      drawpileLayerId: retainedArchived.drawpileLayerId,
      metadataRevision: retainedArchived.metadataRevision,
    };
    expect(() => DrawingRevisionRequestSchema.parse({
      ...request,
      activeLines: [...request.activeLines, archived],
    })).toThrow(/exact active subset/u);
  });
});
