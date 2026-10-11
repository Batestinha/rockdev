import { beforeEach, describe, expect, it, vi } from "vitest";
import type { NationalMapPackStatus, RockdevMapCatalogV4 } from "@topomare/rockdev-contracts";
import { apiRequest } from "@topomare/rockdev-web-ui";
import { verifyAndMountNationalMapPack } from "../src/offline-pmtiles.js";
import { downloadAndInstallMapPack, installMapPackFromFile,installedMapPacks, reopenInstalledMapPacks,
  removeInstalledMapPack } from "../src/saved-map-packs.js";

vi.mock("@topomare/rockdev-web-ui",()=>({apiRequest:vi.fn()}));
vi.mock("../src/offline-pmtiles.js",()=>({verifyAndMountNationalMapPack:vi.fn()}));

const packId="00000000-0000-4000-8000-000000000001";
const actorId="00000000-0000-4000-8000-000000000003";
const sha="a".repeat(64);
const status:NationalMapPackStatus={schemaVersion:7,packId,requestId:"00000000-0000-4000-8000-000000000002",
  state:"READY",catalogVersion:"catalog-a",bounds:{west:-9,south:38,east:-8.99,north:38.01},
  completedFiles:2,totalFiles:2,requestedAt:"2026-09-27T00:00:00.000Z",expiresAt:"2026-10-04T00:00:00.000Z",
  fileName:`rockdev-portugal-${sha}.rockdev-map-pack`,sha256:sha,byteSize:8,failureCode:null};
const catalog={catalogVersion:"catalog-a"} as RockdevMapCatalogV4;

class MemoryFile {
  bytes=new Uint8Array(0);
  async getFile(){return new File([this.bytes.slice()],"part");}
  async createWritable(options?:{keepExistingData?:boolean}){
    let draft=options?.keepExistingData?this.bytes.slice():new Uint8Array(0),position=0;
    return {seek:async(offset:number)=>{position=offset;},write:async(value:Uint8Array|Blob|string)=>{
      const bytes=value instanceof Blob?new Uint8Array(await value.arrayBuffer()):typeof value==="string"?
        new TextEncoder().encode(value):value;
      const next=new Uint8Array(Math.max(draft.length,position+bytes.length));next.set(draft);next.set(bytes,position);
      draft=next;position+=bytes.length;
    },close:async()=>{this.bytes=draft;},abort:async()=>undefined};
  }
}
class MemoryDirectory {
  files=new Map<string,MemoryFile>();
  async getFileHandle(name:string,options?:{create?:boolean}){
    let handle=this.files.get(name);
    if(!handle&&options?.create){handle=new MemoryFile();this.files.set(name,handle);}
    if(!handle)throw new DOMException("missing","NotFoundError");
    return handle;
  }
  async removeEntry(name:string){if(!this.files.delete(name))throw new DOMException("missing","NotFoundError");}
  async *entries():AsyncGenerator<[string,{kind:"file";getFile():Promise<File>}]> {
    for(const [name,handle] of this.files)yield [name,{kind:"file",getFile:()=>handle.getFile()}];
  }
  async getDirectoryHandle(){return this;}
}

describe("device map pack installation",()=>{
  let directory:MemoryDirectory;
  beforeEach(()=>{
    vi.clearAllMocks();directory=new MemoryDirectory();
    let tail=Promise.resolve();
    vi.stubGlobal("navigator",{locks:{request:(_name:string,work:()=>Promise<unknown>)=>{const next=tail.then(work);tail=next.then(()=>undefined,()=>undefined);return next;}},
      storage:{getDirectory:async()=>directory,estimate:async()=>({quota:1_000_000,usage:0})}});
    vi.mocked(verifyAndMountNationalMapPack).mockResolvedValue({outerSha256:sha,byteSize:8,
      manifest:{plan:{packId}}} as Awaited<ReturnType<typeof verifyAndMountNationalMapPack>>);
  });
  it("resumes an exact range, commits only after verification, and reopens after restart",async()=>{
    (await directory.getFileHandle(`${actorId}-${packId}.part`,{create:true})).bytes=new Uint8Array([1,2,3]);
    vi.mocked(apiRequest).mockResolvedValue(new Response(new Uint8Array([4,5,6,7,8]),{
      status:206,headers:{"content-range":"bytes 3-7/8"}}));
    await downloadAndInstallMapPack(status,actorId,catalog);
    expect(vi.mocked(apiRequest)).toHaveBeenCalledWith(expect.stringContaining(`${packId}/file`),
      expect.objectContaining({headers:{Range:"bytes=3-7"}}));
    expect((await installedMapPacks(actorId)).map(pack=>pack.packId)).toEqual([packId]);
    expect(await installedMapPacks("00000000-0000-4000-8000-000000000004")).toEqual([]);
    const mounted:unknown[]=[];
    expect(await reopenInstalledMapPacks(actorId,catalog,pack=>mounted.push(pack))).toBe(1);
    expect(mounted).toHaveLength(1);
  });
  it("keeps partial bytes but publishes no area after integrity failure",async()=>{
    vi.mocked(apiRequest).mockResolvedValue(new Response(new Uint8Array([1,2,3,4,5,6,7,8]),{
      status:206,headers:{"content-range":"bytes 0-7/8"}}));
    vi.mocked(verifyAndMountNationalMapPack).mockRejectedValue(new Error("digest mismatch"));
    await expect(downloadAndInstallMapPack(status,actorId,catalog)).rejects.toThrow(/digest/);
    expect(await installedMapPacks(actorId)).toEqual([]);
    expect((await directory.getFileHandle(`${actorId}-${packId}.part`)).bytes).toHaveLength(8);
  });
  it("reopens a verified imported area even when its original file was renamed",async()=>{
    await installMapPackFromFile(new File([new Uint8Array(8)],"my-field-area.rockdev-map-pack"),actorId,catalog);
    expect((await installedMapPacks(actorId))[0]?.fileName)
      .toBe(`rockdev-portugal-${sha}.rockdev-map-pack`);
    expect(await reopenInstalledMapPacks(actorId,catalog,()=>undefined)).toBe(1);
  });
  it('keeps a completed v7 area readable after the live catalog advances',async()=>{
    await installMapPackFromFile(new File([new Uint8Array(8)],'saved-v7.rockdev-map-pack'),actorId,catalog);
    const current={...catalog,catalogVersion:'catalog-without-routing'};
    expect(await reopenInstalledMapPacks(actorId,current,()=>undefined)).toBe(1);
    expect(vi.mocked(verifyAndMountNationalMapPack)).toHaveBeenCalledWith(expect.any(File),current,undefined,expect.any(Function));
  });
  it("removes only map files and leaves protected field media alone",async()=>{
    await installMapPackFromFile(new File([new Uint8Array(8)],"my-field-area.rockdev-map-pack"),actorId,catalog);
    (await directory.getFileHandle("retained-photo.enc",{create:true})).bytes=new Uint8Array([1,2,3]);
    await removeInstalledMapPack(packId,actorId);
    expect(await installedMapPacks(actorId)).toEqual([]);
    expect((await directory.getFileHandle("retained-photo.enc")).bytes).toEqual(new Uint8Array([1,2,3]));
  });
});
