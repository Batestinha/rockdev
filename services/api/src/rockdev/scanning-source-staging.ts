import {createHash} from 'node:crypto';
import {canonicalJson,ScanningSourceImportFeatureSchema} from '@topomare/rockdev-contracts';
import type {DatabasePool} from '../database.js';
import {discoveryFail,discoveryTransaction,type DiscoveryDatabase} from './discovery-support.js';

type Claim={snapshotId:string;claimToken:string};
/** Only a current worker can stage pages. No incomplete geometry is visible to
 * readers; ordinals bind the completion digest to the exact acquired stream. */
export function scanningSourceSink(pool:DatabasePool,claim:Claim){
  let ordinal=0;
  return async(raw:unknown[])=>{
    const features=raw.map(value=>ScanningSourceImportFeatureSchema.parse(value));
    if(Buffer.byteLength(JSON.stringify(features))>32*1024**2||ordinal+features.length>100_000)
      discoveryFail('scanning_source_staging_bound','Source page exceeds its staging budget');
    await discoveryTransaction(pool,async db=>{
      const current=await db.query(`SELECT 1 FROM rockdev.scanning_source_snapshots WHERE id=$1
        AND state='PENDING' AND claim_token=$2 AND claim_until>clock_timestamp() FOR UPDATE`,[claim.snapshotId,claim.claimToken]);
      if(!current.rowCount)discoveryFail('scanning_source_claim_conflict','Source acquisition claim expired');
      await db.query(`INSERT INTO rockdev.scanning_source_staged_features(snapshot_id,claim_token,feature_key,ordinal,packet)
        SELECT $1,$2,item->>'id',$3+position::int-1,item FROM jsonb_array_elements($4::jsonb) WITH ORDINALITY AS page(item,position)`,
        [claim.snapshotId,claim.claimToken,ordinal,JSON.stringify(features)]);
    });
    ordinal+=features.length;
  };
}
export async function verifyStagedSource(db:DiscoveryDatabase,claim:Claim,expected:{featureCount:number;normalizedSha256:string}){
  const hash=createHash('sha256');let count=0;
  for(;;){
    const rows=(await db.query<{ordinal:number;packet:unknown}>(`SELECT ordinal,packet FROM rockdev.scanning_source_staged_features
      WHERE snapshot_id=$1 AND claim_token=$2 AND ordinal>=$3 ORDER BY ordinal LIMIT 100`,[claim.snapshotId,claim.claimToken,count])).rows;
    if(!rows.length)break;
    for(const row of rows){
      if(row.ordinal!==count||count>=100_000)discoveryFail('scanning_source_staging_incomplete','Source staging has a missing page');
      hash.update(canonicalJson(ScanningSourceImportFeatureSchema.parse(row.packet))+'\n');count++;
    }
  }
  if(count!==expected.featureCount||hash.digest('hex')!==expected.normalizedSha256)
    discoveryFail('scanning_source_staging_incomplete','Source staging does not match its acquisition receipt');
}
