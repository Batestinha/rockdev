import {z} from 'zod';
import {IsoDateTimeSchema,Sha256Schema,UuidSchema} from './common.js';
import {DiscoveryArtifactSchema} from './rockdev-discovery-learning.js';
import {LAND_SOURCES,LandReleaseSchema,LandSourceKeySchema} from './rockdev-coordinate-context.js';

export const CADASTRAL_SOURCE={key:'dgt-cadastro',title:'DGT · Cadastro predial',edition:'cadastro',
  url:'https://ogcapi.dgterritorio.gov.pt/collections/cadastro',metadataUrl:'https://snic.dgterritorio.gov.pt/visualizadorCadastro',crs:'EPSG:4326'} as const;
export const ALL_LAND_SOURCES=[...LAND_SOURCES,CADASTRAL_SOURCE] as const;
export const LandSourceKeyV2Schema=z.union([LandSourceKeySchema,z.literal('dgt-cadastro')]);
const Bounds=z.tuple([z.number().min(-180).max(180),z.number().min(-90).max(90),z.number().min(-180).max(180),z.number().min(-90).max(90)])
  .refine(b=>b[0]<=b[2]&&b[1]<=b[3],'Invalid bounds');
export const CadastralShardSchema=z.object({artifact:DiscoveryArtifactSchema,bounds:Bounds,
  featureCount:z.number().int().positive(),partCount:z.number().int().positive()}).strict()
  .refine(s=>s.artifact.byteSize<2*1024**3,'Cadastral artifacts must be smaller than 2 GiB');
export const CadastralReleaseSchema=z.object({schemaVersion:z.literal(2),kind:z.literal('CADASTRAL'),id:UuidSchema,
  sourceKey:z.literal('dgt-cadastro'),edition:z.literal('cadastro'),sourceUrl:z.literal(CADASTRAL_SOURCE.url),sourceCrs:z.literal('EPSG:4326'),
  acquiredAt:IsoDateTimeSchema,acquisitionStartedAt:IsoDateTimeSchema,acquisitionCompletedAt:IsoDateTimeSchema,
  compilerSha256:Sha256Schema,inventorySha256:Sha256Schema,
  featureCount:z.number().int().positive(),partCount:z.number().int().positive(),
  shards:z.array(CadastralShardSchema).min(1).max(64),sourceEvidence:z.array(DiscoveryArtifactSchema).min(1).max(128),
}).strict().superRefine((r,ctx)=>{
  if(r.shards.reduce((n,s)=>n+s.featureCount,0)!==r.featureCount||r.shards.reduce((n,s)=>n+s.partCount,0)!==r.partCount)
    ctx.addIssue({code:'custom',message:'Cadastral shard inventory differs'});
  if(r.acquisitionStartedAt>r.acquisitionCompletedAt||r.acquiredAt!==r.acquisitionCompletedAt)
    ctx.addIssue({code:'custom',message:'Invalid acquisition interval'});
  if(new Set(r.shards.map(s=>s.artifact.sha256)).size!==r.shards.length)
    ctx.addIssue({code:'custom',message:'Duplicate cadastral shard'});
});
export type CadastralRelease=z.infer<typeof CadastralReleaseSchema>;
export const LandReleaseV2Schema=z.union([LandReleaseSchema,CadastralReleaseSchema]);
export const LandDatasetStatusV2Schema=z.object({schemaVersion:z.literal(2),sources:z.array(z.object({
  key:LandSourceKeyV2Schema,title:z.string(),edition:z.string(),enabled:z.boolean(),
  state:z.enum(['PENDING','BUILDING','READY','STALE','FAILED','UNCONFIGURED']),failure:z.string().nullable(),
  release:LandReleaseV2Schema.nullable(),nextRefreshAt:IsoDateTimeSchema.nullable(),
}).strict()).max(3)}).strict();
