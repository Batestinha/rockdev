import type { LookupAddress } from "node:dns";
import { lookup as dnsLookup } from "node:dns/promises";
import { isIP } from "node:net";
import { request as httpsRequest, type RequestOptions } from "node:https";
import type { IncomingMessage } from "node:http";
import { z } from "zod";

const MAXIMUM_HEADER_BYTES = 64 * 1_024;
const DEFAULT_BODY_BYTES = 4 * 1_024 * 1_024;
export const DEFAULT_MAXIMUM_REDIRECTS = 3;
export const HARD_MAXIMUM_REDIRECTS = 8;

export class SafeNetworkError extends Error {
  constructor(
    readonly code:
      | "unsafe_url"
      | "unsafe_address"
      | "redirect_limit"
      | "redirect_invalid"
      | "response_too_large"
      | "transport_failed"
      | "timeout",
    message: string,
  ) {
    super(message);
  }
}

function ipv4Bytes(address: string): number[] | undefined {
  if (isIP(address) !== 4) return undefined;
  const bytes = address.split(".").map(Number);
  return bytes.length === 4 && bytes.every((part) => Number.isInteger(part) && part >= 0 && part <= 255)
    ? bytes : undefined;
}

function ipv6Bytes(address: string): number[] | undefined {
  if (isIP(address) !== 6) return undefined;
  const normalized = address.split("%")[0]!.toLowerCase();
  const halves = normalized.split("::");
  if (halves.length > 2) return undefined;
  const decode = (part: string): number[] => {
    if (!part) return [];
    const words: number[] = [];
    for (const token of part.split(":")) {
      const v4 = ipv4Bytes(token);
      if (v4) {
        words.push((v4[0]! << 8) | v4[1]!, (v4[2]! << 8) | v4[3]!);
      } else if (/^[a-f0-9]{1,4}$/u.test(token)) {
        words.push(Number.parseInt(token, 16));
      } else {
        return [];
      }
    }
    return words;
  };
  const left = decode(halves[0] ?? "");
  const right = decode(halves[1] ?? "");
  if ((halves.length === 1 && left.length !== 8) || left.length + right.length > 7) return undefined;
  const words = halves.length === 1
    ? left
    : [...left, ...Array.from({ length: 8 - left.length - right.length }, () => 0), ...right];
  if (words.length !== 8) return undefined;
  return words.flatMap((word) => [word >>> 8, word & 0xff]);
}

/** Reject every non-global address, including documentation and transition ranges. */
export function isPublicAddress(address: string): boolean {
  const v4 = ipv4Bytes(address);
  if (v4) {
    const [a, b, c] = v4;
    return !(
      a === 0 || a === 10 || a === 127 || a! >= 224 ||
      (a === 100 && b! >= 64 && b! <= 127) ||
      (a === 169 && b === 254) ||
      (a === 172 && b! >= 16 && b! <= 31) ||
      (a === 192 && b === 0 && c === 0) ||
      (a === 192 && b === 0 && c === 2) ||
      (a === 192 && b === 88 && c === 99) ||
      (a === 192 && b === 168) ||
      (a === 198 && (b === 18 || b === 19)) ||
      (a === 198 && b === 51 && c === 100) ||
      (a === 203 && b === 0 && c === 113)
    );
  }
  const v6 = ipv6Bytes(address);
  if (!v6) return false;
  if (v6.every((part) => part === 0) || v6.slice(0, 15).every((part) => part === 0) && v6[15] === 1) {
    return false;
  }
  // IPv4-mapped IPv6 must be judged by its embedded address.
  if (v6.slice(0, 10).every((part) => part === 0) && v6[10] === 0xff && v6[11] === 0xff) {
    return isPublicAddress(v6.slice(12).join("."));
  }
  return !(
    (v6[0]! & 0xfe) === 0xfc || // unique local
    (v6[0] === 0xfe && (v6[1]! & 0xc0) === 0x80) || // link local
    v6[0] === 0xff || // multicast
    (v6[0] === 0x20 && v6[1] === 0x01 && v6[2] === 0x0d && v6[3] === 0xb8) ||
    (v6[0] === 0x20 && v6[1] === 0x01 && v6[2] === 0x00 && v6[3] === 0x00) ||
    (v6[0] === 0x20 && v6[1] === 0x02) // 6to4 embeds an address we did not resolve
  );
}

export interface UrlRoute {
  origin: string;
  pathPrefixes: readonly string[];
}

export type UrlPolicy =
  | { origins: readonly string[]; pathPrefixes: readonly string[]; routes?: never }
  | { routes: readonly UrlRoute[]; origins?: never; pathPrefixes?: never };

export function validateUrl(value: string | URL, policy: UrlPolicy): URL {
  let url: URL;
  try { url = value instanceof URL ? new URL(value.toString()) : new URL(value); }
  catch { throw new SafeNetworkError("unsafe_url", "provider URL is not absolute"); }
  const pathMatches = (prefixes: readonly string[]): boolean => prefixes.some((prefix) =>
    url.pathname === prefix || url.pathname.startsWith(prefix.endsWith("/") ? prefix : `${prefix}/`));
  const reviewed = policy.routes
    ? policy.routes.some((route) => route.origin === url.origin && pathMatches(route.pathPrefixes))
    : policy.origins.includes(url.origin) && pathMatches(policy.pathPrefixes);
  if (url.protocol !== "https:" || url.username || url.password || url.hash || !reviewed) {
    throw new SafeNetworkError("unsafe_url", "provider URL is outside its reviewed boundary");
  }
  return url;
}

export type AddressResolver = (hostname: string) => Promise<LookupAddress[]>;

export async function resolvePublicAddress(
  hostname: string,
  resolver: AddressResolver = async (name) => dnsLookup(name, { all: true, verbatim: true }),
): Promise<LookupAddress> {
  if (isIP(hostname)) {
    if (!isPublicAddress(hostname)) throw new SafeNetworkError("unsafe_address", "provider resolved privately");
    return { address: hostname, family: isIP(hostname) as 4 | 6 };
  }
  let addresses: LookupAddress[];
  try { addresses = await resolver(hostname); }
  catch { throw new SafeNetworkError("transport_failed", "provider DNS resolution failed"); }
  if (addresses.length === 0 || addresses.length > 32 ||
      addresses.some((entry) => !isPublicAddress(entry.address))) {
    throw new SafeNetworkError("unsafe_address", "provider DNS returned a non-public address");
  }
  return addresses[0]!;
}

export class ProviderPacer {
  #lastStarted = Number.NEGATIVE_INFINITY;
  #queue: Promise<void> = Promise.resolve();

  constructor(
    readonly minimumDelayMs = 5_000,
    private readonly clock: () => number = () => performance.now(),
    private readonly delay: (ms: number) => Promise<void> =
      (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  ) {
    if (!Number.isInteger(minimumDelayMs) || minimumDelayMs < 5_000) {
      throw new Error("provider pacing must be at least five seconds");
    }
  }

  async wait(): Promise<void> {
    let release!: () => void;
    const previous = this.#queue;
    this.#queue = new Promise<void>((resolve) => { release = resolve; });
    await previous;
    try {
      const remaining = this.minimumDelayMs - (this.clock() - this.#lastStarted);
      if (remaining > 0) await this.delay(remaining);
      this.#lastStarted = this.clock();
    } finally { release(); }
  }
}

interface StoredCookie {
  name: string;
  value: string;
  domain: string;
  hostOnly: boolean;
  path: string;
  expiresAt?: number;
}

export interface HostOnlyHttpsCookieWithoutSecureAllowance {
  origin: string;
  name: string;
}

export class BoundedCookieJar {
  #cookies = new Map<string, StoredCookie>();
  readonly #hostOnlyHttpsCookiesWithoutSecure = new Set<string>();

  constructor(options: {
    allowedHostOnlyHttpsCookiesWithoutSecure?: readonly HostOnlyHttpsCookieWithoutSecureAllowance[];
  } = {}) {
    const allowances = options.allowedHostOnlyHttpsCookiesWithoutSecure ?? [];
    if (allowances.length > 16) throw new Error("too many cookie security allowances");
    for (const allowance of allowances) {
      let origin: URL;
      try { origin = new URL(allowance.origin); }
      catch { throw new Error("cookie security allowance origin is invalid"); }
      if (origin.protocol !== "https:" || allowance.origin !== origin.origin ||
          !/^[!#$%&'*+.^_`|~0-9A-Za-z-]{1,128}$/u.test(allowance.name)) {
        throw new Error("cookie security allowance must name an exact HTTPS origin and cookie");
      }
      this.#hostOnlyHttpsCookiesWithoutSecure.add(`${origin.origin}\0${allowance.name}`);
    }
  }

  ingest(url: URL, setCookie: string | readonly string[] | undefined): void {
    const values = typeof setCookie === "string" ? [setCookie] : setCookie ?? [];
    if (values.length > 64) throw new SafeNetworkError("response_too_large", "too many provider cookies");
    for (const raw of values) {
      if (raw.length > 4_096) throw new SafeNetworkError("response_too_large", "provider cookie is too large");
      const parts = raw.split(";").map((part) => part.trim());
      const separator = parts[0]?.indexOf("=") ?? -1;
      if (separator < 1) continue;
      const name = parts[0]!.slice(0, separator);
      const value = parts[0]!.slice(separator + 1);
      if (!/^[!#$%&'*+.^_`|~0-9A-Za-z-]{1,128}$/u.test(name) || /[\x00-\x20\x7f;,]/u.test(value)) continue;
      let domain = url.hostname.toLowerCase();
      let hostOnly = true;
      let path = url.pathname.slice(0, url.pathname.lastIndexOf("/") + 1) || "/";
      let expiresAt: number | undefined;
      let secure = false;
      let httpOnly = false;
      let sameSite: string | undefined;
      for (const attribute of parts.slice(1)) {
        const [rawKey, ...rawValue] = attribute.split("=");
        const key = rawKey?.toLowerCase();
        const attributeValue = rawValue.join("=");
        if (key === "domain") {
          const candidate = attributeValue.replace(/^\./u, "").toLowerCase();
          if (url.hostname !== candidate && !url.hostname.endsWith(`.${candidate}`)) {
            throw new SafeNetworkError("redirect_invalid", "provider set a cross-domain cookie");
          }
          domain = candidate;
          hostOnly = false;
        } else if (key === "path" && attributeValue.startsWith("/")) path = attributeValue;
        else if (key === "max-age" && /^-?[0-9]{1,10}$/u.test(attributeValue)) {
          expiresAt = Date.now() + Number(attributeValue) * 1_000;
        } else if (key === "expires") {
          const parsed = Date.parse(attributeValue);
          if (Number.isFinite(parsed)) expiresAt = parsed;
        } else if (key === "secure") secure = true;
        else if (key === "httponly") httpOnly = true;
        else if (key === "samesite") sameSite = attributeValue.toLowerCase();
      }
      if (!secure && !(url.protocol === "https:" && hostOnly && httpOnly && sameSite === "lax" &&
          this.#hostOnlyHttpsCookiesWithoutSecure.has(`${url.origin}\0${name}`))) continue;
      const key = `${domain}\0${path}\0${name}`;
      if (value.length === 0 || (expiresAt !== undefined && expiresAt <= Date.now())) this.#cookies.delete(key);
      else this.#cookies.set(key, { name, value, domain, hostOnly, path, ...(expiresAt ? { expiresAt } : {}) });
    }
    if (this.#cookies.size > 128) throw new SafeNetworkError("response_too_large", "provider cookie jar is too large");
  }

  header(url: URL): string | undefined {
    const now = Date.now();
    const selected: StoredCookie[] = [];
    for (const [key, cookie] of this.#cookies) {
      if (cookie.expiresAt !== undefined && cookie.expiresAt <= now) {
        this.#cookies.delete(key);
        continue;
      }
      const domainMatches = cookie.hostOnly
        ? url.hostname === cookie.domain
        : url.hostname === cookie.domain || url.hostname.endsWith(`.${cookie.domain}`);
      const pathMatches = url.pathname === cookie.path ||
        url.pathname.startsWith(cookie.path.endsWith("/") ? cookie.path : `${cookie.path}/`);
      if (domainMatches && pathMatches) selected.push(cookie);
    }
    selected.sort((left, right) => right.path.length - left.path.length || left.name.localeCompare(right.name));
    const value = selected.map((cookie) => `${cookie.name}=${cookie.value}`).join("; ");
    if (value.length > 16_384) throw new SafeNetworkError("response_too_large", "provider cookie header is too large");
    return value || undefined;
  }

  clear(): void { this.#cookies.clear(); }
}

export interface SafeRequestOptions {
  method?: "GET" | "POST" | "HEAD";
  headers?: Readonly<Record<string, string>>;
  body?: Uint8Array;
  policy: UrlPolicy;
  redirectPolicy?: UrlPolicy;
  timeoutMs?: number;
  maximumBodyBytes?: number;
  pacer?: ProviderPacer;
  cookieJar?: BoundedCookieJar;
  resolver?: AddressResolver;
  maximumRedirects?: number;
}

export function validatedRedirectLimit(value = DEFAULT_MAXIMUM_REDIRECTS): number {
  if (!Number.isSafeInteger(value) || value < 0 || value > HARD_MAXIMUM_REDIRECTS) {
    throw new Error(`provider redirect limit must be between zero and ${HARD_MAXIMUM_REDIRECTS}`);
  }
  return value;
}

export interface SafeResponse {
  url: URL;
  status: number;
  headers: Readonly<Record<string, string | string[] | undefined>>;
  body: Buffer;
  redirects: number;
}

export interface SafeStreamResponse {
  url: URL;
  status: number;
  headers: Readonly<Record<string, string | string[] | undefined>>;
  stream: IncomingMessage;
  redirects: number;
}

function requestOnce(
  url: URL,
  address: LookupAddress,
  options: SafeRequestOptions,
): Promise<{ status: number; headers: Record<string, string | string[] | undefined>; body: Buffer }> {
  return new Promise((resolve, reject) => {
    const headers: Record<string, string> = { ...options.headers };
    const cookie = options.cookieJar?.header(url);
    if (cookie) headers.cookie = cookie;
    if (options.body) headers["content-length"] = String(options.body.byteLength);
    const requestOptions: RequestOptions = {
      protocol: "https:", hostname: url.hostname, port: url.port ? Number(url.port) : 443,
      path: `${url.pathname}${url.search}`, method: options.method ?? "GET", headers,
      servername: url.hostname,
      lookup: (_hostname, lookupOptions, callback) => {
        const family = typeof lookupOptions === "object" && lookupOptions.all;
        if (family) callback(null, [{ address: address.address, family: address.family }]);
        else callback(null, address.address, address.family);
      },
      timeout: options.timeoutMs ?? 60_000,
      maxHeaderSize: MAXIMUM_HEADER_BYTES,
    };
    const req = httpsRequest(requestOptions, (response) => {
      const chunks: Buffer[] = [];
      let length = 0;
      const maximum = options.maximumBodyBytes ?? DEFAULT_BODY_BYTES;
      response.on("data", (chunk: Buffer) => {
        length += chunk.length;
        if (length > maximum) {
          response.destroy(new SafeNetworkError("response_too_large", "provider response exceeds its bound"));
          return;
        }
        chunks.push(chunk);
      });
      response.on("end", () => resolve({
        status: response.statusCode ?? 0,
        headers: response.headers as Record<string, string | string[] | undefined>,
        body: Buffer.concat(chunks, length),
      }));
      response.on("error", reject);
    });
    req.on("timeout", () => req.destroy(new SafeNetworkError("timeout", "provider request timed out")));
    req.on("error", (error) => reject(error instanceof SafeNetworkError
      ? error : new SafeNetworkError("transport_failed", "provider transport failed")));
    if (options.body) req.write(options.body);
    req.end();
  });
}

function openOnce(
  url: URL,
  address: LookupAddress,
  options: SafeRequestOptions,
): Promise<{ status: number; headers: Record<string, string | string[] | undefined>; stream: IncomingMessage }> {
  return new Promise((resolve, reject) => {
    const headers: Record<string, string> = { ...options.headers };
    const cookie = options.cookieJar?.header(url);
    if (cookie) headers.cookie = cookie;
    const requestOptions: RequestOptions = {
      protocol: "https:", hostname: url.hostname, port: url.port ? Number(url.port) : 443,
      path: `${url.pathname}${url.search}`, method: options.method ?? "GET", headers,
      servername: url.hostname,
      lookup: (_hostname, lookupOptions, callback) => {
        const all = typeof lookupOptions === "object" && lookupOptions.all;
        if (all) callback(null, [{ address: address.address, family: address.family }]);
        else callback(null, address.address, address.family);
      },
      timeout: options.timeoutMs ?? 60_000,
      maxHeaderSize: MAXIMUM_HEADER_BYTES,
    };
    const req = httpsRequest(requestOptions, (response) => resolve({
      status: response.statusCode ?? 0,
      headers: response.headers as Record<string, string | string[] | undefined>,
      stream: response,
    }));
    req.on("timeout", () => req.destroy(new SafeNetworkError("timeout", "provider request timed out")));
    req.on("error", (error) => reject(error instanceof SafeNetworkError
      ? error : new SafeNetworkError("transport_failed", "provider transport failed")));
    req.end();
  });
}

export async function safeRequest(urlValue: string | URL, options: SafeRequestOptions): Promise<SafeResponse> {
  let url = validateUrl(urlValue, options.policy);
  const redirectPolicy = options.redirectPolicy ?? options.policy;
  const maximumRedirects = validatedRedirectLimit(options.maximumRedirects);
  for (let redirects = 0; redirects <= maximumRedirects; redirects += 1) {
    await options.pacer?.wait();
    const address = await resolvePublicAddress(url.hostname, options.resolver);
    const response = await requestOnce(url, address, options);
    options.cookieJar?.ingest(url, response.headers["set-cookie"]);
    if (![301, 302, 303, 307, 308].includes(response.status)) {
      return { url, ...response, redirects };
    }
    if (redirects === maximumRedirects) {
      throw new SafeNetworkError("redirect_limit", "provider exceeded the configured redirect limit");
    }
    const location = response.headers.location;
    if (typeof location !== "string" || location.length > 4_096) {
      throw new SafeNetworkError("redirect_invalid", "provider redirect has no bounded location");
    }
    let next: URL;
    try { next = new URL(location, url); }
    catch { throw new SafeNetworkError("redirect_invalid", "provider redirect is malformed"); }
    url = validateUrl(next, redirectPolicy);
    if ([301, 302, 303].includes(response.status) && options.method === "POST") {
      const { body: _body, ...withoutBody } = options;
      options = { ...withoutBody, method: "GET",
        headers: Object.fromEntries(Object.entries(options.headers ?? {}).filter(([key]) =>
          key.toLowerCase() !== "content-type")) };
    }
  }
  throw new SafeNetworkError("redirect_limit", "provider exceeded the configured redirect limit");
}

/** Open exactly one validated response stream. The caller must consume or destroy it. */
export async function inspectResponse(urlValue:string|URL,options:SafeRequestOptions) {
  const url=validateUrl(urlValue,options.policy);
  await options.pacer?.wait();
  const response=await openOnce(url,await resolvePublicAddress(url.hostname,options.resolver),options);
  response.stream.destroy();
  return {status:response.status,headers:response.headers};
}

export async function safeOpenStream(
  urlValue: string | URL,
  options: SafeRequestOptions,
): Promise<SafeStreamResponse> {
  let url = validateUrl(urlValue, options.policy);
  const redirectPolicy = options.redirectPolicy ?? options.policy;
  const maximumRedirects = validatedRedirectLimit(options.maximumRedirects);
  for (let redirects = 0; redirects <= maximumRedirects; redirects += 1) {
    await options.pacer?.wait();
    const address = await resolvePublicAddress(url.hostname, options.resolver);
    const response = await openOnce(url, address, options);
    options.cookieJar?.ingest(url, response.headers["set-cookie"]);
    if (![301, 302, 303, 307, 308].includes(response.status)) {
      return { url, ...response, redirects };
    }
    response.stream.destroy();
    if (redirects === maximumRedirects) {
      throw new SafeNetworkError("redirect_limit", "provider exceeded the configured redirect limit");
    }
    const location = response.headers.location;
    if (typeof location !== "string" || location.length > 4_096) {
      throw new SafeNetworkError("redirect_invalid", "provider redirect has no bounded location");
    }
    let next: URL;
    try { next = new URL(location, url); }
    catch { throw new SafeNetworkError("redirect_invalid", "provider redirect is malformed"); }
    url = validateUrl(next, redirectPolicy);
  }
  throw new SafeNetworkError("redirect_limit", "provider exceeded the configured redirect limit");
}

export async function safeJson<T extends z.ZodTypeAny>(
  url: string | URL,
  options: SafeRequestOptions,
  schema: T,
): Promise<z.infer<T>> {
  const response = await safeRequest(url, options);
  if (response.status < 200 || response.status > 299) {
    throw new SafeNetworkError("transport_failed", `provider returned HTTP ${response.status}`);
  }
  const contentType = String(response.headers["content-type"] ?? "").split(";", 1)[0]?.trim();
  if (contentType !== "application/json" && contentType !== "application/geo+json") {
    throw new SafeNetworkError("transport_failed", "provider response is not JSON");
  }
  let value: unknown;
  try { value = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(response.body)); }
  catch { throw new SafeNetworkError("transport_failed", "provider response is invalid JSON"); }
  return schema.parse(value);
}
