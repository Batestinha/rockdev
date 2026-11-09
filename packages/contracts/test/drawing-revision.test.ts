import { describe, expect, it } from "vitest";
import { DrawingRevisionRequestSchema,DrawingRenderedPresentationSchema } from "../src/drawing-revision.js";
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

it('binds spatial numbers to the photo offset and rejects missing or reordered numbers',()=>{
 const proof={schemaVersion:5,policy:'BOULDER_PHOTO_ORDER_V1',numbering:{boulderId:request.drawingDocumentId,revision:2,offset:12},
  palette:['#ff00e3'],defaultColor:'#ff00e3',routes:[
   {lineId:active.problemId,number:13,labelColor:'#ff00e3',labelDrawn:true,startPosition:[10,90]},
   {lineId:request.retainedLines[1]!.problemId,number:14,labelColor:'#ff00e3',labelDrawn:false,startPosition:null}]};
 expect(DrawingRenderedPresentationSchema.parse(proof)).toEqual(proof);
 for(const invalid of [
  {...proof,numbering:{...proof.numbering,offset:0}},
  {...proof,routes:proof.routes.map(r=>({...r,number:13}))},
  {...proof,routes:proof.routes.map((r,i)=>({...r,number:14-i}))},
 ])expect(DrawingRenderedPresentationSchema.safeParse(invalid).success).toBe(false);
});

it('draws a guide\'s printed labels only exactly as the numbering states them',()=>{
 const first=active.problemId,second=request.retainedLines[1]!.problemId;
 const numbering={boulderId:request.drawingDocumentId,revision:2,offset:0,labels:{[first]:'1',[second]:"2'"}};
 const proof={schemaVersion:5,policy:'BOULDER_PHOTO_ORDER_V1',numbering,palette:['#ff00e3'],defaultColor:'#ff00e3',routes:[
  {lineId:first,number:1,labelColor:'#ff00e3',labelDrawn:true,startPosition:[10,90],label:'1'},
  {lineId:second,number:2,labelColor:'#ff00e3',labelDrawn:true,startPosition:[20,90],label:"2'"}]};
 expect(DrawingRenderedPresentationSchema.parse(proof)).toEqual(proof);
 // A photo whose planned labels miss a route is drawn with counted numbers: no route claims a label.
 const counted={...proof,routes:proof.routes.map(({label:_label,...route})=>route)};
 expect(DrawingRenderedPresentationSchema.parse(counted)).toEqual(counted);
 for(const invalid of [
  {...proof,routes:[proof.routes[0]!,(({label:_label,...route})=>route)(proof.routes[1]!)]},
  {...proof,routes:proof.routes.map(route=>({...route,label:'9'}))},
  {...proof,numbering:{...numbering,labels:{[first]:'1',[second]:'1'}}},
  {...proof,numbering:{...numbering,labels:{[first]:'A<',[second]:'2'}}},
 ])expect(DrawingRenderedPresentationSchema.safeParse(invalid).success).toBe(false);
 // Without printed labels nothing may claim one.
 expect(DrawingRenderedPresentationSchema.safeParse({...proof,numbering:{...numbering,labels:undefined}}).success).toBe(false);
});
