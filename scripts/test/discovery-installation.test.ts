import {mkdtemp,mkdir,readFile,writeFile,rm,symlink,readdir} from "node:fs/promises";
import {createHash} from "node:crypto";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {describe,expect,it} from "vitest";
import {DiscoveryInstallationSchema,installDiscoverySourceFiles,installationFailure} from "../install-discovery-data.js";
import {discoveryDigest} from "../../services/api/src/rockdev/discovery-support.js";

async function fixture(run:(value:{root:string;bundle:string;data:string;manifest:unknown;sha:string;bytes:Buffer;target:string})=>Promise<void>) {
  const root=await mkdtemp(join(tmpdir(),"rockdev-discovery-install-")),bundle=join(root,"bundle"),data=join(root,"data");
  const bytes=Buffer.from("immutable test source bytes");
  const source={sourceId:"fixture",sourceVersion:"v1",nativeCrs:"EPSG:3763",resolutionMetres:.5,analysisAllowed:true,
    license:"Fixture",attribution:"Isolated source fixture",assets:[{fileName:"terrain.tif",sha256:createHash("sha256").update(bytes).digest("hex"),byteSize:bytes.length,metricBounds:[0,0,512,512]}]};
  const sha=discoveryDigest(source),directory=join(bundle,"sources",sha);
  const manifest={schemaVersion:1,contract:"topomare.rockdev.discovery-installation.v1",sources:[{source,modality:"LIDAR",territory:"MAINLAND",priority:100,
    geography:{type:"Polygon",coordinates:[[[-9.1,38.44],[-9.09,38.44],[-9.09,38.45],[-9.1,38.45],[-9.1,38.44]]]}}],geology:[]};
  try {
    await mkdir(directory,{recursive:true});await mkdir(data);await writeFile(join(directory,"terrain.tif"),bytes);
    await run({root,bundle,data,manifest,sha,bytes,target:join(data,"discovery","sources",sha,"terrain.tif")});
  }finally{await rm(root,{recursive:true,force:true});}
}
describe("current immutable discovery data installation",()=>{
  it("reports an actionable bounded failure without echoing SQL or credentials",()=>{
    const secret="postgresql://private-owner:secret@database:5432/rockdev";
    const result=installationFailure({code:"42501",message:secret,detail:"COPY private payload",query:"SELECT private"},"GEOGRAPHIC_SNAPSHOT");
    expect(result).toMatchObject({stage:"GEOGRAPHIC_SNAPSHOT",code:"DATABASE_PRIVILEGE"});
    expect(result.action).toContain("TEMP");expect(JSON.stringify(result)).not.toContain(secret);
    expect(JSON.stringify(result)).not.toContain("private payload");
    expect(installationFailure({code:"57014"},"GEOGRAPHIC_SNAPSHOT").action).toContain("retry");
  });
  it("installs only verified current-layout bytes and safely replays",async()=>fixture(async f=>{
    expect((await installDiscoverySourceFiles(f.bundle,f.data,f.manifest)).installed).toBe(1);
    expect(await readFile(f.target)).toEqual(f.bytes);
    expect((await installDiscoverySourceFiles(f.bundle,f.data,f.manifest)).installed).toBe(0);
    expect(await readdir(join(f.data,"discovery","sources",f.sha))).toEqual(["terrain.tif"]);
  }));
  it("rejects same-size corrupt bytes without leaving a published asset or temporary file",async()=>fixture(async f=>{
    await writeFile(join(f.bundle,"sources",f.sha,"terrain.tif"),Buffer.alloc(f.bytes.length));
    await expect(installDiscoverySourceFiles(f.bundle,f.data,f.manifest)).rejects.toThrow("immutable source manifest");
    await expect(readFile(f.target)).rejects.toMatchObject({code:"ENOENT"});
    expect(await readdir(join(f.data,"discovery","sources",f.sha))).toEqual([]);
  }));
  it("refuses to replace a conflicting retained asset or follow a target symlink",async()=>fixture(async f=>{
    await mkdir(join(f.data,"discovery","sources",f.sha),{recursive:true});await writeFile(f.target,"conflicting bytes");
    await expect(installDiscoverySourceFiles(f.bundle,f.data,f.manifest)).rejects.toThrow("size differs");
    await rm(f.target);await symlink(join(f.bundle,"sources",f.sha,"terrain.tif"),f.target);
    await expect(installDiscoverySourceFiles(f.bundle,f.data,f.manifest)).rejects.toMatchObject({code:"ELOOP"});
    expect(DiscoveryInstallationSchema.safeParse({...f.manifest as object,geology:["../unrelated.json"]}).success).toBe(false);
  }));
});
