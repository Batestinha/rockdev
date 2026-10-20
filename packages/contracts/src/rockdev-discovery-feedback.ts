import {z} from 'zod';

export const DiscoveryFeedbackPolicySchema=z.object({
  manualMatchDistanceMetres:z.number().min(0).max(100),
  rockfallSpacingMetres:z.number().min(5).max(1000),
  rockfallDirectExclusionMetres:z.number().min(0).max(1000),
  rockfallFeedbackRadiusMetres:z.number().min(5).max(1000),
  trainingCooldownMinutes:z.number().int().min(1).max(10080),
  /** Score added to a search area for each boulder people found inside it. */
  areaFindIncrement:z.number().min(0).max(.2).default(.04),
  areaFindCap:z.number().min(0).max(.5).default(.2),
}).strict();
export type DiscoveryFeedbackPolicy=z.infer<typeof DiscoveryFeedbackPolicySchema>;
export const DiscoveryFeedbackSettingsSchema=z.object({revision:z.number().int().positive(),policy:DiscoveryFeedbackPolicySchema,
  feedback:z.record(z.string(),z.number().int().nonnegative()),
}).strict();
export const DiscoveryFeedbackSettingsRequestSchema=z.object({expectedRevision:z.number().int().positive(),policy:DiscoveryFeedbackPolicySchema}).strict();
export const DiscoveryRockfallFeedbackSchema=z.object({
  radiusMetres:z.number().positive(),boulderCount:z.number().int().nonnegative(),
  scoreContribution:z.number().min(0).max(.5),
}).strict();
/** Boulders found inside a search area: its footprint, or a legacy rockfall radius. */
export const DiscoveryAreaFeedbackSchema=z.object({
  geometryBasis:z.enum(['FOOTPRINT','RADIUS']),radiusMetres:z.number().positive().optional(),
  boulderCount:z.number().int().nonnegative(),scoreContribution:z.number().min(0).max(.5),
}).strict();
export type DiscoveryAreaFeedback=z.infer<typeof DiscoveryAreaFeedbackSchema>;
