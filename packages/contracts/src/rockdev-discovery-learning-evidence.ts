import {z} from "zod";
import {IsoDateTimeSchema} from "./common.js";
import {DiscoveryLearnedKindSchema} from "./rockdev-discovery-learning.js";

export const ROCKDEV_DISCOVERY_LEARNING_EVIDENCE_V1_CONTRACT =
  "topomare.rockdev.discovery-learning-evidence.v1" as const;

export const DiscoveryLearningEvidencePartitionSchema = z.object({
  positiveObjects:z.number().int().nonnegative(),
  negativeObjects:z.number().int().nonnegative(),
  geographicAreas:z.number().int().nonnegative(),
}).strict();

const partitions = {
  TRAIN:DiscoveryLearningEvidencePartitionSchema,
  VALIDATION:DiscoveryLearningEvidencePartitionSchema,
  TEST:DiscoveryLearningEvidencePartitionSchema,
};

export const DiscoveryLearningEvidenceV1Schema = z.object({
  schemaVersion:z.literal(1),
  contract:z.literal(ROCKDEV_DISCOVERY_LEARNING_EVIDENCE_V1_CONTRACT),
  generatedAt:IsoDateTimeSchema,
  modality:z.literal("LIDAR"),
  requirements:z.object({
    positiveObjects:z.literal(50),
    negativeObjects:z.literal(50),
    trainingAreas:z.literal(3),
  }).strict(),
  classes:z.array(z.object({
    kind:DiscoveryLearnedKindSchema,
    partitions:z.object(partitions).strict(),
    ready:z.boolean(),
  }).strict()).length(DiscoveryLearnedKindSchema.options.length),
  delivery:z.object({
    APPLIED:z.number().int().nonnegative(),
    WAITING_SOURCE:z.number().int().nonnegative(),
    NEAR_CANDIDATE:z.number().int().nonnegative(),
    HELD_OUT:z.number().int().nonnegative(),
    UNUSABLE:z.number().int().nonnegative(),
  }).strict(),
}).strict();

export type DiscoveryLearningEvidenceV1=z.infer<typeof DiscoveryLearningEvidenceV1Schema>;
