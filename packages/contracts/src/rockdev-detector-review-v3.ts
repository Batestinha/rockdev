import { z } from "zod";
import { IsoDateTimeSchema, UuidSchema } from "./common.js";
import { RockdevPlatformUserActorSchema } from "./rockdev-actor.js";
import { RockdevDetectorGpsObservationSchema } from "./rockdev-detector.js";

export const ROCKDEV_DETECTOR_REVIEW_V3_CONTRACT = "topomare.rockdev.detector-review.v3" as const;
const Base = { schemaVersion: z.literal(3), candidateId: UuidSchema, visibleExperimentId: UuidSchema.optional() };

/** Current positive field reviews carry no numeric potential. Historic V2 stays separate. */
export const RockdevDetectorCandidateReviewV3RequestSchema = z.discriminatedUnion("label", [
  z.object({ ...Base, label: z.literal("UNSURE") }).strict(),
  z.object({ ...Base, label: z.literal("POSITIVE"), evidenceId: UuidSchema,
    observation: RockdevDetectorGpsObservationSchema, note: z.string().trim().max(2_000).optional() }).strict(),
  z.object({ ...Base, label: z.literal("NEGATIVE"), evidenceId: UuidSchema,
    observation: RockdevDetectorGpsObservationSchema, note: z.string().trim().min(1).max(2_000) }).strict(),
]);
export type RockdevDetectorCandidateReviewV3Request = z.infer<typeof RockdevDetectorCandidateReviewV3RequestSchema>;

export const RockdevDetectorCandidateReviewV3ResponseSchema = z.object({
  schemaVersion: z.literal(3), contract: z.literal(ROCKDEV_DETECTOR_REVIEW_V3_CONTRACT),
  reviewPolicyVersion: z.literal(2), candidateId: UuidSchema, actor: RockdevPlatformUserActorSchema,
  label: z.enum(["POSITIVE", "NEGATIVE", "UNSURE"]), resolved: z.boolean(),
  placeId: UuidSchema.optional(), boulderId: UuidSchema.optional(),
  reviewedAt: IsoDateTimeSchema, replayed: z.boolean(),
}).strict().superRefine((response, context) => {
  if ((response.placeId !== undefined) !== (response.boulderId !== undefined) ||
      ((response.placeId !== undefined) !== (response.label === "POSITIVE" && response.resolved))) {
    context.addIssue({ code: z.ZodIssueCode.custom, message: "only a resolved positive review binds a Sector and Boulder" });
  }
  if (response.label === "UNSURE" && response.resolved) {
    context.addIssue({ code: z.ZodIssueCode.custom, message: "an unsure field review cannot resolve a candidate" });
  }
});
export type RockdevDetectorCandidateReviewV3Response = z.infer<typeof RockdevDetectorCandidateReviewV3ResponseSchema>;

/** National review records a field label. Place creation remains an explicit separate action. */
export const RockdevDetectorCandidateReviewV4ResponseSchema = z.object({
  schemaVersion:z.literal(4),contract:z.literal("topomare.rockdev.detector-review.v4"),reviewPolicyVersion:z.literal(2),
  candidateId:UuidSchema,actor:RockdevPlatformUserActorSchema,label:z.enum(["POSITIVE","NEGATIVE","UNSURE"]),
  resolved:z.boolean(),reviewedAt:IsoDateTimeSchema,replayed:z.boolean(),
}).strict().refine(r=>r.resolved===(r.label!=="UNSURE"),"only a decisive field label resolves a candidate");
