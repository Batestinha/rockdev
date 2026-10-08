import {Readable} from "node:stream";
import {afterEach,describe,expect,it,vi} from "vitest";
import {RockdevDgtCollectionPolicySchema} from "@topomare/rockdev-contracts";
import * as network from "./safe-network.js";
import {DgtProviderSession,type InventoryMeasurement} from "./provider.js";

afterEach(()=>vi.restoreAllMocks());
describe("provider inventory served size",()=>{
  it.each([19872869,undefined])("measures the actual object when catalog file:size is %s",async(declared)=>{
    const geometry={type:"Polygon" as const,coordinates:[[[-9,38],[-8.99,38],[-8.99,38.01],[-9,38.01],[-9,38]]]};
    const policy=RockdevDgtCollectionPolicySchema.parse({policyId:"10000000-0000-4000-8000-000000000001",
      collectionKey:"MDT_50CM",collectionId:"MDT-50cm",providerCatalogSha256:"a".repeat(64),
      allowedAssetKeys:["data"],allowedOrigins:["https://cdd.dgterritorio.gov.pt"],allowedPathPrefixes:["/dgt-be/v1/download/"],
      gdalProfile:"DGT_MDT_50CM_GEOTIFF_V1",licenseSha256:"b".repeat(64),attribution:"Synthetic DGT fixture",
      agentImageDigest:"sha256:"+"c".repeat(64),policySha256:"d".repeat(64),approvedAt:"2026-09-17T00:00:00Z",
      approvedBy:"10000000-0000-4000-8000-000000000002"});
    const feature={type:"Feature",id:"MDT-50cm-199558-07-2025",collection:policy.collectionId,geometry,properties:{},
      assets:{data:{href:"https://cdd.dgterritorio.gov.pt/dgt-be/v1/download/"+"e".repeat(64),type:"image/tiff",
        ...(declared===undefined?{}:{"file:size":declared})}}};
    vi.spyOn(network,"safeRequest").mockImplementation(async(url)=>{
      const target=new URL(url),login=target.pathname==="/auth/login";
      const body=login?'<form id="kc-form-login" action="https://auth.cdd.dgterritorio.gov.pt/realms/dgterritorio/login"></form>':
        JSON.stringify({type:"FeatureCollection",features:[feature],numberMatched:1,numberReturned:1});
      return {url:new URL("https://cdd.dgterritorio.gov.pt/"),status:200,redirects:0,
        headers:{"content-type":login?"text/html":"application/geo+json"},body:Buffer.from(body)};
    });
    const stream=Readable.from([Buffer.from([0])]);
    const ranged=vi.spyOn(network,"safeOpenStream").mockResolvedValue({url:new URL(feature.assets.data.href),status:206,redirects:0,
      headers:{"content-range":"bytes 0-0/9804921","content-length":"1"},stream} as Awaited<ReturnType<typeof network.safeOpenStream>>);
    const provider=new DgtProviderSession();
    expect(await provider.authenticate("fixture","fixture-password")).toBe("VALID");
    const items=(await provider.inventory(geometry,[policy]))!;
    expect(items).toHaveLength(1);
    expect(items[0]!.inventory.estimatedBytes).toBe(9804921);
    expect(ranged).toHaveBeenCalledTimes(1);
    expect(ranged.mock.calls[0]![1].headers).toEqual({range:"bytes=0-0"});
    expect(stream.destroyed).toBe(true);
    // Refresh preserves the independently measured length while binding the
    // same official item, geometry and original catalog metadata digest.
    expect((await provider.refreshItem(items[0]!.inventory,policy)).inventory).toEqual(items[0]!.inventory);
  });

  it("resumes exact prior size observations without repeating provider probes",async()=>{
    const geometry={type:"Polygon" as const,coordinates:[[[-9,38],[-8.99,38],[-8.99,38.01],[-9,38.01],[-9,38]]]};
    const policy=RockdevDgtCollectionPolicySchema.parse({policyId:"10000000-0000-4000-8000-000000000001",
      collectionKey:"MDT_50CM",collectionId:"MDT-50cm",providerCatalogSha256:"a".repeat(64),
      allowedAssetKeys:["data"],allowedOrigins:["https://cdd.dgterritorio.gov.pt"],allowedPathPrefixes:["/dgt-be/v1/download/"],
      gdalProfile:"DGT_MDT_50CM_GEOTIFF_V1",licenseSha256:"b".repeat(64),attribution:"Synthetic DGT fixture",
      agentImageDigest:"sha256:"+"c".repeat(64),policySha256:"d".repeat(64),approvedAt:"2026-09-17T00:00:00Z",
      approvedBy:"10000000-0000-4000-8000-000000000002"});
    const feature={type:"Feature",id:"tile-1",collection:policy.collectionId,geometry,properties:{},assets:{data:{
      href:"https://cdd.dgterritorio.gov.pt/dgt-be/v1/download/tile-1",type:"image/tiff"}}};
    vi.spyOn(network,"safeRequest").mockImplementation(async(url)=>{
      const login=new URL(url).pathname==="/auth/login";
      const body=login?'<form id="kc-form-login" action="https://auth.cdd.dgterritorio.gov.pt/realms/dgterritorio/login"></form>':
        JSON.stringify({type:"FeatureCollection",features:[feature],numberMatched:1,numberReturned:1});
      return {url:new URL("https://cdd.dgterritorio.gov.pt/"),status:200,redirects:0,
        headers:{"content-type":login?"text/html":"application/geo+json"},body:Buffer.from(body)};
    });
    const stream=Readable.from([Buffer.from([0])]);
    const ranged=vi.spyOn(network,"safeOpenStream").mockResolvedValue({url:new URL(feature.assets.data.href),status:206,redirects:0,
      headers:{"content-range":"bytes 0-0/1234567","content-length":"1"},stream} as Awaited<ReturnType<typeof network.safeOpenStream>>);
    const provider=new DgtProviderSession();
    expect(await provider.authenticate("fixture","fixture-password")).toBe("VALID");
    const measurements:InventoryMeasurement[]=[];
    let shouldYield=false;
    const first=await provider.inventory(geometry,[policy],{shouldYield:()=>shouldYield,
      afterMeasurement:async(value)=>{measurements.push(value);shouldYield=true;}});
    expect(first).toBeUndefined();
    expect(measurements).toHaveLength(1);
    expect(ranged).toHaveBeenCalledTimes(1);
    const second=(await provider.inventory(geometry,[policy],{measurements}))!;
    expect(second[0]!.inventory.estimatedBytes).toBe(1234567);
    expect(ranged).toHaveBeenCalledTimes(1);
  });
});
