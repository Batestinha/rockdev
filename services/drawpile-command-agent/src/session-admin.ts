import { z } from "zod";
import type { DrawpileSessionRetirementDeferral } from "@topomare/rockdev-contracts";
import type { EditorActivityConfig } from "./editor-activity.js";

// Drawpile 2.3.0 web-admin API (vendor/drawpile/upstream/src/thinsrv/webadmin,
// libserver/sessionserver.cpp, libserver/session.cpp):
// - GET /api/server lists the server settings, including `archive`.
// - GET /api/sessions/{id}/ describes one session (id or alias), 404 if absent.
// - DELETE /api/sessions/{id}/?quiet=true calls Session::killSession(..., terminate=true,
//   quiet=true). Termination calls FiledHistory::terminate(), which removes the
//   session's recording (.dprec), journal (.session) and thumbnail through
//   removeOrArchive(): deleted when the `archive` setting is false, renamed to
//   *.archived when it is true. A session frozen at a Topomare export cut answers
//   409 to every non-GET request (rockdev-overlay/integration.patch).
// Rockdev never deletes session files itself; it asks the server and verifies
// that the session is gone afterwards.

const ServerSettings = z.object({ archive: z.boolean() }).passthrough();
const SessionDescription = z.object({
  id: z.string().min(1).max(255),
  alias: z.string().max(255).optional(),
  topomareExportFrozen: z.boolean().optional(),
  userCount: z.number().int().nonnegative().optional(),
  users: z.array(z.object({
    online: z.boolean().optional(),
    state: z.string().optional(),
  }).passthrough()).max(1_000),
}).passthrough();

const RETRYABLE_STATUS = new Set([502, 503, 504]);
const MAXIMUM_JSON_BYTES = 262_144;

export class SessionAdminUnavailableError extends Error {
  constructor(message: string) {
    super(message);
  }
}

export class SessionRetirementDeferredError extends Error {
  constructor(readonly reason: DrawpileSessionRetirementDeferral) {
    super(`Drawpile session retirement deferred: ${reason}`);
  }
}

export class SessionIdentityMismatchError extends Error {
  constructor() {
    super("Drawpile session does not carry the provisioned alias");
  }
}

export interface SessionRetirementResult {
  sessionPresent: boolean;
}

export interface DrawpileSessionAdmin {
  retireSession(sessionUlid: string, sessionAlias: string): Promise<SessionRetirementResult>;
}

export interface WebAdminSessionAdminOptions {
  absenceChecks?: number;
  absenceDelayMs?: number;
  pause?: (milliseconds: number) => Promise<void>;
}

export class WebAdminSessionAdmin implements DrawpileSessionAdmin {
  readonly #absenceChecks: number;
  readonly #absenceDelayMs: number;
  readonly #pause: (milliseconds: number) => Promise<void>;

  constructor(
    private readonly config: Pick<EditorActivityConfig, "adminOrigin" | "adminAuthorization" | "timeoutMs">,
    private readonly fetcher: typeof fetch = fetch,
    options: WebAdminSessionAdminOptions = {},
  ) {
    this.#absenceChecks = options.absenceChecks ?? 5;
    this.#absenceDelayMs = options.absenceDelayMs ?? 200;
    this.#pause = options.pause ?? ((milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds)));
    if (!Number.isSafeInteger(this.#absenceChecks) || this.#absenceChecks < 1 || this.#absenceChecks > 20 ||
        !Number.isSafeInteger(this.#absenceDelayMs) || this.#absenceDelayMs < 0 || this.#absenceDelayMs > 5_000) {
      throw new Error("Drawpile session retirement verification options are invalid");
    }
  }

  async retireSession(sessionUlid: string, sessionAlias: string): Promise<SessionRetirementResult> {
    if (!/^[0-7][0-9a-hjkmnp-tv-z]{25}$/u.test(sessionUlid)) {
      throw new SessionIdentityMismatchError();
    }
    // With archive mode on the server would keep every file as *.archived and
    // nothing would be reclaimed. Refuse until it is off.
    const settings = await this.#request("GET", "/api/server");
    if (settings.status !== 200) throw this.#unexpected(settings.status, "server settings");
    if (ServerSettings.parse(settings.body).archive !== false) {
      throw new SessionRetirementDeferredError("server_archive_mode");
    }

    const path = `/api/sessions/${encodeURIComponent(sessionUlid)}/`;
    const described = await this.#request("GET", path);
    if (described.status === 404) return { sessionPresent: false };
    if (described.status !== 200) throw this.#unexpected(described.status, "session description");
    const session = SessionDescription.parse(described.body);
    if (session.id !== sessionUlid || (session.alias !== undefined && session.alias !== "" &&
        session.alias !== sessionAlias)) {
      throw new SessionIdentityMismatchError();
    }
    if (session.topomareExportFrozen === true) {
      throw new SessionRetirementDeferredError("export_frozen");
    }
    if ((session.userCount ?? 0) > 0 || session.users.some((user) => user.online !== false &&
        user.state !== "graceful_disconnect" && user.state !== "quiet_disconnect")) {
      throw new SessionRetirementDeferredError("editor_connected");
    }

    const deleted = await this.#request("DELETE", `${path}?quiet=true`);
    let sessionPresent = true;
    if (deleted.status === 404) {
      sessionPresent = false;
    } else if (deleted.status === 409) {
      throw new SessionRetirementDeferredError("export_frozen");
    } else if (deleted.status !== 200) {
      throw this.#unexpected(deleted.status, "session termination");
    }

    // The server releases the session object on its next event-loop turn.
    for (let check = 0; check < this.#absenceChecks; check += 1) {
      const after = await this.#request("GET", path);
      if (after.status === 404) return { sessionPresent };
      if (after.status !== 200) throw this.#unexpected(after.status, "session absence check");
      if (check + 1 < this.#absenceChecks) await this.#pause(this.#absenceDelayMs);
    }
    throw new SessionRetirementDeferredError("session_still_listed");
  }

  #unexpected(status: number, label: string): Error {
    return new SessionAdminUnavailableError(RETRYABLE_STATUS.has(status)
      ? `Drawpile ${label} is not ready (${status})`
      : `Drawpile ${label} was rejected (${status})`);
  }

  async #request(method: "GET" | "DELETE", path: string): Promise<{ status: number; body?: unknown }> {
    let response: Response;
    try {
      response = await this.fetcher(`${this.config.adminOrigin}${path}`, {
        method,
        redirect: "error",
        headers: { authorization: this.config.adminAuthorization, accept: "application/json" },
        signal: AbortSignal.timeout(this.config.timeoutMs),
      });
    } catch {
      throw new SessionAdminUnavailableError("Drawpile web admin is unreachable");
    }
    if (response.status !== 200) {
      await response.body?.cancel().catch(() => undefined);
      return { status: response.status };
    }
    if (!response.body) throw new SessionAdminUnavailableError("Drawpile web admin response has no body");
    const reader = response.body.getReader();
    const chunks: Uint8Array[] = [];
    let length = 0;
    try {
      for (;;) {
        const chunk = await reader.read();
        if (chunk.done) break;
        length += chunk.value.byteLength;
        if (length > MAXIMUM_JSON_BYTES) throw new SessionAdminUnavailableError("Drawpile web admin response exceeds its limit");
        chunks.push(chunk.value);
      }
    } finally {
      await reader.cancel().catch(() => undefined);
      reader.releaseLock();
    }
    let body: unknown;
    try {
      body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    } catch {
      throw new SessionAdminUnavailableError("Drawpile web admin response is not JSON");
    }
    return { status: 200, body };
  }
}
