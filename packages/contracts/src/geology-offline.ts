import {z} from 'zod';
import {Sha256Schema,UuidSchema} from './common.js';
import {CartaSheetSchema} from './lneg-carta-release.js';
import {DiscoveryArtifactSchema} from './rockdev-discovery-learning.js';
import {RockdevGeoJsonAreaSchema} from './rockdev-map.js';
import {GeologyContextUnitSchema,selectGeologyContext} from './rockdev-geology-context.js';
import {LnegLocalMapSchema,LnegUnitSchema,LnegContextResponseSchema} from './lneg-coverage.js';
import {canonicalJson} from './canonical-json.js';

const Bounds=z.object({west:z.number().finite().min(-180).max(180),south:z.number().finite().min(-85).max(85),
  east:z.number().finite().min(-180).max(180),north:z.number().finite().min(-85).max(85)}).strict()
  .refine(b=>b.west<b.east&&b.south<b.north,'Choose a nonempty geology extent');
export const OfflineGeologyBindingSchema=z.object({revision:z.string().regex(/^[0-9]{1,18}$/u),releaseId:UuidSchema.nullable(),
  manifestSha256:Sha256Schema.nullable(),contextSha256:Sha256Schema,contextBytes:z.number().int().positive().max(32*1024**2),
  assets:z.array(DiscoveryArtifactSchema).max(256)}).strict();
export type OfflineGeologyBinding=z.infer<typeof OfflineGeologyBindingSchema>;
export const OfflineGeologyRegionSchema=z.object({schemaVersion:z.literal(1),contract:z.literal('topomare.rockdev.offline-geology.v1'),
  revision:z.string().regex(/^[0-9]{1,18}$/u),releaseId:UuidSchema.nullable(),manifestSha256:Sha256Schema.nullable(),bounds:Bounds,
  // Full intersecting boundaries are retained. Clipping would create false contacts.
  units:z.array(z.object({unit:GeologyContextUnitSchema,geometry:RockdevGeoJsonAreaSchema}).strict()).max(2000),
  sheets:z.array(CartaSheetSchema).max(32),sourceSnapshots:z.array(z.object({id:z.string().max(200),sha256:Sha256Schema}).strict()).max(32),
}).strict();
export type OfflineGeologyRegion=z.infer<typeof OfflineGeologyRegionSchema>;
export const OfflineLnegRegionSchema=z.object({schemaVersion:z.literal(2),contract:z.literal('topomare.rockdev.offline-geology.v2'),
  revision:z.string().regex(/^[0-9]{1,18}$/u),releaseId:UuidSchema,manifestSha256:Sha256Schema,
  bounds:Bounds,observedAt:z.string().datetime({offset:true}),
  features:z.array(z.object({unit:LnegUnitSchema,geometry:RockdevGeoJsonAreaSchema}).strict()).max(16000),
  maps:z.array(LnegLocalMapSchema).max(64)}).strict();
export type OfflineLnegRegion=z.infer<typeof OfflineLnegRegionSchema>;
export const OfflineGeologyPacketSchema=z.union([OfflineGeologyRegionSchema,OfflineLnegRegionSchema]);
export type OfflineGeologyPacket=z.infer<typeof OfflineGeologyPacketSchema>;
export function offlineLnegAssets(region:OfflineLnegRegion){
  const assets=new Map<string,z.infer<typeof DiscoveryArtifactSchema>>();
  for(const map of region.maps){
    assets.set(map.georeference.report.sha256,map.georeference.report);
    for(const original of map.originals)if(['PDF','NOTES','LEGEND_IMAGE','METADATA','TERMS'].includes(original.kind))
      assets.set(original.artifact.sha256,original.artifact);
    for(const legend of map.printedLegends)assets.set(legend.sha256,legend);
  }
  return [...assets.values()].sort((a,b)=>a.sha256.localeCompare(b.sha256));
}
export function offlineLnegContext(region:OfflineLnegRegion,coordinate:[number,number]){
  if(coordinate[0]<region.bounds.west||coordinate[0]>region.bounds.east||
    coordinate[1]<region.bounds.south||coordinate[1]>region.bounds.north)
    throw Error('This coordinate is outside the frozen geology extent');
  const hits=region.features.filter(f=>geologyContains(coordinate,f.geometry));
  const scale=([50000,200000,1000000] as const).find(value=>hits.some(f=>f.unit.scale===value))??null;
  const units=scale?hits.filter(f=>f.unit.scale===scale).map(f=>f.unit).slice(0,8):[];
  const maps=scale?region.maps.filter(m=>m.scale===scale&&geologyContains(coordinate,m.footprint))
    .map(m=>({id:m.id,scale:m.scale,title:m.title,sourcePage:m.sourcePage,revision:region.revision,legendCount:m.printedLegends.length})):[];
  return LnegContextResponseSchema.shape.samples.element.parse({coordinate,status:scale?'MAPPED':'MISSING',selectedScale:scale,units,maps});
}
export function offlineGeologyAssets(region:OfflineGeologyRegion){
  const assets=new Map<string,z.infer<typeof DiscoveryArtifactSchema>>();
  for(const sheet of region.sheets){
    for(const original of sheet.originals)if(['PDF','NOTES','LEGEND_IMAGE'].includes(original.kind))assets.set(original.artifact.sha256,original.artifact);
    for(const entry of sheet.legend)if(entry.swatch)assets.set(entry.swatch.sha256,entry.swatch);
  }
  return [...assets.values()].sort((a,b)=>a.sha256.localeCompare(b.sha256));
}
export function assertOfflineGeologyAssets(region:OfflineGeologyPacket,binding:OfflineGeologyBinding){
  const selected=region.schemaVersion===2?offlineLnegAssets(region):offlineGeologyAssets(region);
  if(canonicalJson(selected)!==canonicalJson([...binding.assets].sort((a,b)=>a.sha256.localeCompare(b.sha256))))
    throw Error('Frozen geology documents and swatches differ from their retained asset bindings');
}

function ringRelation(p:[number,number],ring:number[][]){
  let inside=false;
  for(let i=0,j=ring.length-1;i<ring.length;j=i++){
    const a=ring[j]!,b=ring[i]!,cross=(p[0]-a[0]!)*(b[1]!-a[1]!)-(p[1]-a[1]!)*(b[0]!-a[0]!);
    if(Math.abs(cross)<1e-12&&p[0]>=Math.min(a[0]!,b[0]!)&&p[0]<=Math.max(a[0]!,b[0]!)&&p[1]>=Math.min(a[1]!,b[1]!)&&p[1]<=Math.max(a[1]!,b[1]!))return 0;
    if((a[1]!>p[1])!==(b[1]!>p[1])&&p[0]<(b[0]!-a[0]!)*(p[1]-a[1]!)/(b[1]!-a[1]!)+a[0]!)inside=!inside;
  }return inside?1:-1;
}
export function geologyContains(p:[number,number],geometry:z.infer<typeof RockdevGeoJsonAreaSchema>){
  return (geometry.type==='Polygon'?[geometry.coordinates]:geometry.coordinates).some(r=>ringRelation(p,r[0]!)>=0&&r.slice(1).every(h=>ringRelation(p,h)<=0));
}
function contactDistance(p:[number,number],geometry:z.infer<typeof RockdevGeoJsonAreaSchema>){
  const x=111320*Math.cos(p[1]*Math.PI/180),y=111320;let minimum=Infinity;
  for(const polygon of geometry.type==='Polygon'?[geometry.coordinates]:geometry.coordinates)for(const ring of polygon)for(let i=1;i<ring.length;i++){
    const a=ring[i-1]!,b=ring[i]!,ax=(a[0]-p[0])*x,ay=(a[1]-p[1])*y,bx=(b[0]-p[0])*x,by=(b[1]-p[1])*y;
    const dx=bx-ax,dy=by-ay,t=Math.max(0,Math.min(1,-(ax*dx+ay*dy)/(dx*dx+dy*dy||1)));
    minimum=Math.min(minimum,Math.hypot(ax+t*dx,ay+t*dy));
  }return minimum;
}
export function offlineGeologyContext(region:OfflineGeologyRegion,coordinate:[number,number]){
  if(coordinate[0]<region.bounds.west||coordinate[0]>region.bounds.east||coordinate[1]<region.bounds.south||coordinate[1]>region.bounds.north)
    throw Error('This coordinate is outside the frozen geology extent');
  const hits=region.units.filter(r=>geologyContains(coordinate,r.geometry)).map(r=>({...r.unit,
    boundary:contactDistance(coordinate,r.geometry)<=(r.unit.uncertaintyMetres??Math.max(25,r.unit.scaleDenominator/2000))}));
  return {coordinate,...selectGeologyContext(hits)};
}
