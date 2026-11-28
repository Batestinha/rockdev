import {z} from 'zod';
export const providerAccount=z.object({id:z.string().uuid(),name:z.string(),provider:z.string(),accessType:z.enum(['subscription','api']),state:z.string(),enabled:z.boolean().optional()});
export const routingChoice=z.object({id:z.string(),model:z.string(),provider:z.string(),accessType:z.string(),host:z.string().nullable(),
  preferences:z.array(z.string()),reasoning:z.array(z.string()),reasoningSettings:z.record(z.union([z.string(),z.number(),z.boolean()])).optional()});
export const adaptive=z.object({enabled:z.boolean(),discoverModels:z.boolean(),explorationEvery:z.number(),maxDailyExplorations:z.number(),minIndependentCases:z.number(),minSources:z.number(),halfLifeDays:z.number()});
const task=z.object({task:z.string(),primary:z.array(z.string()),backups:z.array(z.string()),adaptive:adaptive.optional()});
export const providerSettings=z.object({revision:z.number().int().positive(),accounts:z.array(providerAccount),options:z.array(routingChoice),tasks:z.array(task),preferredAccountId:z.string().uuid().nullable().optional()});
export type ProviderSettings=z.infer<typeof providerSettings>;
export type ProviderAccount=z.infer<typeof providerAccount>;
