import {z} from 'zod';
import {Sha256Schema,UuidSchema,IsoDateTimeSchema} from './common.js';
import {LnegSheetCodeSchema} from './lneg-sheet-legend.js';
import {DiscoveryArtifactSchema} from './rockdev-discovery-learning.js';
import {RockdevGeoJsonAreaSchema} from './rockdev-map.js';

export const CartaLegendEntrySchema=z.object({symbolId:z.string().min(1).max(80),
  category:z.enum(['UNIT','STRUCTURE','CARTOGRAPHIC','UNCLASSIFIED']),originalPt:z.string().min(1).max(4000),
  english:z.string().max(4000).nullable(),status:z.enum(['OCR','REVIEWED']),
  swatch:DiscoveryArtifactSchema.nullable(),colour:z.string().regex(/^#[a-f0-9]{6}$/iu).nullable(),
  pattern:z.string().max(500).nullable(),sourceBox:z.tuple([z.number().nonnegative(),z.number().nonnegative(),z.number().positive(),z.number().positive()]),
  confidence:z.number().min(0).max(1),
}).strict();
export const CartaOriginalSchema=z.object({kind:z.enum(['PDF','JPG','JGW','JGWX','ZIP','NOTES','METADATA','OCR','LEGEND_IMAGE','TERMS','INDEX']),
  artifact:DiscoveryArtifactSchema,url:z.string().url().max(4000),acquiredAt:IsoDateTimeSchema,attribution:z.string().max(2000)}).strict();
export const CartaSheetSchema=z.object({code:LnegSheetCodeSchema,title:z.string().max(200),edition:z.string().max(200),year:z.number().int().nullable(),
  sourcePage:z.string().url().max(1000),status:z.enum(['UNPUBLISHED','DOCUMENTS','PROVISIONAL','VERIFIED']),
  originals:z.array(CartaOriginalSchema).max(32),legend:z.array(CartaLegendEntrySchema).max(500),
  footprint:RockdevGeoJsonAreaSchema.nullable(),indexFootprint:RockdevGeoJsonAreaSchema.nullable().optional(),alignmentErrorMetres:z.number().nonnegative().nullable(),
  tiles:z.object({artifact:DiscoveryArtifactSchema,minimumZoom:z.number().int().min(0).max(19),maximumZoom:z.number().int().min(0).max(19)}).strict().nullable(),
  diagnostics:z.array(z.string().max(2000)).max(50),
}).strict().superRefine((v,c)=>{
  if(v.tiles&&(!v.footprint||v.alignmentErrorMetres===null||!v.originals.some(o=>o.kind==='JGW'||o.kind==='JGWX')||!v.originals.some(o=>o.kind==='JPG')))
    c.addIssue({code:'custom',message:'Spatial cartas require retained JPG/world file, footprint and alignment uncertainty'});
  if(new Set(v.legend.map(e=>e.symbolId)).size!==v.legend.length)c.addIssue({code:'custom',message:'Legend symbol IDs must be unique within their sheet'});
});
export const CartaRegionSchema=z.object({code:LnegSheetCodeSchema,id:z.string().min(1).max(180),symbolId:z.string().max(80).nullable(),
  confidence:z.enum(['VERIFIED','PROVISIONAL','UNKNOWN','CONFLICT']),uncertaintyMetres:z.number().min(25),
  geometry:RockdevGeoJsonAreaSchema,properties:z.object({name:z.string().max(4000),lithology:z.string().max(4000).nullable(),age:z.string().max(4000).nullable(),
    method:z.string().max(500),sourceSha256:Sha256Schema}).strict()}).strict();
export const CartaReleaseSchema=z.object({schemaVersion:z.literal(1),contract:z.literal('topomare.rockdev.local-cartas.v1'),id:UuidSchema,
  manifestSha256:Sha256Schema,createdAt:IsoDateTimeSchema,derivation:z.literal('LNEG_SHEET_DIGEST_V1'),
  status:z.enum(['DOCUMENTS','PROVISIONAL','VERIFIED']),rankingAllowed:z.boolean(),exclusionAllowed:z.boolean(),
  review:z.object({reviewedBy:UuidSchema,reviewedAt:IsoDateTimeSchema,report:DiscoveryArtifactSchema,
    sheets:z.array(z.object({code:LnegSheetCodeSchema,alignmentMaximumErrorMetres:z.number().nonnegative(),
      checkedControlPoints:z.number().int().min(3),legendChecked:z.literal(true),contactsChecked:z.literal(true),
      method:z.string().min(10).max(2000)}).strict()).min(1).max(200)}).strict().optional(),
  sheets:z.array(CartaSheetSchema).min(1).max(200),regions:z.array(CartaRegionSchema).max(250000),
}).strict().superRefine((v,c)=>{
  if(new Set(v.sheets.map(s=>s.code)).size!==v.sheets.length)c.addIssue({code:'custom',message:'A release cannot repeat a carta'});
  if(new Set(v.regions.map(r=>r.code+':'+r.id)).size!==v.regions.length)c.addIssue({code:'custom',message:'Region IDs must be unique within their sheet'});
  if((v.rankingAllowed||v.exclusionAllowed)&&v.status!=='VERIFIED')c.addIssue({code:'custom',message:'Provisional cartas cannot rank or exclude scan work'});
  if(v.status==='VERIFIED'&&!v.review)c.addIssue({code:'custom',message:'Verified releases require a retained independent review report'});
  for(const s of v.sheets.filter(s=>s.status==='VERIFIED')){
    const review=v.review?.sheets.find(r=>r.code===s.code);
    if(!review||s.alignmentErrorMetres===null||review.alignmentMaximumErrorMetres>s.alignmentErrorMetres)
      c.addIssue({code:'custom',message:'Verified sheets require reviewed controls within their declared alignment uncertainty'});
  }
  if((v.rankingAllowed||v.exclusionAllowed)&&!v.regions.some(r=>r.confidence==='VERIFIED'))
    c.addIssue({code:'custom',message:'Scanning qualification requires independently verified regions'});
  for(const r of v.regions){const sheet=v.sheets.find(s=>s.code===r.code);
    if(!sheet?.tiles||r.symbolId&&!sheet.legend.some(e=>e.symbolId===r.symbolId))c.addIssue({code:'custom',message:'Region must bind a georeferenced sheet and its own legend'});
    if(r.confidence==='VERIFIED'&&sheet?.status!=='VERIFIED')c.addIssue({code:'custom',message:'A provisional sheet cannot supply verified regions'});
    if(r.confidence==='VERIFIED'&&(!r.symbolId||sheet?.legend.find(e=>e.symbolId===r.symbolId)?.status!=='REVIEWED'))
      c.addIssue({code:'custom',message:'Verified regions require their reviewed printed legend symbol'});
  }
});
export type CartaRelease=z.infer<typeof CartaReleaseSchema>;
export type CartaSheet=z.infer<typeof CartaSheetSchema>;
export type CartaRegion=z.infer<typeof CartaRegionSchema>;
export const LocalCartaResponseSchema=z.object({schemaVersion:z.literal(1),revision:z.string().regex(/^[0-9]{1,18}$/u),
  releaseId:UuidSchema,manifestSha256:Sha256Schema,sheet:CartaSheetSchema}).strict();
