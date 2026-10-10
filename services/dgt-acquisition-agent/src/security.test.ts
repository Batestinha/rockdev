import { createHash } from "node:crypto";
import { mkdtemp, mkdir, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  DgtProviderError,
  dgtRangeObjectSize,
  parseCollectionList,
  parseKeycloakLoginForm,
  reviewedDownloadPolicy,
  splitBbox,
} from "./provider.js";

it('freezes an exact one-byte object range and rejects ignored or malformed ranges',()=>{
  expect(dgtRangeObjectSize(206,{'content-range':'bytes 0-0/19003121','content-length':'1'})).toBe(19003121);
  for(const [status,headers] of [[200,{'content-length':'19003121'}],[403,{}],[206,{'content-range':'bytes 1-1/19003121','content-length':'1'}],
    [206,{'content-range':'bytes 0-0/*','content-length':'1'}],[206,{'content-range':'bytes 0-0/0','content-length':'1'}],
    [206,{'content-range':'bytes 0-0/19003121','content-length':'2'}]] as const)
    expect(()=>dgtRangeObjectSize(status,headers)).toThrow(DgtProviderError);
});
import {
  BoundedCookieJar,
  DEFAULT_MAXIMUM_REDIRECTS,
  HARD_MAXIMUM_REDIRECTS,
  isPublicAddress,
  validatedRedirectLimit,
  validateUrl,
} from "./safe-network.js";
import {
  DgtStorageError,
  prepareStorage,
  providerRetryDelayMilliseconds,
  publishContentAddressed,
  responseValidator,
  validateRangeResponse,
  validateGeoTiffDocument,
  verifyPublishedObject,
} from "./storage.js";

describe("reviewed native orthophoto bands",()=>{
  const profile="DGT_ORTOS_2025_GEOTIFF_V1" as const;
  const document=(colors:string[])=>({driverShortName:"GTiff",size:[32000,20000],
    coordinateSystem:{wkt:'PROJCRS["ETRS89 / Portugal TM06",ID["EPSG",3763]]'},
    bands:colors.map((colorInterpretation,index)=>({band:index+1,type:"Byte",colorInterpretation}))});
  it("accepts exact RGB, RGBA, RGB-NIR and the original five-band RGB-NIR-Alpha layout",()=>{
    const proofs=[
      ["Red","Green","Blue"],["Red","Green","Blue","Alpha"],
      ["Red","Green","Blue","NIR"],["Red","Green","Blue","NIR","Alpha"],
    ].map(colors=>validateGeoTiffDocument(document(colors),profile));
    expect(proofs.every(sha=>/^[a-f0-9]{64}$/u.test(sha))).toBe(true);
    expect(new Set(proofs).size).toBe(4);
  });
  it("rejects undefined, reordered, extra or incorrectly typed spectral and alpha bands",()=>{
    for(const colors of [
      ["Blue","Green","Red"],["Red","Green","Blue","Undefined"],
      ["Red","Green","Blue","Undefined","Alpha"],["Red","Green","Blue","Alpha","NIR"],
      ["Red","Green","Blue","NIR","Alpha","Undefined"],["Red","Green","Blue","Gray","Alpha"],
    ])expect(()=>validateGeoTiffDocument(document(colors),profile)).toThrow(DgtStorageError);
    for(const band of [0,3,4])for(const type of ["UInt16","Float32"]) {
      const input=document(["Red","Green","Blue","NIR","Alpha"]);input.bands[band]!.type=type;
      expect(()=>validateGeoTiffDocument(input,profile)).toThrow(DgtStorageError);
    }
    const repeated=document(["Red","Green","Blue","NIR","Alpha"]);repeated.bands[4]!.band=4;
    expect(()=>validateGeoTiffDocument(repeated,profile)).toThrow(DgtStorageError);
  });
});

describe("DGT provider boundary", () => {
  it("rejects private, local, documentation, transition, and mapped addresses", () => {
    for (const address of [
      "127.0.0.1", "10.2.3.4", "172.20.1.1", "192.168.2.1", "169.254.1.1",
      "100.64.0.1", "192.0.2.1", "198.51.100.9", "203.0.113.8", "0.0.0.0",
      "::", "::1", "fc00::1", "fe80::1", "ff02::1", "2001:db8::1",
      "::ffff:127.0.0.1", "2002:c000:0201::",
    ]) expect(isPublicAddress(address), address).toBe(false);
    expect(isPublicAddress("8.8.8.8")).toBe(true);
    expect(isPublicAddress("2606:4700:4700::1111")).toBe(true);
  });

  it("requires exact reviewed HTTPS origins and path-prefix boundaries", () => {
    const policy = { origins: ["https://example.test"], pathPrefixes: ["/download"] };
    expect(validateUrl("https://example.test/download/a?token=opaque", policy).pathname)
      .toBe("/download/a");
    for (const value of [
      "http://example.test/download/a",
      "https://user@example.test/download/a",
      "https://example.test/downloaded/a",
      "https://example.test/download/a#fragment",
      "https://other.test/download/a",
    ]) expect(() => validateUrl(value, policy), value).toThrow();
  });

  it("keeps reviewed download origins paired with only their approved paths", () => {
    const policy = reviewedDownloadPolicy({
      allowedOrigins: ["https://cdd.example.test", "https://objects.example.test:9000"],
      allowedPathPrefixes: ["/api/download/", "/lidar/mdt/"],
    });
    expect(validateUrl("https://cdd.example.test/api/download/opaque", policy).pathname)
      .toBe("/api/download/opaque");
    expect(validateUrl("https://objects.example.test:9000/lidar/mdt/tile.tif", policy).pathname)
      .toBe("/lidar/mdt/tile.tif");
    expect(() => validateUrl("https://cdd.example.test/lidar/mdt/tile.tif", policy)).toThrow();
    expect(() => validateUrl("https://objects.example.test:9000/api/download/opaque", policy)).toThrow();
    expect(() => reviewedDownloadPolicy({
      allowedOrigins: ["https://cdd.example.test"],
      allowedPathPrefixes: ["/api/download/", "/extra/"],
    })).toThrow(DgtProviderError);
  });

  it("keeps normal requests at three redirects and bounds the reviewed authentication exception", () => {
    expect(validatedRedirectLimit()).toBe(DEFAULT_MAXIMUM_REDIRECTS);
    expect(validatedRedirectLimit(HARD_MAXIMUM_REDIRECTS)).toBe(8);
    for (const value of [-1, 9, 1.5, Number.NaN]) {
      expect(() => validatedRedirectLimit(value), String(value)).toThrow(/redirect limit/u);
    }
  });

  it("accepts only the reviewed host-only DGT session cookie without a Secure attribute", () => {
    const origin = "https://cdd.dgterritorio.gov.pt";
    const callback = new URL(`${origin}/auth/callback`);
    const strict = new BoundedCookieJar();
    strict.ingest(callback, "connect.sid=ignored; Path=/; HttpOnly; SameSite=Lax");
    expect(strict.header(callback)).toBeUndefined();

    const reviewed = new BoundedCookieJar({
      allowedHostOnlyHttpsCookiesWithoutSecure: [{ origin, name: "connect.sid" }],
    });
    reviewed.ingest(callback, "connect.sid=opaque; Path=/; HttpOnly; SameSite=Lax");
    expect(reviewed.header(callback)).toBe("connect.sid=opaque");
    expect(reviewed.header(new URL("https://auth.cdd.dgterritorio.gov.pt/"))).toBeUndefined();

    for (const cookie of [
      "other=opaque; Path=/; HttpOnly; SameSite=Lax",
      "connect.sid=opaque; Domain=dgterritorio.gov.pt; Path=/; HttpOnly; SameSite=Lax",
      "connect.sid=opaque; Path=/; SameSite=Lax",
      "connect.sid=opaque; Path=/; HttpOnly; SameSite=None",
    ]) {
      const isolated = new BoundedCookieJar({
        allowedHostOnlyHttpsCookiesWithoutSecure: [{ origin, name: "connect.sid" }],
      });
      isolated.ingest(callback, cookie);
      expect(isolated.header(callback), cookie).toBeUndefined();
    }
  });

  it("parses only the bounded Keycloak login form and hidden inputs", () => {
    expect(parseKeycloakLoginForm(`
      <form action="/realms/dgterritorio/login-actions/authenticate?a=1&amp;b=2" id="kc-form-login">
        <input value="abc" name="session_code" type="hidden">
        <input name="username" type="text">
      </form>
    `)).toEqual({
      action: "/realms/dgterritorio/login-actions/authenticate?a=1&b=2",
      hidden: { session_code: "abc" },
    });
    expect(parseKeycloakLoginForm("<form id='other'></form>")).toBeUndefined();
  });

  it("accepts the provider's direct and envelope collection-list responses", () => {
    const collections = [{ id: "MDT-50cm" }, { id: "ORTOS-2025" }];
    expect(parseCollectionList({ collections })).toEqual(collections);
    expect(parseCollectionList({ status: 200, data: { collections, models: [] } }))
      .toEqual(collections);
    expect(() => parseCollectionList({ status: 200, data: { collections: new Array(1_001) } }))
      .toThrow();
  });

  it("splits large query envelopes while retaining exact outer edges", () => {
    const source = [-9.5, 37.5, -7.5, 39.5] as const;
    const chunks = splitBbox(source);
    expect(chunks.length).toBeGreaterThan(1);
    expect(Math.min(...chunks.map((box) => box[0]))).toBe(source[0]);
    expect(Math.min(...chunks.map((box) => box[1]))).toBe(source[1]);
    expect(Math.max(...chunks.map((box) => box[2]))).toBe(source[2]);
    expect(Math.max(...chunks.map((box) => box[3]))).toBe(source[3]);
  });
});

describe("validator-bound Range resume", () => {
  it.each([408,425,429,500,502,503,504])('classifies HTTP %s before requiring validators, retaining resumable data',status=>{
    try{validateRangeResponse(status,{},42,{totalBytes:100,validator:{kind:'ETAG',value:'"frozen"'}});throw new Error('accepted');}
    catch(error){expect(error).toMatchObject({code:'provider_unavailable'});}
  });
  it("prefers a strong ETag and rejects weak validators", () => {
    expect(responseValidator({ etag: '"strong"', "last-modified": "Wed, 21 Oct 2015 07:28:00 GMT" }))
      .toEqual({ kind: "ETAG", value: '"strong"' });
    expect(responseValidator({ etag: 'W/"weak"', "last-modified": "Wed, 21 Oct 2015 07:28:00 GMT" }))
      .toEqual({ kind: "LAST_MODIFIED", value: "Wed, 21 Oct 2015 07:28:00 GMT" });
  });

  it("accepts only a complete exact 206 suffix with the frozen validator", () => {
    const expected = { totalBytes: 100, validator: { kind: "ETAG" as const, value: '"v1"' } };
    expect(validateRangeResponse(206, {
      etag: '"v1"', "content-length": "60", "content-range": "bytes 40-99/100",
    }, 40, expected)).toMatchObject({ totalBytes: 100, responseBytes: 60 });
    expect(() => validateRangeResponse(200, {
      etag: '"v1"', "content-length": "100",
    }, 40, expected)).toThrow(/range/u);
    expect(() => validateRangeResponse(206, {
      etag: '"v2"', "content-length": "60", "content-range": "bytes 40-99/100",
    }, 40, expected)).toThrow(/validator/u);
    expect(() => validateRangeResponse(206, {
      etag: '"v1"', "content-length": "59", "content-range": "bytes 40-99/100",
    }, 40, expected)).toThrow(/range/u);
  });

  it("classifies provider 5xx before inspecting file validators", () => {
    for (const status of [500, 502, 503, 504]) {
      try {
        validateRangeResponse(status, {
          etag: 'W/"provider-error"',
          "content-length": "48",
          "content-type": "application/json",
        }, 0);
        throw new Error("expected provider response validation to fail");
      } catch (error) {
        expect(error).toBeInstanceOf(DgtStorageError);
        expect((error as DgtStorageError).code).toBe("provider_unavailable");
      }
    }
  });

  it("uses a bounded provider retry schedule", () => {
    expect([0, 1, 2, 3].map(providerRetryDelayMilliseconds))
      .toEqual([5_000, 10_000, 30_000, 60_000]);
    expect(() => providerRetryDelayMilliseconds(4)).toThrow(/outside its bound/u);
  });

  it("publishes originals under read-only content-addressed names", async () => {
    const root = await mkdtemp(join(tmpdir(), "rockdev-dgt-storage-"));
    try {
      await prepareStorage(root);
      const jobId = "018fd3dd-7f55-7c33-b2c7-66c6f7f14d01";
      const directory = join(root, "staging", jobId);
      await mkdir(directory, { mode: 0o700 });
      const bytes = Buffer.from("immutable DGT fixture");
      const sha256 = createHash("sha256").update(bytes).digest("hex");
      const staging = join(directory, "0.part");
      await writeFile(staging, bytes, { mode: 0o600, flag: "wx" });
      const published = await publishContentAddressed(root, staging, sha256, bytes.length);
      expect((await stat(published.objectPath)).mode & 0o222).toBe(0);
      await expect(verifyPublishedObject(root, published.objectKey, bytes.length, sha256))
        .resolves.toBe(true);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});
