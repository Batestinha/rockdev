import {createHash,randomUUID} from "node:crypto";
import {resolve,join} from "node:path";
import {mkdtemp,readFile,writeFile,rm} from "node:fs/promises";
import {tmpdir} from "node:os";
import {describe,it,expect,vi} from "vitest";
import {fieldV3TemplateFiles,fieldV5TemplateFiles,MerginFieldTemplateTransport} from "../lib/mergin-field-template.js";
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

describe("field-v5 native template correction",()=>{
  it("upgrades only an exact empty legacy template and recovers a lost finish response",async()=>{
    const directory=await mkdtemp(join(tmpdir(),"rockdev-v5-legacy-test-"));
    try{
      const root=resolve("ops/mergin-project-v5"),source=await readFile(join(root,"rockdev-field-v5.sql"),"utf8");
      const optional="problem_name TEXT CHECK (problem_name IS NULL OR length(trim(problem_name)) BETWEEN 1 AND 240)";
      expect(source.includes(optional)).toBe(true);
      await writeFile(join(directory,"rockdev-field-v5.sql"),source.replace(optional,
        "problem_name TEXT NOT NULL CHECK (length(trim(problem_name)) BETWEEN 1 AND 240)"));
      await writeFile(join(directory,"rockdev-field-v5.qgs"),await readFile(join(root,"rockdev-field-v5.qgs")));
      const priorFiles=await fieldV5TemplateFiles(directory),files=await fieldV5TemplateFiles(root);
      const prior=priorFiles.map(file=>({path:file.path,byteSize:file.bytes.length,
        sha256:sha(file.bytes,"sha256")}));
      const project=randomUUID(),transaction=randomUUID();let committed=false,finish=true,pushes=0;
      const native=(version:"v1"|"v2")=>(version==="v1"?priorFiles:files).map(file=>({
        path:file.path,size:file.bytes.length,checksum:sha(file.bytes)}));
      const fetcher=vi.fn(async(input:Parameters<typeof fetch>[0],init?:RequestInit)=>{
        const url=new URL(String(input));
        if(url.pathname==="/v1/auth/login")return Response.json({username:"fixture-operator",session:{token:"isolated-token"}});
        if(url.pathname===`/v1/project/push/topomare/rockdev-field-v5`){
          pushes++;const body=JSON.parse(String(init?.body));
          expect(body.version).toBe("v1");expect(body.changes.added).toEqual([]);
          expect(body.changes.removed).toEqual([]);
          expect(body.changes.updated.map((file:{path:string})=>file.path).sort()).toEqual([
            "rockdev-field-v5-template.json","rockdev.gpkg"]);
          return Response.json({transaction});
        }
        if(url.pathname.startsWith("/v1/project/push/chunk/"))return Response.json({});
        if(url.pathname===`/v1/project/push/finish/${transaction}`){
          committed=true;if(finish){finish=false;throw new Error("lost finish response");}
          return Response.json({});
        }
        if(url.pathname==="/v1/project/raw/topomare/rockdev-field-v5"){
          const version=url.searchParams.get("version") as "v1"|"v2";
          const file=(version==="v1"?priorFiles:files).find(candidate=>candidate.path===url.searchParams.get("file"))!;
          return new Response(new Uint8Array(file.bytes));
        }
        const version=url.searchParams.get("version")??(committed?"v2":"v1");
        return Response.json({id:project,namespace:"topomare",name:"rockdev-field-v5",version,
          description:"isolated fixture",files:native(version as "v1"|"v2")});
      });
      const transport=new MerginFieldTemplateTransport("https://mergin.fixture.invalid",15000,
        fetcher as typeof fetch);
      const input={upstreamProjectId:project,credential:{login:"fixture-operator",password:"isolated-fixture"},
        priorFiles:prior,files};
      await expect(transport.upgradeFieldV5(input)).rejects.toThrow("lost finish response");
      expect(pushes).toBe(1);
      expect((await transport.upgradeFieldV5(input)).recovered).toBe(true);
      expect(pushes).toBe(1);
      await expect(transport.upgradeFieldV5({...input,priorFiles:prior.map(file=>({...file,
        sha256:"0".repeat(64)}))})).rejects.toThrow("retained receipt");
    }finally{await rm(directory,{recursive:true,force:true});}
  });
});
