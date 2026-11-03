/// <reference lib="webworker" />
import {createOfflineShell,type ShellAsset} from '@topomare/rockexplorer/map/offline-shell';
import { NavigationRoute, registerRoute } from "workbox-routing";
import { ROCKDEV_NAVIGATION_FALLBACK_DENYLIST } from "./service-worker-policy.js";
import {isolatedAppResponse} from './service-worker-isolation.js';

declare const self: ServiceWorkerGlobalScope & { __WB_MANIFEST: Array<ShellAsset> };

const assets=self.__WB_MANIFEST;
const version=assets.find(entry=>entry.url==='index.html')?.revision;
if(!version)throw Error('Offline shell revision is missing');
const shell=createOfflineShell({assets,cacheName:'topomare-rockdev-shell-v2-'+version,
  canPrepareBackground:async()=>(await self.clients.matchAll({type:'window',includeUncontrolled:true}))
    .some(client=>client.visibilityState==='visible'&&client.url.startsWith(self.registration.scope)),
  retainedCachePrefixes:['topomare-rockdev-shell-v2-','workbox-precache-v2-'],normalize:isolatedAppResponse});
self.addEventListener('install',event=>event.waitUntil(shell.install()));

// Register before asset routing: otherwise / and /index.html keep returning
// an old application even when the server and API have already been upgraded.
registerRoute(new NavigationRoute(async (options) => {
  shell.pause(15000);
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
    return await shell.match('/index.html')??new Response('Offline application is not prepared',{status:503});
  } finally {
    clearTimeout(timeout);
  }
}, { denylist: ROCKDEV_NAVIGATION_FALLBACK_DENYLIST }));

registerRoute(({url,request})=>request.method==='GET'&&url.origin===self.location.origin&&shell.has(url.pathname),({request,event})=>shell.fetch(request,work=>event.waitUntil(work)));

self.addEventListener("message", (event) => {
  if(event.data?.type==='ROCKEXPLORER_SHELL_BUSY')shell.pause(Number(event.data.milliseconds)||0);
  if(event.data?.type==='ROCKEXPLORER_PREPARE_SHELL')event.waitUntil((event.data.explicit?shell.prepare():shell.prepareBackground())
    .then(()=>event.ports[0]?.postMessage({ready:true}),()=>event.ports[0]?.postMessage({ready:false})));
  if (event.data?.type === "SKIP_WAITING") event.waitUntil(self.skipWaiting());
});
self.addEventListener("activate", (event) => {
  event.waitUntil(self.clients.claim().then(()=>shell.cleanup()));
});
