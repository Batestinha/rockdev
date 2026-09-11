import { z } from "zod";
import { UuidSchema } from "./common.js";

export const ROCKDEV_ACTOR_V1_CONTRACT = "topomare.rockdev.actor.v1" as const;

/** Attribution supplied by the authenticated boundary, never by a mutation body. */
export const RockdevPlatformUserActorSchema = z.object({
  kind: z.literal("PLATFORM_USER"),
  subject: UuidSchema,
}).strict();
export const RockdevServiceActorSchema = z.object({
  kind: z.literal("SERVICE"),
  name: z.string().regex(/^[a-z][a-z0-9._-]{0,254}$/u),
}).strict();
export const RockdevActorSchema = z.discriminatedUnion("kind", [
  RockdevPlatformUserActorSchema,
  RockdevServiceActorSchema,
]);
export type RockdevActor = z.infer<typeof RockdevActorSchema>;
