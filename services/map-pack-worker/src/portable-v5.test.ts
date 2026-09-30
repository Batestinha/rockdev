import {emptyMapLayers,emptyScanCoverage,rasterMapLayers} from "../../../scripts/tests/map-layer-fixture.js";
import { createHash, randomUUID } from "node:crypto";
import { mkdtemp, readFile, rm, stat, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { describe, it, expect } from "vitest";
import { canonicalJson, offlineGeologyAssets, OfflineGeologyRegionSchema, OfflineLnegRegionSchema, MapLayerCatalogSchema, GeographicSearchSnapshotSchema, RockdevMapCatalogV3Schema, nationalPackTiles } from "@topomare/rockdev-contracts";
import sharp from 'sharp';
import { planNationalMapPack } from "@topomare/rockdev-map-delivery";
import { nationalMapCatalog } from "../../../scripts/tests/national-map-catalog-fixture.js";
import { buildPortableV5, digestNationalPackFile, prepareVerifiedMapPackDelivery, verifyPortableV5 } from "./portable-v5.js";

const geography=GeographicSearchSnapshotSchema.parse({snapshotId:"isolated-osm",sourceUrl:"https://example.test/portugal.osm.pbf",sourceSha256:"c".repeat(64),
  snapshotAt:"2026-09-13T20:21:20.000Z",license:"ODbL-1.0",attribution:"Isolated test",territories:["MAINLAND","MADEIRA","AZORES"]});
const legacy=RockdevMapCatalogV3Schema.parse(JSON.parse(await readFile(new URL("../../../scripts/tests/current-geospatial-fixture.json",import.meta.url),"utf8")).catalog);
const catalog=nationalMapCatalog(legacy);
const request=()=>({schemaVersion:5 as const,requestId:randomUUID(),catalogVersion:catalog.catalogVersion,
  bounds:{west:-8.63,south:41.14,east:-8.61,north:41.16},maximumZoom:15,sourceIds:["ortofotos","portugal-vector"],includeRouting:false,layerIds:[]});

describe("selected national portable maps",()=>{
  it('freezes display and numeric products with the inspected source and rejects revision drift and live sheets',()=>{
    const input={...request(),layerIds:['discovery-elevation'],mapRevision:'7',sourceSha256:'a'.repeat(64)};
    const plan=planNationalMapPack(catalog,input,randomUUID(),new Date().toISOString(),geography,rasterMapLayers,emptyScanCoverage);
    expect(plan.files.filter(f=>f.layerId).map(f=>[f.kind,f.sourceVersion])).toEqual([['DERIVED_RASTER','7'],['DERIVED_VALUES','7']]);
    expect(plan.mapLayers.layers[0]?.cells[0]?.sourceSha256).toBe(input.sourceSha256);
    expect(()=>planNationalMapPack(catalog,{...input,mapRevision:'8'},randomUUID(),new Date().toISOString(),geography,rasterMapLayers,emptyScanCoverage)).toThrow(/revision/);
    expect(()=>planNationalMapPack(catalog,{...input,sourceSha256:'b'.repeat(64)},randomUUID(),new Date().toISOString(),geography,rasterMapLayers,emptyScanCoverage)).toThrow(/source/);
    expect(()=>planNationalMapPack(catalog,{...input,layerIds:['lneg-geological-sheets']},randomUUID(),new Date().toISOString(),geography,rasterMapLayers,emptyScanCoverage)).toThrow(/offline/);
  });
  it("plans a mainland selection independently of places and rejects unavailable rights and oversized requests",()=>{
    const plan=planNationalMapPack(catalog,request(),randomUUID(),new Date().toISOString(), geography,emptyMapLayers,emptyScanCoverage);
    expect(plan.files.map(f=>f.kind)).toEqual(["ORTHOPHOTO_MOSAIC","PMTILES","GEOGRAPHIC_SEARCH"]);
    expect(plan.files.filter(f=>f.kind!=="GEOGRAPHIC_SEARCH").every(f=>f.plannedTiles>0)).toBe(true);
    expect(()=>planNationalMapPack(catalog,{...request(),bounds:{west:-16.92,south:32.64,east:-16.9,north:32.66}},randomUUID(),new Date().toISOString(), geography,emptyMapLayers,emptyScanCoverage)).toThrow(/rights/);
    expect(()=>planNationalMapPack(catalog,{...request(),bounds:{west:-25.68,south:37.73,east:-25.66,north:37.75}},randomUUID(),new Date().toISOString(), geography,emptyMapLayers,emptyScanCoverage)).toThrow(/cover this selection/);
    expect(()=>nationalPackTiles({west:-9,south:38,east:-8,north:39},0,19)).toThrow(/20,000/);
  });
  it("round trips a deterministic multi-source bundle and detects byte, source-plan and trailing-data tampering",async()=>{
    const root=await mkdtemp(join(tmpdir(),"national-pack-"));
    try {
      const plan=planNationalMapPack(catalog,request(),randomUUID(),new Date().toISOString(), geography,emptyMapLayers,emptyScanCoverage);
      const paths:string[]=[];
      for(const [index,file] of plan.files.entries()) {
        const path=join(root,`${index}.part`);
        if(file.kind==="GEOGRAPHIC_SEARCH") {
          await writeFile(path,canonicalJson({schemaVersion:5,contract:"topomare.rockdev.geographic-search-pack.v5",snapshot:geography,bounds:plan.request.bounds,entries:[]}));paths.push(path);continue;
        }
        const bytes=Buffer.alloc(256,index+1);
        bytes.write("PMTiles",0,7,"ascii");bytes[7]=3;bytes.writeBigUInt64LE(127n,8);bytes.writeBigUInt64LE(1n,16);
        bytes.writeBigUInt64LE(128n,56);bytes.writeBigUInt64LE(128n,64);bytes[100]=file.minimumZoom!;bytes[101]=file.maximumZoom!;
        await writeFile(path,bytes);paths.push(path);
      }
      const first=join(root,"first.part"),second=join(root,"second.part");
      await buildPortableV5(plan,paths,first,16*1024**2);await buildPortableV5(plan,paths,second,16*1024**2);
      expect(await readFile(first)).toEqual(await readFile(second));
      const verified=await verifyPortableV5(first);expect(verified.manifest.plan).toEqual(plan);
      expect((await stat(first)).mode&0o777).toBe(0o600);
      await expect(prepareVerifiedMapPackDelivery(second,{...verified,sha256:"0".repeat(64)})).rejects.toThrow("differs from bytes");
      expect((await stat(second)).mode&0o777).toBe(0o600);
      expect(await prepareVerifiedMapPackDelivery(first,verified)).toEqual(verified);
      expect((await stat(first)).mode&0o777).toBe(0o640);
      expect((await stat(second)).mode&0o777).toBe(0o600);
      const linked=join(root,"linked");await symlink(first,linked);
      await expect(prepareVerifiedMapPackDelivery(linked,verified)).rejects.toThrow();
      const bytes=await readFile(first),offset=bytes.lastIndexOf(Buffer.from("maps/1.pmtiles"))+512;
      bytes[offset+200]^=0xff;await writeFile(second,bytes);
      await expect(verifyPortableV5(second)).rejects.toThrow(/digest/);
      await writeFile(second,Buffer.concat([await readFile(first),Buffer.alloc(512)]));
      await expect(verifyPortableV5(second)).rejects.toThrow(/boundary/);
      await expect(buildPortableV5(plan,paths,join(root,"small.part"),1000)).rejects.toThrow(/bound/);
    }finally{await rm(root,{recursive:true,force:true});}
  });
  it('round trips version 6 context and rejects a changed independent geology release',async()=>{
    const root=await mkdtemp(join(tmpdir(),'geology-pack-'));
    try{
      const input={...request(),schemaVersion:6 as const},packet=OfflineGeologyRegionSchema.parse({schemaVersion:1,contract:'topomare.rockdev.offline-geology.v1',
        revision:'31',releaseId:null,manifestSha256:null,bounds:input.bounds,units:[],sheets:[],sourceSnapshots:[]});
      const context=Buffer.from(canonicalJson(packet)),sha=createHash('sha256').update(context).digest('hex');
      const plan=planNationalMapPack(catalog,input,randomUUID(),new Date().toISOString(),geography,emptyMapLayers,emptyScanCoverage,
        {revision:'31',releaseId:null,manifestSha256:null,contextSha256:sha,contextBytes:context.length,assets:[]});
      const paths=[];let contextPath='';
      for(const [i,binding] of plan.files.entries()){
        const path=join(root,String(i));let bytes:Buffer;
        if(binding.kind==='GEOLOGY_CONTEXT'){bytes=context;contextPath=path;}
        else if(binding.kind==='GEOGRAPHIC_SEARCH')bytes=Buffer.from(canonicalJson({schemaVersion:5,contract:'topomare.rockdev.geographic-search-pack.v5',snapshot:geography,bounds:input.bounds,entries:[]}));
        else{bytes=Buffer.alloc(256,i+1);bytes.write('PMTiles');bytes[7]=3;bytes.writeBigUInt64LE(127n,8);bytes.writeBigUInt64LE(1n,16);bytes.writeBigUInt64LE(128n,56);bytes.writeBigUInt64LE(128n,64);bytes[100]=binding.minimumZoom!;bytes[101]=binding.maximumZoom!;}
        await writeFile(path,bytes);paths.push(path);
      }
      const output=join(root,'v6');await buildPortableV5(plan,paths,output,16*1024**2);
      expect((await verifyPortableV5(output)).manifest).toMatchObject({schemaVersion:6,plan:{geology:{revision:'31'}}});
      await writeFile(contextPath,canonicalJson({...packet,revision:'32'}));
      const changed=join(root,'changed');await buildPortableV5(plan,paths,changed,16*1024**2);
      await expect(verifyPortableV5(changed)).rejects.toThrow(/geology.*frozen/);
    }finally{await rm(root,{recursive:true,force:true});}
  });
  it('binds a v7 usage mask and frozen OGC packet while keeping v6 validation',async()=>{
    const root=await mkdtemp(join(tmpdir(),'lneg-v7-pack-'));
    try{
      const input={...request(),schemaVersion:7 as const,layerIds:['lneg-geological-sheets']},releaseId=randomUUID();
      const layers=MapLayerCatalogSchema.parse({...rasterMapLayers,layers:rasterMapLayers.layers.map(layer=>layer.kind==='GEOLOGY'?{
        ...layer,offlineAllowed:true,delivery:'LIVE',maximumZoom:15}:layer)});
      const packet=OfflineLnegRegionSchema.parse({schemaVersion:2,contract:'topomare.rockdev.offline-geology.v2',
        revision:'7',releaseId,manifestSha256:'d'.repeat(64),bounds:input.bounds,observedAt:'2026-09-24T12:00:00Z',features:[],maps:[]});
      const context=Buffer.from(canonicalJson(packet)),sha=createHash('sha256').update(context).digest('hex');
      const plan=planNationalMapPack(catalog,input,randomUUID(),new Date().toISOString(),geography,layers,emptyScanCoverage,
        {revision:'7',releaseId,manifestSha256:packet.manifestSha256,contextSha256:sha,contextBytes:context.length,assets:[]});
      expect(plan.files.filter(f=>f.kind==='GEOLOGY_USAGE')).toMatchObject([{path:'geology/usage.pmtiles',sourceSha256:sha}]);
      const paths:string[]=[];
      for(const [i,binding] of plan.files.entries()){
        const path=join(root,String(i));let bytes:Buffer;
        if(binding.kind==='GEOLOGY_CONTEXT')bytes=context;
        else if(binding.kind==='GEOGRAPHIC_SEARCH')bytes=Buffer.from(canonicalJson({schemaVersion:5,contract:'topomare.rockdev.geographic-search-pack.v5',snapshot:geography,bounds:input.bounds,entries:[]}));
        else{bytes=Buffer.alloc(256,i+1);bytes.write('PMTiles');bytes[7]=3;bytes.writeBigUInt64LE(127n,8);bytes.writeBigUInt64LE(1n,16);
          bytes.writeBigUInt64LE(128n,56);bytes.writeBigUInt64LE(128n,64);bytes[100]=binding.minimumZoom!;bytes[101]=binding.maximumZoom!;}
        await writeFile(path,bytes);paths.push(path);
      }
      const bundle=join(root,'v7');await buildPortableV5(plan,paths,bundle,16*1024**2);
      expect((await verifyPortableV5(bundle)).manifest).toMatchObject({schemaVersion:7,plan:{geology:{revision:'7'}}});
      const graphFree={...catalog,catalogVersion:'national-no-routing-test'};
      delete graphFree.trailRoutingGraph;
      const {includeRouting,...withoutRouting}=input;
      void includeRouting;
      const v8=planNationalMapPack(graphFree,{...withoutRouting,schemaVersion:8,catalogVersion:graphFree.catalogVersion},
        randomUUID(),new Date().toISOString(),geography,layers,emptyScanCoverage,plan.geology);
      expect(v8.files.every(file=>file.kind!=='ROUTING')).toBe(true);
      expect(v8.files.map(file=>file.path)).toEqual(plan.files.map(file=>file.path));
      const current=join(root,'v8');await buildPortableV5(v8,paths,current,16*1024**2);
      expect((await verifyPortableV5(current)).manifest.schemaVersion).toBe(8);
      expect(()=>planNationalMapPack(graphFree,{...input,schemaVersion:8,catalogVersion:graphFree.catalogVersion},
        randomUUID(),new Date().toISOString(),geography,layers,emptyScanCoverage,plan.geology)).toThrow();
    }finally{await rm(root,{recursive:true,force:true});}
  });

  it('retains a carta PDF, Portuguese/English legend and swatch, and rejects replaced source bytes even after repacking',async()=>{
    const root=await mkdtemp(join(tmpdir(),'carta-assets-pack-'));
    try{
      const objects=['<< /Type /Catalog /Pages 2 0 R >>','<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
        '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 100 100] >>'];
      let pdf='%PDF-1.4\n';const offsets=[0];
      for(const [i,body] of objects.entries()){offsets.push(Buffer.byteLength(pdf));pdf+=`${i+1} 0 obj\n${body}\nendobj\n`;}
      const xref=Buffer.byteLength(pdf);pdf+='xref\n0 4\n0000000000 65535 f \n';
      for(const offset of offsets.slice(1))pdf+=`${String(offset).padStart(10,'0')} 00000 n \n`;
      pdf+=`trailer\n<< /Size 4 /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
      const swatch=await sharp({create:{width:16,height:16,channels:3,background:'#b7dcb1'}}).png().toBuffer();
      const originals=new Map<string,Buffer>();
      const artifact=(bytes:Buffer,mediaType:string)=>{const sha256=createHash('sha256').update(bytes).digest('hex');originals.set(sha256,bytes);
        return {key:`discovery/artifacts/sha256/${sha256.slice(0,2)}/${sha256}`,sha256,byteSize:bytes.length,mediaType};};
      const pdfArtifact=artifact(Buffer.from(pdf),'application/pdf'),swatchArtifact=artifact(swatch,'image/png');
      const input={...request(),schemaVersion:6 as const},releaseId=randomUUID(),manifestSha256='d'.repeat(64);
      const packet=OfflineGeologyRegionSchema.parse({schemaVersion:1,contract:'topomare.rockdev.offline-geology.v1',revision:'32',releaseId,manifestSha256,
        bounds:input.bounds,units:[],sourceSnapshots:[],sheets:[{code:'38-B',title:'Fixture carta',edition:'1',year:2026,
          sourcePage:'https://example.test/carta',status:'DOCUMENTS',originals:[{kind:'PDF',artifact:pdfArtifact,url:'https://example.test/carta.pdf',
            acquiredAt:'2026-09-20T00:00:00.000Z',attribution:'Fixture'}],legend:[{symbolId:'a',category:'UNIT',originalPt:'Areias soltas',english:'Loose sands',
            status:'OCR',swatch:swatchArtifact,colour:'#b7dcb1',pattern:null,sourceBox:[0,0,16,16],confidence:.8}],
          footprint:null,alignmentErrorMetres:null,tiles:null,diagnostics:[]}]});
      const context=Buffer.from(canonicalJson(packet)),assets=offlineGeologyAssets(packet);
      const plan=planNationalMapPack(catalog,input,randomUUID(),new Date().toISOString(),geography,emptyMapLayers,emptyScanCoverage,
        {revision:packet.revision,releaseId,manifestSha256,contextSha256:createHash('sha256').update(context).digest('hex'),contextBytes:context.length,assets});
      const paths:string[]=[];let pdfPath='';
      for(const [i,file] of plan.files.entries()){
        const path=join(root,String(i));let bytes:Buffer;
        if(file.kind==='GEOLOGY_CONTEXT')bytes=context;
        else if(file.kind==='GEOLOGY_ASSET'){bytes=originals.get(file.sourceSha256!)!;if(file.sourceSha256===pdfArtifact.sha256)pdfPath=path;}
        else if(file.kind==='GEOGRAPHIC_SEARCH')bytes=Buffer.from(canonicalJson({schemaVersion:5,contract:'topomare.rockdev.geographic-search-pack.v5',snapshot:geography,bounds:input.bounds,entries:[]}));
        else{bytes=Buffer.alloc(256,i+1);bytes.write('PMTiles');bytes[7]=3;bytes.writeBigUInt64LE(127n,8);bytes.writeBigUInt64LE(1n,16);bytes.writeBigUInt64LE(128n,56);bytes.writeBigUInt64LE(128n,64);bytes[100]=file.minimumZoom!;bytes[101]=file.maximumZoom!;}
        await writeFile(path,bytes);paths.push(path);
      }
      const bundle=join(root,'v6-assets');await buildPortableV5(plan,paths,bundle,16*1024**2);
      const verified=await verifyPortableV5(bundle);expect(verified.manifest.files.filter(f=>f.kind==='GEOLOGY_ASSET')).toHaveLength(2);
      expect(verified.manifest.plan.geology?.assets).toEqual(assets);
      const changed=Buffer.from(await readFile(pdfPath));changed[10]^=1;await writeFile(pdfPath,changed);
      const replaced=join(root,'replaced');await buildPortableV5(plan,paths,replaced,16*1024**2);
      await expect(verifyPortableV5(replaced)).rejects.toThrow(/exact retained original/);
    }finally{await rm(root,{recursive:true,force:true});}
  });

});


describe("paced immutable archive verification",()=>{
  it("checks the same complete SHA while pacing reads and detects changed bytes",async()=>{
    const root=await mkdtemp(join(tmpdir(),"rockdev-paced-archive-")),path=join(root,"source.pmtiles");
    try{
      const bytes=Buffer.alloc(128*1024,91);await writeFile(path,bytes);
      const expected=createHash("sha256").update(bytes).digest("hex"),start=performance.now();
      expect(await digestNationalPackFile(path,undefined,256*1024)).toEqual({sha256:expected,byteSize:bytes.length});
      expect(performance.now()-start).toBeGreaterThanOrEqual(400);
      bytes[bytes.length-1]=92;await writeFile(path,bytes);
      expect((await digestNationalPackFile(path)).sha256).not.toBe(expected);
      await expect(digestNationalPackFile(path,undefined,0)).rejects.toThrow("rate must be positive");
    }finally{await rm(root,{recursive:true,force:true});}
  });
});
