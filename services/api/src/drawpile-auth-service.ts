import { createHash, createPrivateKey, createPublicKey, sign, type KeyObject } from "node:crypto";
import {
  canonicalJson,
  DrawpileExternalAuthContractSchema,
  DrawpileExternalAuthRequestSchema,
  DrawpileGroupSchema,
  DrawpileIdentityResponseSchema,
  RockdevDrawpileIdentityProvisionResponseSchema,
  DrawpileKeyIdSchema,
  UuidSchema,
  type DrawpileExternalAuthContract,
  type DrawpileExternalAuthRequest,
  type DrawpileExternalAuthResponse,
  type DrawpileIdentityResponse,
  type RockdevDrawpileIdentityProvisionResponse,
} from "@topomare/rockdev-contracts";
import type { PoolClient } from "pg";
import type { DatabasePool } from "./database.js";

export { DrawpileExternalAuthRequestSchema };
export type { DrawpileExternalAuthRequest, DrawpileExternalAuthResponse };

export class DrawpileExternalAuthError extends Error {
  constructor(
    readonly code: "invalid_request" | "access_denied" | "signing_failed",
    message: string,
  ) {
    super(message);
  }
}

export class DrawpileTokenSigner {
  readonly #privateKey: KeyObject;
  readonly publicKeySha256: string;

  constructor(privateKey: string | Buffer | KeyObject, readonly keyId: string) {
    this.#privateKey = typeof privateKey === "string" || Buffer.isBuffer(privateKey)
      ? createPrivateKey(privateKey) : privateKey;
    if (this.#privateKey.type !== "private" || this.#privateKey.asymmetricKeyType !== "ed25519") {
      throw new Error("Drawpile token signing key must be an Ed25519 private key");
    }
    DrawpileKeyIdSchema.parse(keyId);
    const publicJwk = createPublicKey(this.#privateKey).export({ format: "jwk" });
    if (typeof publicJwk.x !== "string") throw new Error("Drawpile public key is invalid");
    const bytes = Buffer.from(publicJwk.x, "base64url");
    if (bytes.length !== 32) throw new Error("Drawpile Ed25519 key must contain 32 raw bytes");
    this.publicKeySha256 = createHash("sha256").update(bytes).digest("hex");
  }

  sign(input: { userId: string; username: string; nonce: string; group: string; issuedAt: number }): string {
    const payload = canonicalJson({
      flags: ["WEB"],
      group: input.group,
      iat: input.issuedAt,
      nonce: input.nonce,
      uid: input.userId,
      username: input.username,
    });
    const signed = `1.${Buffer.from(payload, "utf8").toString("base64")}`;
    return `${signed}.${sign(null, Buffer.from(signed), this.#privateKey).toString("base64")}`;
  }
}

export class DrawpileExternalAuthService {
  readonly #group: string;

  constructor(
    private readonly pool: DatabasePool,
    private readonly signer: DrawpileTokenSigner,
    private readonly configuration: { group: string; origin: string },
    private readonly now: () => number = () => Date.now(),
  ) {
    this.#group = DrawpileGroupSchema.parse(configuration.group);
    if (new URL(configuration.origin).origin !== configuration.origin) {
      throw new Error("Drawpile external-auth origin must be canonical");
    }
  }

  publicContract(): DrawpileExternalAuthContract {
    return DrawpileExternalAuthContractSchema.parse({
      schemaVersion: 1,
      service: "topomare-drawpile-extauth",
      route: "/v1/drawpile/auth",
      origin: this.configuration.origin,
      group: this.#group,
      keyId: this.signer.keyId,
      publicKeySha256: this.signer.publicKeySha256,
      credentialMode: "same-origin-session",
      csrfProtected: true,
      tokenVersion: 1,
      tokenFlags: ["WEB"],
      requestFields: ["username", "nonce", "group"],
    });
  }

  async identity(userIdInput: string): Promise<DrawpileIdentityResponse> {
    const userId = UuidSchema.parse(userIdInput);
    const alias = await this.readAlias(this.pool, userId);
    if (!alias) {
      throw new DrawpileExternalAuthError(
        "access_denied",
        "Drawpile identity has not been explicitly provisioned",
      );
    }
    return DrawpileIdentityResponseSchema.parse({ username: alias });
  }

  async provisionIdentity(
    targetUserIdInput: string,
    provisionerUserIdInput: string,
  ): Promise<RockdevDrawpileIdentityProvisionResponse> {
    const targetUserId = UuidSchema.parse(targetUserIdInput);
    const provisionerUserId = UuidSchema.parse(provisionerUserIdInput);
    const result = await this.pool.query<{ alias: string; replayed: boolean }>(
      `SELECT alias, replayed
       FROM rockdev.provision_drawpile_identity_alias_v2($1::uuid, $2::uuid)`,
      [targetUserId, provisionerUserId],
    );
    const row = result.rows[0];
    if (!row) throw new Error("Drawpile identity provisioning returned no alias");
    return RockdevDrawpileIdentityProvisionResponseSchema.parse({
      userId: targetUserId,
      alias: row.alias,
      replayed: row.replayed,
    });
  }

  async authenticate(userIdInput: string, requestInput: unknown): Promise<DrawpileExternalAuthResponse> {
    const userId = UuidSchema.parse(userIdInput);
    const request = DrawpileExternalAuthRequestSchema.safeParse(requestInput);
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      const alias = await this.readAlias(client, userId);
      if (!request.success || !alias || request.data.group !== this.#group || request.data.username !== alias) {
        await this.record(client, userId, "invalid", "IDENTITY_OR_REQUEST_MISMATCH");
        await client.query("COMMIT");
        throw new DrawpileExternalAuthError("invalid_request", "Drawpile request is invalid");
      }
      let token: string;
      try {
        token = this.signer.sign({
          userId,
          username: request.data.username,
          nonce: request.data.nonce,
          group: request.data.group,
          issuedAt: Math.floor(this.now() / 1_000),
        });
      } catch {
        await this.record(client, userId, "signing_failed", "SIGNING_FAILED");
        await client.query("COMMIT");
        throw new DrawpileExternalAuthError("signing_failed", "Drawpile token signing failed");
      }
      await this.record(client, userId, "auth", "PLATFORM_AUTHORIZED");
      await client.query("COMMIT");
      return { status: "auth", token };
    } catch (error) {
      await client.query("ROLLBACK").catch(() => undefined);
      throw error;
    } finally {
      client.release();
    }
  }

  private async readAlias(
    queryable: Pick<DatabasePool, "query"> | Pick<PoolClient, "query">,
    userId: string,
  ): Promise<string | undefined> {
    const result = await queryable.query<{ alias: string }>(
      "SELECT alias FROM rockdev.drawpile_identity_aliases WHERE user_id = $1",
      [userId],
    );
    return result.rows[0]?.alias;
  }

  private async record(client: PoolClient, userId: string, status: string, reason: string) {
    await client.query(
      `INSERT INTO rockdev.audit_events (actor_user_id, action, target_type, target_id, detail)
       VALUES ($1, $2, 'drawpile.identity', $1::text, $3::jsonb)`,
      [
        userId,
        status === "auth" ? "drawpile.external_auth.issued" : "drawpile.external_auth.denied",
        JSON.stringify({ status, reason, group: this.#group, keyId: this.signer.keyId }),
      ],
    );
  }
}
