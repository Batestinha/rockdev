import {createHash} from "node:crypto";
import {beforeEach,describe,expect,it,vi} from "vitest";
import type {RockdevPhotoRecord} from "@topomare/rockdev-contracts";
import {authorizePhotoRead} from "../src/media-api.js";
import {insideSavedArea,saveVerifiedProtectedPhoto} from "../src/saved-area-media.js";

vi.mock("../src/media-api.js",()=>({authorizePhotoRead:vi.fn()}));
const bytes=new TextEncoder().encode("protected field photo");
const sha256=createHash("sha256").update(bytes).digest("hex");
const photo={id:"00000000-0000-4000-8000-000000000001",blobSha256:sha256} as RockdevPhotoRecord;

describe("saved area protected photos",()=>{
  beforeEach(()=>{
    vi.clearAllMocks();
    vi.stubGlobal("navigator",{storage:{estimate:async()=>({quota:1_000_000,usage:0})}});
    vi.mocked(authorizePhotoRead).mockResolvedValue({url:"https://photos.fixture.invalid/object",
      expiresAt:"2026-09-27T15:00:00.000Z",sha256});
    vi.stubGlobal("fetch",vi.fn(async()=>new Response(bytes.slice(),{status:200})));
  });
  it("includes viewport edge coordinates when selecting boulder photos",()=>{
    expect(insideSavedArea([-9,38],{west:-9,south:38,east:-8,north:39})).toBe(true);
    expect(insideSavedArea([-9.01,38],{west:-9,south:38,east:-8,north:39})).toBe(false);
  });
  it("reuses an intact encrypted photo after a restart",async()=>{
    const write=vi.fn(async()=>undefined);
    expect(await saveVerifiedProtectedPhoto(photo,async()=>bytes,write)).toBe(0);
    expect(authorizePhotoRead).not.toHaveBeenCalled();expect(write).not.toHaveBeenCalled();
  });
  it("rejects changed bytes before publishing a protected object",async()=>{
    vi.stubGlobal("fetch",vi.fn(async()=>new Response(new TextEncoder().encode("wrong"),{status:200})));
    const write=vi.fn(async()=>undefined);
    await expect(saveVerifiedProtectedPhoto(photo,async()=>undefined,write)).rejects.toThrow(/integrity/);
    expect(write).not.toHaveBeenCalled();
  });
  it("keeps the verified object unpublished when storage is exhausted",async()=>{
    vi.stubGlobal("navigator",{storage:{estimate:async()=>({quota:bytes.byteLength*2-1,usage:0})}});
    const write=vi.fn(async()=>undefined);
    await expect(saveVerifiedProtectedPhoto(photo,async()=>undefined,write)).rejects.toThrow(/storage/);
    expect(write).not.toHaveBeenCalled();
  });
  it("stores verified protected bytes separately from map files",async()=>{
    const write=vi.fn(async()=>undefined);
    expect(await saveVerifiedProtectedPhoto(photo,async()=>undefined,write)).toBe(bytes.byteLength);
    expect(write).toHaveBeenCalledWith(photo.id,bytes);
  });
});
