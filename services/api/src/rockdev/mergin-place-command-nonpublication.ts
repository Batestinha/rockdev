import { createHash } from "node:crypto";
import { z } from "zod";
import { canonicalJson, NonEmptyIdentifierSchema, Sha256Schema, UuidSchema } from "@topomare/rockdev-contracts";
import { compareMerginManifestPaths } from "./mergin-manifest.js";

const VersionSchema=z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER-1);
const FilePathSchema=z.string().min(1).max(4096).refine(value=>
  !/[\\\u0000-\u001f\u007f]/u.test(value)&&value.split("/").every(part=>part!==""&&part!=="."&&part!=="..")&&
  Array.from(value).every(character=>{const cp=character.codePointAt(0)!;return cp<0xd800||cp>0xdfff;}),"noncanonical native file path");
const FileSchema=z.object({path:FilePathSchema,size:z.number().int().nonnegative().safe(),checksum:z.string().regex(/^[a-f0-9]{40}$/u)}).strict();
const FilesSchema=z.array(FileSchema).max(100_000);
const SnapshotSchema=z.object({projectId:UuidSchema,namespace:z.string().min(1).max(255),projectName:z.string().min(1).max(255),
  version:z.string().regex(/^v(?:0|[1-9]\d*)$/u),files:FilesSchema}).strict();
export const PlaceCommandNonpublicationRequestSchema=z.object({commandId:UuidSchema,sourceProjectId:NonEmptyIdentifierSchema,
  sourceFeatureId:NonEmptyIdentifierSchema,expectedSourceProjectVersion:VersionSchema,requestSha256:Sha256Schema,basisSha256:Sha256Schema,
  providerNamespace:NonEmptyIdentifierSchema,expectedProjectId:UuidSchema,projectPath:z.string().min(3).max(511)}).strict();
export type PlaceCommandNonpublicationRequest=z.infer<typeof PlaceCommandNonpublicationRequestSchema>;
export const PlaceCommandNonpublicationProofSchema=z.object({schemaVersion:z.literal(1),
  contract:z.literal("topomare.rockdev.place-command-nonpublication.v1"),nativeProtocol:z.literal("mergin-ce-2025.7.3"),
  request:PlaceCommandNonpublicationRequestSchema,previous:SnapshotSchema,
  manifest:SnapshotSchema.extend({schemaVersion:z.literal(1),author:NonEmptyIdentifierSchema,
    created:z.string().min(1).max(128).refine(value=>Number.isFinite(Date.parse(value)))}).strict(),
  changes:z.object({added:FilesSchema,updated:FilesSchema,removed:FilesSchema}).strict(),
  versionManifestSha256:Sha256Schema,sourceGeoPackageSha256:Sha256Schema}).strict();
export type PlaceCommandNonpublicationProof=z.infer<typeof PlaceCommandNonpublicationProofSchema>;
export interface MerginPlaceCommandNonpublicationReader {
  /** Null means the marker is present; unavailable or contradictory evidence must throw. */
  readPlaceCommandNonpublication(request:PlaceCommandNonpublicationRequest):Promise<PlaceCommandNonpublicationProof|null>;
}
export const placeCommandProofSha256=(value:unknown)=>createHash("sha256").update(canonicalJson(value)).digest("hex");
const fail=():never=>{throw new Error("Native nonpublication proof is incomplete or belongs to different work");};

/** Full bounded snapshots and delta, authenticated by the pinned native reader; never actor authority. */
export function validatePlaceCommandNonpublicationProof(raw:unknown,expected:PlaceCommandNonpublicationRequest):PlaceCommandNonpublicationProof {
  const proof=PlaceCommandNonpublicationProofSchema.parse(raw),request=PlaceCommandNonpublicationRequestSchema.parse(expected);
  if(canonicalJson(proof.request)!==canonicalJson(request)||Buffer.byteLength(canonicalJson(proof))>16*1024*1024)fail();
  const {previous,manifest,changes}=proof,marker=`place-commands/${request.commandId}.json`;
  for(const [snapshot,number] of [[previous,request.expectedSourceProjectVersion],[manifest,request.expectedSourceProjectVersion+1]] as const) {
    if(snapshot.projectId!==request.expectedProjectId||`${snapshot.namespace}/${snapshot.projectName}`!==request.projectPath||snapshot.version!==`v${number}`)fail();
  }
  if(placeCommandProofSha256(manifest)!==proof.versionManifestSha256)fail();
  const map=(files:z.infer<typeof FilesSchema>)=>{
    let last:string|undefined;
    for(const file of files) {
      if(file.path===marker||(last!==undefined&&compareMerginManifestPaths(last,file.path)>=0))fail();
      last=file.path;
    }
    return new Map(files.map(file=>[file.path,file]));
  };
  const before=map(previous.files),after=map(manifest.files),added=map(changes.added),updated=map(changes.updated),removed=map(changes.removed);
  const declared=[...added.keys(),...updated.keys(),...removed.keys()];
  if(declared.length===0||new Set(declared).size!==declared.length||!before.has("rockdev.gpkg")||!after.has("rockdev.gpkg")||
    after.get("rockdev.gpkg")!.size<1||after.get("rockdev.gpkg")!.size>32*1024*1024)fail();
  const same=(a:z.infer<typeof FileSchema>|undefined,b:z.infer<typeof FileSchema>|undefined)=>a!==undefined&&b!==undefined&&a.size===b.size&&a.checksum===b.checksum;
  for(const [path,file] of added)if(before.has(path)||!same(file,after.get(path)))fail();
  for(const [path,file] of updated)if(!before.has(path)||!same(file,after.get(path)))fail();
  for(const [path,file] of removed)if(after.has(path)||!same(file,before.get(path)))fail();
  for(const [path,file] of after) {
    if(!before.has(path)?!added.has(path):!same(file,before.get(path))&&!updated.has(path))fail();
  }
  for(const path of before.keys())if(!after.has(path)&&!removed.has(path))fail();
  return proof;
}
