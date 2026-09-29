import {GeologyContextResponseSchema,LnegContextResponseSchema,LocalCartaResponseSchema,MapLayerInspectionSchema,geologyContains,offlineGeologyContext,offlineLnegContext,
  LnegLegendsResponseSchema,
  type OfflineGeologyPacket,type GeologyContextUnit,type LnegUnit,type LnegMapSummary} from '@topomare/rockdev-contracts';
import type {PMTiles} from 'pmtiles';
let frozen:OfflineGeologyPacket|undefined;
let assets=new Map<string,string>();
let usage:PMTiles|undefined;
let generation=0;
export const offlineRockTypeRegion=()=>frozen?.schemaVersion===2?frozen:undefined;
export const offlineRockTypeGeneration=()=>generation;
export function mountOfflineGeology(region:OfflineGeologyPacket|undefined,next:Map<string,string>,nextUsage?:PMTiles){
  for(const url of assets.values())URL.revokeObjectURL(url);
  frozen=region;assets=next;usage=nextUsage;
  generation++;
}
export function offlineCartaArtifact(sha256:string){return assets.get(sha256);}
export async function offlineLnegMaps(viewport:{west:number;south:number;east:number;north:number;zoom:number},page:number){
  if(frozen?.schemaVersion!==2||!usage)throw Error('Open a version 7 map bundle to list its frozen LNEG maps');
  const region=frozen,archive=usage,z=Math.max(8,Math.min(15,Math.floor(viewport.zoom))),n=2**z;
  const xAt=(lon:number)=>Math.max(0,Math.min(n-1,Math.floor((lon+180)/360*n)));
  const yAt=(lat:number)=>Math.max(0,Math.min(n-1,Math.floor((1-Math.asinh(Math.tan(lat*Math.PI/180))/Math.PI)/2*n)));
  const west=xAt(viewport.west),east=xAt(viewport.east),north=yAt(viewport.north),south=yAt(viewport.south);
  if((east-west+1)*(south-north+1)>64)throw Error('Zoom in to list all displayed geological maps');
  const ids=new Set<number>();
  for(let y=north;y<=south;y++)for(let x=west;x<=east;x++){
    const tile=await archive.getZxy(z,x,y);if(!tile)continue;
    const data=new Uint8Array(tile.data),bytes=new Uint8Array(data.length);bytes.set(data);
    const bitmap=await createImageBitmap(new Blob([bytes],{type:'image/png'}));
    const canvas=document.createElement('canvas');canvas.width=256;canvas.height=256;
    const context=canvas.getContext('2d',{willReadFrequently:true});if(!context)throw Error('Map usage canvas unavailable');
    context.drawImage(bitmap,0,0);bitmap.close();const rgba=context.getImageData(0,0,256,256).data;
    for(let py=0;py<256;py++)for(let px=0;px<256;px++){
      const offset=(py*256+px)*4;if(!rgba[offset+3])continue;
      const lon=(x+(px+.5)/256)/n*360-180,mercY=Math.PI*(1-2*(y+(py+.5)/256)/n);
      const lat=Math.atan(Math.sinh(mercY))*180/Math.PI;
      if(lon>=viewport.west&&lon<=viewport.east&&lat>=viewport.south&&lat<=viewport.north)
        ids.add(rgba[offset]!+rgba[offset+1]!*256-1);
    }
  }
  const maps=region.maps.flatMap((map,index)=>ids.has(index)?[{id:map.id,scale:map.scale,title:map.title,
    sourcePage:map.sourcePage,revision:region.revision,legendCount:map.printedLegends.length}]:[]);
  return LnegLegendsResponseSchema.parse({schemaVersion:5,contract:'topomare.rockdev.geology-legends.v5',
    observedAt:region.observedAt,page,pageSize:20,total:maps.length,maps:maps.slice((page-1)*20,page*20)});
}
export function offlineLnegMap(summary:LnegMapSummary){
  if(frozen?.schemaVersion!==2)return undefined;
  const map=frozen.maps.find(m=>m.id===summary.id&&summary.revision===frozen?.revision);
  return map?{schemaVersion:5 as const,contract:'topomare.rockdev.local-map.v5' as const,revision:frozen.revision,map}:undefined;
}
export function offlineGeologyOutline(unit:GeologyContextUnit|LnegUnit){
  if('collectionId' in unit){
    const item=frozen?.schemaVersion===2?frozen.features.find(f=>f.unit.collectionId===unit.collectionId&&f.unit.featureId===unit.featureId):undefined;
    if(!item)throw Error('This LNEG unit outline is not included in the map bundle');
    return {geometry:item.geometry,name:item.unit.name};
  }
  if(frozen?.schemaVersion!==1)throw Error('This unit outline is not included in the map bundle');
  const item=frozen?.units.find(r=>r.unit.unitId===unit.unitId&&r.unit.sourceId===unit.sourceId&&r.unit.sourceSha256===unit.sourceSha256);
  if(!item)throw Error('This unit outline is not included in the open map bundle');
  return {geometry:item.geometry,name:item.unit.name};
}
export function offlineCarta(code:string){
  const sheet=frozen?.schemaVersion===1?frozen.sheets.find(s=>s.code===code):undefined;
  if(!sheet||!frozen?.releaseId||!frozen.manifestSha256)throw Error('This sheet was not included in the open map bundle');
  return LocalCartaResponseSchema.parse({schemaVersion:1,revision:frozen.revision,releaseId:frozen.releaseId,manifestSha256:frozen.manifestSha256,sheet});
}
export function readOfflineGeology(coordinates:[number,number][]){
  if(!frozen)throw Error('This bundle has no frozen geology context. Download a version 7 bundle while connected.');
  if(frozen.schemaVersion===2){const region=frozen;return LnegContextResponseSchema.parse({schemaVersion:5,contract:'topomare.rockdev.geology-context.v5',
    observedAt:region.observedAt,source:'LNEG OGC API',samples:coordinates.map(coordinate=>offlineLnegContext(region,coordinate))});}
  const region=frozen;
  return GeologyContextResponseSchema.parse({schemaVersion:1,contract:'topomare.rockdev.geology-context.v1',geologyRevision:frozen.revision,
    samples:coordinates.map(coordinate=>offlineGeologyContext(region,coordinate))});
}
export function inspectOfflineCartas(coordinates:[number,number][]){
  if(!frozen)throw Error('This bundle has no retained carta context');
  if(frozen.schemaVersion===2)return MapLayerInspectionSchema.parse({layerId:'lneg-geological-sheets',revision:frozen.revision,
    samples:coordinates.map(coordinate=>({coordinate,status:'UNAVAILABLE',value:null,sheets:[]}))});
  const region=frozen;
  return MapLayerInspectionSchema.parse({layerId:'lneg-geological-sheets',revision:region.revision,samples:coordinates.map(coordinate=>{
    const sheets=region.sheets.filter(s=>{const geometry=s.footprint??s.indexFootprint;return geometry&&geologyContains(coordinate,geometry);})
      .map(s=>({code:s.code,title:s.title,year:s.year,edition:s.edition,published:s.status!=='UNPUBLISHED',hasExplanatoryNotes:s.originals.some(o=>o.kind==='NOTES'),url:s.sourcePage}));
    return {coordinate,status:sheets.length?'COMPLETE':'UNAVAILABLE',value:null,sheets,
      note:'Retained local carta release. Documents and interpretations are frozen in this map bundle.'};
  })});
}
