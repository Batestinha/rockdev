import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const workbox = vi.hoisted(() => ({
  routes: [] as Array<{ handler: (options: {request:Request}) => Promise<Response>; options: { denylist: RegExp[] } }>,
  assets: undefined as undefined|((options:{request:Request;event:{waitUntil:(promise:Promise<unknown>)=>void}})=>Promise<Response>), network: vi.fn(),
}));
vi.mock("workbox-routing", () => ({
  registerRoute: (route: typeof workbox.routes[number]|unknown,handler?:typeof workbox.assets) => {
    if(handler)workbox.assets=handler;else workbox.routes.push(route as typeof workbox.routes[number]);
  },
  NavigationRoute: class {
    constructor(public handler: typeof workbox.routes[number]["handler"], public options: { denylist: RegExp[] }) {}
  },
}));

describe("Rockdev service worker navigation and activation", () => {
  beforeEach(() => { vi.resetModules(); vi.clearAllMocks(); workbox.routes.length = 0;workbox.assets=undefined; });
  afterEach(() => { vi.unstubAllGlobals(); });

  async function loadWorker() {
    const events = new Map<string, (event: Record<string, unknown>) => void>();
    const entries=new Map<string,Response>();
    const cache={match:async(path:string)=>entries.get(path)?.clone(),put:async(path:string,response:Response)=>{entries.set(path,response.clone());}};
    vi.stubGlobal('caches',{open:async()=>cache,keys:async()=>[]});
    const location={origin:'https://rockdev.example'};vi.stubGlobal('location',location);
    const worker = {
      location,
      __WB_MANIFEST: [{ url: "index.html", revision: "qualified-current-revision",core:true },{url:'assets/current-abcdefgh.js',core:true}],
      addEventListener: (type: string, handler: (event: Record<string, unknown>) => void) => events.set(type, handler),
      clients: { claim: vi.fn(async () => undefined), matchAll: vi.fn() },
      skipWaiting: vi.fn(async () => undefined),
    };
    vi.stubGlobal("self", worker);
    vi.stubGlobal("fetch", workbox.network);
    await import("../src/sw.js");
    return { worker, events, entries,navigate: workbox.routes[0]!.handler };
  }
  const navigation=()=>({request:new Request('https://rockdev.example/')});

  it("requests current navigation HTML without the HTTP cache", async () => {
    const { navigate } = await loadWorker();
    workbox.network.mockResolvedValue(new Response("new application, mapPack 4"));
    const result=await navigate(navigation());
    expect(await result.text()).toBe('new application, mapPack 4');
    expect(result.headers.get('Cross-Origin-Embedder-Policy')).toBe('require-corp');
    expect(workbox.network).toHaveBeenCalledWith("https://rockdev.example/", {
      cache: "no-store", credentials: "same-origin", signal: expect.any(AbortSignal),
    });
  });

  it.each(["network", "server"])("keeps the worker's exact cached shell available after a %s failure", async (failure) => {
    const { navigate,entries } = await loadWorker();
    if (failure === "network") workbox.network.mockRejectedValue(new Error("offline"));
    else workbox.network.mockResolvedValue(new Response("unavailable", { status: 503 }));
    entries.set('/index.html',new Response("qualified offline shell"));
    const result=await navigate(navigation());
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

  it.each([false,true])('adds isolation to public asset responses (cached: %s)',async(cached)=>{
    const {entries}=await loadWorker();
    const response=new Response('current artifact',{headers:{'Content-Type':'text/javascript','Cache-Control':'no-store'}});
    if(cached)entries.set('/assets/current-abcdefgh.js',response);else workbox.network.mockResolvedValue(response);
    const pending:Promise<unknown>[]=[];
    const waitUntil=vi.fn((promise:Promise<unknown>)=>{pending.push(promise);});
    const result=await workbox.assets!({request:new Request('https://rockdev.example/assets/current-abcdefgh.js'),event:{waitUntil}});
    await Promise.all(pending);
    expect(await result.text()).toBe('current artifact');
    expect(result.headers.get('Cross-Origin-Embedder-Policy')).toBe('require-corp');
    expect(result.headers.get('Cache-Control')).toBe('no-store');
    if(cached)expect(workbox.network).not.toHaveBeenCalled();
    else {
      expect(waitUntil).toHaveBeenCalledOnce();
      expect(await entries.get('/assets/current-abcdefgh.js')?.text()).toBe('current artifact');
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
