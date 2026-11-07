import { readStablePrivateFileWithIdentity, decodePrivateUtf8 } from "./private-files.js";
import { z } from "zod";
import { MAXIMUM_RETAINED_SESSIONS } from "./session-capacity.js";

const Uuid = z.string().uuid();
const Binding = z.object({
  connectionId: Uuid,
  launchId: Uuid,
  leaseId: Uuid,
  drawingDocumentId: Uuid,
  problemId: Uuid,
}).strict();
const Sessions = z.object({ sessions: z.array(z.object({
  id: z.string().min(1).max(255),
  userCount: z.number().int().nonnegative(),
}).passthrough()).max(MAXIMUM_RETAINED_SESSIONS) }).passthrough();
const Session = z.object({ users: z.array(z.object({
  online: z.boolean().optional(),
  state: z.string().optional(),
  topomareEditor: Binding.optional(),
}).passthrough()).max(1_000) }).passthrough();

export interface EditorActivityConfig {
  adminOrigin: string;
  apiOrigin: string;
  adminAuthorization: string;
  activityToken: string;
  timeoutMs: number;
}

export async function loadEditorActivityConfig(
  environment: NodeJS.ProcessEnv = process.env,
): Promise<EditorActivityConfig | undefined> {
  const values = [
    environment.ROCKDEV_DRAWPILE_AGENT_ADMIN_ORIGIN,
    environment.ROCKDEV_DRAWPILE_AGENT_ACTIVITY_API_ORIGIN,
    environment.ROCKDEV_DRAWPILE_AGENT_ADMIN_CREDENTIAL_FILE,
    environment.ROCKDEV_DRAWPILE_AGENT_ACTIVITY_TOKEN_FILE,
  ];
  if (values.every((value) => value === undefined)) return undefined;
  if (values.some((value) => value === undefined)) {
    throw new Error("Drawpile editor activity configuration must be complete");
  }
  const admin = new URL(values[0]!);
  if (admin.protocol !== "http:" || !["127.0.0.1", "drawpile-server"].includes(admin.hostname) ||
      admin.origin !== values[0] || admin.username || admin.password) {
    throw new Error("Drawpile admin origin must be an exact credential-free HTTP origin on the private control network");
  }
  const api = new URL(values[1]!);
  const validApi = (api.protocol === "https:") || (api.protocol === "http:" && api.hostname === "api");
  if (!validApi || api.origin !== values[1] || api.username || api.password) {
    throw new Error("Rockdev activity API origin must be an exact credential-free HTTPS or private api-service origin");
  }
  const [adminFile, tokenFile] = await Promise.all([
    readStablePrivateFileWithIdentity(values[2]!, 1_024, "Drawpile admin credential"),
    readStablePrivateFileWithIdentity(values[3]!, 1_024, "editor activity token"),
  ]);
  try {
    if (`${adminFile.device}:${adminFile.inode}` === `${tokenFile.device}:${tokenFile.inode}`) {
      throw new Error("editor activity credentials must use distinct inodes");
    }
    const credential = oneLine(adminFile.bytes, "Drawpile admin credential");
    const token = oneLine(tokenFile.bytes, "editor activity token");
    if (!/^[^:\s]{1,128}:[\x21-\x7e]{16,512}$/u.test(credential)) {
      throw new Error("Drawpile admin credential is invalid");
    }
    if (!/^[A-Za-z0-9._~-]{32,512}$/u.test(token)) {
      throw new Error("editor activity token is invalid");
    }
    return {
      adminOrigin: admin.origin,
      apiOrigin: api.origin,
      adminAuthorization: `Basic ${Buffer.from(credential, "utf8").toString("base64")}`,
      activityToken: token,
      timeoutMs: 2_500,
    };
  } finally {
    adminFile.bytes.fill(0);
    tokenFile.bytes.fill(0);
  }
}

function oneLine(bytes: Buffer, label: string): string {
  const value = decodePrivateUtf8(bytes, label).replace(/\r?\n$/u, "");
  if (!value || /[\r\n\0]/u.test(value)) throw new Error(`${label} must contain one line`);
  return value;
}

export class EditorActivityReporter {
  readonly #sequences = new Map<string, number>();
  #lastFingerprint: string | undefined;
  #lastReportAt = 0;

  constructor(
    private readonly config: EditorActivityConfig,
    private readonly fetcher: typeof fetch = fetch,
    private readonly now: () => number = Date.now,
  ) {}

  async tick(): Promise<void> {
    const bindings = await this.snapshot();
    const fingerprint = JSON.stringify(bindings);
    const now = this.now();
    if (fingerprint === this.#lastFingerprint && now - this.#lastReportAt < 10_000) return;
    const connections = bindings.map((binding) => {
      const sequence = (this.#sequences.get(binding.connectionId) ?? 0) + 1;
      if (!Number.isSafeInteger(sequence)) throw new Error("editor activity sequence exhausted");
      this.#sequences.set(binding.connectionId, sequence);
      return { ...binding, sequence };
    });
    const response = await this.fetcher(`${this.config.apiOrigin}/internal/v1/drawpile/editor-activity`, {
      method: "PUT",
      headers: {
        authorization: `Bearer ${this.config.activityToken}`,
        "content-type": "application/json",
      },
      body: JSON.stringify(connections),
      signal: AbortSignal.timeout(this.config.timeoutMs),
    });
    if (!response.ok) throw new Error(`editor activity report failed with ${response.status}`);
    this.#lastFingerprint = fingerprint;
    this.#lastReportAt = now;
    const active = new Set(bindings.map((binding) => binding.connectionId));
    for (const id of this.#sequences.keys()) if (!active.has(id)) this.#sequences.delete(id);
  }

  private async snapshot(): Promise<Array<z.infer<typeof Binding>>> {
    const sessions = Sessions.parse(await this.adminJson("/api/sessions/?v=2"));
    // The Drawpile list includes persistent rooms with no connected users.
    // Fetching full history and user details for every idle room on each tick
    // grows linearly with saved photos and contends with live drawing traffic.
    const details = await Promise.all(sessions.sessions.filter((session) => session.userCount > 0).map((session) =>
      this.adminJson(`/api/sessions/${encodeURIComponent(session.id)}/`).then((value) => Session.parse(value))));
    const bindings = details.flatMap((detail) => detail.users
      .filter((user) => user.online !== false && user.state !== "graceful_disconnect" && user.state !== "quiet_disconnect")
      .flatMap((user) => user.topomareEditor ? [user.topomareEditor] : []));
    Binding.array().max(1_000).parse(bindings);
    bindings.sort((left, right) => left.connectionId.localeCompare(right.connectionId));
    if (new Set(bindings.map((binding) => binding.connectionId)).size !== bindings.length ||
        new Set(bindings.map((binding) => binding.leaseId)).size !== bindings.length) {
      throw new Error("Drawpile editor activity snapshot contains duplicate bindings");
    }
    return bindings;
  }

  private async adminJson(path: string): Promise<unknown> {
    const response = await this.fetcher(`${this.config.adminOrigin}${path}`, {
      headers: { authorization: this.config.adminAuthorization, accept: "application/json" },
      signal: AbortSignal.timeout(this.config.timeoutMs),
    });
    if (!response.ok) throw new Error(`Drawpile admin snapshot failed with ${response.status}`);
    return response.json();
  }
}
