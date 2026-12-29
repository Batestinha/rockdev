import {describe,expect,it} from "vitest";
import {MerginCeOfflinePublisherTransport,PublicationCommitUncertainError} from "../src/rockdev/mergin-offline-publisher.js";
import {applicationOrder} from "../src/rockdev/mergin-service-projection-publisher.js";
import {serviceProjectionMarkerPath} from "../src/rockdev/service-projection-v6.js";
import {fakeMerginProject,fieldV5GeoPackage} from "./mergin-service-projection-fake.js";

const actor="33333333-3333-4333-8333-333333333333",observedAt="2026-11-09T12:00:00.000Z";
const projectId="55555555-5555-4555-8555-555555555555";
const id=(n:number)=>`${String(n).padStart(8,"0")}-0000-4000-8000-${String(n).padStart(12,"0")}`;
export const region=(mutationId:string,recordId:string,name:string,revision=1)=>({schemaVersion:6,
  contract:"topomare.rockdev.service-projection.v6",mutationId,recordKind:"PLACE",recordId,placeId:recordId,
  fieldKey:"STRUCTURAL",fieldRevision:1,actorUserId:actor,subjectKind:"CONTAINER_PLACE",characteristics:[],
  record:{id:recordId,kind:"REGION",parent_feature_id:null,name,lifecycle:"DEVELOPMENT_ADVANCED",
    aggregate_revision:revision,geometry_revision:1,source_feature_id:recordId,
    location:{type:"Point",coordinates:[-8.5,40]},updated_at:observedAt}});
export const boulder=(mutationId:string,recordId:string,name:string,parent:string|null,revision=1)=>({schemaVersion:6,
  contract:"topomare.rockdev.service-projection.v6",mutationId,recordKind:"PLACE",recordId,placeId:recordId,
  fieldKey:"STRUCTURAL",fieldRevision:1,actorUserId:actor,subjectKind:"BOULDER",characteristics:[],
  record:{id:recordId,parent_feature_id:parent,name,feature_kind:"BOULDER",lifecycle:"DEVELOPMENT_STARTED",
    aggregate_revision:revision,geometry_revision:1,source_feature_id:recordId,location:null,updated_at:observedAt}});
export const problem=(mutationId:string,recordId:string,boulderId:string,name:string,revision=1)=>({schemaVersion:6,
  contract:"topomare.rockdev.service-projection.v6",mutationId,recordKind:"PROBLEM",recordId,placeId:boulderId,
  fieldKey:"NAME",fieldRevision:1,actorUserId:actor,subjectKind:"TOPO_LINE",characteristics:[],
  record:{id:recordId,stable_code:"R001",problem_name:name,grade_system:null,grade_value:null,description:null,
    metadata_revision:revision,boulder_source_feature_id:boulderId,updated_at:observedAt}});

const setup=(gpkg=fieldV5GeoPackage())=>{
  const fake=fakeMerginProject({projectId,namespace:"field",name:"rockdev",author:"service-writer",gpkg});
  const transport=new MerginCeOfflinePublisherTransport("https://mergin.example.test",1000,fake.fetcher);
  const credential={login:"service-writer",password:"private",expiresAt:new Date(Date.now()+90_000).toISOString()};
  const target={projectPath:"field/rockdev",upstreamProjectId:projectId,credential};
  return {fake,transport,target};
};

describe("service projection batches in one Mergin version",()=>{
  it("publishes and verifies field packages larger than the per-chunk limit",async()=>{
    const gpkg=fieldV5GeoPackage(db=>db.exec("CREATE TABLE payload AS SELECT zeroblob(11534336) AS data"));
    const {fake,transport,target}=setup(gpkg);
    const snapshots=[region(id(1),id(11),"Region")];
    const result=await transport.publishServiceProjectionBatch({...target,snapshots,firstAttempt:true});
    expect(result.status).toBe("PUBLISHED");
    expect(fake.file("rockdev.gpkg")!.length).toBeGreaterThan(10*1024*1024);
    const evidence=await transport.verifyNativeServiceProjectionBatch({...target,snapshots,projectVersion:3});
    expect(evidence.markers.map(marker=>marker.ledgerId)).toEqual([id(1)]);
  });
  it("commits a burst as one version and proves every member against it",async()=>{
    const {fake,transport,target}=setup();
    const snapshots=[region(id(1),id(11),"Region"),boulder(id(2),id(12),"Boulder",id(11)),problem(id(3),id(13),id(12),"Problem")];
    await expect(transport.publishServiceProjectionBatch({...target,snapshots,firstAttempt:true}))
      .resolves.toEqual({status:"PUBLISHED",projectVersion:3,author:"service-writer",pruned:[],absent:[]});
    expect(fake.state.pushes).toBe(1);
    expect(fake.state.listings).toBe(0);
    expect(fake.version(3)!.changes.added.map(file=>file.path).sort())
      .toEqual([id(1),id(2),id(3)].map(serviceProjectionMarkerPath).sort());
    expect(fake.version(3)!.changes.updated.map(file=>file.path)).toEqual(["rockdev.gpkg"]);
    const evidence=await transport.verifyNativeServiceProjectionBatch({...target,snapshots,projectVersion:3});
    expect(evidence.markers.map(marker=>marker.ledgerId)).toEqual([id(1),id(2),id(3)]);
    expect(evidence.prunedMarkers).toEqual([]);
    // A version is only ever verified for exactly its members, in their order.
    await expect(transport.verifyNativeServiceProjectionBatch({...target,snapshots:snapshots.slice(0,2),projectVersion:3}))
      .rejects.toThrow(/unrelated changes/u);
    await expect(transport.verifyNativeServiceProjectionBatch({...target,
      snapshots:[snapshots[1],snapshots[0],snapshots[2]],projectVersion:3})).rejects.toThrow();
    fake.state.detail=(version,changes)=>version===3?{...changes,added:changes.added.slice(1)}:changes;
    await expect(transport.verifyNativeServiceProjectionBatch({...target,snapshots,projectVersion:3}))
      .rejects.toThrow(/unrelated changes/u);
    fake.state.detail=undefined;
    // A changed byte in the published GeoPackage is not explained by the members.
    const published=fake.file("rockdev.gpkg",3)!;
    fake.replaceFile(3,"rockdev.gpkg",Buffer.concat([published,Buffer.from([0])]));
    await expect(transport.verifyNativeServiceProjectionBatch({...target,snapshots,projectVersion:3}))
      .rejects.toThrow(/byte change/u);
  });

  it("pushes nothing when a member cannot be applied and names only that member",async()=>{
    const {fake,transport,target}=setup();
    const snapshots=[region(id(1),id(11),"Region"),problem(id(3),id(13),id(99),"Orphan"),boulder(id(2),id(12),"Boulder",id(11))];
    const result=await transport.publishServiceProjectionBatch({...target,snapshots,firstAttempt:true});
    expect(result.status).toBe("REJECTED");
    expect(result.status==="REJECTED"&&result.rejected.map(item=>item.mutationId)).toEqual([id(3)]);
    expect(fake.state.pushes).toBe(0);
    expect(fake.head).toBe(2);
  });

  it("finds an uncertain commit in the exact version that added its markers",async()=>{
    const {fake,transport,target}=setup();
    const snapshots=[region(id(1),id(11),"Region"),boulder(id(2),id(12),"Boulder",id(11))];
    fake.state.failNextFinishAfterCommit=true;
    await expect(transport.publishServiceProjectionBatch({...target,snapshots,firstAttempt:true}))
      .rejects.toBeInstanceOf(PublicationCommitUncertainError);
    expect(fake.head).toBe(3);
    fake.commitOther();
    await expect(transport.publishServiceProjectionBatch({...target,snapshots}))
      .resolves.toEqual({status:"COMMITTED",projectVersion:3,author:"service-writer",pruned:[],absent:[]});
    expect(fake.state.pushes).toBe(1);
    // The one-entry form reports the committing version too, not the latest listing.
    const single=region(id(5),id(15),"Alone");
    fake.state.failNextFinishAfterCommit=true;
    await expect(transport.publishServiceProjection({...target,snapshot:single,firstAttempt:true})).rejects.toThrow();
    fake.commitOther();fake.commitOther();
    await expect(transport.publishServiceProjection({...target,snapshot:single}))
      .resolves.toEqual({projectVersion:5,author:"service-writer",pruned:[],absent:[]});
  });

  it("reports markers retained from an earlier publication and markers with other bytes",async()=>{
    const {fake,transport,target}=setup();
    const earlier=region(id(1),id(11),"Region");
    await transport.publishServiceProjection({...target,snapshot:earlier,firstAttempt:true});
    await expect(transport.publishServiceProjectionBatch({...target,snapshots:[earlier,boulder(id(2),id(12),"Boulder",id(11))]}))
      .resolves.toEqual({status:"RETAINED",retained:[id(1)]});
    await expect(transport.publishServiceProjectionBatch({...target,snapshots:[region(id(1),id(11),"Renamed",2)]}))
      .resolves.toEqual({status:"CONFLICT",conflicts:[id(1)]});
    expect(fake.state.pushes).toBe(1);
  });

  it("orders a batch as one-at-a-time claiming would, keeping each record's entries in enqueue order",()=>{
    const row=(record:string,enqueue:number,priority:number,depth:number|null=null)=>({record_kind:"PLACE",
      record_id:record,enqueue_order:String(enqueue),priority,depth_order:depth});
    const ordered=applicationOrder([row("boulder-x",30,1),row("problem",10,3),row("boulder-x",20,3),
      row("sector",40,0,2),row("region",50,0,1),row("boulder-y",60,1)]);
    expect(ordered.map(item=>`${item.record_id}@${item.enqueue_order}`)).toEqual([
      "region@50","sector@40","boulder-y@60","problem@10","boulder-x@20","boulder-x@30"]);
  });
});
