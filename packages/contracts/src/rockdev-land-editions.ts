import {z} from 'zod';
import {LandReleaseSchema} from './rockdev-coordinate-context.js';
import {CadastralReleaseSchema} from './rockdev-cadastral.js';
export const LandSourceDescriptorSchema=z.object({schemaVersion:z.literal(1),datasetKey:z.enum(['cos','ifap-baldios']),
  storageKey:z.enum(['cos2025','ifap-baldios2025']),edition:z.string().max(60),url:z.string().url(),crs:z.enum(['EPSG:3763','EPSG:4326']),
  publishedAt:z.string().max(100).nullable(),discoveredAt:z.string().datetime(),catalogUrl:z.string().url(),
}).strict().superRefine((d,ctx)=>{
  const u=new URL(d.url),cos=/^COS(20\d{2})v([1-9]\d?)-S2$/u.exec(d.edition);
  const valid=d.datasetKey==='cos'?cos&&d.storageKey==='cos2025'&&d.crs==='EPSG:3763'&&
    d.url===`https://geo2.dgterritorio.gov.pt/cos/S2/COS${cos[1]}/${d.edition}-gpkg.zip`:
    /^20\d{2}$/u.test(d.edition)&&d.storageKey==='ifap-baldios2025'&&d.crs==='EPSG:4326'&&
    d.url===`https://www.ifap.pt/isip/ows/resources/${d.edition}/Baldios.gpkg`;
  if(!valid||u.username||u.password)ctx.addIssue({code:'custom',message:'Unrecognized official land edition'});
});
export type LandSourceDescriptor=z.infer<typeof LandSourceDescriptorSchema>;
export const LandVectorReleaseV3Schema=LandReleaseSchema.extend({schemaVersion:z.literal(3),datasetKey:z.enum(['cos','ifap-baldios']),
  sourceDescriptor:LandSourceDescriptorSchema,
}).strict().superRefine((r,ctx)=>{
  if(r.sourceKey!==r.sourceDescriptor.storageKey||r.datasetKey!==r.sourceDescriptor.datasetKey||r.edition!==r.sourceDescriptor.edition||
    r.sourceUrl!==r.sourceDescriptor.url||r.sourceCrs!==r.sourceDescriptor.crs)ctx.addIssue({code:'custom',message:'Release differs from its discovered edition'});
});
export const LandVectorReleaseSchema=z.union([LandReleaseSchema,LandVectorReleaseV3Schema]);
export type LandVectorRelease=z.infer<typeof LandVectorReleaseSchema>;
export const LandCurrentReleaseSchema=z.union([LandVectorReleaseSchema,CadastralReleaseSchema]);
export function legacyLandRelease(release:LandVectorRelease){
  if(release.schemaVersion===1)return release;
  const {datasetKey:_key,sourceDescriptor:_descriptor,...value}=release;
  return LandReleaseSchema.parse({...value,schemaVersion:1});
}
