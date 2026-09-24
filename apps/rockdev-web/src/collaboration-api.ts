import {apiRequest} from "@topomare/rockdev-web-ui";

export type CollaborativeKind="PLACE"|"PROBLEM";
export type CollaborativeTarget={recordKind:CollaborativeKind;recordId:string;fieldKey:string};
export type FieldState={placeId:string;fieldRevision:number;value:unknown;
  projection:"PENDING"|"PUBLISHING"|"VERIFIED"|"FAILED"};
export type LeaseState={leaseId:string;expiresAt:string;fieldRevision:number};

function path(target:CollaborativeTarget){return `/v11/rockdev/collaboration/${target.recordKind}/`+
  `${encodeURIComponent(target.recordId)}/${encodeURIComponent(target.fieldKey)}`;}
async function json(response:Response){
  const body=await response.json() as Record<string,unknown>;
  if(!response.ok){
    const error=new Error(typeof body.message==="string"?body.message:String(body.error??`Request failed (${response.status})`)) as Error&{status:number;code?:string;current?:unknown};
    error.status=response.status;
    if(typeof body.error==="string")error.code=body.error;
    error.current=body.current;
    throw error;
  }
  return body;
}
export async function readField(target:CollaborativeTarget):Promise<FieldState>{
  return await json(await apiRequest(path(target),{cache:"no-store"})) as FieldState;
}
export async function focusField(target:CollaborativeTarget,leaseId?:string):Promise<LeaseState>{
  return await json(await apiRequest(`${path(target)}/lease`,{method:"POST",
    headers:{"content-type":"application/json"},body:JSON.stringify(leaseId?{leaseId}:{})})) as LeaseState;
}
export async function releaseField(target:CollaborativeTarget,leaseId:string){
  await json(await apiRequest(`${path(target)}/lease/${encodeURIComponent(leaseId)}`,{method:"DELETE"}));
}
export async function commitField(target:CollaborativeTarget,input:{mutationId:string;leaseId:string;
  expectedFieldRevision:number;value:unknown}):Promise<{fieldRevision:number;projection:"PENDING"}>{
  return await json(await apiRequest(path(target),{method:"PATCH",headers:{"content-type":"application/json"},
    body:JSON.stringify(input)})) as {fieldRevision:number;projection:"PENDING"};
}
