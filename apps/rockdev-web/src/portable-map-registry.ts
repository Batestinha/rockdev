const imagery = new Map<string,{url:string;minimumZoom:number;maximumZoom:number}>();
let mapSources:Set<string>|undefined;
export function replacePortableMapSources(sources:readonly {sourceId:string;sourceVersion:string}[]):void {
  mapSources=new Set(sources.map(source=>`${source.sourceId}\0${source.sourceVersion}`));
}
export function portableMapSourceAvailable(sourceId:string,sourceVersion:string):boolean|undefined {
  return mapSources?.has(`${sourceId}\0${sourceVersion}`);
}
export function clearPortableImagery(): void { imagery.clear(); }
export function mountPortableImagery(sourceId:string,sourceVersion:string,binding:{url:string;minimumZoom:number;maximumZoom:number}):void {
  imagery.clear();imagery.set(`${sourceId}\0${sourceVersion}`,binding);
}
export function portableImagery(sourceId:string,sourceVersion:string) {
  return imagery.get(`${sourceId}\0${sourceVersion}`);
}
export const PORTABLE_ROUTING_CACHE="topomare-rockdev-portable-routing-v3";
const ACTIVE_ROUTING = "https://rockdev.invalid/portable-routing-active";
const routingCacheName = (sha: string) => `${PORTABLE_ROUTING_CACHE}:${sha}`;

export async function mountedRoutingResponse(url: string): Promise<Response | undefined> {
  const index = await caches.open(PORTABLE_ROUTING_CACHE);
  const pointer = await index.match(ACTIVE_ROUTING);
  if (!pointer) return undefined;
  const digest = await pointer.text();
  if (!/^[a-f0-9]{64}$/u.test(digest)) throw new Error("Invalid mounted routing identity");
  return (await caches.open(routingCacheName(digest))).match(url);
}

/** Stage a complete verified graph set before switching the active cache. The
 * current file remains the durable copy; encrypted field work is separate. */
export async function replacePortableRouting(sha: string, files: {url:string;body:Blob}[]): Promise<void> {
  if (!/^[a-f0-9]{64}$/u.test(sha) || files.length > 48 || files.reduce((n,f)=>n+f.body.size,0)>67_108_864)
    throw new Error("Portable routing exceeds its bound");
  const index = await caches.open(PORTABLE_ROUTING_CACHE);
  const previous = await (await index.match(ACTIVE_ROUTING))?.text();
  const name = routingCacheName(sha);
  if (previous === sha) return;
  // At most one current and one staging set, each at most 64 MiB.
  for (const key of await caches.keys()) if (key.startsWith(`${PORTABLE_ROUTING_CACHE}:`) &&
      key !== routingCacheName(previous ?? "")) await caches.delete(key);
  try {
    const staged = await caches.open(name);
    for (const file of files) await staged.put(file.url, new Response(file.body, {
      headers: {"content-type":"application/x-protobuf","content-length":String(file.body.size),"x-rockdev-pack":sha},
    }));
    await index.put(ACTIVE_ROUTING, new Response(sha));
  } catch (error) { await caches.delete(name).catch(()=>false); throw error; }
  if (previous) await caches.delete(routingCacheName(previous)).catch(()=>false);
}
