import {
  ROCKDEV_OFFLINE_PERMIT_ENROLL_PATH,ROCKDEV_OFFLINE_PERMIT_V1_CONTRACT,
  RockdevOfflinePermitClaimsV1Schema,RockdevOfflinePermitEnrollmentResponseV1Schema,
  type RockdevOfflinePermitEnrollmentResponseV1,type RockdevOfflinePermitClaimsV1,
} from "@topomare/rockdev-contracts";
import {platformRequest} from "@topomare/rockdev-web-ui";

function decodeBase64Url(value:string):Uint8Array{
  if(!/^[A-Za-z0-9_-]+$/u.test(value))throw new Error("Invalid offline permit encoding");
  const binary=atob(value.replace(/-/gu,"+").replace(/_/gu,"/").padEnd(Math.ceil(value.length/4)*4,"="));
  return Uint8Array.from(binary,char=>char.charCodeAt(0));
}

export async function enrollRockdevOfflineDevice(deviceId:string):Promise<RockdevOfflinePermitEnrollmentResponseV1>{
  const response=await platformRequest(ROCKDEV_OFFLINE_PERMIT_ENROLL_PATH,{method:"POST",
    headers:{"content-type":"application/json"},body:JSON.stringify({schemaVersion:1,
      contract:ROCKDEV_OFFLINE_PERMIT_V1_CONTRACT,deviceId}),cache:"no-store"});
  if(!response.ok)throw new Error(`Platform offline device enrollment failed (${response.status})`);
  return RockdevOfflinePermitEnrollmentResponseV1Schema.parse(await response.json());
}

export async function readVerifiedRockdevOfflinePermit(permit:RockdevOfflinePermitEnrollmentResponseV1,
  userId:string,deviceId:string,requiredPermission?:string):Promise<RockdevOfflinePermitClaimsV1>{
  const parsed=RockdevOfflinePermitEnrollmentResponseV1Schema.parse(permit);
  const parts=parsed.token.split(".");
  if(parts.length!==3||!parts[0]||!parts[1]||!parts[2])throw new Error("Invalid offline permit token");
  const header=JSON.parse(new TextDecoder().decode(decodeBase64Url(parts[0]))) as Record<string,unknown>;
  if(header.alg!=="EdDSA"||header.typ!=="rockdev-offline-permit+jwt"||header.kid!==parsed.keyId)
    throw new Error("Unexpected offline permit signature type");
  const key=await crypto.subtle.importKey("jwk",parsed.publicKey,{name:"Ed25519"},false,["verify"]);
  const signature=new Uint8Array(decodeBase64Url(parts[2]));
  if(!await crypto.subtle.verify({name:"Ed25519"},key,signature,
    new TextEncoder().encode(`${parts[0]}.${parts[1]}`)))throw new Error("Offline permit signature failed");
  const claims=RockdevOfflinePermitClaimsV1Schema.parse(
    JSON.parse(new TextDecoder().decode(decodeBase64Url(parts[1]))));
  const now=Math.floor(Date.now()/1000);
  if(claims.sub!==userId||claims.deviceId!==deviceId||claims.iat>now+60||claims.exp<=now)
    throw new Error("Offline permit expired or belongs to another account or device");
  if(requiredPermission&&!claims.permissions.includes(requiredPermission as typeof claims.permissions[number]))
    throw new Error(`The offline permit does not grant ${requiredPermission}`);
  return claims;
}

export async function verifyRockdevOfflinePermit(permit:RockdevOfflinePermitEnrollmentResponseV1,
  userId:string,deviceId:string,requiredPermission?:string):Promise<void>{
  await readVerifiedRockdevOfflinePermit(permit,userId,deviceId,requiredPermission);
}

export async function checkRockdevOfflineDevice(deviceId:string):Promise<boolean>{
  const response=await platformRequest(`/v1/rockdev/offline/devices/${encodeURIComponent(deviceId)}/status`,
    {cache:"no-store"});
  if(!response.ok)throw new Error(`Could not check offline device status (${response.status})`);
  const body=await response.json() as {revoked?:unknown};
  return body.revoked===false;
}

export function offlinePermitRenewalDue(permit:RockdevOfflinePermitEnrollmentResponseV1|undefined):boolean{
  if(!permit)return true;
  try{
    const payload=permit.token.split(".")[1];
    if(!payload)return true;
    const claims=RockdevOfflinePermitClaimsV1Schema.parse(JSON.parse(
      new TextDecoder().decode(decodeBase64Url(payload))));
    return claims.exp<=Math.floor(Date.now()/1000)+7*24*60*60;
  }catch{return true;}
}
