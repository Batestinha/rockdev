import {execFileSync} from "node:child_process";
import {mkdtemp,writeFile,rm} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {describe,expect,it} from "vitest";
import {type RockdevOfflineMarkupV1} from "@topomare/rockdev-contracts";
import {offlineMarkupRecording} from "../src/rockdev/offline-markup-recording.js";

const markup:RockdevOfflineMarkupV1={schemaVersion:1,contract:"topomare.rockdev.offline-markup.v1",
  image:{sha256:"a".repeat(64),width:100,height:100},
  strokes:[{colour:"RED",widthFraction:0.01,points:[{x:0.25,y:0.5},{x:0.75,y:1}]}]};
const oracle=process.env.ROCKDEV_MARKUP_NATIVE_ORACLE_IMAGE;
describe("bounded offline Drawpile brush encoding",()=>{
  it("is deterministic and rejects a replay that would exceed its dab budget",()=>{
    expect(offlineMarkupRecording(markup)).toEqual(offlineMarkupRecording(structuredClone(markup)));
    expect(()=>offlineMarkupRecording({...markup,image:{...markup.image,width:20000,height:1000},
      strokes:[{colour:"RED",widthFraction:0.001,
        points:Array.from({length:1024},(_,index)=>({x:index%2,y:index%2}))}]})).toThrow("point budget");
  });
  it.skipIf(!oracle)("is read by the independent pinned native decoder",async()=>{
    if(!/^ghcr\.io\/batestinha\/rockdev-drawpile-export-worker@sha256:[a-f0-9]{64}$/u.test(oracle!))
      throw new Error("The decoder oracle must be a pinned export-worker image");
    const directory=await mkdtemp(join(tmpdir(),"rockdev-markup-decoder-"));
    try{
      await writeFile(join(directory,"markup.dprec"),offlineMarkupRecording(markup));
      const decoded=execFileSync("docker",["run","--rm","--network","none","--read-only","--cap-drop","ALL",
        "--security-opt","no-new-privileges","--security-opt","label=disable",
        "--user",`${process.getuid!()}:${process.getgid!()}`,"--entrypoint","/usr/local/bin/dprectool",
        "--mount",`type=bind,src=${directory},dst=/fixture,readonly`,oracle!,"-f","text","/fixture/markup.dprec"],
        {encoding:"utf8",timeout:30_000,maxBuffer:1_048_576});
      const dabs=decoded.split("\n").filter(line=>line.startsWith("1 pixeldabs "))
        .map(line=>JSON.parse(line.slice("1 pixeldabs ".length)));
      expect(dabs.length).toBeGreaterThan(2);
      expect(dabs[0]).toMatchObject({layer:1,x:25,y:50,color:"#e53935",mode:"svg:src-over",
        _:[{x:0,y:0,size:3,opacity:255}]});
      expect(dabs.at(-1)).toMatchObject({layer:1,x:74,y:99});
      expect(decoded.trim().endsWith('1 penup {"layer":1}')).toBe(true);
    }finally{await rm(directory,{recursive:true,force:true});}
  },40_000);
});
