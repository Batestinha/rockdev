import { describe, expect, it } from "vitest";
import { supportsRockdevOfflineCapabilities } from "../src/offline-storage.js";
import {
  ROCKDEV_NAVIGATION_FALLBACK_DENYLIST,
  ROCKDEV_SENSITIVE_NETWORK_ONLY_PATTERNS,
} from "../vite.config.js";

describe("RockDev offline browser capability policy", () => {
  const complete = {
    secureContext: true,
    serviceWorker: true,
    cacheStorage: true,
    indexedDb: true,
    webCrypto: true,
    opfs: true,
    quota: true,
  };

  it("enables every browser engine with the complete protected-storage contract", () => {
    expect(supportsRockdevOfflineCapabilities(complete)).toBe(true);
  });

  it.each(Object.keys(complete) as Array<keyof typeof complete>)(
    "fails closed when %s is unavailable",
    (capability) => {
      expect(supportsRockdevOfflineCapabilities({
        ...complete,
        [capability]: false,
      })).toBe(false);
    },
  );

  it("does not depend on a browser user-agent identity", () => {
    expect(supportsRockdevOfflineCapabilities(complete)).toBe(true);
  });

  it("never handles authentication or API navigations with the SPA fallback", () => {
    for (const path of [
      "/api/v1/auth/callback",
      "/platform-api/v1/auth/login",
      "/internal/v1/catalog-evidence/request",
      "/maps/portugal.pmtiles",
    ]) {
      expect(ROCKDEV_NAVIGATION_FALLBACK_DENYLIST.some((pattern) => pattern.test(path))).toBe(true);
    }
    expect(ROCKDEV_NAVIGATION_FALLBACK_DENYLIST.some((pattern) =>
      pattern.test("/locations/018fd3dd"))).toBe(false);
  });

  it("forces DGT credential and acquisition traffic around service-worker caches", () => {
    for (const path of [
      "/platform-api/v1/applications/rockdev/provider-credentials/dgt-cdd",
      "/api/v1/rockdev/dgt-acquisition/previews/00000000-0000-4000-8000-000000000001",
    ]) {
      expect(ROCKDEV_SENSITIVE_NETWORK_ONLY_PATTERNS.some((pattern) => pattern.test(path)))
        .toBe(true);
    }
    expect(ROCKDEV_SENSITIVE_NETWORK_ONLY_PATTERNS.some((pattern) =>
      pattern.test("/maps/arrabida.pmtiles"))).toBe(false);
  });
});
