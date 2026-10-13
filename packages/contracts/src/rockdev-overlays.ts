import {z} from 'zod';
import {IsoDateTimeSchema,Sha256Schema,UuidSchema} from './common.js';
import {RockdevGeoJsonAreaSchema} from './rockdev-map.js';

export const OverlayObjectRefSchema=z.discriminatedUnion('kind',[
  z.object({kind:z.literal('SOURCE'),sourceId:UuidSchema,snapshotId:UuidSchema,featureId:z.string().min(1).max(500)}).strict(),
  z.object({kind:z.literal('GEOLOGY'),releaseId:UuidSchema,collectionId:z.string().min(1).max(120),
    featureId:z.string().min(1).max(200),componentId:Sha256Schema}).strict(),
]);
export type OverlayObjectRef=z.infer<typeof OverlayObjectRefSchema>;
export const OverlayLayerSchema=z.object({
  id:UuidSchema,key:z.string(),title:z.string(),group:z.enum(['CONSERVATION','FORESTRY','PLANNING','CUSTOM']),
  color:z.string().regex(/^#[0-9a-f]{6}$/i),snapshotId:UuidSchema.nullable(),
  status:z.enum(['READY','STALE','PENDING','UNAVAILABLE','RIGHTS_REVIEW']),failure:z.string().nullable(),
  selectable:z.boolean(),sourceUrl:z.string().url().nullable(),metadataUrl:z.string().url().nullable(),
  attribution:z.string(),license:z.string(),acquiredAt:IsoDateTimeSchema.nullable(),sourceDate:z.string().nullable(),
  featureCount:z.number().int().nonnegative(),tiles:z.string().nullable(),
}).strict();
export type OverlayLayer=z.infer<typeof OverlayLayerSchema>;
export const OverlayCatalogSchema=z.object({schemaVersion:z.literal(1),layers:z.array(OverlayLayerSchema).max(200)}).strict();
export const OverlayFeatureSchema=z.object({
  ref:OverlayObjectRefSchema,name:z.string(),layerTitle:z.string(),designation:z.string().nullable(),
  selectable:z.boolean(),bounds:z.tuple([z.number(),z.number(),z.number(),z.number()]),
  acquiredAt:IsoDateTimeSchema,sourceUrl:z.string().url().nullable(),properties:z.record(z.unknown()),
}).strict();
export type OverlayFeature=z.infer<typeof OverlayFeatureSchema>;
export const OverlayFeatureListSchema=z.object({schemaVersion:z.literal(1),items:z.array(OverlayFeatureSchema),
  nextCursor:z.string().nullable(),truncated:z.boolean()}).strict();
export const OverlayObjectDetailSchema=OverlayFeatureSchema.extend({
  geometry:RockdevGeoJsonAreaSchema.nullable(),geometrySha256:Sha256Schema,
}).strict();
export type OverlayObjectDetail=z.infer<typeof OverlayObjectDetailSchema>;
export const OverlayObjectPreviewRequestSchema=z.object({
  objects:z.array(OverlayObjectRefSchema).min(1).max(32),selectionId:UuidSchema.optional(),
  expectedRevision:z.number().int().positive().optional(),kind:z.enum(['FRESH','MAINTENANCE']).default('FRESH'),
  cellLimit:z.number().int().min(1).max(5000).default(200),
}).strict().refine(v=>Boolean(v.selectionId)===Boolean(v.expectedRevision),'Bind a target selection to its revision');
export const OverlayObjectPreviewSchema=z.object({
  schemaVersion:z.literal(1),objects:z.array(OverlayObjectDetailSchema),cellCount:z.number().int().nonnegative(),
  newCellCount:z.number().int().nonnegative(),outsideMainland:z.boolean(),truncated:z.boolean(),
  cells:z.array(z.object({x:z.number().int(),y:z.number().int(),geometry:RockdevGeoJsonAreaSchema}).strict()).max(5000),
}).strict();
export type OverlayObjectPreview=z.infer<typeof OverlayObjectPreviewSchema>;
export const OverlayIdentifyRequestSchema=z.object({
  coordinate:z.tuple([z.number().min(-180).max(180),z.number().min(-85).max(85)]),
  layers:z.array(z.object({sourceId:UuidSchema,snapshotId:UuidSchema}).strict()).max(200),
  geologyRevision:z.string().regex(/^[0-9]{1,18}$/).optional(),
  pointToleranceMetres:z.number().min(0).max(2000).default(20),
}).strict();
export const OverlayLayerStateSchema=z.object({id:UuidSchema,visible:z.boolean(),opacity:z.number().min(0).max(1)}).strict();
export type OverlayLayerState=z.infer<typeof OverlayLayerStateSchema>;

export interface IcnfOverlayDefinition {
  key:string;title:string;group:OverlayLayer['group'];color:string;url:string;metadataUrl:string;
  idProperty:string;nameProperty:string;selectable:boolean;publicationAllowed:boolean;
  license:string;sourceDate:string|null;
  queryMode?:'ALL_FEATURES';
}
const base='https://sigservices.icnf.pt/server/rest/services/BDG/';
const definition=(key:string,title:string,service:string,layer:number,group:OverlayLayer['group'],
  idProperty:string,nameProperty:string,metadata:string,selectable=true):IcnfOverlayDefinition=>({
  key:'icnf.'+key,title,group,color:group==='CONSERVATION'?'#16a085':group==='FORESTRY'?'#b8860b':'#9b59b6',
  url:base+service+'/MapServer/'+layer,metadataUrl:'https://geocatalogo.icnf.pt/'+metadata,
  idProperty,nameProperty,selectable,publicationAllowed:key!=='zif',
  license:key==='zif'?'Reuse review required: historical metadata restricts commercial use.':
    'ICNF open data with source attribution; dataset-specific terms apply.',
  sourceDate:null,
});
/** Versioned installation manifest. Registration is an explicit admin action;
 * importing this module never registers a source or starts acquisition. */
export const ICNF_OVERLAY_MANIFEST_VERSION=2;
export const ICNF_OVERLAY_SOURCES:readonly IcnfOverlayDefinition[]=[
  definition('rnap','RNAP — Protected areas','RNAP',0,'CONSERVATION','id','nome_ap','metadados/rnap.html'),
  // The working combined feed retains tipo=ZEC/SIC. The separate ZEC service
  // returned an ArcGIS query error when verified on 2026-10-12.
  definition('natura-habitats','Natura 2000 — ZEC / SIC','SIC',0,'CONSERVATION','site_code','site_name','metadados/sic.html'),
  definition('natura-birds','Natura 2000 — ZPE','ZPE',0,'CONSERVATION','site_code','site_name','metadados/zpe.html'),
  definition('ramsar','Ramsar wetlands','RAMSAR',0,'CONSERVATION','codigo','nome','metadados/ramsar.html'),
  definition('biosphere','Biosphere reserves','BIOSFERA',0,'CONSERVATION','id','nome','metadados/biosfera.html'),
  definition('biosphere-zones','Biosphere reserve zoning','BIOSFERA',1,'CONSERVATION','id','nome','metadados/biosfera.html'),
  definition('geoparks','Geoparks — ICNF boundaries','Geoparques',1,'CONSERVATION','id','nome','catalogo_tema1.html'),
  definition('biogenetic','Biogenetic reserves','BIOGENETICAS',0,'CONSERVATION','id','nome','metadados/biogeneticas.html'),
  definition('refloa-rf','REFLOA — Forest regime','refloa_p',0,'FORESTRY','GlobalID','NOME','metadados/refloa_rf.html'),
  {...definition('refloa-aicnf','REFLOA — ICNF-managed areas','refloa_p',1,'FORESTRY','GlobalID','NOME','geovisualizador/refloa/'),url:base+'refloa_p/FeatureServer/1'},
  {...definition('peap-points','PEAP — Intervention points','peap',0,'PLANNING','id','aie_nome','catalogo_tema1.html',false),queryMode:'ALL_FEATURES'},
  definition('peap-support','PEAP — Supporting areas','peap',1,'PLANNING','id','nome','catalogo_tema1.html'),
  definition('peap-interventions','PEAP — Intervention areas','peap',2,'PLANNING','id','aie_nome','catalogo_tema1.html'),
  definition('peap-protection','PEAP — Protection regimes','peap',3,'PLANNING','id','protecao','catalogo_tema1.html'),
  definition('prof-regions','PROF — Forestry regions','PROF',0,'FORESTRY','id','prof','metadados/prof.html'),
  definition('prof-subregions','PROF — Forestry subregions','PROF',1,'FORESTRY','id','srh','metadados/prof.html'),
  definition('prof-corridors','PROF — Ecological corridors','PROF',2,'FORESTRY','id','srh','metadados/prof.html'),
  definition('zif','ZIF — Forest intervention zones','ZIF',0,'FORESTRY','id_zif','nome_zif','metadados/zif.html'),
];
/** Reviewed membership of the fused map overlay. PROF planning layers remain
 * independent sources. No water-only layer (such as anchorage areas) is included.
 * Wetland and mixed coastal protected-area datasets retain their land coverage. */
export const ICNF_FUSION_SOURCE_KEYS=[
  'icnf.rnap','icnf.natura-habitats','icnf.natura-birds','icnf.ramsar',
  'icnf.biosphere','icnf.biosphere-zones','icnf.geoparks','icnf.biogenetic',
  'icnf.refloa-rf','icnf.refloa-aicnf','icnf.peap-points','icnf.peap-support',
  'icnf.peap-interventions','icnf.peap-protection','icnf.zif',
] as const;
/** Receipt applies only to these names, never to future unreviewed features. */
export const UNESCO_GEOPARK_REVIEW={
  checkedAt:'2026-10-12',url:'https://www.unesco.org/en/iggp/list',
  names:['Naturtejo da Meseta Meridional','Arouca','Terras de Cavaleiros','Estrela','Geoparque Oeste','Algarvensis'],
} as const;

// Scanner reads also include private uploaded sources; public overlays keep their publication policy.
export const ScanningDatasetPreviewRequestSchema=z.object({
  cellLimit:z.number().int().min(1).max(5000).default(200),
  objects:z.array(OverlayObjectRefSchema).min(1).max(32).optional(),
  wholeDataset:z.object({sourceId:UuidSchema,snapshotId:UuidSchema}).strict().optional(),
  selectionId:UuidSchema.optional(),expectedRevision:z.number().int().positive().optional(),
  kind:z.enum(['FRESH','MAINTENANCE']).default('FRESH'),
}).strict().refine(v=>Boolean(v.objects)!==Boolean(v.wholeDataset),'Choose items or a whole dataset')
  .refine(v=>Boolean(v.selectionId)===Boolean(v.expectedRevision),'Bind a target selection to its revision');
