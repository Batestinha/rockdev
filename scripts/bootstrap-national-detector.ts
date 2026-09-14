import {createHash} from 'node:crypto';
import {nationalOperatorBytes as bytes} from './lib/national-operator-inputs.js';
import {z} from 'zod';
import {NationalDetectorSourceSchema,NationalDetectorProfileSchema,NationalAcquisitionConfigurationSchema,Sha256Schema} from '@topomare/rockdev-contracts';
import {createDatabasePool} from '../services/api/src/database.js';
import {NationalDetectorService,nationalDigest,nationalUuid} from '../services/api/src/rockdev/national-detector-service.js';
import {NationalAcquisitionService} from '../services/api/src/rockdev/national-acquisition-service.js';
import {RockdevDgtAcquisitionService} from '../services/api/src/rockdev/dgt-acquisition-service.js';
import {MerginProvisioningManifestSchema} from './lib/mergin-provisioning.js';
const args=z.tuple([z.literal('--manifest'),z.string(),z.literal('--bootstrap'),z.string(),z.literal('--boundary'),z.string(),z.literal('--routes'),z.string(),z.literal('--agent-image-digest'),z.string().regex(/^sha256:[a-f0-9]{64}$/u)]).parse(process.argv.slice(2));
const manifest=MerginProvisioningManifestSchema.parse(JSON.parse((await bytes(args[1],1024**2,true)).toString('utf8')));
const actor=manifest.accounts.find(a=>a.state==='active')?.topomareUserId;if(!actor)throw new Error('bootstrap needs the existing active field operator identity');
const credential=z.object({databaseUrl:z.string().min(1).max(4096)}).strict().parse(JSON.parse((await bytes(manifest.databaseCredentialFile,8192,true)).toString('utf8')));
const bootstrap=z.object({schemaVersion:z.literal(1),source:NationalDetectorSourceSchema,profile:NationalDetectorProfileSchema,
  boundaryFile:z.literal('caop-mainland-boundary.geojson'),boundarySha256:Sha256Schema,licenseSha256:Sha256Schema,
  acquisitionConfiguration:NationalAcquisitionConfigurationSchema}).strict().parse(JSON.parse((await bytes(args[3],8*1024**2)).toString('utf8')));
const boundaryBytes=await bytes(args[5],8*1024**2);
if(createHash('sha256').update(boundaryBytes).digest('hex')!==bootstrap.boundarySha256)throw new Error('national boundary differs from the reviewed seed');
const routes=z.object({schemaVersion:z.literal(1),collectionId:z.literal('MDT-50cm'),routes:z.array(z.object({origin:z.string().url(),pathPrefix:z.string().startsWith('/')}).strict()).min(1).max(16),
  samples:z.array(z.object({longitude:z.number(),latitude:z.number(),available:z.boolean(),byteSize:z.number().int().positive().optional()}).strict()).min(1).max(30)}).strict().parse(JSON.parse((await bytes(args[7],65536)).toString('utf8')));
if(!routes.samples.some(s=>s.available))throw new Error('DGT routes require a successful bounded native-tile range preflight');
const pool=createDatabasePool(credential.databaseUrl);try {
  const dgt=new RockdevDgtAcquisitionService(pool),boundaryId=nationalUuid('national-mainland-boundary:'+bootstrap.boundarySha256);
  const existingBoundary=(await pool.query<{source_sha256:string}>('SELECT source_sha256 FROM rockdev.dgt_reviewed_mainland_boundaries WHERE id=$1',[boundaryId])).rows[0];
  if(existingBoundary&&existingBoundary.source_sha256!==bootstrap.boundarySha256)throw new Error('retained boundary checksum differs');
  if(!existingBoundary)await dgt.addMainlandBoundary(actor,{boundaryId,mutationId:boundaryId,boundary:JSON.parse(boundaryBytes.toString('utf8')),
    sourceSha256:bootstrap.boundarySha256,reviewedAt:bootstrap.source.sampleVerifiedAt},true);
  const catalog=(await pool.query<{catalog_sha256:string}>('SELECT catalog_sha256 FROM rockdev.dgt_catalog_snapshots ORDER BY observed_at DESC,submitted_at DESC,id DESC LIMIT 1')).rows[0];
  if(!catalog)throw new Error('the owning DGT agent must publish its current catalog before bootstrap');
  const policy={schemaVersion:1 as const,collectionKey:'MDT_50CM' as const,collectionId:'MDT-50cm',providerCatalogSha256:catalog.catalog_sha256,allowedAssetKeys:['data'],
    allowedOrigins:[...new Set(routes.routes.map(r=>r.origin))],allowedPathPrefixes:[...new Set(routes.routes.map(r=>r.pathPrefix))],gdalProfile:'DGT_MDT_50CM_GEOTIFF_V1' as const,
    licenseSha256:bootstrap.licenseSha256,attribution:'© Direção-Geral do Território · CC BY 4.0',agentImageDigest:args[9]};
  const policySha256=nationalDigest(policy),policyId=nationalUuid('national-dgt-policy:'+policySha256);
  await dgt.addCollectionPolicy(actor,{mutationId:policyId,policyId,policy,policySha256});
  const source=await new NationalDetectorService(pool).register(bootstrap.source,bootstrap.profile,actor);
  const acquisition=await new NationalAcquisitionService(pool).start(actor,{boundaryId,configuration:bootstrap.acquisitionConfiguration});
  // The national seed is ready before enabling new mainland work. Other territories
  // retain their own controls and unavailable fine-terrain sources remain explicit.
  await pool.query(`WITH event AS(INSERT INTO rockdev.national_processing_control_events(id,territory,actor_user_id,paused,priority)
    VALUES($2,'MAINLAND',$1,false,10) ON CONFLICT DO NOTHING RETURNING territory)
    UPDATE rockdev.national_processing_control SET paused=false,priority=10,updated_by=$1,updated_at=clock_timestamp()
    WHERE territory=(SELECT territory FROM event)`,[actor,nationalUuid('bootstrap-enable:'+acquisition.planId)]);
  console.log(JSON.stringify({boundaryId,policyId,...source,acquisition}));
}finally{await pool.end();}
