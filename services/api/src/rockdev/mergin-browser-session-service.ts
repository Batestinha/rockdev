import { createHash, randomBytes } from "node:crypto";
import { z } from "zod";
import type { DatabasePool } from "../database.js";
import type { RockdevActor } from "../platform-rockdev-authorization-provider.js";

const HANDOFF_BYTES = 32;
const MAXIMUM_RESPONSE_BYTES = 1024 * 1024;
const HandoffCodeSchema = z.string().regex(/^[A-Za-z0-9_-]{43}$/u);
const MerginCredentialSchema = z.object({
  login: z.string().min(1).max(255),
  password: z.string().min(32).max(4096),
}).strict();

export interface MerginBrowserSessionCredential {
  login: string;
  password: string;
}

export type MerginBrowserSessionErrorCode =
  | "account_unavailable"
  | "handoff_invalid_or_expired"
  | "mergin_unavailable";

export class MerginBrowserSessionError extends Error {
  constructor(readonly code: MerginBrowserSessionErrorCode, message: string) {
    super(message);
  }
}

interface IssuedHandoffRow {
  id: string;
}

interface ConsumedHandoffRow {
  id: string;
  mergin_username: string;
  project_path: string;
}

function handoffSha256(code: string): string {
  return createHash("sha256").update(HandoffCodeSchema.parse(code), "utf8").digest("hex");
}

async function boundedBody(response: Response): Promise<Buffer> {
  const length = response.headers.get("content-length");
  if (length && (!/^(?:0|[1-9][0-9]*)$/u.test(length) || Number(length) > MAXIMUM_RESPONSE_BYTES)) {
    throw new Error("Mergin response length is invalid");
  }
  const body = Buffer.from(await response.arrayBuffer());
  if (body.length > MAXIMUM_RESPONSE_BYTES) throw new Error("Mergin response is oversized");
  return body;
}

function responseSetCookies(response: Response): string[] {
  const headers = response.headers as Headers & { getSetCookie?: () => string[] };
  const values = headers.getSetCookie?.() ?? [];
  if (values.length > 0) return values;
  const single = response.headers.get("set-cookie");
  return single ? [single] : [];
}

function sessionCookieValue(response: Response): string {
  const matches = responseSetCookies(response)
    .map((header) => /^session=([^;]{1,8192})(?:;|$)/u.exec(header)?.[1])
    .filter((value): value is string => value !== undefined);
  if (
    matches.length !== 1 ||
    !/^[\x21-\x3a\x3c-\x7e]{1,8192}$/u.test(matches[0]!)
  ) {
    throw new Error("Mergin session cookie is invalid");
  }
  return matches[0]!;
}

export class MerginBrowserSessionService {
  readonly #credential: MerginBrowserSessionCredential;
  readonly #internalOrigin: string;
  readonly #publicOrigin: string;
  readonly #projectId: string;
  readonly #projectPath: string;

  constructor(
    private readonly pool: DatabasePool,
    input: {
      credential: MerginBrowserSessionCredential;
      internalOrigin: string;
      publicOrigin: string;
      projectId: string;
      projectPath: string;
      handoffTtlMs?: number;
      requestTimeoutMs?: number;
      fetchImplementation?: typeof fetch;
    },
  ) {
    this.#credential = MerginCredentialSchema.parse(input.credential);
    this.#internalOrigin = input.internalOrigin;
    this.#publicOrigin = input.publicOrigin;
    this.#projectId = input.projectId;
    this.#projectPath = input.projectPath;
    this.handoffTtlMs = input.handoffTtlMs ?? 60_000;
    this.requestTimeoutMs = input.requestTimeoutMs ?? 5_000;
    this.fetchImplementation = input.fetchImplementation ?? fetch;
    if (!Number.isInteger(this.handoffTtlMs) || this.handoffTtlMs < 10_000 || this.handoffTtlMs > 300_000) {
      throw new Error("Mergin browser handoff TTL is invalid");
    }
    if (!Number.isInteger(this.requestTimeoutMs) || this.requestTimeoutMs < 250 || this.requestTimeoutMs > 30_000) {
      throw new Error("Mergin browser session timeout is invalid");
    }
  }

  private readonly handoffTtlMs: number;
  private readonly requestTimeoutMs: number;
  private readonly fetchImplementation: typeof fetch;

  get consumeUrl(): string {
    return `${this.#publicOrigin}/topomare-session/consume`;
  }

  get publicHost(): string {
    return new URL(this.#publicOrigin).host;
  }

  get projectUrl(): string {
    return this.projectUrlFor(this.#projectPath);
  }

  async issue(actor: RockdevActor): Promise<string> {
    const code = randomBytes(HANDOFF_BYTES).toString("base64url");
    const routeCapability = await this.pool.query<{ available: boolean }>(`
      SELECT to_regclass('rockdev.field_project_route_events') IS NOT NULL
        AND to_regclass('rockdev.current_field_project_route') IS NOT NULL AS available
    `);
    const target = routeCapability.rows[0]?.available === true ? `
      WITH routed AS (
        SELECT project.id, project.project_path, route.occurred_at, route.id AS route_id
        FROM rockdev.current_field_project_route AS route
        JOIN rockdev.mergin_projects AS project ON project.id = route.project_id
        WHERE route.accepts_new_work AND project.enabled
        ORDER BY route.occurred_at DESC, route.id DESC
        LIMIT 1
      ), legacy_fallback AS (
        SELECT project.id, project.project_path,
               NULL::timestamptz AS occurred_at, NULL::uuid AS route_id
        FROM rockdev.mergin_projects AS project
        WHERE project.id = $4 AND project.project_path = $8 AND project.enabled
          AND NOT EXISTS (SELECT 1 FROM routed)
          AND NOT EXISTS (
            SELECT 1 FROM rockdev.current_field_project_route AS configured_legacy
            WHERE configured_legacy.field_schema_version = 'rockdev-field-v1'
          )
      ), target AS (
        SELECT * FROM routed
        UNION ALL
        SELECT * FROM legacy_fallback
        ORDER BY occurred_at DESC NULLS LAST, route_id DESC NULLS LAST
        LIMIT 1
      )
    ` : `
      WITH target AS (
        SELECT project.id, project.project_path
        FROM rockdev.mergin_projects AS project
        WHERE project.id = $4 AND project.project_path = $8 AND project.enabled
        LIMIT 1
      )
    `;
    const result = await this.pool.query<IssuedHandoffRow>(`${target}
      INSERT INTO rockdev.mergin_browser_session_handoffs (
        code_sha256,
        actor_user_id,
        mergin_username,
        project_id,
        project_path,
        provider_decision_id,
        provider_decision_sha256,
        expires_at
      )
      SELECT
        $1,
        account.user_id,
        account.mergin_username,
        project.id,
        project.project_path,
        $5,
        $6,
        clock_timestamp() + ($7::integer * interval '1 millisecond')
      FROM rockdev.mergin_account_projections AS account
      JOIN rockdev.mergin_project_memberships AS membership
        ON membership.user_id = account.user_id
       AND membership.mergin_username = account.mergin_username
      JOIN rockdev.mergin_projects AS project
        ON project.id = membership.project_id
      JOIN target ON target.id = project.id AND target.project_path = project.project_path
      WHERE account.user_id = $2
        AND account.mergin_username = $3
        AND account.active
        AND membership.active
        AND project.enabled
      RETURNING id
    `, [
      handoffSha256(code),
      actor.topomareUserId,
      this.#credential.login,
      this.#projectId,
      actor.providerDecisionId,
      actor.providerDecisionSha256,
      this.handoffTtlMs,
      this.#projectPath,
    ]);
    if (result.rows.length !== 1) {
      throw new MerginBrowserSessionError(
        "account_unavailable",
        "the authorized Topomare user has no active projection for this Mergin project",
      );
    }
    return code;
  }

  async consume(code: string): Promise<{ sessionCookie: string; projectUrl: string }> {
    let parsedCode: string;
    try {
      parsedCode = HandoffCodeSchema.parse(code);
    } catch {
      throw new MerginBrowserSessionError(
        "handoff_invalid_or_expired",
        "the Mergin browser handoff is invalid or expired",
      );
    }
    const result = await this.pool.query<ConsumedHandoffRow>(`
      UPDATE rockdev.mergin_browser_session_handoffs AS handoff
      SET consumed_at = clock_timestamp()
      FROM rockdev.mergin_account_projections AS account,
           rockdev.mergin_project_memberships AS membership,
           rockdev.mergin_projects AS project
      WHERE handoff.code_sha256 = $1
        AND handoff.consumed_at IS NULL
        AND handoff.expires_at > clock_timestamp()
        AND account.user_id = handoff.actor_user_id
        AND account.mergin_username = handoff.mergin_username
        AND account.active
        AND membership.project_id = handoff.project_id
        AND membership.user_id = handoff.actor_user_id
        AND membership.mergin_username = handoff.mergin_username
        AND membership.active
        AND project.id = handoff.project_id
        AND project.project_path = handoff.project_path
        AND project.enabled
      RETURNING handoff.id, handoff.mergin_username, handoff.project_path
    `, [handoffSha256(parsedCode)]);
    const handoff = result.rows[0];
    if (!handoff || result.rows.length !== 1) {
      throw new MerginBrowserSessionError(
        "handoff_invalid_or_expired",
        "the Mergin browser handoff is invalid or expired",
      );
    }
    try {
      if (handoff.mergin_username !== this.#credential.login) {
        throw new Error("Mergin projected account differs from the mounted credential");
      }
      const sessionCookie = await this.login();
      await this.recordOutcome(handoff.id, { succeeded: true });
      return { sessionCookie, projectUrl: this.projectUrlFor(handoff.project_path) };
    } catch {
      await this.recordOutcome(handoff.id, { succeeded: false }).catch(() => undefined);
      throw new MerginBrowserSessionError(
        "mergin_unavailable",
        "Mergin could not establish the projected browser session",
      );
    }
  }

  private projectUrlFor(projectPath: string): string {
    const [namespace, projectName, extra] = projectPath.split("/");
    if (!namespace || !projectName || extra) throw new Error("Mergin project path is invalid");
    return `${this.#publicOrigin}/projects/${encodeURIComponent(namespace)}/${
      encodeURIComponent(projectName)}`;
  }

  private async recordOutcome(id: string, outcome: { succeeded: boolean }): Promise<void> {
    const result = await this.pool.query(`
      UPDATE rockdev.mergin_browser_session_handoffs
      SET upstream_session_issued_at = CASE WHEN $2 THEN clock_timestamp() ELSE NULL END,
          failure_code = CASE WHEN $2 THEN NULL ELSE 'mergin_session_unavailable' END
      WHERE id = $1
        AND consumed_at IS NOT NULL
        AND upstream_session_issued_at IS NULL
        AND failure_code IS NULL
    `, [id, outcome.succeeded]);
    if (result.rowCount !== 1) throw new Error("Mergin handoff outcome was not recorded");
  }

  private async login(): Promise<string> {
    const init = await this.fetchImplementation(`${this.#internalOrigin}/app/init`, {
      method: "GET",
      redirect: "error",
      headers: { accept: "application/json" },
      signal: AbortSignal.timeout(this.requestTimeoutMs),
    });
    await boundedBody(init);
    const csrf = init.headers.get("x-csrf-token");
    if (!init.ok || !csrf || csrf.length > 8192 || /[\r\n\0]/u.test(csrf)) {
      throw new Error("Mergin initialization response is invalid");
    }
    const initialSession = sessionCookieValue(init);
    const login = await this.fetchImplementation(`${this.#internalOrigin}/app/auth/login`, {
      method: "POST",
      redirect: "error",
      headers: {
        accept: "application/json",
        "content-type": "application/json",
        cookie: `session=${initialSession}`,
        "x-csrf-token": csrf,
      },
      body: JSON.stringify(this.#credential),
      signal: AbortSignal.timeout(this.requestTimeoutMs),
    });
    await boundedBody(login);
    if (!login.ok) throw new Error("Mergin rejected the projected account credential");
    return sessionCookieValue(login);
  }
}
