import {z} from 'zod';
export const providerBudget=z.object({currency:z.literal('USD'),monthlyLimit:z.number(),spent:z.number(),reserved:z.number(),remaining:z.number(),resetAt:z.string(),unknownCalls:z.number(),accountingReady:z.boolean()});
export const providerAccount=z.object({id:z.string().uuid(),name:z.string(),provider:z.string(),accessType:z.enum(['subscription','api']),state:z.string(),enabled:z.boolean().optional(),
  connectionState:z.string().optional(),identity:z.object({email:z.string().nullable(),plan:z.string().nullable()}).optional(),budget:providerBudget.nullable().optional(),
  cooldown:z.object({reason:z.string(),seconds:z.number()}).nullable().optional()});
export const routingChoice=z.object({id:z.string(),model:z.string(),provider:z.string(),accessType:z.string(),host:z.string().nullable(),
  preferences:z.array(z.string()),reasoning:z.array(z.string()),reasoningSettings:z.record(z.union([z.string(),z.number(),z.boolean()])).optional(),
  roster:z.object({family:z.string().nullable(),generation:z.array(z.number()).nullable(),modelClass:z.string(),releaseChannel:z.string(),releasedAt:z.union([z.string(),z.number()]).nullable(),firstSeenAt:z.string().nullable(),provenance:z.string()}).optional()});
export const adaptive=z.object({enabled:z.boolean(),discoverModels:z.boolean(),explorationEvery:z.number(),maxDailyExplorations:z.number(),minIndependentCases:z.number(),minSources:z.number(),halfLifeDays:z.number()});
const task=z.object({task:z.string(),primary:z.array(z.string()),backups:z.array(z.string()),adaptive:adaptive.optional(),profiles:z.array(z.object({profile:z.enum(['routine','reasoning']),revision:z.number(),
  models:z.array(z.object({choiceId:z.string(),cases:z.number(),sources:z.number(),qualified:z.boolean(),passed:z.number(),failed:z.number()}))})).optional()});
export const nativeClientStatusSchema=z.object({
  state:z.enum(['unknown','no_change','current','candidate_required','qualifying','activating','blocked','frozen']),
  checkedAt:z.string().datetime({offset:true}).nullable(),reason:z.string().regex(/^[a-z0-9_;:-]{1,240}$/),
  signals:z.array(z.object({provider:z.enum(['openai','anthropic','google','xai']),
    role:z.enum(['host','engine','auto_patch','source','pipeline']),code:z.string().regex(/^[A-Za-z0-9_-]{1,80}$/),
    model:z.string().regex(/^[A-Za-z0-9._:/-]{1,160}$/).optional()})).max(512),
  catalogStatus:z.object({registeredAccounts:z.number().int().min(0).max(32),disabledAccounts:z.number().int().min(0).max(32),
    engineObserved:z.number().int().min(0).max(32),engineAliasesOnly:z.number().int().min(0).max(32),
    engineUnavailable:z.number().int().min(0).max(32),observedAt:z.string().datetime({offset:true})}).nullable()
});
export const providerSettings=z.object({revision:z.number().int().positive(),accounts:z.array(providerAccount),options:z.array(routingChoice),tasks:z.array(task),preferredAccountId:z.string().uuid().nullable().optional(),nativeClientStatus:nativeClientStatusSchema.optional()});
export type ProviderSettings=z.infer<typeof providerSettings>;
export type ProviderAccount=z.infer<typeof providerAccount>;
