/// <reference lib="webworker" />
import { addPlugins,cleanupOutdatedCaches, createHandlerBoundToURL, precacheAndRoute, type PrecacheEntry } from "workbox-precaching";
import { NavigationRoute, registerRoute } from "workbox-routing";
import { ROCKDEV_NAVIGATION_FALLBACK_DENYLIST } from "./service-worker-policy.js";
import {isolatedAppResponse} from './service-worker-isolation.js';

declare const self: ServiceWorkerGlobalScope & { __WB_MANIFEST: Array<PrecacheEntry | string> };

// Register before precache routing: otherwise / and /index.html keep returning
// an old application even when the server and API have already been upgraded.
registerRoute(new NavigationRoute(async (options) => {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 5_000);
  try {
    // Fetch the URL as a fresh same-origin request. Workbox deliberately ignores
    // fetchOptions for navigate requests, so setting its cache option would not
    // actually bypass an old HTTP-cached application shell.
    const response = await fetch(options.request.url, {
      cache: "no-store", credentials: "same-origin", signal: controller.signal,
    });
    if (response.status >= 500) throw new Error("Application server unavailable");
    return isolatedAppResponse(response);
  } catch {
    // Workbox selects this worker's exact revision, not an arbitrary cached HTML
    // response. API responses and the protected offline workspace are untouched.
    return isolatedAppResponse(await createHandlerBoundToURL("/index.html")(options));
  } finally {
    clearTimeout(timeout);
  }
}, { denylist: ROCKDEV_NAVIGATION_FALLBACK_DENYLIST }));

addPlugins([{cachedResponseWillBeUsed:async({cachedResponse})=>cachedResponse?isolatedAppResponse(cachedResponse):undefined,
  fetchDidSucceed:async({response})=>isolatedAppResponse(response)}]);
precacheAndRoute(self.__WB_MANIFEST);
cleanupOutdatedCaches();

self.addEventListener("message", (event) => {
  if (event.data?.type === "SKIP_WAITING") event.waitUntil(self.skipWaiting());
});
self.addEventListener("activate", (event) => {
  event.waitUntil(self.clients.claim());
});
