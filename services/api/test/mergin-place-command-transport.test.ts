import { createHash, randomUUID } from "node:crypto";
import { readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import { canonicalJson, type RockdevPlaceMerginCommandRequest } from "@topomare/rockdev-contracts";
import { geoPackagePoint, MerginCeOfflinePublisherTransport, PublicationCommitUncertainError } from "../src/rockdev/mergin-offline-publisher.js";
import { MerginCe2025_7_3HttpTransport } from "../src/rockdev/mergin-ce-2025-7-3-http-transport.js";
import { validatePlaceCommandNonpublicationProof, type PlaceCommandNonpublicationRequest } from "../src/rockdev/mergin-place-command-nonpublication.js";
import {
  applyPlaceCommand, MerginCePlaceCommandTransport, placeCommandMarkerBytes, placeCommandMarkerPath,
  validatePlaceCommandPublication, type PlaceCommandPublicationInput, type PlaceCommandNativeProofRequest,
} from "../src/rockdev/mergin-place-command-transport.js";

const schema=await readFile(new URL("../../../ops/mergin-project-v3/rockdev-field-v3.sql",import.meta.url),"utf8");
const config=await readFile(new URL("./fixtures/mergin-ce-2025-7-3/config.json",import.meta.url),"utf8");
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
    sourceProjectId:"rockdev-field-v3",sourceFeatureId:featureId,...(boulder?
      {kind:"BOULDER",location:point,positionSource:"MERGIN"}:{kind:"SECTOR",lifecycle:"DEVELOPMENT_STARTED",labelPoint:point,footprint:polygon,footprintMode:"CURATED"})};
  const request={mutationId:randomUUID(),expectedAggregateRevision:1,expectedGeometryRevision:1,expectedSourceProjectVersion:3,
    reason:"Verified command",operation,...(operation==="RENAME"?{name:"Corrected Sector"}:operation==="LIFECYCLE"?{lifecycle:"BUSTED"}:
      operation==="BOULDER_POSITION"?{location:moved,positionSource:"GPS",accuracyMetres:3.5,observedAt:instant}:{labelPoint:moved,footprint:polygon})};
  const result={...basis,aggregateRevision:2,geometryRevision:["BOULDER_POSITION","CONTAINER_GEOMETRY"].includes(operation)?2:1,
    ...(operation==="RENAME"?{name:"Corrected Sector"}:operation==="LIFECYCLE"?{lifecycle:"BUSTED"}:
      operation==="BOULDER_POSITION"?{location:moved,positionSource:"GPS"}:{labelPoint:moved,footprint:polygon,footprintMode:"CURATED"})};
  return validatePlaceCommandPublication({command:{schemaVersion:1,contract:"topomare.rockdev.place-mergin-command.v1",commandId:randomUUID(),
    placeId,placeKind:boulder?"BOULDER":"SECTOR",source:{projectId:"rockdev-field-v3",featureId,fieldSchemaVersion:"rockdev-field-v3"},
    actor:{kind:"PLATFORM_USER",subject:actorId},request,requestSha256:hash(request),status:"publishing",statusRevision:2,createdAt:instant,statusAt:instant},
    basis,basisSha256:hash(basis),result,parentFeatureId:nativeIds[boulder?2:1]});
}
function database() {
  const path=join(tmpdir(),`rockdev-command-test-${randomUUID()}.gpkg`);files.push(path);
  const db=new DatabaseSync(path,{allowExtension:false});db.exec(schema);
  for(const [index,kind] of ["REGION","AREA","SECTOR","BOULDER"].entries()) {
    db.prepare(`INSERT INTO development_places(id,kind,parent_id,name,lifecycle,aggregate_revision,geometry_revision,notes,observed_at,projection_intent_id,geom)
      VALUES (?,?,?,?,'DEVELOPMENT_STARTED',1,1,?,?,?,?)`).run(nativeIds[index]!,kind,index===0?null:nativeIds[index-1]!,`Native ${kind}`,
      kind==="BOULDER"?"Preserved native notes":null,instant,randomUUID(),geoPackagePoint(...point.coordinates));
  }
  return {db,path};
}

interface NativeFile {path:string;size:number;checksum:string;chunks?:string[]}
interface NativeVersion {files:Map<string,Buffer>;metadata:{name:string;namespace:string;project_name:string;author:string;created:string;
  changes:{added:NativeFile[];updated:NativeFile[];removed:NativeFile[]}}}
async function fakeMergin(options:{dropFinish?:boolean}={}) {
  const seeded=database();seeded.db.close();
  const base=await readFile(seeded.path),versions=new Map<number,NativeVersion>();
  versions.set(3,{files:new Map([["rockdev.gpkg",base]]),metadata:{name:"v3",namespace:"field",project_name:"rockdev",author:`tm-${actorId.replaceAll("-","")}`,created:instant,
    changes:{added:[],updated:[],removed:[]}}});
  const state={head:3,pushes:0,finishes:0,dropFinish:options.dropFinish??false,actorAccessRevoked:false};
  const requestDetails:{url:URL;method:string;login?:string}[]=[];
  const requests:URL[]=[];let transaction:{id:string;version:number;changes:NativeVersion["metadata"]["changes"]}|undefined;
  const uploads=new Map<string,Buffer>();
  const json=(value:unknown)=>new Response(JSON.stringify(value),{status:200,headers:{"content-type":"application/json"}});
  const fetcher:typeof fetch=async(raw,init)=>{
    const url=new URL(String(raw));requests.push(url);requestDetails.push({url,method:init?.method??"GET"});
    if(url.pathname==="/config")return json(JSON.parse(config));
    if(url.pathname==="/v1/auth/login") {
      const login=(JSON.parse(String(init?.body)) as {login:string}).login;requestDetails.at(-1)!.login=login;
      if(state.actorAccessRevoked&&login!=="fixture-native-reader")return new Response(null,{status:403});
      return json({username:login,session:{token:"native-session-token",expire:new Date(Date.now()+90_000).toISOString()}});
    }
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
    if(url.pathname.startsWith("/v1/resource/changesets/field/rockdev/"))return json([]);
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
      versions.set(state.head,{files:next,metadata:{name:`v${state.head}`,namespace:"field",project_name:"rockdev",author:`tm-${actorId.replaceAll("-","")}`,created:instant,changes:transaction.changes}});
      if(state.dropFinish){state.dropFinish=false;throw new Error("response lost after native commit");}
      return json({ok:true});
    }
    throw new Error(`unexpected fake Mergin request: ${url.pathname}`);
  };
  return {state,versions,requests,requestDetails,transport:new MerginCePlaceCommandTransport("https://mergin.example.test",15000,fetcher),fetcher};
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

async function readerProof(fake:Awaited<ReturnType<typeof fakeMergin>>,command:PlaceCommandPublicationInput) {
  const reader=new MerginCe2025_7_3HttpTransport({baseUrl:"https://mergin.example.test",providerNamespace:"fixture-mergin",
    readCredential:async()=>({login:"fixture-native-reader",password:"isolated-reader-password"}),fetch:fake.fetcher,
    extractGeoPackage:async()=>({fieldSchemaVersion:"rockdev-field-v3",changes:[{operation:"UPSERT",entityKind:"DEVELOPMENT_PLACE",
      featureId:command.command.source.featureId,payload:{name:command.result.name}}]})});
  // Native extraction is an explicit stub; the proof itself reads and compares
  // both real SQLite GeoPackages independently of this extractor result.
  const intake=await reader.readFinalProjectVersion({providerNamespace:"fixture-mergin",expectedProjectId:upstream,
    projectPath:"field/rockdev",expectedVersion:4,fieldSchemaVersion:"rockdev-field-v3"}) as {
      versionManifestSha256:string;merginAuthor:string;sourceGeoPackageSha256:string};
  const request:PlaceCommandNativeProofRequest={publication:command,providerNamespace:"fixture-mergin",expectedProjectId:upstream,
    projectPath:"field/rockdev",expectedVersionManifestSha256:intake.versionManifestSha256,
    expectedMerginAuthor:intake.merginAuthor,expectedGeoPackageSha256:intake.sourceGeoPackageSha256};
  return {reader,request};
}

describe("independent native reader command proof",()=>{
  it.each(["RENAME","LIFECYCLE","BOULDER_POSITION","CONTAINER_GEOMETRY"] as const)("proves %s after actor revocation and a later native version without publishing again",async(operation)=>{
    const fake=await fakeMergin({dropFinish:true}),command=input(operation);
    await expect(fake.transport.publishCommand({...command,...runtime()})).rejects.toBeInstanceOf(PublicationCommitUncertainError);
    fake.state.actorAccessRevoked=true;fake.state.head=7;
    fake.versions.set(7,{...fake.versions.get(4)!,files:new Map([["rockdev.gpkg",Buffer.from("later native bytes")]])});
    const firstRead=fake.requestDetails.length,{reader,request}=await readerProof(fake,command);
    await expect(reader.readPlaceCommandPublication(request)).resolves.toEqual({projectVersion:4,
      author:runtime().credential.login,sourceGeoPackageSha256:request.expectedGeoPackageSha256,
      markerSha256:createHash("sha256").update(placeCommandMarkerBytes(command)).digest("hex"),observedState:command.result,recovered:true});
    await expect(reader.readPlaceCommandPublication({...request,publication:{...command,
      command:{...command.command,status:"committed",statusRevision:3,sourceProjectVersion:4}}}))
      .resolves.toMatchObject({projectVersion:4,author:runtime().credential.login,recovered:true});
    const reads=fake.requestDetails.slice(firstRead);
    expect(reads.filter(request=>request.method!=="GET").map(request=>({path:request.url.pathname,login:request.login})))
      .toEqual([{path:"/v1/auth/login",login:"fixture-native-reader"}]);
    expect(reads.filter(request=>request.url.pathname.includes("/raw/")).every(request=>["v3","v4"].includes(request.url.searchParams.get("version")!))).toBe(true);
    expect(fake.state.pushes).toBe(1);expect(fake.state.finishes).toBe(1);
  });
  it.each(["provider","project","author","manifest","GeoPackage","command state","source version","basis"] as const)("rejects crossed %s evidence without a native write",async(crossed)=>{
    const fake=await fakeMergin(),command=input();await fake.transport.publishCommand({...command,...runtime()});
    const {reader,request}=await readerProof(fake,command);
    if(crossed==="provider")request.providerNamespace="unrelated-provider";
    if(crossed==="project")request.expectedProjectId=randomUUID();
    if(crossed==="author")request.expectedMerginAuthor="unrelated-author";
    if(crossed==="manifest")request.expectedVersionManifestSha256="0".repeat(64);
    if(crossed==="GeoPackage")request.expectedGeoPackageSha256="0".repeat(64);
    if(crossed==="command state")request.publication={...command,command:{...command.command,status:"queued",statusRevision:1}};
    if(crossed==="source version")request.publication={...command,command:{...command.command,status:"committed",statusRevision:3,sourceProjectVersion:5}};
    if(crossed==="basis")request.publication={...command,basisSha256:"0".repeat(64)};
    const before=fake.requestDetails.length;
    await expect(reader.readPlaceCommandPublication(request)).rejects.toThrow();
    if(["provider","command state","source version","basis"].includes(crossed))expect(fake.requestDetails).toHaveLength(before);
    expect(fake.requestDetails.slice(before).every(request=>request.method==="GET")).toBe(true);expect(fake.state.pushes).toBe(1);
  });
  it.each(["target notes","another feature","metadata","schema"] as const)("rejects matching intake/marker digests when %s changes outside the command",async(corruption)=>{
    const fake=await fakeMergin(),command=input("BOULDER_POSITION");await fake.transport.publishCommand({...command,...runtime()});
    const native=fake.versions.get(4)!,path=join(tmpdir(),`rockdev-command-reader-${randomUUID()}.gpkg`);files.push(path);
    await writeFile(path,native.files.get("rockdev.gpkg")!);const db=new DatabaseSync(path,{allowExtension:false});
    try {
      if(corruption==="target notes")db.prepare("UPDATE development_places SET notes='Different notes' WHERE id=?").run(command.basis.sourceFeatureId);
      if(corruption==="another feature")db.prepare("UPDATE development_places SET name='Different name' WHERE id=?").run(nativeIds[0]!);
      if(corruption==="metadata")db.exec("UPDATE gpkg_contents SET description='Different description'");
      if(corruption==="schema")db.exec("CREATE TABLE unexpected(value TEXT)");
    } finally {db.close();}
    const bytes=await readFile(path);native.files.set("rockdev.gpkg",bytes);
    native.metadata.changes.updated[0]={path:"rockdev.gpkg",size:bytes.length,checksum:sha1(bytes)};
    const {reader,request}=await readerProof(fake,command);
    await expect(reader.readPlaceCommandPublication(request)).rejects.toMatchObject({code:"publication_unrequested_change"});
    expect(fake.state.pushes).toBe(1);
  });
  it.each(["added","changed","removed"] as const)("rejects an unrelated native file that was %s despite an incomplete version delta",async(corruption)=>{
    const fake=await fakeMergin(),command=input();
    if(corruption!=="added")fake.versions.get(3)!.files.set("photos/retained.png",Buffer.from("retained protected fixture"));
    await fake.transport.publishCommand({...command,...runtime()});
    if(corruption==="removed")fake.versions.get(4)!.files.delete("photos/retained.png");
    else fake.versions.get(4)!.files.set("photos/retained.png",Buffer.from("unexpected different bytes"));
    const {reader,request}=await readerProof(fake,command);
    await expect(reader.readPlaceCommandPublication(request)).rejects.toMatchObject({code:"publication_unrequested_change"});
    await expect(fake.transport.publishCommand({...command,...runtime()})).rejects.toMatchObject({code:"publication_unrequested_change"});
    expect(fake.state.pushes).toBe(1);
  });
  it("requires the exact preceding version instead of falling back to the current head",async()=>{
    const fake=await fakeMergin(),command=input();await fake.transport.publishCommand({...command,...runtime()});
    const {reader,request}=await readerProof(fake,command);fake.versions.delete(3);
    await expect(reader.readPlaceCommandPublication(request)).rejects.toMatchObject({code:"project_version_gap"});
    expect(fake.state.pushes).toBe(1);
  });
});

describe("independent reader proof of command nonpublication",()=>{
  const requestFor=(command:PlaceCommandPublicationInput):PlaceCommandNonpublicationRequest=>({commandId:command.command.commandId,
    sourceProjectId:command.command.source.projectId,sourceFeatureId:command.command.source.featureId,
    expectedSourceProjectVersion:command.command.request.expectedSourceProjectVersion,requestSha256:command.command.requestSha256,
    basisSha256:command.basisSha256,providerNamespace:"fixture-mergin",expectedProjectId:upstream,projectPath:"field/rockdev"});
  const readerFor=(fetcher:typeof fetch)=>new MerginCe2025_7_3HttpTransport({baseUrl:"https://mergin.example.test",providerNamespace:"fixture-mergin",
    readCredential:async()=>({login:"fixture-native-reader",password:"isolated-reader-password"}),fetch:fetcher,
    extractGeoPackage:async()=>{throw new Error("Negative proof must not extract or apply native features");}});
  async function fixture() {
    const fake=await fakeMergin(),command=input(),bytes=Buffer.from("unrelated field note"),previous=fake.versions.get(3)!;
    const next:NativeVersion={files:new Map([...previous.files,["notes/readme.txt",bytes]]),metadata:{...previous.metadata,name:"v4",author:"another-native-author",
      changes:{added:[{path:"notes/readme.txt",size:bytes.length,checksum:sha1(bytes)}],updated:[],removed:[]}}};
    fake.versions.set(4,next);fake.state.head=7;fake.state.actorAccessRevoked=true;
    fake.versions.set(7,{...next,files:new Map([["rockdev.gpkg",Buffer.from("later native bytes")]])});
    return {fake,command,next,previous,request:requestFor(command),reader:readerFor(fake.fetcher)};
  }
  it("proves only the frozen unmarked N+1 after later work and actor revocation",async()=>{
    const {fake,reader,request}=await fixture(),proof=await reader.readPlaceCommandNonpublication(request);
    expect(proof).toMatchObject({request,manifest:{version:"v4",author:"another-native-author"},previous:{version:"v3"}});
    expect(proof!.sourceGeoPackageSha256).toBe(createHash("sha256").update(fake.versions.get(4)!.files.get("rockdev.gpkg")!).digest("hex"));
    expect(validatePlaceCommandNonpublicationProof(proof,request)).toEqual(proof);
    expect(fake.requestDetails.filter(r=>r.method!=="GET").map(r=>({path:r.url.pathname,login:r.login})))
      .toEqual([{path:"/v1/auth/login",login:"fixture-native-reader"}]);
    expect(fake.requests.filter(url=>url.pathname.includes("/raw/")).map(url=>url.searchParams.get("version"))).toEqual(["v4"]);
    expect(fake.state.pushes).toBe(0);
  });
  it.each(["previous","current","added","updated","removed"] as const)("leaves %s marker evidence unresolved",async(where)=>{
    const {reader,request,previous,next}=await fixture(),path=`place-commands/${request.commandId}.json`,bytes=Buffer.from("any marker evidence");
    if(where==="previous")previous.files.set(path,bytes);
    else if(where==="current")next.files.set(path,bytes);
    else next.metadata.changes[where].push({path,size:bytes.length,checksum:sha1(bytes)});
    await expect(reader.readPlaceCommandNonpublication(request)).resolves.toBeNull();
  });
  it.each(["missing N","missing N+1","missing source","undeclared add","undeclared update","undeclared removal","false descriptor","duplicate change","alias path"] as const)(
    "rejects %s instead of inferring a terminal outcome",async(kind)=>{
      const {reader,request,fake,previous,next}=await fixture();
      if(kind==="missing N")fake.versions.delete(3);
      if(kind==="missing N+1")fake.versions.delete(4);
      if(kind==="missing source")next.files.delete("rockdev.gpkg");
      if(kind==="undeclared add")next.files.set("unknown.txt",Buffer.from("unknown"));
      if(kind==="undeclared update")next.files.set("rockdev.gpkg",Buffer.from("newer bytes"));
      if(kind==="undeclared removal")previous.files.set("old.txt",Buffer.from("removed"));
      if(kind==="false descriptor")next.metadata.changes.added[0]!.checksum="0".repeat(40);
      if(kind==="duplicate change")next.metadata.changes.updated.push(next.metadata.changes.added[0]!);
      if(kind==="alias path")next.files.set("place-commands/../unknown.json",Buffer.from("alias"));
      await expect(reader.readPlaceCommandNonpublication(request)).rejects.toThrow();expect(fake.state.pushes).toBe(0);
    });
  it.each(["commandId","sourceProjectId","sourceFeatureId","requestSha256","basisSha256","providerNamespace","expectedProjectId","expectedSourceProjectVersion","projectPath"] as const)(
    "rejects proof rebound to another %s",async(key)=>{
      const {reader,request}=await fixture(),proof=await reader.readPlaceCommandNonpublication(request);
      const changed={...request,[key]:key.endsWith("Sha256")?"0".repeat(64):key==="expectedSourceProjectVersion"?4:
        ["commandId","expectedProjectId"].includes(key)?randomUUID():"another/project"};
      expect(()=>validatePlaceCommandNonpublicationProof(proof,changed)).toThrow();
    });
  it("rejects corrupted historical bytes even when metadata was consistent",async()=>{
    const {fake,request}=await fixture(),reader=readerFor(async(raw,init)=>new URL(String(raw)).pathname.includes("/raw/")?
      new Response("wrong historical bytes",{status:200}):fake.fetcher(raw,init));
    await expect(reader.readPlaceCommandNonpublication(request)).rejects.toMatchObject({code:"command_proof_integrity_failure"});
  });
  it("accepts fully declared unrelated changes, including rewriting identical bytes",async()=>{
    const {reader,request,previous,next}=await fixture(),old=Buffer.from("old"),updated=Buffer.from("updated");
    previous.files.set("removed.txt",old);previous.files.set("updated.txt",old);next.files.set("updated.txt",updated);
    next.metadata.changes.removed.push({path:"removed.txt",size:old.length,checksum:sha1(old)});
    for(const path of ["updated.txt","rockdev.gpkg"]) {
      const bytes=next.files.get(path)!;next.metadata.changes.updated.push({path,size:bytes.length,checksum:sha1(bytes)});
    }
    await expect(reader.readPlaceCommandNonpublication(request)).resolves.toMatchObject({manifest:{version:"v4"}});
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
