import type {PoolClient} from 'pg';
import {ImageryOverviewPayloadSchema,ImageryOverviewReceiptSchema,assertImageryOverviewParent,
  IMAGERY_OVERVIEW_DERIVATION,MapPublicationReceiptSchema,type ImageryOverviewPayload} from '@topomare/rockdev-contracts';
import {PublishedRasterReader} from '@topomare/rockdev-map-delivery';
import {DiscoveryArtifactStore} from './discovery-artifact-store.js';
import {discoveryDigest,discoveryFail,discoveryUuid,type DiscoveryDatabase} from './discovery-support.js';

const missing=`FROM rockdev.discovery_map_publications p JOIN rockdev.discovery_jobs parent ON parent.id=p.job_id
 CROSS JOIN LATERAL jsonb_array_elements(p.receipt->'products') product
 WHERE p.modality='VISUAL' AND p.receipt->>'status'='COMPLETED' AND product->>'kind'='IMAGERY'
   AND (product->>'minimumZoom')::int>0
   AND NOT EXISTS(SELECT 1 FROM rockdev.discovery_jobs j WHERE j.kind='PUBLISH_IMAGERY_OVERVIEW'
     AND j.payload->>'publicationRevision'=p.revision::text)`;
export async function pendingImageryOverviews(db:DiscoveryDatabase){
  return Boolean((await db.query(`SELECT 1 ${missing} LIMIT 1`)).rowCount);
}
export async function queueImageryOverviews(c:PoolClient){
  await c.query("SELECT pg_advisory_xact_lock(hashtextextended('rockdev:imagery-overviews',0))");
  const rows=(await c.query(`SELECT p.revision::text,p.receipt,parent.territory ${missing} ORDER BY p.revision LIMIT 16`)).rows;
  for(const row of rows){
    const receipt=MapPublicationReceiptSchema.parse(row.receipt),product=receipt.products.find(p=>p.kind==='IMAGERY')!;
    const payload=ImageryOverviewPayloadSchema.parse({derivation:IMAGERY_OVERVIEW_DERIVATION,publicationRevision:row.revision,
      sourceSha256:receipt.sourceSha256,input:product.display,minimumSourceZoom:product.minimumZoom,maximumSourceZoom:product.maximumZoom});
    const sha=discoveryDigest({kind:'PUBLISH_IMAGERY_OVERVIEW',payload});
    await c.query(`INSERT INTO rockdev.discovery_jobs(id,job_key,kind,payload,work_sha256,territory,priority)
      VALUES($1,$2,'PUBLISH_IMAGERY_OVERVIEW',$3,$2,$4,0) ON CONFLICT DO NOTHING`,[discoveryUuid(sha),sha,payload,row.territory]);
  }
}
export async function publishImageryOverview(c:PoolClient,jobId:string,payload:ImageryOverviewPayload,raw:unknown){
  const receipt=ImageryOverviewReceiptSchema.parse(raw);
  if(discoveryDigest(receipt.input)!==discoveryDigest(payload))discoveryFail('imagery_overview_binding','Overview differs from its issued display publication');
  const parent=(await c.query('SELECT receipt FROM rockdev.discovery_map_publications WHERE revision=$1',[payload.publicationRevision])).rows[0];
  assertImageryOverviewParent(payload,payload.publicationRevision,parent?.receipt);
  const store=new DiscoveryArtifactStore();
  await store.verify(receipt.display);
  await new PublishedRasterReader(a=>store.path(a)).verifyImageryOverview(receipt);
  await c.query(`INSERT INTO rockdev.imagery_overview_publications(parent_revision,job_id,receipt) VALUES($1,$2,$3)`,
    [payload.publicationRevision,jobId,receipt]);
}
