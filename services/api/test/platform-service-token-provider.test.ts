import { describe, expect, it, vi } from "vitest";
import { PlatformClientCredentialsTokenProvider } from "../src/platform-service-token-provider.js";

const NOW = new Date("2026-08-20T12:00:00.000Z");
const CLIENT_ID = "topomare-rockdev-api-service";

function token(overrides: Record<string, unknown> = {}): string {
  const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");
  return [
    encode({ alg: "RS256", typ: "JWT" }),
    encode({
      iss: "https://identity.topomare.test/realms/topomare",
      aud: "topomare-api",
      azp: CLIENT_ID,
      iat: Math.floor(NOW.getTime() / 1_000),
      exp: Math.floor(NOW.getTime() / 1_000) + 600,
      ...overrides,
    }),
    "signature-placeholder-that-is-long-enough",
  ].join(".");
}

function oauthResponse(accessToken = token()): Response {
  const body = JSON.stringify({
    access_token: accessToken,
    token_type: "Bearer",
    expires_in: 600,
  });
  return new Response(body, {
    status: 200,
    headers: { "content-type": "application/json", "content-length": String(body.length) },
  });
}

describe("Platform client-credentials token provider", () => {
  it("requests the sole API audience and caches only within a bounded refresh window", async () => {
    const accessToken = token();
    const fetchImplementation = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
      expect(String(url)).toBe(
        "https://identity.topomare.test/realms/topomare/protocol/openid-connect/token",
      );
      const parameters = new URLSearchParams(String(init?.body));
      expect(parameters.get("grant_type")).toBe("client_credentials");
      expect(parameters.get("client_id")).toBe(CLIENT_ID);
      expect(parameters.get("client_secret")).toBe("s".repeat(32));
      expect(parameters.get("audience")).toBe("topomare-api");
      const body = JSON.stringify({
        access_token: accessToken,
        token_type: "Bearer",
        expires_in: 600,
      });
      return new Response(body, {
        status: 200,
        headers: { "content-type": "application/json", "content-length": String(body.length) },
      });
    });
    const provider = new PlatformClientCredentialsTokenProvider({
      issuer: "https://identity.topomare.test/realms/topomare",
      clientId: CLIENT_ID,
      readClientSecret: async () => "s".repeat(32),
      fetchImplementation: fetchImplementation as typeof fetch,
      now: () => NOW,
    });

    await expect(provider.token()).resolves.toBe(accessToken);
    await expect(provider.token()).resolves.toBe(accessToken);
    expect(fetchImplementation).toHaveBeenCalledTimes(1);
  });

  it("rejects a token with any audience besides topomare-api", async () => {
    const accessToken = token({ aud: ["topomare-api", "another-api"] });
    const provider = new PlatformClientCredentialsTokenProvider({
      issuer: "https://identity.topomare.test/realms/topomare",
      clientId: CLIENT_ID,
      readClientSecret: async () => "s".repeat(32),
      fetchImplementation: (async () => new Response(JSON.stringify({
        access_token: accessToken,
        token_type: "Bearer",
        expires_in: 600,
      }), { status: 200, headers: { "content-type": "application/json" } })) as typeof fetch,
      now: () => NOW,
    });

    await expect(provider.token()).rejects.toThrow(/issuer or audience/u);
  });

  it("rejects a non-canonical issuer instead of accepting an endpoint override", () => {
    expect(() => new PlatformClientCredentialsTokenProvider({
      issuer: "https://identity.topomare.test/realms/topomare/",
      clientId: CLIENT_ID,
      readClientSecret: async () => "s".repeat(32),
    })).toThrow(/exact credential-free HTTPS URL/u);
  });

  it("bounds secret reads and clears the shared in-flight refresh for a retry", async () => {
    const readClientSecret = vi.fn()
      .mockImplementationOnce(async () => new Promise<string>(() => undefined))
      .mockResolvedValue("s".repeat(32));
    const fetchImplementation = vi.fn(async () => oauthResponse());
    const provider = new PlatformClientCredentialsTokenProvider({
      issuer: "https://identity.topomare.test/realms/topomare",
      clientId: CLIENT_ID,
      readClientSecret,
      fetchImplementation: fetchImplementation as typeof fetch,
      timeoutMs: 250,
      now: () => NOW,
    });

    await expect(provider.token()).rejects.toThrow(/deadline/u);
    await expect(provider.token()).resolves.toBe(token());
    expect(readClientSecret).toHaveBeenCalledTimes(2);
    expect(fetchImplementation).toHaveBeenCalledTimes(1);
  });

  it("bounds fetch implementations that ignore abort and permits a clean retry", async () => {
    const fetchImplementation = vi.fn()
      .mockImplementationOnce(async () => new Promise<Response>(() => undefined))
      .mockResolvedValue(oauthResponse());
    const provider = new PlatformClientCredentialsTokenProvider({
      issuer: "https://identity.topomare.test/realms/topomare",
      clientId: CLIENT_ID,
      readClientSecret: async () => "s".repeat(32),
      fetchImplementation: fetchImplementation as typeof fetch,
      timeoutMs: 250,
      now: () => NOW,
    });

    await expect(provider.token()).rejects.toThrow(/deadline/u);
    await expect(provider.token()).resolves.toBe(token());
    expect(fetchImplementation).toHaveBeenCalledTimes(2);
  });

  it("bounds response body reads that never settle and permits a clean retry", async () => {
    const stalledResponse = {
      ok: true,
      status: 200,
      headers: new Headers({ "content-type": "application/json" }),
      body: null,
      arrayBuffer: async () => new Promise<ArrayBuffer>(() => undefined),
    } as Response;
    const fetchImplementation = vi.fn()
      .mockResolvedValueOnce(stalledResponse)
      .mockResolvedValue(oauthResponse());
    const provider = new PlatformClientCredentialsTokenProvider({
      issuer: "https://identity.topomare.test/realms/topomare",
      clientId: CLIENT_ID,
      readClientSecret: async () => "s".repeat(32),
      fetchImplementation: fetchImplementation as typeof fetch,
      timeoutMs: 250,
      now: () => NOW,
    });

    await expect(provider.token()).rejects.toThrow(/deadline/u);
    await expect(provider.token()).resolves.toBe(token());
    expect(fetchImplementation).toHaveBeenCalledTimes(2);
  });

  it("shares one bounded refresh across concurrent callers", async () => {
    let resolveFetch!: (response: Response) => void;
    const fetchImplementation = vi.fn(async () => new Promise<Response>((resolve) => {
      resolveFetch = resolve;
    }));
    const readClientSecret = vi.fn(async () => "s".repeat(32));
    const provider = new PlatformClientCredentialsTokenProvider({
      issuer: "https://identity.topomare.test/realms/topomare",
      clientId: CLIENT_ID,
      readClientSecret,
      fetchImplementation: fetchImplementation as typeof fetch,
      timeoutMs: 1_000,
      now: () => NOW,
    });

    const first = provider.token();
    const second = provider.token();
    await vi.waitFor(() => expect(fetchImplementation).toHaveBeenCalledTimes(1));
    resolveFetch(oauthResponse());
    await expect(Promise.all([first, second])).resolves.toEqual([token(), token()]);
    expect(readClientSecret).toHaveBeenCalledTimes(1);
  });
});
