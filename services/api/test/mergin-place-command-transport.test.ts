import { createHash, randomUUID } from "node:crypto";
import { readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import { canonicalJson, type RockdevPlaceMerginCommandRequest } from "@topomare/rockdev-contracts";
import { geoPackagePoint, MerginCeOfflinePublisherTransport, PublicationCommitUncertainError } from "../src/rockdev/mergin-offline-publisher.js";
import {
  applyPlaceCommand, MerginCePlaceCommandTransport, placeCommandMarkerBytes, placeCommandMarkerPath,
  validatePlaceCommandPublication, type PlaceCommandPublicationInput,
} from "../src/rockdev/mergin-place-command-transport.js";

const schema=await readFile(new URL("../../../ops/mergin-project-v2/rockdev-field-v2.sql",import.meta.url),"utf8");
const point={type:"Point" as const,coordinates:[-9,38] as [number,number]};
const moved={type:"Point" as const,coordinates:[-9.01,38.01] as [number,number]};
const polygon={type:"Polygon" as const,coordinates:[[[-9.1,37.9],[-8.9,37.9],[-8.9,38.1],[-9.1,38.1],[-9.1,37.9]] as [number,number][]]};
const instant="2026-09-11T18:00:00.000Z",actorId=randomUUID(),upstream=randomUUID();
const nativeIds=[randomUUID(),randomUUID(),randomUUID(),randomUUID()];
const hash=(value:unknown)=>createHash("sha256").update(canonicalJson(value)).digest("hex");
const sha1=(value:Uint8Array)=>createHash("sha1").update(value).digest("hex");
const files:string[]=[];
afterEach(async()=>{await Promise.all(files.splice(0).map(path=>rm(path,{force:true})));});

function input(operation:RockdevPlaceMerginCommandRequest["operation"]="RENAME"):PlaceCommandPublicationInput {
  const boulder=operation==="BOULDER_POSITION",placeId=randomUUID(),featureId=nativeIds[boulder?3:2]!;
  const basis={placeId,parentId:randomUUID(),name:boulder?"Native BOULDER":"Native SECTOR",aggregateRevision:1,geometryRevision:1,
    sourceProjectId:"rockdev-field-v2",sourceFeatureId:featureId,...(boulder?
      {kind:"BOULDER",location:point,positionSource:"MERGIN"}:{kind:"SECTOR",lifecycle:"SCOUTED",labelPoint:point,footprint:polygon,footprintMode:"CURATED"})};
  const request={mutationId:randomUUID(),expectedAggregateRevision:1,expectedGeometryRevision:1,expectedSourceProjectVersion:3,
    reason:"Verified command",operation,...(operation==="RENAME"?{name:"Corrected Sector"}:operation==="LIFECYCLE"?{lifecycle:"ARCHIVED"}:
      operation==="BOULDER_POSITION"?{location:moved,positionSource:"GPS",accuracyMetres:3.5,observedAt:instant}:{labelPoint:moved,footprint:polygon})};
  const result={...basis,aggregateRevision:2,geometryRevision:["BOULDER_POSITION","CONTAINER_GEOMETRY"].includes(operation)?2:1,
    ...(operation==="RENAME"?{name:"Corrected Sector"}:operation==="LIFECYCLE"?{lifecycle:"ARCHIVED"}:
      operation==="BOULDER_POSITION"?{location:moved,positionSource:"GPS"}:{labelPoint:moved,footprint:polygon,footprintMode:"CURATED"})};
  return validatePlaceCommandPublication({command:{schemaVersion:1,contract:"topomare.rockdev.place-mergin-command.v1",commandId:randomUUID(),
    placeId,placeKind:boulder?"BOULDER":"SECTOR",source:{projectId:"rockdev-field-v2",featureId,fieldSchemaVersion:"rockdev-field-v2"},
    actor:{kind:"PLATFORM_USER",subject:actorId},request,requestSha256:hash(request),status:"publishing",statusRevision:2,createdAt:instant,statusAt:instant},
    basis,basisSha256:hash(basis),result,parentFeatureId:nativeIds[boulder?2:1]});
}
function database() {
  const path=join(tmpdir(),`rockdev-command-test-${randomUUID()}.gpkg`);files.push(path);
  const db=new DatabaseSync(path,{allowExtension:false});db.exec(schema);
  for(const [index,kind] of ["REGION","AREA","SECTOR","BOULDER"].entries()) {
    db.prepare(`INSERT INTO development_places(id,kind,parent_id,name,lifecycle,aggregate_revision,geometry_revision,notes,observed_at,projection_intent_id,geom)
      VALUES (?,?,?,?,'SCOUTED',1,1,?,?,?,?)`).run(nativeIds[index]!,kind,index===0?null:nativeIds[index-1]!,`Native ${kind}`,
      kind==="BOULDER"?"Preserved native notes":null,instant,randomUUID(),geoPackagePoint(...point.coordinates));
  }
  return {db,path};
}

interface NativeFile {path:string;size:number;checksum:string;chunks?:string[]}
interface NativeVersion {files:Map<string,Buffer>;metadata:{name:string;namespace:string;project_name:string;author:string;
  changes:{added:NativeFile[];updated:NativeFile[];removed:NativeFile[]}}}
async function fakeMergin(options:{dropFinish?:boolean}={}) {
  const seeded=database();seeded.db.close();
  const base=await readFile(seeded.path),versions=new Map<number,NativeVersion>();
  versions.set(3,{files:new Map([["rockdev.gpkg",base]]),metadata:{name:"v3",namespace:"field",project_name:"rockdev",author:`tm-${actorId.replaceAll("-","")}`,
    changes:{added:[],updated:[],removed:[]}}});
  const state={head:3,pushes:0,finishes:0,dropFinish:options.dropFinish??false};
  const requests:URL[]=[];let transaction:{id:string;version:number;changes:NativeVersion["metadata"]["changes"]}|undefined;
  const uploads=new Map<string,Buffer>();
  const json=(value:unknown)=>new Response(JSON.stringify(value),{status:200,headers:{"content-type":"application/json"}});
  const fetcher:typeof fetch=async(raw,init)=>{
    const url=new URL(String(raw));requests.push(url);
    if(url.pathname==="/v1/auth/login") return json({username:`tm-${actorId.replaceAll("-","")}`,session:{token:"native-session-token"}});
    if(url.pathname==="/v1/project/field/rockdev") {
      const number=url.searchParams.has("version")?Number(url.searchParams.get("version")!.slice(1)):state.head;
      const item=versions.get(number);if(!item)return new Response(null,{status:404});
      return json({id:upstream,namespace:"field",name:"rockdev",version:`v${number}`,files:[...item.files].map(([path,bytes])=>({path,size:bytes.length,checksum:sha1(bytes)}))});
    }
    if(url.pathname.startsWith(`/v1/project/version/${upstream}/`)) {
      const item=versions.get(Number(url.pathname.split("/").at(-1)!.slice(1)));
      return item?json(item.metadata):new Response(null,{status:404});
    }
    if(url.pathname==="/v1/project/raw/field/rockdev") {
      const bytes=versions.get(Number(url.searchParams.get("version")!.slice(1)))?.files.get(url.searchParams.get("file")!);
      return bytes?new Response(new Uint8Array(bytes),{status:200,headers:{"content-type":"application/octet-stream","content-length":String(bytes.length)}}):new Response(null,{status:404});
    }
    if(url.pathname==="/v1/project/push/field/rockdev") {
      const request=JSON.parse(String(init?.body)) as {version:string;changes:NativeVersion["metadata"]["changes"]};
      expect(request.version).toBe(`v${state.head}`);state.pushes++;
      transaction={id:randomUUID(),version:state.head+1,changes:request.changes};return json({transaction:transaction.id});
    }
    if(transaction&&url.pathname.startsWith(`/v1/project/push/chunk/${transaction.id}/`)) {
      const chunk=url.pathname.split("/").at(-1)!;uploads.set(chunk,Buffer.from(init?.body as Uint8Array));return json({ok:true});
    }
    if(transaction&&url.pathname===`/v1/project/push/finish/${transaction.id}`) {
      const next=new Map(versions.get(state.head)!.files);
      for(const file of [...transaction.changes.added,...transaction.changes.updated]) {
        const bytes=uploads.get(file.chunks![0]!)!;expect(sha1(bytes)).toBe(file.checksum);expect(bytes.length).toBe(file.size);next.set(file.path,bytes);
      }
      state.head=transaction.version;state.finishes++;
      versions.set(state.head,{files:next,metadata:{name:`v${state.head}`,namespace:"field",project_name:"rockdev",author:`tm-${actorId.replaceAll("-","")}`,changes:transaction.changes}});
      if(state.dropFinish){state.dropFinish=false;throw new Error("response lost after native commit");}
      return json({ok:true});
    }
    throw new Error(`unexpected fake Mergin request: ${url.pathname}`);
  };
  return {state,versions,requests,transport:new MerginCePlaceCommandTransport("https://mergin.example.test",15000,fetcher),fetcher};
}
const runtime=()=>({projectPath:"field/rockdev",upstreamProjectId:upstream,
  credential:{login:`tm-${actorId.replaceAll("-","")}`,password:"isolated-lease-password",expiresAt:new Date(Date.now()+90_000).toISOString()}});

describe("native place command materialization",()=>{
  it.each(["RENAME","LIFECYCLE","BOULDER_POSITION","CONTAINER_GEOMETRY"] as const)("applies only %s to its existing field-v2 feature",operation=>{
    const {db}=database(),command=input(operation);
    try {
      const before=db.prepare("SELECT * FROM development_places WHERE id=?").get(command.basis.sourceFeatureId)!;
      applyPlaceCommand(db,command);
      const after=db.prepare("SELECT * FROM development_places WHERE id=?").get(command.basis.sourceFeatureId)!;
      expect(after.aggregate_revision).toBe(2);expect(after.geometry_revision).toBe(command.result.geometryRevision);
      expect(after.name).toBe(command.result.name);
      if(command.result.kind!=="BOULDER")expect(after.lifecycle).toBe(command.result.lifecycle);
      expect(after.notes).toBe(before.notes);expect(after.parent_id).toBe(before.parent_id);expect(after.projection_intent_id).toBe(before.projection_intent_id);
      if(["RENAME","LIFECYCLE"].includes(operation))expect(after.geom).toEqual(before.geom);
      expect(()=>applyPlaceCommand(db,command)).toThrow(/differs from the exact retained/u);
      expect(db.prepare("SELECT count(*) AS n FROM development_places").get()?.n).toBe(4);
    } finally {db.close();}
  });
  it("keeps native sub-nanodegree geometry bytes unchanged for a rename",()=>{
    const {db}=database(),command=input();
    try {
      const precise=geoPackagePoint(-9.00000000012,38.00000000012);
      db.prepare("UPDATE development_places SET geom=? WHERE id=?").run(precise,command.basis.sourceFeatureId);
      applyPlaceCommand(db,command);expect(db.prepare("SELECT geom FROM development_places WHERE id=?").get(command.basis.sourceFeatureId)?.geom).toEqual(precise);
    } finally {db.close();}
  });
  it("rejects crossed evidence and changes outside the requested fields",()=>{
    const command=input();
    for(const invalid of [{...command,basisSha256:"0".repeat(64)},{...command,result:{...command.result,parentId:randomUUID()}},
      {...command,result:{...command.result,geometryRevision:2}},{...command,command:{...command.command,requestSha256:"0".repeat(64)}}]) {
      expect(()=>validatePlaceCommandPublication(invalid)).toThrow();
    }
    const {db}=database();
    try {
      expect(()=>applyPlaceCommand(db,{...command,parentFeatureId:nativeIds[0]})).toThrow(/Native place differs/u);
      expect(db.prepare("SELECT name FROM development_places WHERE id=?").get(command.basis.sourceFeatureId)?.name).toBe(command.basis.name);
    } finally {db.close();}
  });
  it("rolls back an untrusted trigger that changes another native feature",()=>{
    const {db}=database(),command=input();
    try {
      db.exec(`CREATE TRIGGER injected_change AFTER UPDATE ON development_places WHEN NEW.id='${command.basis.sourceFeatureId}'
        BEGIN UPDATE development_places SET name='Unrequested corruption' WHERE id='${nativeIds[0]}'; END`);
      expect(()=>applyPlaceCommand(db,command)).toThrow(/unrelated native field/u);
      expect(db.prepare("SELECT name FROM development_places WHERE id=?").get(nativeIds[0]!)?.name).toBe("Native REGION");
      expect(db.prepare("SELECT aggregate_revision FROM development_places WHERE id=?").get(command.basis.sourceFeatureId)?.aggregate_revision).toBe(1);
    } finally {db.close();}
  });
  it("binds marker bytes to the immutable actor/request/basis/result without a trailing newline",()=>{
    const command=input("BOULDER_POSITION"),bytes=placeCommandMarkerBytes(command),marker=JSON.parse(bytes.toString("utf8"));
    expect(marker.actor).toEqual(command.command.actor);expect(marker.requestSha256).toBe(command.command.requestSha256);
    expect(marker.basisSha256).toBe(command.basisSha256);expect(marker.resultSha256).toBe(hash(command.result));
    expect(bytes.toString()).toBe(canonicalJson(marker));expect(bytes.at(-1)).toBe(0x7d);
  });
});

describe("native command publication and uncertain-commit recovery",()=>{
  it("publishes one exact version and verifies actual committed marker/GeoPackage bytes",async()=>{
    const fake=await fakeMergin(),command=input();
    const result=await fake.transport.publishCommand({...command,...runtime()});
    expect(result).toMatchObject({projectVersion:4,recovered:false,observedState:command.result});
    expect(result.sourceGeoPackageSha256).toBe(createHash("sha256").update(fake.versions.get(4)!.files.get("rockdev.gpkg")!).digest("hex"));
    expect(result.markerSha256).toBe(createHash("sha256").update(placeCommandMarkerBytes(command)).digest("hex"));
    expect(fake.state.pushes).toBe(1);expect(fake.state.finishes).toBe(1);
  });
  it.each(["RENAME","LIFECYCLE","BOULDER_POSITION","CONTAINER_GEOMETRY"] as const)("recovers the original %s commit even when the current project head has advanced",async(operation)=>{
    const fake=await fakeMergin({dropFinish:true}),command=input(operation);
    await expect(fake.transport.publishCommand({...command,...runtime()})).rejects.toBeInstanceOf(PublicationCommitUncertainError);
    fake.versions.set(7,{...fake.versions.get(4)!,files:new Map([["rockdev.gpkg",Buffer.from("later unrelated native bytes")]])});fake.state.head=7;
    const recovered=await fake.transport.publishCommand({...command,...runtime()});
    expect(recovered.projectVersion).toBe(4);expect(recovered.recovered).toBe(true);expect(fake.state.pushes).toBe(1);
    expect(fake.requests.filter(url=>url.pathname.includes("/raw/")).every(url=>url.searchParams.get("version")!=="v7")).toBe(true);
    expect(fake.requests.some(url=>url.pathname.includes("/raw/")&&url.searchParams.get("version")==="v3")).toBe(true);
  });
  it("does not relabel an unrelated native version as the command commit",async()=>{
    const fake=await fakeMergin(),command=input();
    fake.versions.set(4,{...fake.versions.get(3)!,metadata:{...fake.versions.get(3)!.metadata,name:"v4"}});fake.state.head=4;
    await expect(fake.transport.publishCommand({...command,...runtime()})).rejects.toMatchObject({code:"publication_marker_conflict"});
    expect(fake.state.pushes).toBe(0);
  });
  it("rejects a crossed native author, altered marker, or altered result during recovery",async()=>{
    for(const corruption of ["author","marker","result"] as const) {
      const fake=await fakeMergin({dropFinish:true}),command=input();
      await expect(fake.transport.publishCommand({...command,...runtime()})).rejects.toBeInstanceOf(PublicationCommitUncertainError);
      const native=fake.versions.get(4)!;
      if(corruption==="author")native.metadata.author="unrelated-native-user";
      else if(corruption==="marker")native.files.set(placeCommandMarkerPath(command.command.commandId),Buffer.from("wrong marker"));
      else {
        const path=join(tmpdir(),`rockdev-command-proof-${randomUUID()}.gpkg`);files.push(path);await writeFile(path,native.files.get("rockdev.gpkg")!);
        const db=new DatabaseSync(path,{allowExtension:false});db.prepare("UPDATE development_places SET name='Different native result' WHERE id=?").run(command.basis.sourceFeatureId);db.close();
        const bytes=await readFile(path);native.files.set("rockdev.gpkg",bytes);native.metadata.changes.updated[0]={path:"rockdev.gpkg",size:bytes.length,checksum:sha1(bytes)};
      }
      await expect(fake.transport.publishCommand({...command,...runtime()})).rejects.toThrow();expect(fake.state.pushes).toBe(1);
    }
  });
  it("rejects an expired lease or non-publishing command before issuing any native request",async()=>{
    const fake=await fakeMergin(),command=input();
    const expired=runtime();expired.credential.expiresAt=instant;
    await expect(fake.transport.publishCommand({...command,...expired})).rejects.toThrow(/lease/u);
    await expect(fake.transport.publishCommand({...command,command:{...command.command,status:"queued",statusRevision:1},...runtime()})).rejects.toMatchObject({code:"command_not_publishing"});
    expect(fake.requests).toHaveLength(0);
  });
  it.each(["target notes","another feature","another table","schema"] as const)("rejects recovery with a valid marker/result but altered %s",async(corruption)=>{
    const fake=await fakeMergin({dropFinish:true}),command=input("BOULDER_POSITION");
    await expect(fake.transport.publishCommand({...command,...runtime()})).rejects.toBeInstanceOf(PublicationCommitUncertainError);
    const native=fake.versions.get(4)!,path=join(tmpdir(),`rockdev-command-proof-${randomUUID()}.gpkg`);files.push(path);
    await writeFile(path,native.files.get("rockdev.gpkg")!);
    const db=new DatabaseSync(path,{allowExtension:false});
    try {
      if(corruption==="target notes")db.prepare("UPDATE development_places SET notes='Unrequested notes' WHERE id=?").run(command.basis.sourceFeatureId);
      else if(corruption==="another feature")db.prepare("UPDATE development_places SET name='Unrequested name' WHERE id=?").run(nativeIds[0]!);
      else if(corruption==="another table")db.exec("UPDATE gpkg_contents SET description='Unrequested metadata'");
      else db.exec("CREATE TABLE unrequested_schema(value TEXT)");
    } finally {db.close();}
    const bytes=await readFile(path);native.files.set("rockdev.gpkg",bytes);
    native.metadata.changes.updated[0]={path:"rockdev.gpkg",size:bytes.length,checksum:sha1(bytes)};
    await expect(fake.transport.publishCommand({...command,...runtime()})).rejects.toMatchObject({code:"publication_unrequested_change"});
    expect(fake.state.pushes).toBe(1);
  });
});

class BoundedReadProbe extends MerginCeOfflinePublisherTransport {
  read(){return this.bytes("probe",{maximumBytes:3});}
  decodedJson(){return this.json("probe",{maximumBytes:100});}
}
describe("shared publisher HTTP bounds",()=>{
  it("cancels an oversized stream without reading the remainder",async()=>{
    let cancelled=false;
    const body=new ReadableStream<Uint8Array>({pull(controller){controller.enqueue(new Uint8Array(4));},cancel(){cancelled=true;}});
    const probe=new BoundedReadProbe("https://fixture.example.test",1000,async()=>new Response(body));
    await expect(probe.read()).rejects.toThrow(/byte bound/u);expect(cancelled).toBe(true);
  });
  it("bounds decoded JSON while accepting the original compressed content length",async()=>{
    const probe=new BoundedReadProbe("https://fixture.example.test",1000,async()=>new Response('{"ok":true}',
      {headers:{"content-type":"application/json","content-encoding":"gzip","content-length":"3"}}));
    await expect(probe.decodedJson()).resolves.toEqual({ok:true});
  });
});
