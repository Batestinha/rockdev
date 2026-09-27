import {z} from "zod";
import {UuidSchema} from "./common.js";

export const ROCKDEV_OFFLINE_PERMIT_V1_CONTRACT="topomare.platform.rockdev-offline-permit.v1" as const;
export const ROCKDEV_OFFLINE_PERMIT_ENROLL_PATH="/v1/rockdev/offline/devices/enroll" as const;
export const ROCKDEV_OFFLINE_PERMIT_LIFETIME_SECONDS=30*24*60*60;
export const RockdevOfflinePermitPermissionV1Schema=z.enum([
  "rockdev.view","rockdev.location.create","rockdev.location.transition","rockdev.curate",
  "rockdev.boulder.add","rockdev.photo.add","rockdev.topo.draw",
]);
export const RockdevOfflinePermitEnrollmentRequestV1Schema=z.object({
  schemaVersion:z.literal(1),contract:z.literal(ROCKDEV_OFFLINE_PERMIT_V1_CONTRACT),deviceId:UuidSchema,
}).strict();
export const RockdevOfflinePermitClaimsV1Schema=z.object({
  schemaVersion:z.literal(1),contract:z.literal(ROCKDEV_OFFLINE_PERMIT_V1_CONTRACT),
  iss:z.literal("topomare-platform"),aud:z.literal("rockdev-offline-field"),
  sub:UuidSchema,deviceId:UuidSchema,permitId:UuidSchema,applicationKey:z.literal("rockdev"),
  permissions:z.array(RockdevOfflinePermitPermissionV1Schema).min(1).max(7),
  iat:z.number().int().nonnegative().safe(),exp:z.number().int().positive().safe(),
}).strict().refine(claims=>claims.exp-claims.iat===ROCKDEV_OFFLINE_PERMIT_LIFETIME_SECONDS,
  "Offline permit lifetime must be exactly 30 days");
export type RockdevOfflinePermitClaimsV1=z.infer<typeof RockdevOfflinePermitClaimsV1Schema>;
export const RockdevOfflinePermitPublicKeyV1Schema=z.object({
  kty:z.literal("OKP"),crv:z.literal("Ed25519"),x:z.string().regex(/^[A-Za-z0-9_-]{43}$/u),
}).strict();
export const RockdevOfflinePermitEnrollmentResponseV1Schema=z.object({
  schemaVersion:z.literal(1),contract:z.literal(ROCKDEV_OFFLINE_PERMIT_V1_CONTRACT),
  token:z.string().min(100).max(4096),keyId:z.string().min(1).max(120),
  publicKey:RockdevOfflinePermitPublicKeyV1Schema,
}).strict();
export type RockdevOfflinePermitEnrollmentResponseV1=z.infer<typeof RockdevOfflinePermitEnrollmentResponseV1Schema>;
