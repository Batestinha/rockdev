import { createHash, randomUUID } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { z } from "zod";
import {
  canonicalJson, GeoJsonPointSchema, RockdevPlaceGeometryUpdateRequestSchema,
  RockdevPlaceLifecycleSchema, RockdevPlaceMerginCommandSchema, Sha256Schema, UuidSchema,
} from "@topomare/rockdev-contracts";
import {
  geoPackagePoint, LoginSchema, MerginCeOfflinePublisherTransport, ProjectSnapshotSchema,
  PublicationCommitUncertainError, TerminalPublicationError,
} from "./mergin-offline-publisher.js";

const Revision = z.number().int().positive().safe();
const BasisBase = {
  placeId:UuidSchema,parentId:UuidSchema.nullable(),name:z.string().trim().min(1).max(240),
  aggregateRevision:Revision,geometryRevision:Revision,
  sourceProjectId:z.string().min(1).max(255),sourceFeatureId:UuidSchema,
};
export const PlaceCommandBasisSchema = z.discriminatedUnion("kind",[
  z.object({...BasisBase,kind:z.enum(["REGION","AREA","SECTOR","SEARCH_AREA"]),lifecycle:RockdevPlaceLifecycleSchema,
    labelPoint:GeoJsonPointSchema,footprint:RockdevPlaceGeometryUpdateRequestSchema.shape.footprint,
    footprintMode:z.enum(["AUTOMATIC","CURATED","PROVISIONAL"])}).strict(),
  z.object({...BasisBase,kind:z.literal("BOULDER"),featureKind:z.enum(["BOULDER","LOW_CLIFF"]).optional(),parentId:UuidSchema.nullable(),lifecycle:RockdevPlaceLifecycleSchema.optional(),location:GeoJsonPointSchema.nullable(),
    positionSource:z.enum(["MANUAL","GPS","MERGIN","DETECTOR"]).nullable()}).strict(),
]);
export type PlaceCommandBasis = z.infer<typeof PlaceCommandBasisSchema>;
export const PlaceCommandPublicationInputSchema = z.object({
  command:RockdevPlaceMerginCommandSchema,basis:PlaceCommandBasisSchema,basisSha256:Sha256Schema,
  result:PlaceCommandBasisSchema,parentFeatureId:UuidSchema.nullable(),
}).strict();
export type PlaceCommandPublicationInput = z.infer<typeof PlaceCommandPublicationInputSchema>;
export interface PlaceCommandPublication {
  projectVersion:number; author:string; sourceGeoPackageSha256:string; markerSha256:string;
  observedState:PlaceCommandBasis; recovered:boolean;
}
export interface MerginPlaceCommandTransport {
  publishCommand(input:PlaceCommandPublicationInput & {
    projectPath:string;upstreamProjectId:string;
    credential:{login:string;password:string;expiresAt:string};
  }):Promise<PlaceCommandPublication>;
}
export const PlaceCommandNativeProofRequestSchema=z.object({
  publication:PlaceCommandPublicationInputSchema,
  providerNamespace:z.string().min(1).max(255),expectedProjectId:UuidSchema,projectPath:z.string().min(3).max(511),
  expectedVersionManifestSha256:Sha256Schema,expectedMerginAuthor:z.string().min(1).max(255),
  expectedGeoPackageSha256:Sha256Schema,
}).strict();
export type PlaceCommandNativeProofRequest=z.infer<typeof PlaceCommandNativeProofRequestSchema>;
export interface MerginPlaceCommandProofReader {
  /** Uses the dedicated reader; never leases or impersonates the command's original actor. */
  readPlaceCommandPublication(input:PlaceCommandNativeProofRequest):Promise<PlaceCommandPublication>;
}

const hash=(value:unknown)=>createHash("sha256").update(canonicalJson(value)).digest("hex");
const sha1=(bytes:Uint8Array)=>createHash("sha1").update(bytes).digest("hex");
const sha256=(bytes:Uint8Array)=>createHash("sha256").update(bytes).digest("hex");
const failure=(code:string,message:string):never=>{throw new TerminalPublicationError(code,message);};
const same=(a:unknown,b:unknown)=>canonicalJson(a)===canonicalJson(b);
const version=(value:string)=>{
  const parsed=Number(value.slice(1));
  if(!Number.isSafeInteger(parsed)||parsed<0) return failure("project_version_invalid","Native project version is not bounded");
  return parsed;
};
// Canonical place basis/result geometry is serialized by PostGIS at nine decimal
// places. Retain the original request; admit only that serialization tolerance.
function serializedGeometryMatches(request:unknown,result:unknown):boolean {
  if(typeof request==="number"&&typeof result==="number") return Math.abs(request-result)<=0.50001e-9;
  if(Array.isArray(request)&&Array.isArray(result)) return request.length===result.length&&request.every((value,index)=>serializedGeometryMatches(value,result[index]));
  if(request&&result&&typeof request==="object"&&typeof result==="object") {
    const a=request as Record<string,unknown>,b=result as Record<string,unknown>;
    return same(Object.keys(a).sort(),Object.keys(b).sort())&&Object.keys(a).every(key=>serializedGeometryMatches(a[key],b[key]));
  }
  return request===result;
}

export function validatePlaceCommandPublication(value:unknown):PlaceCommandPublicationInput {
  const input=PlaceCommandPublicationInputSchema.parse(value),{command,basis,result}=input,request=command.request;
  if(hash(request)!==command.requestSha256||hash(basis)!==input.basisSha256||command.placeId!==basis.placeId||
    command.placeKind!==basis.kind||basis.sourceProjectId!==command.source.projectId||basis.sourceFeatureId!==command.source.featureId||
    request.expectedAggregateRevision!==basis.aggregateRevision||request.expectedGeometryRevision!==basis.geometryRevision||
    (basis.kind==="REGION"&&basis.parentId!==null)||(basis.parentId===null)!==(input.parentFeatureId===null)) {
    return failure("command_evidence_mismatch","Command identity, basis, revisions or digests differ");
  }
  if (basis.kind==="BOULDER" && basis.parentId===null && (basis.lifecycle===undefined || !["rockdev-field-v3","rockdev-field-v4"].includes(command.source.fieldSchemaVersion))) return failure("command_evidence_mismatch","Standalone Boulder requires field-v3 lifecycle evidence");
  const expected:Record<string,unknown>={...basis,aggregateRevision:basis.aggregateRevision+1,
    geometryRevision:basis.geometryRevision+(["BOULDER_POSITION","CONTAINER_GEOMETRY"].includes(request.operation)?1:0)};
  if(request.operation==="RENAME") expected.name=request.name;
  else if(request.operation==="LIFECYCLE") expected.lifecycle=request.lifecycle;
  else if(request.operation==="BOULDER_POSITION") {
    if(result.kind!=="BOULDER"||!serializedGeometryMatches(request.location,result.location)) return failure("command_result_mismatch","Position result differs from the retained request");
    expected.location=result.location;expected.positionSource=request.positionSource;
  } else {
    if(result.kind==="BOULDER"||!serializedGeometryMatches(request.labelPoint,result.labelPoint)||!serializedGeometryMatches(request.footprint,result.footprint)) {
      return failure("command_result_mismatch","Geometry result differs from the retained request");
    }
    expected.labelPoint=result.labelPoint;expected.footprint=result.footprint;expected.footprintMode="CURATED";
  }
  if(!same(expected,result)) return failure("command_result_mismatch","Result changes fields outside the frozen command");
  return input;
}

export function placeCommandMarkerBytes(input:PlaceCommandPublicationInput):Buffer {
  const {command,basisSha256,result}=validatePlaceCommandPublication(input);
  return Buffer.from(canonicalJson({schemaVersion:1,contract:"topomare.rockdev.place-mergin-command-marker.v1",
    commandId:command.commandId,sourceProjectId:command.source.projectId,sourceFeatureId:command.source.featureId,
    requestSha256:command.requestSha256,basisSha256,resultSha256:hash(result),actor:command.actor}),"utf8");
}
export const placeCommandMarkerPath=(id:string)=>`place-commands/${UuidSchema.parse(id)}.json`;

interface NativeRow {
  id:string;kind:string;parent_id:string|null;name:string;lifecycle:string;
  aggregate_revision:number;geometry_revision:number;notes:string|null;observed_at:string;
  projection_intent_id:string|null;geom:Uint8Array|null;
}
function nativeValue(value:unknown):unknown {
  if(typeof value==="bigint") return {integer:value.toString()};
  if(value instanceof Uint8Array) return {blob:Buffer.from(value).toString("hex")};
  if(Array.isArray(value)) return value.map(nativeValue);
  if(value&&typeof value==="object") return Object.fromEntries(Object.entries(value).map(([key,item])=>[key,nativeValue(item)]));
  return value;
}
function nativeStateDigest(database:DatabaseSync,excludedFeatureId?:string):string {
  const schema=database.prepare("SELECT type,name,sql FROM sqlite_master ORDER BY type,name LIMIT 201").all();
  if(schema.length>200) return failure("native_scope_too_large","Native schema exceeds the command verification bound");
  const digest=createHash("sha256").update(canonicalJson(nativeValue(schema)));
  let rows=0,bytes=0;
  for(const object of schema) if(object.type==="table"&&typeof object.name==="string") {
    const table=`"${object.name.replaceAll('"','""')}"`;
    const exclude=object.name==="development_places"&&excludedFeatureId!==undefined;
    const query=database.prepare(`SELECT * FROM ${table}${exclude?" WHERE id<>?":""}`);
    query.setReadBigInts(true);
    const encodedRows:string[]=[];
    for(const row of query.iterate(...(exclude?[excludedFeatureId]:[]))) {
      const encoded=canonicalJson(nativeValue(row));rows+=1;bytes+=Buffer.byteLength(encoded);
      if(rows>20_000||bytes>64*1024*1024) return failure("native_scope_too_large","Native command verification exceeds its row/byte bound");
      encodedRows.push(encoded);
    }
    // Logical content is independent of SQLite's physical row/page ordering.
    for(const encoded of encodedRows.sort()) {
      digest.update(`${object.name.length}:${object.name}${Buffer.byteLength(encoded)}:${encoded}`);
    }
  }
  return digest.digest("hex");
}
function nativePoint(value:Uint8Array|null):z.infer<typeof GeoJsonPointSchema>|null {
  if(value===null) return null;
  const bytes=Buffer.from(value);
  if(bytes.length<29||bytes[0]!==0x47||bytes[1]!==0x50||bytes[2]!==0||bytes[3]===undefined||(bytes[3]&0xf0)!==0) {
    return failure("native_geometry_invalid","Native point has an unsupported GeoPackage header");
  }
  const little=(bytes[3]&1)===1,envelope=(bytes[3]>>1)&7,ordinates=[0,4,6,6,8][envelope];
  if(ordinates===undefined) return failure("native_geometry_invalid","Native point envelope is invalid");
  const srid=little?bytes.readInt32LE(4):bytes.readInt32BE(4),offset=8+ordinates*8;
  if(srid!==4326||bytes.length!==offset+21||![0,1].includes(bytes[offset]!)) return failure("native_geometry_invalid","Native geometry must be one complete WGS84 point");
  const wkbLittle=bytes[offset]===1;
  if((wkbLittle?bytes.readUInt32LE(offset+1):bytes.readUInt32BE(offset+1))!==1) return failure("native_geometry_invalid","Native geometry is not a two-dimensional point");
  return GeoJsonPointSchema.parse({type:"Point",coordinates:wkbLittle?
    [bytes.readDoubleLE(offset+5),bytes.readDoubleLE(offset+13)]:[bytes.readDoubleBE(offset+5),bytes.readDoubleBE(offset+13)]});
}
function readNative(database:DatabaseSync,input:PlaceCommandPublicationInput,state:PlaceCommandBasis):NativeRow {
  const schema=database.prepare("SELECT schema_version FROM topomare_field_schema WHERE singleton=1").get();
  if(schema?.schema_version!==input.command.source.fieldSchemaVersion) return failure("field_schema_mismatch","Command requires an existing field-v2 GeoPackage");
  const geometry=database.prepare("SELECT column_name,geometry_type_name,srs_id,z,m FROM gpkg_geometry_columns WHERE table_name='development_places'").get();
  if(!geometry||geometry.column_name!=="geom"||geometry.geometry_type_name!=="POINT"||geometry.srs_id!==4326||geometry.z!==0||geometry.m!==0) {
    return failure("native_geometry_invalid","Native field geometry declaration changed");
  }
  const row=database.prepare("SELECT * FROM development_places WHERE id=?").get(state.sourceFeatureId) as unknown as NativeRow|undefined;
  if(!row||row.kind!==state.kind||row.parent_id!==input.parentFeatureId||row.name!==state.name||
    row.aggregate_revision!==state.aggregateRevision||row.geometry_revision!==state.geometryRevision||
    (state.lifecycle!==undefined&&row.lifecycle!==state.lifecycle)||
    !serializedGeometryMatches(nativePoint(row.geom),state.kind==="BOULDER"?state.location:state.labelPoint)) {
    return failure("native_basis_mismatch","Native place differs from the exact retained command basis or result");
  }
  if(input.parentFeatureId) {
    const parent=database.prepare("SELECT kind FROM development_places WHERE id=?").get(input.parentFeatureId);
    const kinds=state.kind==="AREA"?["REGION","AREA"]:state.kind==="SECTOR"?["AREA","SECTOR"]:["SECTOR"];
    if(!parent||typeof parent.kind!=="string"||!kinds.includes(parent.kind)) return failure("native_parent_mismatch","Native parent binding is absent or incompatible");
  }
  return row;
}

/** Update exactly one existing field feature. Parent, notes and projection proof remain unchanged. */
export function applyPlaceCommand(database:DatabaseSync,value:unknown):void {
  const input=validatePlaceCommandPublication(value),{command,result}=input;
  database.exec("PRAGMA foreign_keys=ON; BEGIN IMMEDIATE");
  try {
    const before=readNative(database,input,input.basis),request=command.request;
    const untouched=nativeStateDigest(database,input.basis.sourceFeatureId);
    const location=result.kind==="BOULDER"?result.location:result.labelPoint;
    const geometryChanged=["BOULDER_POSITION","CONTAINER_GEOMETRY"].includes(request.operation);
    const updated=database.prepare(`UPDATE development_places SET name=?,lifecycle=?,aggregate_revision=?,geometry_revision=?,
      observed_at=?,geom=? WHERE id=? AND aggregate_revision=? AND geometry_revision=?`).run(
      result.name,result.lifecycle??before.lifecycle,result.aggregateRevision,result.geometryRevision,
      request.operation==="BOULDER_POSITION"?(request.observedAt??before.observed_at):before.observed_at,
      geometryChanged?(location===null?null:geoPackagePoint(location.coordinates[0],location.coordinates[1])):before.geom,
      result.sourceFeatureId,input.basis.aggregateRevision,input.basis.geometryRevision);
    if(updated.changes!==1) return failure("native_revision_conflict","Native target changed during command materialization");
    const after=readNative(database,input,result);
    const allowed=new Set(["aggregate_revision","geometry_revision",
      ...(request.operation==="RENAME"?["name"]:request.operation==="LIFECYCLE"?["lifecycle"]:["geom"]),
      ...(request.operation==="BOULDER_POSITION"&&request.observedAt!==undefined?["observed_at"]:[])]);
    const preserved=(row:NativeRow)=>nativeValue(Object.fromEntries(Object.entries(row).filter(([key])=>!allowed.has(key))));
    if(!same(preserved(before),preserved(after))||nativeStateDigest(database,input.basis.sourceFeatureId)!==untouched) {
      return failure("native_unrequested_change","Command altered an unrelated native field");
    }
    database.exec("COMMIT");
  } catch(error) {database.exec("ROLLBACK");throw error;}
}

interface ManifestFile {path:string;size:number;checksum:string}
/** The command adds its marker and updates only the GeoPackage, including across full snapshots. */
export function assertPlaceCommandManifestDelta(previous:readonly ManifestFile[],current:readonly ManifestFile[],markerPath:string):void {
  if(previous.length>100_000||current.length>100_000||new Set(previous.map(file=>file.path)).size!==previous.length||
    new Set(current.map(file=>file.path)).size!==current.length||previous.some(file=>file.path===markerPath)||
    !previous.some(file=>file.path==="rockdev.gpkg")||!current.some(file=>file.path==="rockdev.gpkg")||!current.some(file=>file.path===markerPath)) {
    return failure("publication_base_mismatch","Command requires consistent marked and unmarked native snapshots");
  }
  const unchanged=(files:readonly ManifestFile[],excludeMarker:boolean)=>files.filter(file=>file.path!=="rockdev.gpkg"&&(!excludeMarker||file.path!==markerPath))
    .map(file=>({path:file.path,size:file.size,checksum:file.checksum})).sort((a,b)=>a.path<b.path?-1:a.path>b.path?1:0);
  if(!same(unchanged(previous,false),unchanged(current,true))) {
    return failure("publication_unrequested_change","Command version changed an unrelated native file");
  }
}

/** Reconstructs the exact expected logical database in a private copy of N and compares it to N+1. */
export async function verifyPlaceCommandGeoPackages(value:unknown,previousBytes:Uint8Array,currentBytes:Uint8Array):Promise<void> {
  const input=validatePlaceCommandPublication(value);
  if([previousBytes,currentBytes].some(bytes=>bytes.byteLength<1||bytes.byteLength>32*1024*1024)) {
    return failure("native_file_size_invalid","Command proof GeoPackages exceed their byte bounds");
  }
  const workspace=await mkdtemp(join(tmpdir(),"rockdev-place-proof-"));
  try {
    const basePath=join(workspace,"base.gpkg"),resultPath=join(workspace,"result.gpkg");
    await writeFile(basePath,previousBytes,{mode:0o600});await writeFile(resultPath,currentBytes,{mode:0o600});
    const base=new DatabaseSync(basePath,{allowExtension:false});
    let expected:string;
    try {applyPlaceCommand(base,input);expected=nativeStateDigest(base);} finally {base.close();}
    const observed=new DatabaseSync(resultPath,{readOnly:true,allowExtension:false});
    try {
      readNative(observed,input,input.result);
      if(nativeStateDigest(observed)!==expected) {
        return failure("publication_unrequested_change","Recovered native version differs from applying only the retained command to its preceding version");
      }
    } finally {observed.close();}
  } finally {
    const target=resolve(workspace);
    if(dirname(target)!==resolve(tmpdir())||!basename(target).startsWith("rockdev-place-proof-")) throw new Error("Unexpected command proof temporary directory");
    await rm(target,{recursive:true,force:true});
  }
}

const FileSchema=z.object({path:z.string(),size:z.number().int().nonnegative().safe(),checksum:z.string().regex(/^[a-f0-9]{40}$/u)}).passthrough();
const VersionSchema=z.object({name:z.string(),author:z.string(),namespace:z.string(),project_name:z.string(),
  changes:z.object({added:z.array(FileSchema).max(100_000),updated:z.array(FileSchema).max(100_000),removed:z.array(FileSchema).max(100_000)}).passthrough()}).passthrough();
const descriptor=(upload:{path:string;bytes:Buffer;chunkId:string})=>({path:upload.path,size:upload.bytes.length,checksum:sha1(upload.bytes),chunks:[upload.chunkId]});
const MAX_JSON=8*1024*1024,MAX_GPKG=32*1024*1024;

export class MerginCePlaceCommandTransport extends MerginCeOfflinePublisherTransport implements MerginPlaceCommandTransport {
  async publishCommand(raw:PlaceCommandPublicationInput&{projectPath:string;upstreamProjectId:string;credential:{login:string;password:string;expiresAt:string}}):Promise<PlaceCommandPublication> {
    const {projectPath,upstreamProjectId,credential,...evidence}=raw,input=validatePlaceCommandPublication(evidence);
    UuidSchema.parse(upstreamProjectId);
    if(input.command.status!=="publishing") return failure("command_not_publishing","Native publication requires an active command publishing claim");
    if(!Number.isFinite(Date.parse(credential.expiresAt))||Date.parse(credential.expiresAt)<=Date.now()+5_000) throw new Error("Mergin credential lease is too close to expiry");
    const [namespace,projectName,extra]=projectPath.split("/");
    if(!namespace||!projectName||extra||[namespace,projectName].some(part=>[".",".."].includes(part)||/[\\?#\u0000-\u001f]/u.test(part))) {
      return failure("project_contract_invalid","Mergin project path is invalid");
    }
    const login=LoginSchema.parse(await this.json("v1/auth/login",{method:"POST",headers:{"content-type":"application/json"},
      body:JSON.stringify({login:credential.login,password:credential.password}),maximumBytes:16_384}));
    if(login.username!==credential.login) return failure("lease_identity_mismatch","Mergin login differs from the leased account");
    const token=login.session.token,projectUrl=`v1/project/${encodeURIComponent(namespace)}/${encodeURIComponent(projectName)}`;
    const readSnapshot=async(nativeVersion?:number)=>{
      const snapshot=ProjectSnapshotSchema.parse(await this.json(`${projectUrl}${nativeVersion===undefined?"":`?version=v${nativeVersion}`}`,{token,maximumBytes:MAX_JSON}));
      if(snapshot.id!==upstreamProjectId||snapshot.namespace!==namespace||snapshot.name!==projectName||
        (nativeVersion!==undefined&&version(snapshot.version)!==nativeVersion)||new Set(snapshot.files.map(file=>file.path)).size!==snapshot.files.length) {
        return failure("project_identity_mismatch","Native project snapshot identity, version or files are inconsistent");
      }
      return snapshot;
    };
    const marker=placeCommandMarkerBytes(input),markerPath=placeCommandMarkerPath(input.command.commandId);
    const expectedVersion=input.command.request.expectedSourceProjectVersion,targetVersion=expectedVersion+1;
    if(!Number.isSafeInteger(targetVersion)) return failure("project_version_invalid","Command source version cannot advance");
    const workspace=await mkdtemp(join(tmpdir(),"rockdev-place-command-"));
    let finishAttempted=false;
    try {
      const readFileAt=async(file:z.infer<typeof FileSchema>,nativeVersion:number,maximumBytes:number)=>{
        if(file.size<1||file.size>maximumBytes) return failure("native_file_size_invalid","Native file exceeds its byte bounds");
        const query=new URLSearchParams({file:file.path,version:`v${nativeVersion}`});
        const bytes=await this.bytes(`v1/project/raw/${encodeURIComponent(namespace)}/${encodeURIComponent(projectName)}?${query}`,{token,maximumBytes});
        if(bytes.length!==file.size||sha1(bytes)!==file.checksum) return failure("native_file_integrity_failure","Native file differs from its immutable manifest");
        return bytes;
      };
      const proof=async(recovered:boolean,expectedGeoPackageSha256?:string):Promise<PlaceCommandPublication>=>{
        const snapshot=await readSnapshot(targetVersion),actualMarker=snapshot.files.find(file=>file.path===markerPath);
        if(!actualMarker||actualMarker.size!==marker.length||actualMarker.checksum!==sha1(marker)) return failure("publication_marker_conflict","Exact native command version has no matching marker");
        const metadata=VersionSchema.parse(await this.json(`v1/project/version/${encodeURIComponent(upstreamProjectId)}/v${targetVersion}`,{token,maximumBytes:MAX_JSON}));
        if(metadata.name!==`v${targetVersion}`||metadata.namespace!==namespace||metadata.project_name!==projectName||metadata.author!==login.username||
          metadata.changes.added.length!==1||metadata.changes.updated.length!==1||metadata.changes.removed.length!==0||
          !same({path:actualMarker.path,size:actualMarker.size,checksum:actualMarker.checksum},
            metadata.changes.added[0]&&{path:metadata.changes.added[0].path,size:metadata.changes.added[0].size,checksum:metadata.changes.added[0].checksum})) {
          return failure("publication_version_mismatch","Native command version changed its actor, identity or exact file delta");
        }
        if(!(await readFileAt(actualMarker,targetVersion,4096)).equals(marker)) return failure("publication_marker_conflict","Native command marker bytes differ");
        const source=snapshot.files.find(file=>file.path==="rockdev.gpkg"),changed=metadata.changes.updated[0];
        if(!source||!changed||changed.path!==source.path||changed.size!==source.size||changed.checksum!==source.checksum) return failure("publication_geopackage_mismatch","Native version does not bind the exact updated GeoPackage");
        const bytes=await readFileAt(source,targetVersion,MAX_GPKG),digest=sha256(bytes);
        if(expectedGeoPackageSha256&&digest!==expectedGeoPackageSha256) return failure("publication_geopackage_mismatch","Committed native GeoPackage differs from the published bytes");
        if(recovered) {
          const base=await readSnapshot(expectedVersion),baseSource=base.files.find(file=>file.path==="rockdev.gpkg");
          if(!baseSource||base.files.some(file=>file.path===markerPath)) return failure("publication_base_mismatch","Command recovery requires its unmarked preceding native version");
          assertPlaceCommandManifestDelta(base.files,snapshot.files,markerPath);
          await verifyPlaceCommandGeoPackages(input,await readFileAt(baseSource,expectedVersion,MAX_GPKG),bytes);
        } else {
          const path=join(workspace,"proof.gpkg");await writeFile(path,bytes,{mode:0o600});
          const database=new DatabaseSync(path,{readOnly:true,allowExtension:false});
          try {readNative(database,input,input.result);} finally {database.close();}
        }
        return {projectVersion:targetVersion,author:metadata.author,sourceGeoPackageSha256:digest,markerSha256:sha256(marker),observedState:input.result,recovered};
      };
      const current=await readSnapshot(),currentVersion=version(current.version);
      if(currentVersion>=targetVersion) return await proof(true);
      if(currentVersion!==expectedVersion) return failure("native_source_version_conflict","Native head differs from the frozen source version");
      if(current.files.some(file=>file.path===markerPath)) return failure("publication_marker_conflict","Command marker already exists before its publication version");
      const source=current.files.find(file=>file.path==="rockdev.gpkg");
      if(!source) return failure("geopackage_unavailable","Existing field-v2 GeoPackage is absent");
      const bytes=await readFileAt(source,expectedVersion,MAX_GPKG),path=join(workspace,"rockdev.gpkg");
      await writeFile(path,bytes,{mode:0o600});const database=new DatabaseSync(path,{allowExtension:false});
      try {applyPlaceCommand(database,input);} finally {database.close();}
      const updated=await readFile(path);
      if(updated.length>MAX_GPKG) return failure("native_file_size_invalid","Updated GeoPackage exceeds its publication limit");
      const uploads=[{path:"rockdev.gpkg",bytes:updated,chunkId:randomUUID()},{path:markerPath,bytes:marker,chunkId:randomUUID()}];
      const transaction=z.object({transaction:UuidSchema}).passthrough().parse(await this.json(`v1/project/push/${encodeURIComponent(namespace)}/${encodeURIComponent(projectName)}`,
        {method:"POST",token,headers:{"content-type":"application/json"},maximumBytes:16_384,
          body:JSON.stringify({version:current.version,changes:{added:[descriptor(uploads[1]!)],updated:[descriptor(uploads[0]!)],removed:[]}})}));
      for(const upload of uploads) await this.json(`v1/project/push/chunk/${encodeURIComponent(transaction.transaction)}/${encodeURIComponent(upload.chunkId)}`,
        {method:"POST",token,headers:{"content-type":"application/octet-stream"},body:upload.bytes,maximumBytes:16_384});
      finishAttempted=true;
      await this.json(`v1/project/push/finish/${encodeURIComponent(transaction.transaction)}`,{method:"POST",token,maximumBytes:16_384});
      return await proof(false,sha256(updated));
    } catch(error) {
      if(finishAttempted) throw new PublicationCommitUncertainError("Mergin command may have committed; recover its exact native version",error);
      throw error;
    } finally {
      // This is a private mkdtemp workspace; never resolve cleanup outside its
      // parent, including when the development tests run on Windows.
      const target=resolve(workspace);
      if(dirname(target)!==resolve(tmpdir())||!basename(target).startsWith("rockdev-place-command-")) throw new Error("Unexpected command temporary directory");
      try {await rm(target,{recursive:true,force:true});}
      catch(error) {throw new PublicationCommitUncertainError("Command temporary-file cleanup obscured publication completion",error);}
    }
  }
}
