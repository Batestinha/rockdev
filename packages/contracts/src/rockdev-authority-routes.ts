import {z} from 'zod';
import {IsoDateTimeSchema,Sha256Schema} from './common.js';
const CredentialFreeHttpsUrlSchema=z.string().url().refine(value=>{try{const u=new URL(value);return u.protocol==='https:'&&!u.username&&!u.password&&!u.hash;}catch{return false;}},'Credential-free HTTPS URL required');
export const AUTHORITY_ROUTE_CONTRACT='topomare.rockdev.authority-routes.v1';
export const AuthorityRoutePropertiesSchema=z.object({
  routeId:z.string().min(3).max(240),sourceId:z.string().regex(/^authority-routes-[a-z0-9-]+$/),
  authority:z.string().min(1).max(200),name:z.string().min(1).max(500),reference:z.string().max(120).nullable(),
  evidenceUrl:CredentialFreeHttpsUrlSchema,checkedAt:IsoDateTimeSchema,publishedAt:IsoDateTimeSchema.nullable(),
  homologation:z.object({reportedBy:z.string().min(1).max(200),evidenceUrl:CredentialFreeHttpsUrlSchema}).strict().nullable(),
  attribution:z.string().max(1000),reuseTerms:z.string().max(2000),snapshotSha256:Sha256Schema,
}).strict();
export type AuthorityRouteProperties=z.infer<typeof AuthorityRoutePropertiesSchema>;
export const AuthorityRouteSnapshotSchema=z.object({contract:z.literal(AUTHORITY_ROUTE_CONTRACT),
  authority:z.string().min(1).max(200),sourceKey:z.enum(['icnf','mirandela','cantanhede']),
  evidenceUrl:CredentialFreeHttpsUrlSchema,checkedAt:IsoDateTimeSchema,publishedAt:IsoDateTimeSchema.nullable(),
  featureCount:z.number().int().positive().max(5000),snapshotSha256:Sha256Schema,
  reuseTerms:z.string().max(2000),evidence:z.object({url:CredentialFreeHttpsUrlSchema,sha256:Sha256Schema,byteSize:z.number().int().positive().max(256*1024**2)}).strict(),
}).strict();
export type AuthorityRouteSnapshot=z.infer<typeof AuthorityRouteSnapshotSchema>;
