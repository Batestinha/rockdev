import {z} from 'zod';
import {Cesium3DEndpointSchema} from './cesium-3d-runtime.js';

export const Map3DProviderSchema=z.enum(['cesium-ion','google-maps']);
export type Map3DProvider=z.infer<typeof Map3DProviderSchema>;
export const MAP_3D_MONTHLY_DEFAULTS={'cesium-ion':1000,'google-maps':5000} as const;
const Count=z.number().int().nonnegative().safe();
const Instant=z.string().datetime({offset:true});
const Zone=z.string().min(1).max(100).refine(value=>{
  try{new Intl.DateTimeFormat('en',{timeZone:value});return true;}catch{return false;}
},'Use an IANA time zone');

/** Manual, accountable reconciliation. Never contains a provider credential. */
export const Map3DBaselineRequestSchema=z.object({
  requestId:z.string().uuid(),provider:Map3DProviderSchema,
  scope:z.string().trim().min(3).max(240),
  periodStart:Instant,periodEnd:Instant,timeZone:Zone,
  monthlyLimit:Count.max(1000000),reportedUsage:Count,
  reportCutoff:Instant,unreportedExternalUsage:Count,
  provenance:z.string().trim().min(10).max(2000),
  includesHistoricalRockdevUsage:z.literal(true),
}).strict();
export type Map3DBaselineRequest=z.infer<typeof Map3DBaselineRequestSchema>;
export const Map3DDevelopmentRequestSchema=z.object({
  requestId:z.string().uuid(),subjectId:z.string().uuid(),
  sessionId:z.string().uuid(),expiresAt:Instant,
  purpose:z.string().trim().min(10).max(1000),
  credentialKind:z.enum(['BROWSER_SESSION','MACHINE_DELEGATION','BEARER']),
  maximumStarts:Count.positive().max(10000),
}).strict();
export type Map3DDevelopmentRequest=z.infer<typeof Map3DDevelopmentRequestSchema>;
export const Map3DDevelopmentBindingSchema=z.object({
  sessionId:z.string().uuid(),developmentSessionId:z.string().uuid(),
}).strict();
export type Map3DDevelopmentBinding=z.infer<typeof Map3DDevelopmentBindingSchema>;
export const Map3DConfigurationRequestSchema=z.union([z.object({}).strict(),Map3DDevelopmentBindingSchema]);
export const Map3DDevelopmentStatusSchema=z.object({
  active:z.boolean(),remainingStarts:Count,expiresAt:Instant.optional(),
}).strict();
export type Map3DDevelopmentStatus=z.infer<typeof Map3DDevelopmentStatusSchema>;
export const Map3DStartRequestSchema=z.object({
  requestId:z.string().uuid(),sessionId:z.string().uuid(),provider:Map3DProviderSchema,
  selectionRevision:Count.positive(),developmentSessionId:z.string().uuid().optional(),
}).strict();
export type Map3DStartRequest=z.infer<typeof Map3DStartRequestSchema>;
export const Map3DTestRequestSchema=Map3DStartRequestSchema.extend({accountId:z.string().uuid(),credentialVersion:Count.positive()}).strict();
export type Map3DTestRequest=z.infer<typeof Map3DTestRequestSchema>;
export const Map3DStartResponseSchema=z.discriminatedUnion('provider',[
  z.object({schemaVersion:z.literal(2),provider:z.literal('cesium-ion'),requestId:z.string().uuid(),
    accountId:z.string().uuid(),credentialVersion:Count.positive(),label:z.string().min(1).max(120),
    endpoint:Cesium3DEndpointSchema,root:z.object({asset:z.object({version:z.string()}),root:z.record(z.unknown())}).passthrough(),
  }).strict(),
  z.object({schemaVersion:z.literal(2),provider:z.literal('google-maps'),requestId:z.string().uuid(),
    accountId:z.string().uuid(),credentialVersion:Count.positive(),label:z.string().min(1).max(120),
    apiKey:z.string().min(20).max(200),
  }).strict(),
]);
export type Map3DStartResponse=z.infer<typeof Map3DStartResponseSchema>;
export const Map3DBudgetStatusSchema=z.object({
  provider:Map3DProviderSchema,verified:z.boolean(),allowed:z.boolean(),
  reason:z.enum(['UNVERIFIED','MONTHLY_LIMIT','DAILY_LIMIT']).optional(),
  monthlyLimit:Count,monthlyUsed:Count,monthlyRemaining:Count,
  todayRelease:Count,carriedBalance:Count,availableToday:Count,developmentUsed:Count,
  periodStart:Instant.optional(),periodEnd:Instant.optional(),nextReleaseAt:Instant.optional(),
  timeZone:Zone.optional(),scope:z.string().optional(),reportCutoff:Instant.optional(),
}).strict();
export type Map3DBudgetStatus=z.infer<typeof Map3DBudgetStatusSchema>;
export const Map3DCredentialStateSchema=z.object({
  accountId:z.string().uuid(),credentialVersion:Count.positive(),enabled:z.boolean(),
}).strict();
export type Map3DCredentialState=z.infer<typeof Map3DCredentialStateSchema>;
export const Map3DConfigurationSchema=z.object({
  schemaVersion:z.literal(2),development:Map3DDevelopmentStatusSchema.optional(),providers:z.array(z.object({
    provider:Map3DProviderSchema,available:z.boolean(),selectionRevision:Count.positive(),
    accounts:z.array(Map3DCredentialStateSchema).max(32),budget:Map3DBudgetStatusSchema,
  }).strict()).length(2),
}).strict();
export type Map3DConfiguration=z.infer<typeof Map3DConfigurationSchema>;
