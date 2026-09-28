import {createHash,generateKeyPairSync,sign} from "node:crypto";
import {RockdevOfflineWorkspaceManifestV12Schema,canonicalJson} from "@topomare/rockdev-contracts";

export function photoBrowserFixture(){
  const userId="118fd3dd-7f55-7c33-b2c7-66c6f7f14d2b",deviceId="818fd3dd-7f55-7c33-b2c7-66c6f7f14d2b";
  const boulderId="218fd3dd-7f55-7c33-b2c7-66c6f7f14d2c",photoId="318fd3dd-7f55-7c33-b2c7-66c6f7f14d2d";
  const problemId="418fd3dd-7f55-7c33-b2c7-66c6f7f14d2d",drawingDocumentId="518fd3dd-7f55-7c33-b2c7-66c6f7f14d2d";
  const timestamp=new Date().toISOString(),now=Math.floor(Date.now()/1000);
  const {privateKey,publicKey}=generateKeyPairSync("ed25519"),jwk=publicKey.export({format:"jwk"});
  const keyId="browser-test-only",header=Buffer.from(JSON.stringify({alg:"EdDSA",typ:"rockdev-offline-permit+jwt",kid:keyId})).toString("base64url");
  const payload=Buffer.from(JSON.stringify({schemaVersion:1,contract:"topomare.platform.rockdev-offline-permit.v1",
    iss:"topomare-platform",aud:"rockdev-offline-field",sub:userId,deviceId,permitId:crypto.randomUUID(),
    applicationKey:"rockdev",permissions:["rockdev.view","rockdev.topo.draw","rockdev.photo.add","rockdev.boulder.add"],iat:now,exp:now+30*24*60*60})).toString("base64url");
  const token=`${header}.${payload}.${sign(null,Buffer.from(`${header}.${payload}`),privateKey).toString("base64url")}`;
  const state={schemaVersion:12,contract:"topomare.rockdev.offline.v12",fieldSchemaVersion:"rockdev-field-v7",
    projectId:null,projectVersion:null,generatedAt:timestamp,mapCatalog:null,projectedPlaces:[],problems:[],
    placeHierarchy:{rootPlaceIds:[boulderId],generatedAt:timestamp,truncated:false,places:[{
      placeId:boulderId,parentPlaceId:null,kind:"BOULDER",featureKind:"BOULDER",name:"Saved Boulder",depth:0,
      source:"DIRECT",lifecycle:"POTENTIAL_UNVISITED",aggregateRevision:1,geometryRevision:1,
      location:{type:"Point",coordinates:[-9,38]},positionSource:"GPS",originatingCandidateId:null,
      characteristics:[],createdAt:timestamp,updatedAt:timestamp,
      management:{renameMode:"DIRECT",deletion:{status:"ALLOWED",blockers:[]}}}]},
    limits:{maximumPortablePackBytes:17_179_869_184,maximumPortablePackEntries:58,maximumRegionalCacheTiles:20_000,
      maximumPackZoom:19,portablePackRetentionDays:7,routingGraphMaximumBytes:67_108_864,mobileDataAllowedByDefault:false},
    fieldProblems:[{problemId,boulderId,photoId,drawingDocumentId,stableCode:"R001",name:"Saved Problem",
      description:"Saved description",gradeValue:"6A",metadataRevision:1,lifecycleRevision:1,archiveState:"ACTIVE",characteristics:[]}],
    drawingBases:[{drawingDocumentId,photoId,lifecycleRevision:1,archiveState:"ACTIVE",revisionId:null,
      revisionNumber:null,renderedPngSha256:null,verifiedAt:null}],
    fieldRevisions:["PROBLEM_NAME","GRADE_VALUE","DESCRIPTION","CHARACTERISTIC_LANDING","CHARACTERISTIC_HIGHBALL",
      "CHARACTERISTIC_TIDE_DEPENDENT"].map(fieldKey=>({recordKind:"PROBLEM",recordId:problemId,fieldKey,revision:1}))};
  const workspace=RockdevOfflineWorkspaceManifestV12Schema.parse({...state,snapshot:{snapshotId:crypto.randomUUID(),accountId:userId,
    stateSha256:createHash("sha256").update(canonicalJson(state)).digest("hex")}});
  return {deviceId,boulderId,photoId,snapshot:{identity:{id:userId,displayName:"Offline browser fixture"},cachedAt:timestamp,
    workspace,permit:{schemaVersion:1,contract:"topomare.platform.rockdev-offline-permit.v1",token,keyId,
      publicKey:{kty:"OKP",crv:"Ed25519",x:jwk.x}},mediaByPlace:{[boulderId]:{schemaVersion:2,
      contract:"topomare.rockdev.place-media.v2",placeId:boulderId,scopeKind:"BOULDER",acceptsNewBoulderMedia:false,
      capabilities:{canAddBoulder:false,canAddPhoto:false,canDrawTopo:false,isAdmin:false},boulders:[{
        id:boulderId,parentPlaceId:null,name:"Saved Boulder",source:"DIRECT",createdAt:timestamp,
        photos:[{id:photoId,source:"DIRECT",blobSha256:createHash("sha256").update(Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=","base64")).digest("hex"),canonicalPixelSha256:"b".repeat(64),
          mimeType:"image/png",width:1,height:1,capturedAt:timestamp,frozen:false,
          uploadedByCurrentUser:true,canDelete:false,canStartTopo:false}]}]}}}};
}
