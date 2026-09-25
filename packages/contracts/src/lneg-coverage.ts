import {z} from 'zod';
import {DiscoveryArtifactSchema} from './rockdev-discovery-learning.js';
import {RockdevGeoJsonAreaSchema} from './rockdev-map.js';
import {IsoDateTimeSchema,Sha256Schema,UuidSchema} from './common.js';

export const LnegScaleSchema=z.union([z.literal(50000),z.literal(200000),z.literal(1000000)]);
const OfficialUrl=z.string().url().max(1000).refine(value=>{
  const url=new URL(value);return url.protocol==='https:'&&['geoportal.lneg.pt','sig.lneg.pt','www.lneg.pt'].includes(url.hostname);
},'Use an official LNEG source URL');
const BoundsBase=z.object({west:z.number().min(-180).max(180),south:z.number().min(-85).max(85),
  east:z.number().min(-180).max(180),north:z.number().min(-85).max(85)}).strict();
export const LnegBoundsSchema=BoundsBase
  .refine(v=>v.west<v.east&&v.south<v.north&&
    Math.ceil((v.east-v.west)/2)*Math.ceil((v.north-v.south)/2)<=64,'Choose a bounded geology view');
export const LnegMapOriginalSchema=z.object({kind:z.enum(['RASTER','WORLD_FILE','PDF','NOTES','LEGEND_IMAGE','METADATA','TERMS']),
  artifact:DiscoveryArtifactSchema,url:OfficialUrl,acquiredAt:IsoDateTimeSchema}).strict();
const MapBase=z.object({id:z.string().regex(/^[a-z0-9][a-z0-9._-]{0,79}$/u),
  scale:LnegScaleSchema,title:z.string().min(1).max(250),sourcePage:OfficialUrl,
  footprint:RockdevGeoJsonAreaSchema,alignmentErrorMetres:z.number().finite().nonnegative().max(500),
  georeference:z.object({sourceCrs:z.string().regex(/^(?:EPSG|ESRI):[0-9]{4,6}$/u),checkedControlPoints:z.number().int().min(3),
    report:DiscoveryArtifactSchema}).strict(),
  rights:z.object({attribution:z.string().min(1).max(1000),expression:z.literal('CC BY 4.0'),
    offlineAllowed:z.boolean()}).strict(),
  originals:z.array(LnegMapOriginalSchema).min(3).max(32),
  printedLegends:z.array(DiscoveryArtifactSchema).min(1).max(16),
  tiles:z.object({artifact:DiscoveryArtifactSchema,minimumZoom:z.number().int().min(0).max(19),
    maximumZoom:z.number().int().min(0).max(19)}).strict(),
}).strict();
export const LnegLocalMapSchema=MapBase.superRefine((v,c)=>{
  if(!v.originals.some(o=>o.kind==='RASTER')||!v.originals.some(o=>o.kind==='PDF')||
    !v.originals.some(o=>o.kind==='LEGEND_IMAGE')||!v.originals.some(o=>o.kind==='TERMS'))
    c.addIssue({code:'custom',message:'A map needs its raster, PDF, printed legend and retained rights'});
  if(v.tiles.minimumZoom>v.tiles.maximumZoom)c.addIssue({code:'custom',message:'Map zooms must be ordered'});
});
export type LnegLocalMap=z.infer<typeof LnegLocalMapSchema>;
export const LnegRasterReleaseSchema=z.object({schemaVersion:z.literal(1),contract:z.literal('topomare.rockdev.lneg-raster-release.v1'),
  id:UuidSchema,manifestSha256:Sha256Schema,createdAt:IsoDateTimeSchema,
  coverageAudit:DiscoveryArtifactSchema,coverageObservedAt:IsoDateTimeSchema,
  maps:z.array(LnegLocalMapSchema).min(1).max(500)}).strict()
  .refine(v=>new Set(v.maps.map(m=>m.id)).size===v.maps.length,'Map IDs must be unique');
export const LnegMapSummarySchema=MapBase.pick({id:true,scale:true,title:true,sourcePage:true})
  .extend({revision:z.string().regex(/^[0-9]{1,18}$/u),legendCount:z.number().int().nonnegative()}).strict();
export type LnegMapSummary=z.infer<typeof LnegMapSummarySchema>;
export const LnegUnitSchema=z.object({collectionId:z.string().min(1).max(120),featureId:z.string().min(1).max(200),
  scale:LnegScaleSchema,name:z.string().min(1).max(4000),lithology:z.string().max(4000).nullable(),
  age:z.string().max(4000).nullable()}).strict();
export type LnegUnit=z.infer<typeof LnegUnitSchema>;
export const LnegContextRequestSchema=z.object({coordinates:z.array(z.tuple([z.number().min(-180).max(180),
  z.number().min(-85).max(85)])).min(1).max(16)}).strict();
export const LnegContextResponseSchema=z.object({schemaVersion:z.literal(5),contract:z.literal('topomare.rockdev.geology-context.v5'),
  observedAt:IsoDateTimeSchema,source:z.literal('LNEG OGC API'),samples:z.array(z.object({coordinate:z.tuple([z.number(),z.number()]),
    status:z.enum(['MAPPED','MISSING']),selectedScale:LnegScaleSchema.nullable(),units:z.array(LnegUnitSchema).max(8),
    maps:z.array(LnegMapSummarySchema).max(16)}).strict()).min(1).max(16)}).strict();
export type LnegContextResponse=z.infer<typeof LnegContextResponseSchema>;
export const LnegLegendsRequestSchema=BoundsBase.extend({west:z.coerce.number().min(-180).max(180),
  south:z.coerce.number().min(-85).max(85),east:z.coerce.number().min(-180).max(180),
  north:z.coerce.number().min(-85).max(85),page:z.coerce.number().int().min(1).max(1000).default(1),
  zoom:z.coerce.number().int().min(8).max(15).optional()}).strict()
  .refine(v=>LnegBoundsSchema.safeParse({west:v.west,south:v.south,east:v.east,north:v.north}).success,
    'Choose a bounded geology view');
export const LnegLegendsResponseSchema=z.object({schemaVersion:z.literal(5),contract:z.literal('topomare.rockdev.geology-legends.v5'),
  observedAt:IsoDateTimeSchema,page:z.number().int().positive(),pageSize:z.literal(20),total:z.number().int().nonnegative(),
  maps:z.array(LnegMapSummarySchema).max(20)}).strict();
export type LnegLegendsResponse=z.infer<typeof LnegLegendsResponseSchema>;
export const LnegMapResponseSchema=z.object({schemaVersion:z.literal(5),contract:z.literal('topomare.rockdev.local-map.v5'),
  revision:z.string().regex(/^[0-9]{1,18}$/u),map:LnegLocalMapSchema}).strict();
