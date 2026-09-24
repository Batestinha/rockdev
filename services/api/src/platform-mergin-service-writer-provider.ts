import {randomUUID} from "node:crypto";
import {PLATFORM_MERGIN_SERVICE_WRITER_CONTRACT,PLATFORM_MERGIN_SERVICE_WRITER_ENDPOINT,
  PlatformMerginServiceWriterRequestV1Schema,PlatformMerginServiceWriterResponseV1Schema,
  RockdbServiceOriginSchema} from "@topomare/rockdev-contracts";
import type {PlatformServiceTokenProvider} from "./platform-rockdev-authorization-provider.js";

export class PlatformMerginServiceWriterError extends Error {
  constructor(readonly code:"denied"|"unavailable"|"invalid"|"stale",message:string){super(message);}
}
export class HttpPlatformMerginServiceWriterProvider {
  constructor(private readonly origin:string,private readonly token:PlatformServiceTokenProvider,
    private readonly timeoutMs=5000,private readonly fetcher:typeof fetch=fetch) {
    RockdbServiceOriginSchema.parse(origin);
  }
  async lease(projectId:string){
    const request=PlatformMerginServiceWriterRequestV1Schema.parse({schemaVersion:1,
      contract:PLATFORM_MERGIN_SERVICE_WRITER_CONTRACT,requestId:randomUUID(),projectId,
      purpose:"ROCKDEV_PROJECTION_V6",requestedTtlSeconds:120});
    let response:Response;
    try{response=await this.fetcher(`${this.origin}${PLATFORM_MERGIN_SERVICE_WRITER_ENDPOINT}`,{
      method:"POST",redirect:"error",headers:{authorization:`Bearer ${await this.token()}`,
        accept:"application/json","content-type":"application/json"},body:JSON.stringify(request),
      signal:AbortSignal.timeout(this.timeoutMs)});}catch{throw new PlatformMerginServiceWriterError("unavailable",
      "Platform service writer is unavailable");}
    if(!response.ok||response.headers.get("content-type")?.split(";",1)[0]?.trim()!=="application/json")
      throw new PlatformMerginServiceWriterError("unavailable",`Platform service writer returned ${response.status}`);
    let parsed;
    try{const bytes=Buffer.from(await response.arrayBuffer());
      if(bytes.length<1||bytes.length>16_384)throw Error("Invalid response size");
      parsed=PlatformMerginServiceWriterResponseV1Schema.parse(JSON.parse(new TextDecoder("utf-8",{fatal:true}).decode(bytes)));
    }catch{throw new PlatformMerginServiceWriterError("invalid","Platform service writer response is invalid");}
    if(parsed.requestId!==request.requestId)throw new PlatformMerginServiceWriterError("invalid","Lease request ID differs");
    if(!parsed.granted)throw new PlatformMerginServiceWriterError("denied","Project is not in the service writer allowlist");
    if(parsed.projectId!==projectId)throw new PlatformMerginServiceWriterError("invalid","Lease project differs");
    const now=Date.now(),issued=Date.parse(parsed.issuedAt),expires=Date.parse(parsed.expiresAt);
    if(issued>now+30_000||expires<=now+5000||expires-issued>120_000)
      throw new PlatformMerginServiceWriterError("stale","Service writer lease is stale");
    return {leaseId:parsed.leaseId,projectId,login:parsed.login,password:parsed.password,expiresAt:parsed.expiresAt};
  }
}
