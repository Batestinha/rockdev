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
export const providerSettings=z.object({revision:z.number().int().positive(),accounts:z.array(providerAccount),options:z.array(routingChoice),tasks:z.array(task),preferredAccountId:z.string().uuid().nullable().optional()});
export type ProviderSettings=z.infer<typeof providerSettings>;
export type ProviderAccount=z.infer<typeof providerAccount>;
