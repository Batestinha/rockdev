import {z} from 'zod';
import {Sha256Schema} from './common.js';
import {ORTHOPHOTO_SELECTION_POLICY} from './national-geography.js';
import {MapLayerSourceSchema,MapPublicationReceiptSchema} from './rockdev-map-layers.js';
import {PublishedImageryOverviewSchema,assertImageryOverviewParent} from './rockdev-imagery-overviews.js';

export const NationalPackPresentationSchema=z.object({basemap:z.enum(['TOPOGRAPHIC','PLAIN']),
  imageryPolicy:z.literal(ORTHOPHOTO_SELECTION_POLICY),localPublicationRevision:z.string().regex(/^[0-9]{1,18}$/u)}).strict();
export const FrozenImageryPublicationSchema=z.object({revision:z.string().regex(/^[0-9]{1,18}$/u),source:MapLayerSourceSchema,
  receipt:MapPublicationReceiptSchema,overview:PublishedImageryOverviewSchema.optional(),offlineAllowed:z.literal(true),redistributionAllowed:z.literal(true)}).strict().superRefine((p,ctx)=>{
  if(p.receipt.status!=='COMPLETED'||p.receipt.modality!=='VISUAL'||p.receipt.sourceSha256!==p.source.sourceSha256||
    !p.receipt.products.some(product=>product.kind==='IMAGERY')||!redistributableImageryLicense(p.source.license))
    ctx.addIssue({code:'custom',message:'Offline imagery requires a completed RGB publication with verified redistribution rights'});
  if(p.overview){try{assertImageryOverviewParent(p.overview.receipt.input,p.revision,p.receipt);}
    catch{ctx.addIssue({code:'custom',message:'Offline overview must bind its original RGB publication'});}}
});
export const FrozenPackImagerySchema=z.object({policy:z.literal(ORTHOPHOTO_SELECTION_POLICY),
  localPublicationRevision:z.string().regex(/^[0-9]{1,18}$/u),publications:z.array(FrozenImageryPublicationSchema).max(500)}).strict().superRefine((p,ctx)=>{
  if(new Set(p.publications.map(p=>p.revision)).size!==p.publications.length||
    p.publications.some(publication=>BigInt(publication.revision)>BigInt(p.localPublicationRevision)||
      (publication.overview&&BigInt(publication.overview.revision)>BigInt(p.localPublicationRevision))))
    ctx.addIssue({code:'custom',message:'Local imagery must bind unique publications at or before the frozen revision'});
});
export type FrozenPackImagery=z.infer<typeof FrozenPackImagerySchema>;
export const ResolvedImagerySourceSchema=z.object({sourceId:z.string().min(1).max(200),sourceVersion:z.string().min(1).max(200),
  origin:z.enum(['CATALOG','PUBLISHED_LOCAL'])}).strict();
export type ResolvedImagerySource=z.infer<typeof ResolvedImagerySourceSchema>;
export const PackImageryProvenanceSchema=z.object({schemaVersion:z.literal(1),contract:z.literal('topomare.rockdev.pack-imagery-provenance.v1'),
  policy:z.literal(ORTHOPHOTO_SELECTION_POLICY),localPublicationRevision:z.string().regex(/^[0-9]{1,18}$/u),
  sourceBindingSha256:Sha256Schema,tiles:z.array(z.object({
    coordinate:z.tuple([z.number().int().min(0).max(19),z.number().int().nonnegative(),z.number().int().nonnegative()]),
    sha256:Sha256Schema,sources:z.array(ResolvedImagerySourceSchema).max(160),
  }).strict()).min(1).max(20_000)}).strict().superRefine((p,ctx)=>{
  if(new Set(p.tiles.map(t=>t.coordinate.join('/'))).size!==p.tiles.length||p.tiles.some(({coordinate:[z,x,y]})=>x>=2**z||y>=2**z))
    ctx.addIssue({code:'custom',message:'Imagery provenance requires unique, valid XYZ tiles'});
});
/** Deliberately narrow SPDX-equivalent allowlist. Analysis permission alone
 * cannot authorize redistributing a retained image in a downloadable pack. */
export function redistributableImageryLicense(license:string):boolean {
  return ['CC-BY-4.0','CC0-1.0'].includes(license.trim().toUpperCase().replaceAll(' ','-'));
}
