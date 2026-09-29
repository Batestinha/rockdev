import {z} from 'zod';
import {IsoDateTimeSchema,Sha256Schema,UuidSchema} from './common.js';
import {DiscoveryArtifactSchema} from './rockdev-discovery-learning.js';
import {LnegScaleSchema} from './lneg-coverage.js';
import {ROCK_TYPE_TAXONOMY_VERSION} from './rockdev-rock-types.js';

export const GeologyDataReleaseSchema=z.object({schemaVersion:z.literal(1),
  contract:z.literal('topomare.rockdev.geology-data-release.v1'),id:UuidSchema,manifestSha256:Sha256Schema,
  createdAt:IsoDateTimeSchema,observedAt:IsoDateTimeSchema,sourceDigest:Sha256Schema,
  taxonomyVersion:z.literal(ROCK_TYPE_TAXONOMY_VERSION),minimumZoom:z.literal(8),maximumZoom:z.literal(15),
  bounds:z.tuple([z.number().min(-180),z.number().min(-85),z.number().max(180),z.number().max(85)]),
  collections:z.array(z.object({collectionId:z.string().min(1).max(120),scale:LnegScaleSchema,
    unitCount:z.number().int().positive().max(200000),metadataSha256:Sha256Schema}).strict()).length(3),
  unitCount:z.number().int().positive().max(600000),tileCount:z.number().int().positive().max(2000000),
  coverageCellCount:z.number().int().positive().max(100000),coverageDigest:Sha256Schema,
  compilerSha256:Sha256Schema,
  artifact:DiscoveryArtifactSchema.extend({mediaType:z.literal('application/vnd.sqlite3')}).strict(),
  sourceEvidence:DiscoveryArtifactSchema.extend({mediaType:z.literal('application/gzip')}).strict(),
}).strict().superRefine((value,context)=>{
  if(new Set(value.collections.map(item=>item.scale)).size!==3||
    value.collections.reduce((sum,item)=>sum+item.unitCount,0)!==value.unitCount||
    value.bounds[0]>=value.bounds[2]||value.bounds[1]>=value.bounds[3])
    context.addIssue({code:'custom',message:'Geology data inventory or extent is incomplete'});
});
export type GeologyDataRelease=z.infer<typeof GeologyDataReleaseSchema>;
