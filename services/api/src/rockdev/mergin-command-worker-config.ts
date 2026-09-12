import { isAbsolute } from "node:path";
import { z } from "zod";
import {
  ROCKDEV_COMMAND_INTAKE_CLIENT_ID,
  ROCKDEV_COMMAND_PUBLISHER_CLIENT_ID,
  RockdbServiceOriginSchema,
} from "@topomare/rockdev-contracts";
import { readPlatformClientSecret } from "../config.js";
import { HttpPlatformPlaceCommandAuthority } from "../platform-place-command-authority-provider.js";
import { PlatformClientCredentialsTokenProvider } from "../platform-service-token-provider.js";

/** Each worker receives only its own command service identity and secret file. */
export async function loadMerginCommandWorkerAuthority(
  stage: "PUBLICATION" | "RECONCILIATION",
  environment: NodeJS.ProcessEnv = process.env,
) {
  const enabled = z.enum(["true", "false"]).parse(environment.ROCKDEV_MERGIN_PLACE_COMMANDS_ENABLED ?? "false");
  if (enabled === "false") return null;
  const config = z.object({
    origin: RockdbServiceOriginSchema,
    issuer: z.string().url(),
    clientId: z.literal(stage === "PUBLICATION" ? ROCKDEV_COMMAND_PUBLISHER_CLIENT_ID : ROCKDEV_COMMAND_INTAKE_CLIENT_ID),
    secretFile: z.string().min(1).refine(isAbsolute),
    timeoutMs: z.coerce.number().int().min(250).max(10000).default(5000),
  }).strict().parse({
    origin: environment.ROCKDEV_MERGIN_COMMAND_PLATFORM_ORIGIN,
    issuer: environment.ROCKDEV_MERGIN_COMMAND_PLATFORM_OIDC_ISSUER,
    clientId: environment.ROCKDEV_MERGIN_COMMAND_PLATFORM_CLIENT_ID,
    secretFile: environment.ROCKDEV_MERGIN_COMMAND_PLATFORM_CLIENT_SECRET_FILE,
    timeoutMs: environment.ROCKDEV_MERGIN_COMMAND_REQUEST_TIMEOUT_MS,
  });
  // Validate the private file before readiness, and reread it on token refresh for rotation.
  await readPlatformClientSecret(config.secretFile);
  const tokens = new PlatformClientCredentialsTokenProvider({
    issuer: config.issuer,
    clientId: config.clientId,
    readClientSecret: () => readPlatformClientSecret(config.secretFile),
    timeoutMs: config.timeoutMs,
  });
  return new HttpPlatformPlaceCommandAuthority({
    origin: config.origin,
    stage,
    tokenProvider: () => tokens.token(),
    timeoutMs: config.timeoutMs,
  });
}
