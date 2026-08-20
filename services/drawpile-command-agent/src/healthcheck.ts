import { request } from "node:https";
import { z } from "zod";
import { readStablePrivateFile } from "./private-files.js";

const HealthEnvironmentSchema = z
  .object({
    ROCKDEV_DRAWPILE_AGENT_HTTPS_HOST: z.string().min(1),
    ROCKDEV_DRAWPILE_AGENT_HTTPS_PORT: z.coerce.number().int().min(1).max(65_535),
    ROCKDEV_DRAWPILE_AGENT_TLS_SERVER_NAME: z
      .string()
      .regex(/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*$/u),
    ROCKDEV_DRAWPILE_AGENT_TLS_CERTIFICATE_FILE: z.string().min(1),
  })
  .strict();

async function main(): Promise<void> {
  const environment = HealthEnvironmentSchema.parse({
    ROCKDEV_DRAWPILE_AGENT_HTTPS_HOST:
      process.env.ROCKDEV_DRAWPILE_AGENT_HTTPS_HOST,
    ROCKDEV_DRAWPILE_AGENT_HTTPS_PORT:
      process.env.ROCKDEV_DRAWPILE_AGENT_HTTPS_PORT,
    ROCKDEV_DRAWPILE_AGENT_TLS_SERVER_NAME:
      process.env.ROCKDEV_DRAWPILE_AGENT_TLS_SERVER_NAME,
    ROCKDEV_DRAWPILE_AGENT_TLS_CERTIFICATE_FILE:
      process.env.ROCKDEV_DRAWPILE_AGENT_TLS_CERTIFICATE_FILE,
  });
  const certificate = await readStablePrivateFile(
    environment.ROCKDEV_DRAWPILE_AGENT_TLS_CERTIFICATE_FILE,
    64 * 1_024,
    "health-check TLS certificate",
  );
  try {
    const body = await new Promise<Buffer>((resolve, reject) => {
      const healthRequest = request(
        {
          host: environment.ROCKDEV_DRAWPILE_AGENT_HTTPS_HOST,
          port: environment.ROCKDEV_DRAWPILE_AGENT_HTTPS_PORT,
          path: "/healthz",
          method: "GET",
          ca: certificate,
          servername: environment.ROCKDEV_DRAWPILE_AGENT_TLS_SERVER_NAME,
          minVersion: "TLSv1.3",
          timeout: 2_000,
          agent: false,
          headers: { accept: "application/json", connection: "close" },
        },
        (response) => {
          if (response.statusCode !== 200) {
            response.resume();
            reject(new Error("health endpoint is unavailable"));
            return;
          }
          const chunks: Buffer[] = [];
          let total = 0;
          response.on("data", (chunk: Buffer) => {
            total += chunk.length;
            if (total > 1_024) {
              response.destroy();
              reject(new Error("health response is too large"));
              return;
            }
            chunks.push(Buffer.from(chunk));
          });
          response.once("end", () => resolve(Buffer.concat(chunks, total)));
          response.once("error", reject);
        },
      );
      healthRequest.once("timeout", () => healthRequest.destroy());
      healthRequest.once("error", reject);
      healthRequest.end();
    });
    if (
      body.toString("utf8") !==
      '{"status":"ready","serverCapability":"topomare-durable-sync-v1"}'
    ) {
      throw new Error("health response contract differs");
    }
  } finally {
    certificate.fill(0);
  }
}

main().catch(() => {
  process.exitCode = 1;
});
