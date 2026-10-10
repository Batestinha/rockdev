import {z} from 'zod';
import {Sha256Schema} from './common.js';
import {DiscoveryArtifactSchema,DiscoveryResourceUsageSchema} from './rockdev-discovery-learning.js';
import {MapPublicationReceiptSchema} from './rockdev-map-layers.js';

export const IMAGERY_OVERVIEW_DERIVATION='PUBLISHED_RGB_OVERVIEW_V1' as const;
const revision=z.string().regex(/^[0-9]{1,18}$/u);
export const ImageryOverviewPayloadSchema=z.object({derivation:z.literal(IMAGERY_OVERVIEW_DERIVATION),
  publicationRevision:revision,sourceSha256:Sha256Schema,input:DiscoveryArtifactSchema,
  minimumSourceZoom:z.number().int().min(1).max(19),maximumSourceZoom:z.number().int().min(1).max(19),
}).strict().refine(p=>p.minimumSourceZoom<=p.maximumSourceZoom&&p.input.mediaType==='application/vnd.pmtiles',
  'Overviews require an existing display archive, never a source raster');
export const ImageryOverviewReceiptSchema=z.object({schemaVersion:z.literal(1),
  contract:z.literal('topomare.rockdev.imagery-overview.v1'),status:z.literal('COMPLETED'),
  input:ImageryOverviewPayloadSchema,display:DiscoveryArtifactSchema,
  minimumZoom:z.literal(0),maximumZoom:z.number().int().min(0).max(18),
  tileCount:z.number().int().min(1).max(5000),
  imageDigest:z.string().regex(/^sha256:[a-f0-9]{64}$/u),resources:DiscoveryResourceUsageSchema,
}).strict().refine(r=>r.maximumZoom===r.input.minimumSourceZoom-1&&r.display.mediaType==='application/vnd.pmtiles'&&
  r.display.sha256!==r.input.input.sha256,'Overview must be a separate lower-zoom display product');
export const PublishedImageryOverviewSchema=z.object({revision,receipt:ImageryOverviewReceiptSchema}).strict();
export type ImageryOverviewPayload=z.infer<typeof ImageryOverviewPayloadSchema>;
export type ImageryOverviewReceipt=z.infer<typeof ImageryOverviewReceiptSchema>;
export type PublishedImageryOverview=z.infer<typeof PublishedImageryOverviewSchema>;
export function assertImageryOverviewParent(raw:unknown,parentRevision:string,parentRaw:unknown):ImageryOverviewPayload {
  const input=ImageryOverviewPayloadSchema.parse(raw),parent=MapPublicationReceiptSchema.parse(parentRaw);
  const product=parent.products.find(p=>p.kind==='IMAGERY');
  if(parent.status!=='COMPLETED'||parent.modality!=='VISUAL'||!product||input.publicationRevision!==parentRevision||
    input.sourceSha256!==parent.sourceSha256||input.minimumSourceZoom!==product.minimumZoom||
    input.maximumSourceZoom!==product.maximumZoom||input.input.sha256!==product.display.sha256||
    input.input.key!==product.display.key||input.input.byteSize!==product.display.byteSize||input.input.mediaType!==product.display.mediaType)
    throw Error('Imagery overview does not bind its completed RGB publication');
  return input;
}
