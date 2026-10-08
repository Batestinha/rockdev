import {z} from 'zod';
import {Google3DLoadAllowanceSchema} from './google-3d.js';
import {Google3DStartRequestSchema,Google3DTestRequestSchema} from './google-3d-runtime.js';

export const CESIUM_PHOTOREALISTIC_ASSET_ID=2275207;
export const Cesium3DStartRequestSchema=Google3DStartRequestSchema;
export const Cesium3DTestRequestSchema=Google3DTestRequestSchema;
export const Cesium3DConfigurationSchema=z.object({
  selectionRevision:z.number().int().positive().safe(),available:z.boolean(),
  allowance:Google3DLoadAllowanceSchema,
}).strict();
// Only the fixed Google photorealistic asset can cross this boundary. Never
// return an ion token, arbitrary asset, arbitrary resource URL, or fetch error.
export const Cesium3DEndpointSchema=z.object({
  url:z.string().max(8192).url().refine(value=>{
    const url=new URL(value);
    return url.protocol==='https:'&&url.hostname==='tile.googleapis.com'&&!url.port&&
      !url.username&&!url.password&&!url.hash&&url.pathname==='/v1/3dtiles/root.json';
  }),
  attributions:z.array(z.object({html:z.string().min(1).max(4096),showOnScreen:z.boolean()}).strict()).max(16),
}).strict();
export const Cesium3DFailureSchema=z.enum(['INVALID','NETWORK_ERROR','QUOTA_EXCEEDED','PROVIDER_DRIFT']);
export const Cesium3DAttemptSchema=z.object({
  attemptId:z.string().uuid(),accountId:z.string().uuid(),credentialVersion:z.number().int().positive().safe(),
  selectionRevision:z.number().int().positive().safe(),label:z.string().min(1).max(120),expiresAt:z.string().datetime(),
  endpoint:Cesium3DEndpointSchema.optional(),failure:Cesium3DFailureSchema.optional(),
}).strict().refine(v=>(v.endpoint!==undefined)!==(v.failure!==undefined));
export const Cesium3DObservationSchema=z.object({
  attemptId:z.string().uuid(),
  result:z.enum(['VALID','NETWORK_ERROR','BROWSER_UNSUPPORTED','UNKNOWN_ERROR','QUOTA_EXCEEDED']),
}).strict();
export type Cesium3DConfiguration=z.infer<typeof Cesium3DConfigurationSchema>;
export type Cesium3DStartRequest=z.infer<typeof Cesium3DStartRequestSchema>;
export type Cesium3DTestRequest=z.infer<typeof Cesium3DTestRequestSchema>;
export type Cesium3DAttempt=z.infer<typeof Cesium3DAttemptSchema>;
export type Cesium3DObservation=z.infer<typeof Cesium3DObservationSchema>;
export type Cesium3DEndpoint=z.infer<typeof Cesium3DEndpointSchema>;
export type Cesium3DFailure=z.infer<typeof Cesium3DFailureSchema>;
