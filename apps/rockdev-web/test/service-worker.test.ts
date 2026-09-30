import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const workbox = vi.hoisted(() => ({
  order: [] as string[],
  routes: [] as Array<{ handler: (options: unknown) => Promise<Response>; options: { denylist: RegExp[] } }>,
  network: vi.fn(), fallback: vi.fn(), cleanup: vi.fn(), addPlugins: vi.fn(),
}));
vi.mock("workbox-routing", () => ({
  registerRoute: (route: typeof workbox.routes[number]) => { workbox.order.push("navigation"); workbox.routes.push(route); },
  NavigationRoute: class {
    constructor(public handler: typeof workbox.routes[number]["handler"], public options: { denylist: RegExp[] }) {}
  },
}));
vi.mock("workbox-precaching", () => ({
  addPlugins: workbox.addPlugins,
  cleanupOutdatedCaches: workbox.cleanup,
  precacheAndRoute: () => { workbox.order.push("precache"); },
  createHandlerBoundToURL: (url: string) => {
    expect(url).toBe("/index.html");
    return workbox.fallback;
  },
}));

describe("Rockdev service worker navigation and activation", () => {
  beforeEach(() => { vi.resetModules(); vi.clearAllMocks(); workbox.order.length = 0; workbox.routes.length = 0; });
  afterEach(() => { vi.unstubAllGlobals(); });

  async function loadWorker() {
    const events = new Map<string, (event: Record<string, unknown>) => void>();
    const worker = {
      __WB_MANIFEST: [{ url: "/index.html", revision: "qualified-current-revision" }],
      addEventListener: (type: string, handler: (event: Record<string, unknown>) => void) => events.set(type, handler),
      clients: { claim: vi.fn(async () => undefined), matchAll: vi.fn() },
      skipWaiting: vi.fn(async () => undefined),
    };
    vi.stubGlobal("self", worker);
    vi.stubGlobal("fetch", workbox.network);
    await import("../src/sw.js");
    return { worker, events, navigate: workbox.routes[0]!.handler };
  }

  it("routes navigation before cached index matching and requests current HTML without the HTTP cache", async () => {
    const { navigate } = await loadWorker();
    const current = new Response("new application, mapPack 4"); workbox.network.mockResolvedValue(current);
    expect(workbox.order).toEqual(["navigation", "precache"]);
    const result=await navigate({ request: { mode: "navigate", url: "https://rockdev.example/" } });
    expect(await result.text()).toBe('new application, mapPack 4');
    expect(result.headers.get('Cross-Origin-Embedder-Policy')).toBe('require-corp');
    expect(workbox.network).toHaveBeenCalledWith("https://rockdev.example/", {
      cache: "no-store", credentials: "same-origin", signal: expect.any(AbortSignal),
    });
    expect(workbox.fallback).not.toHaveBeenCalled();
  });

  it.each(["network", "server"])("keeps the worker's exact precached shell available after a %s failure", async (failure) => {
    const { navigate } = await loadWorker();
    if (failure === "network") workbox.network.mockRejectedValue(new Error("offline"));
    else workbox.network.mockResolvedValue(new Response("unavailable", { status: 503 }));
    const retained = new Response("qualified offline shell"); workbox.fallback.mockResolvedValue(retained);
    const result=await navigate({ request: { mode: "navigate", url: "https://rockdev.example/" } });
    expect(await result.text()).toBe('qualified offline shell');
    expect(result.headers.get('Cross-Origin-Opener-Policy')).toBe('same-origin');
    expect(result.headers.get('Cross-Origin-Embedder-Policy')).toBe('require-corp');
  });

  it("does not intercept API, authentication, map archive or internal navigation", async () => {
    await loadWorker();
    for (const path of ["/api", "/api?query=x", "/api/v1/rockdev/bootstrap", "/platform-api/v1/auth/callback", "/drawpile-auth/", "/maps/a.pmtiles", "/internal/v1/x"]) {
      expect(workbox.routes[0]!.options.denylist.some((pattern) => pattern.test(path))).toBe(true);
    }
  });

  it('adds isolation to the current precached document and worker responses',async()=>{
    await loadWorker();
    const [plugin]=workbox.addPlugins.mock.calls[0]![0];
    expect(await plugin.cachedResponseWillBeUsed({cachedResponse:undefined})).toBeUndefined();
    for(const callback of [plugin.cachedResponseWillBeUsed,plugin.fetchDidSucceed]){
      const response=new Response('current artifact',{headers:{'Content-Type':'text/javascript','Cache-Control':'no-store'}});
      const result=await callback({cachedResponse:response,response});
      expect(await result.text()).toBe('current artifact');
      expect(result.headers.get('Cross-Origin-Embedder-Policy')).toBe('require-corp');
      expect(result.headers.get('Cache-Control')).toBe('no-store');
    }
  });

  it("waits for an explicit activation request and never force-navigates any tab", async () => {
    const { worker, events } = await loadWorker();
    expect(worker.skipWaiting).not.toHaveBeenCalled();
    const waiting: Promise<unknown>[] = [];
    const waitUntil = (promise: Promise<unknown>) => { waiting.push(promise); };
    events.get("message")!({ data: { type: "UNRELATED" }, waitUntil });
    expect(worker.skipWaiting).not.toHaveBeenCalled();
    events.get("message")!({ data: { type: "SKIP_WAITING" }, waitUntil });
    events.get("activate")!({ waitUntil });
    await Promise.all(waiting);
    expect(worker.skipWaiting).toHaveBeenCalledOnce();
    expect(worker.clients.claim).toHaveBeenCalledOnce();
    expect(worker.clients.matchAll).not.toHaveBeenCalled();
  });
});
