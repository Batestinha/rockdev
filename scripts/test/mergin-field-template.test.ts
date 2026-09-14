import {createHash,randomUUID} from "node:crypto";
import {resolve} from "node:path";
import {describe,it,expect,vi} from "vitest";
import {fieldV3TemplateFiles,MerginFieldTemplateTransport} from "../lib/mergin-field-template.js";
const sha=(bytes:Uint8Array,algorithm="sha1")=>createHash(algorithm).update(bytes).digest("hex");
describe("distinct national field template publication",()=>{
  it("produces deterministic empty field-v3 files and recovers the exact native version after a lost commit response",async()=>{
    const files=await fieldV3TemplateFiles(resolve("ops/mergin-project-v3"));
    expect((await fieldV3TemplateFiles(resolve("ops/mergin-project-v3"))).map(f=>sha(f.bytes,"sha256"))).toEqual(files.map(f=>sha(f.bytes,"sha256")));
    const project=randomUUID(),transaction=randomUUID();let committed=false,finish=true,requests:string[]=[],changed=false;
    const fetcher=vi.fn(async(input:Parameters<typeof fetch>[0],init?:RequestInit)=>{
      const url=new URL(String(input));requests.push(url.pathname);
      if(url.pathname==="/v1/auth/login")return Response.json({username:"fixture-writer",session:{token:"isolated-token"}});
      if(url.pathname===`/v1/project/push/finish/${transaction}`){committed=true;if(finish){finish=false;throw new Error("lost response");}return Response.json({});}
      if(url.pathname.startsWith("/v1/project/push/chunk/"))return Response.json({});
      if(url.pathname==="/v1/project/push/topomare/rockdev-field-v3"){
        expect(JSON.parse(String(init?.body))).toMatchObject({version:"v0",changes:{updated:[],removed:[]}});return Response.json({transaction});}
      if(url.pathname==="/v1/project/raw/topomare/rockdev-field-v3"){
        const file=files.find(f=>f.path===url.searchParams.get("file"))!;return new Response(new Uint8Array(file.bytes));}
      return Response.json({id:project,namespace:"topomare",name:"rockdev-field-v3",version:committed?"v1":"v0",description:changed?"later metadata":"original",
        files:committed?files.map(f=>({path:f.path,size:f.bytes.length,checksum:sha(f.bytes)})):[]});
    });
    const transport=new MerginFieldTemplateTransport("https://mergin.fixture.invalid",15000,fetcher as typeof fetch);
    const input={upstreamProjectId:project,projectPath:"topomare/rockdev-field-v3",credential:{login:"fixture-writer",password:"isolated-fixture"},files};
    await expect(transport.initialize(input)).rejects.toThrow();
    requests=[];const result=await transport.initialize(input);expect(result.recovered).toBe(true);expect(requests.some(p=>p.includes("/push/"))).toBe(false);
    changed=true;expect((await transport.initialize(input)).nativeManifestSha256).toBe(result.nativeManifestSha256);
    await expect(transport.initialize({...input,projectPath:"topomare/rockdev-field-v2"})).rejects.toThrow("distinct national field project");
    await expect(transport.initialize({...input,files:files.map(f=>({...f,bytes:Buffer.concat([f.bytes,Buffer.from([1])])}))})).rejects.toThrow("file changed");
  });
});
