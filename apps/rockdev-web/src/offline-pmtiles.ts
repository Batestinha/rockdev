import {installNavigationDataset} from './navigation-storage.js';
import {mountOfflineGeology} from './offline-geology.js';
import {mountFrozenMapLayers} from "./offline-map-layers.js";
import {
  canonicalJson,mapCatalogV4,mapCatalogV5,assertPackImageryProvenance, assertOfflineGeologyAssets, OfflineGeologyPacketSchema, type OfflineGeologyPacket, boundsIntersect, polygonBounds, createNationalMapPackPlan,
  NationalMapPackManifestSchema, GeographicOfflineRegionSchema, type GeographicOfflineRegion,
  type NationalMapPackManifest,
  type RockdevNationalMapCatalog,
} from "@topomare/rockdev-contracts";
import { clearPortableImagery, mountPortableImagery, replacePortableMapSources } from "./portable-map-registry.js";
import { PMTiles, Protocol, EtagMismatch, type RangeResponse, type Source } from "pmtiles";
import {MapResourceError,httpMapError,safeMapError,transientMapError,abortMapRequest,mapWithAbort} from './map-resource-error.js';
import { storeGeographicSearchRegion } from "./geographic-search-offline.js";
import {verifyApproachShardBlob} from './approach-network-worker-core.js';
import {mountPortableApproachNetworks} from './approach-network-offline.js';
import {displayTerrainImage} from './display-terrain-png.js';
import type {AddProtocolAction} from 'maplibre-gl';

const RANGE_CACHE = "topomare-rockdev-pmtiles-ranges-v1";
const MAXIMUM_RANGE_BYTES = 32 * 1024 * 1024;
const SAVED_RANGE_LOOKUP_MS = 250;
const USTAR_BLOCK_BYTES = 512;

async function readExactRange(response: Response, expectedBytes: number,signal?:AbortSignal): Promise<ArrayBuffer> {
  const declared = response.headers.get("content-length");
  if (declared !== null && Number(declared) !== expectedBytes) {
    throw new MapResourceError('INVALID_RANGE');
  }
  if (!response.body) throw new MapResourceError('INVALID_RANGE');
  const reader = response.body.getReader();
  const result = new Uint8Array(expectedBytes);
  let offset = 0;
  try {
    while (true) {
      const next = await (signal?mapWithAbort(reader.read(),signal):reader.read());
      if (next.done) break;
      if (offset + next.value.byteLength > expectedBytes) {
        throw new MapResourceError('INVALID_RANGE');
      }
      result.set(next.value, offset);
      offset += next.value.byteLength;
    }
  } catch (error) {
    void reader.cancel().catch(() => undefined);
    throw error;
  }finally{reader.releaseLock();}
  if (offset !== expectedBytes) throw new MapResourceError('INVALID_RANGE');
  return result.buffer;
}

export class PersistentRangeSource implements Source {
  constructor(
    private readonly url: string,
    private readonly sourceVersion: string,
  ) {}

  getKey(): string { return this.url; }

  async getBytes(
    offset: number,
    length: number,
    signal?: AbortSignal,
    etag?: string,
  ): Promise<RangeResponse> {
    signal=signal?AbortSignal.any([signal,AbortSignal.timeout(20000)]):AbortSignal.timeout(20000);
    if (!Number.isSafeInteger(offset) || offset < 0 ||
        !Number.isSafeInteger(length) || length < 1 || length > MAXIMUM_RANGE_BYTES) {
      throw new Error("PMTiles requested an invalid or oversized byte range");
    }
    abortMapRequest(signal);
    // Persistence is optional while online. CacheStorage can be unavailable,
    // full, or blocked; none of those may discard a valid network response.
    const openedCache=mapWithAbort(Promise.resolve().then(()=>caches.open(RANGE_CACHE)),signal).catch(()=>undefined);
    const cacheRequest = new Request(this.cacheKey(offset, length));
    let networkError:MapResourceError|undefined;
    if (navigator.onLine) {
      // Bytes saved under the etag the archive just reported are the same bytes the network would
      // return. The header read at offset 0 stays on the network: the PMTiles client rereads it after
      // an etag mismatch, so that is how a replaced archive stops matching what was saved.
      if(etag&&offset>0){
        const saved=await this.readSavedForEtag(openedCache,cacheRequest,length,etag,signal);
        if(saved)return saved;
      }
      try {
        const headers = new Headers({ range: `bytes=${offset}-${offset + length - 1}` });
        if (etag) headers.set("if-match", etag);
        const response = await fetch(this.url, {
          headers,
          redirect: "error",
          ...(signal ? { signal } : {}),
        });
        if(response.status===412||response.status===416){await response.body?.cancel();throw new EtagMismatch('Map archive changed');}
        if(response.status!==206){await response.body?.cancel();throw httpMapError(response.status);}
        const returnedEtag = response.headers.get("etag") ?? undefined;
        if(etag&&returnedEtag!==etag){await response.body?.cancel();throw new EtagMismatch('Map archive changed');}
        const range=/^bytes (\d+)-(\d+)\/(\d+)$/u.exec(response.headers.get('content-range')??'');
        const start=Number(range?.[1]),end=Number(range?.[2]),total=Number(range?.[3]);
        if(!range||![start,end,total].every(Number.isSafeInteger)||start!==offset||end<start||
          total<=end||end!==Math.min(offset+length-1,total-1)){
          await response.body?.cancel();throw new MapResourceError('INVALID_RANGE');
        }
        const bytes = await readExactRange(response,end-start+1,signal);
        abortMapRequest(signal);
        // Optional persistence must not delay valid online bytes, even if the
        // browser's CacheStorage is blocked rather than explicitly rejecting.
        void openedCache.then(cache=>cache?.put(cacheRequest, new Response(bytes, {
          headers: {
            "content-type": "application/octet-stream",
            'content-range':response.headers.get('content-range')!,
            ...(returnedEtag ? { etag: returnedEtag } : {}),
          },
        }))).catch(()=>undefined);
        return { data: bytes, ...(returnedEtag ? { etag: returnedEtag } : {}) };
      } catch (error) {
        abortMapRequest(signal);
        if(error instanceof EtagMismatch||!transientMapError(error))throw error;
        networkError=safeMapError(error);
      }
    }
    const cache=await mapWithAbort(openedCache,signal);
    const cached=cache?await mapWithAbort(cache.match(cacheRequest),signal).catch(()=>undefined):undefined;
    abortMapRequest(signal);
    if (!cached) throw networkError??new MapResourceError('OFFLINE_MISS');
    const cachedEtag=cached.headers.get('etag')??undefined;
    if(etag&&cachedEtag!==etag){await cached.body?.cancel();throw new EtagMismatch('Saved map archive changed');}
    const savedRange=/^bytes (\d+)-(\d+)\/(\d+)$/u.exec(cached.headers.get('content-range')??'');
    const expected=savedRange?Number(savedRange[2])-Number(savedRange[1])+1:length;
    if(savedRange&&(Number(savedRange[1])!==offset||expected<1||expected>length))throw new MapResourceError('INVALID_RANGE');
    return {
      data: await readExactRange(cached,expected,signal),
      ...(cached.headers.get("etag") ? { etag: cached.headers.get("etag")! } : {}),
    };
  }

  /** A saved copy may only ever save time: a slow, blocked or unusable cache falls through to the network. */
  private async readSavedForEtag(openedCache:Promise<Cache|undefined>,cacheRequest:Request,length:number,etag:string,signal:AbortSignal):Promise<RangeResponse|undefined>{
    const read=async():Promise<RangeResponse|undefined>=>{
      try {
        const cached=await (await openedCache)?.match(cacheRequest);
        if(!cached)return undefined;
        const range=/^bytes (\d+)-(\d+)\/(\d+)$/u.exec(cached.headers.get('content-range')??''),expected=range?Number(range[2])-Number(range[1])+1:0;
        if(cached.headers.get('etag')!==etag||expected<1||expected>length){void cached.body?.cancel().catch(()=>undefined);return undefined;}
        return {data:await readExactRange(cached,expected,signal),etag};
      } catch {return undefined;}
    };
    let timer:ReturnType<typeof setTimeout>|undefined;
    const saved=await Promise.race([read(),new Promise<undefined>(resolve=>{timer=setTimeout(()=>resolve(undefined),SAVED_RANGE_LOOKUP_MS);})]);
    clearTimeout(timer);abortMapRequest(signal);
    return saved;
  }

  private cacheKey(offset: number, length: number): string {
    const key = new URL(this.url);
    key.searchParams.set("rockdev-offline-source", this.sourceVersion);
    key.searchParams.set("rockdev-offline-range", `${offset}-${length}`);
    return key.href;
  }
}

class PortableBundleSource implements Source {
  constructor(
    private readonly key: string,
    private readonly file: File,
    private readonly start: number,
    private readonly byteSize: number,
  ) {}

  getKey(): string { return this.key; }

  async getBytes(offset: number, length: number): Promise<RangeResponse> {
    if (!Number.isSafeInteger(offset) || offset < 0 || !Number.isSafeInteger(length) ||
        length < 1 || length > MAXIMUM_RANGE_BYTES || offset + length > this.byteSize) {
      throw new Error("Portable bundle PMTiles requested an invalid byte range");
    }
    const data = await this.file.slice(
      this.start + offset,
      this.start + offset + length,
    ).arrayBuffer();
    if (data.byteLength !== length) throw new Error("Portable bundle PMTiles range was truncated");
    return { data };
  }
}

// Catalog descriptors already carry layer names, bounds and attribution.
const protocol = new Protocol({ metadata: false });
const displayTerrariumArchives=new Set<string>();
const mapTile:AddProtocolAction=async(request,controller)=>{
  const response=await protocol.tilev4(request,controller);
  // PMTiles returns null for an absent raster tile. MapLibre 5's image queue
  // never settles null images; its supported 404 path marks the tile absent
  // and can overzoom a real ancestor. Never fabricate imagery or elevations.
  if(response.data===null)throw new MapResourceError('HTTP',404);
  const archive=/^pmtiles:\/\/(.+)\/\d+\/\d+\/\d+(?:\.[a-z]+)?$/u.exec(request.url)?.[1];
  if(archive&&displayTerrariumArchives.has(archive)&&response.data instanceof Uint8Array){
    const image=await displayTerrainImage(response.data,controller.signal);
    if(controller.signal.aborted){image.close();abortMapRequest(controller.signal);}
    return {data:image,...(response.cacheControl?{cacheControl:response.cacheControl}:{}),...(response.expires?{expires:response.expires}:{})};
  }
  return {data:response.data,...(response.cacheControl?{cacheControl:response.cacheControl}:{}),...(response.expires?{expires:response.expires}:{})};
};
let installed = false;
const archives = new Map<string, PMTiles>();
const nationalArchiveKeys = new Set<string>();

function parsePortableOctal(bytes: Uint8Array): number {
  const decoded = new TextDecoder("ascii", { fatal: true }).decode(bytes);
  if (!/^[0-7 ]*[0-7]\0? ?$/u.test(decoded)) {
    throw new Error("Portable bundle contains a malformed USTAR number");
  }
  const digits = decoded.replaceAll("\0", "").trim();
  const value = digits.length === 0 ? 0 : Number.parseInt(digits, 8);
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new Error("Portable bundle USTAR number exceeds browser integer safety");
  }
  return value;
}

export function parseNormalizedUstarHeader(bytes: Uint8Array): { name: string; byteSize: number } {
  if (bytes.byteLength !== USTAR_BLOCK_BYTES) {
    throw new Error("Portable bundle USTAR header is truncated");
  }
  const ascii = (start: number, end: number) =>
    new TextDecoder("ascii", { fatal: true }).decode(bytes.subarray(start, end));
  if (ascii(257, 263) !== "ustar\0" || ascii(263, 265) !== "00" || bytes[156] !== 0x30 ||
      bytes.subarray(345, 500).some((byte) => byte !== 0)) {
    throw new Error("Portable bundle is not a normalized USTAR file");
  }
  const declaredChecksum = parsePortableOctal(bytes.subarray(148, 156));
  let checksum = 0;
  for (let index = 0; index < bytes.byteLength; index += 1) {
    checksum += index >= 148 && index < 156 ? 0x20 : bytes[index]!;
  }
  if (checksum !== declaredChecksum) {
    throw new Error("Portable bundle USTAR header checksum is invalid");
  }
  if (parsePortableOctal(bytes.subarray(100, 108)) !== 0o644 ||
      parsePortableOctal(bytes.subarray(108, 116)) !== 0 ||
      parsePortableOctal(bytes.subarray(116, 124)) !== 0 ||
      parsePortableOctal(bytes.subarray(136, 148)) !== 0) {
    throw new Error("Portable bundle USTAR metadata is not deterministic");
  }
  const nameBytes = bytes.subarray(0, 100);
  const zero = nameBytes.indexOf(0);
  const name = ascii(0, zero < 0 ? 100 : zero);
  if (!/^[A-Za-z0-9./_-]+$/u.test(name) ||
      nameBytes.subarray(zero < 0 ? 100 : zero).some((byte) => byte !== 0)) {
    throw new Error("Portable bundle USTAR entry name is invalid");
  }
  return { name, byteSize: parsePortableOctal(bytes.subarray(124, 136)) };
}

function paddedUstarSize(byteSize: number): number {
  return Math.ceil(byteSize / USTAR_BLOCK_BYTES) * USTAR_BLOCK_BYTES;
}

function parsePortablePmtilesHeader(bytes: Uint8Array, fileSize: number) {
  if (bytes.byteLength !== 127 || new TextDecoder("ascii").decode(bytes.subarray(0, 7)) !== "PMTiles" ||
      bytes[7] !== 3) throw new Error("Portable source does not have an exact PMTiles v3 header");
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const integer = (offset: number) => {
    const value = Number(view.getBigUint64(offset, true));
    if (!Number.isSafeInteger(value) || value < 0) throw new Error("Portable PMTiles offset is invalid");
    return value;
  };
  const header = {
    specVersion: 3 as const,
    rootOffset: integer(8), rootLength: integer(16),
    tileDataOffset: integer(56), tileDataLength: integer(64),
    minimumZoom: bytes[100]!, maximumZoom: bytes[101]!,
  };
  if (header.rootLength < 1 || header.minimumZoom > header.maximumZoom || header.maximumZoom > 19 ||
      header.rootOffset + header.rootLength > fileSize ||
      header.tileDataOffset + header.tileDataLength > fileSize) {
    throw new Error("Portable PMTiles header offsets or zoom range are invalid");
  }
  return header;
}

export async function hashPortableBlob(
  blob: Blob,
  maximumBytes: number,
  onProgress?: (completed: number, total: number) => void,
): Promise<string> {
  const worker = new Worker(new URL("./portable-pmtiles-worker.ts", import.meta.url), { type: "module" });
  try {
    return await new Promise<string>((resolvePromise, reject) => {
      worker.onmessage = (event: MessageEvent<{
        type: "PROGRESS" | "COMPLETE" | "ERROR";
        completed?: number;
        total?: number;
        sha256?: string;
        byteSize?: number;
        message?: string;
      }>) => {
        if (event.data.type === "PROGRESS") {
          onProgress?.(event.data.completed ?? 0, event.data.total ?? blob.size);
        } else if (event.data.type === "COMPLETE" && event.data.byteSize === blob.size &&
            /^[a-f0-9]{64}$/u.test(event.data.sha256 ?? "")) {
          resolvePromise(event.data.sha256!);
        } else if (event.data.type === "ERROR") {
          reject(new Error(event.data.message ?? "Portable file verification failed"));
        } else reject(new Error("Portable file verifier returned an invalid result"));
      };
      worker.onerror = () => reject(new Error("Portable file verifier failed"));
      worker.postMessage({ blob, maximumBytes });
    });
  } finally { worker.terminate(); }
}

export function installPersistentPmtilesProtocol(
  addProtocol: (scheme: string, handler: AddProtocolAction) => void,
  url: string,
  sourceVersion: string,
  displayTerrarium=false,
): PMTiles {
  if(displayTerrarium)displayTerrariumArchives.add(url);
  if (!installed) {
    addProtocol("pmtiles", mapTile);
    installed = true;
  }
  const key = `${sourceVersion}\u0000${url}`;
  let archive = archives.get(key);
  if (!archive) {
    archive = new PMTiles(new PersistentRangeSource(url, sourceVersion));
    protocol.add(archive);
    archives.set(key, archive);
  }
  return archive;
}

export function openPersistentPmtiles(url: string, sourceVersion: string): PMTiles {
  const key = `${sourceVersion}\u0000${url}`;
  let archive = archives.get(key);
  if (!archive) {
    archive = new PMTiles(new PersistentRangeSource(url, sourceVersion));
    archives.set(key, archive);
  }
  return archive;
}

export interface MountedNationalMapPack {
  schemaVersion: 5|6|7|8|9|10|11|12|13; catalogVersion: string; outerSha256: string; byteSize: number;
  manifest: NationalMapPackManifest;
  navigation?:{id:string;datasetId:string}|undefined;
}
export async function verifyAndMountNationalMapPack(
  file: File, catalog: RockdevNationalMapCatalog,
  onProgress?: (completed: number, total: number) => void,
  beforeMount?: (manifest:NationalMapPackManifest)=>void|Promise<void>,
): Promise<MountedNationalMapPack> {
  const match=/^rockdev-portugal-([a-f0-9]{64})\.rockdev-map-pack$/u.exec(file.name);
  if(!match||file.size<1536||file.size>17_179_869_184)throw new Error("This is not a bounded national map bundle");
  const outerSha256=await hashPortableBlob(file,17_179_869_184,onProgress);
  if(outerSha256!==match[1])throw new Error("Map bundle bytes differ from the filename digest");
  let offset=0,manifest:NationalMapPackManifest|undefined,geographic:GeographicOfflineRegion|undefined,geology:OfflineGeologyPacket|undefined;
  const entries:{offset:number;size:number}[]=[];
  const networkFiles=new Map<string,Blob>();
  for(let index=-1;index<(manifest?.files.length??0);index++) {
    const entry=parseNormalizedUstarHeader(new Uint8Array(await file.slice(offset,offset+512).arrayBuffer()));offset+=512;
    const expected=index===-1?"manifest.json":manifest!.files[index]!.path;
    if(entry.name!==expected||offset+entry.byteSize>file.size)throw new Error("Map bundle entries differ from their frozen manifest");
    if(index===-1) {
      if(entry.byteSize<2||entry.byteSize>8*1024**2)throw new Error("Map manifest exceeds its size bound");
      const text=new TextDecoder("utf-8",{fatal:true}).decode(await file.slice(offset,offset+entry.byteSize).arrayBuffer());
      manifest=NationalMapPackManifestSchema.parse(JSON.parse(text));
      const digest=async(value:unknown)=>{
        const bytes=await crypto.subtle.digest("SHA-256",new TextEncoder().encode(canonicalJson(value)));
        return [...new Uint8Array(bytes)].map(b=>b.toString(16).padStart(2,"0")).join("");
      };
      const {manifestSha256,...unsigned}=manifest;
      if(text!==canonicalJson(manifest)||await digest(unsigned)!==manifestSha256||await digest(manifest.plan)!==manifest.planSha256)
        throw new Error("Map bundle manifest digest differs");
      // Legacy bundles retain their frozen catalog, including retired sources
      // that were never selected. Compare only the maps this bundle will mount;
      // their complete source and coverage bindings must still be approved.
      const approvedCatalog=manifest.schemaVersion<12?mapCatalogV4(catalog):manifest.schemaVersion===12?mapCatalogV5(catalog):catalog;
      const legacyProjection=manifest.schemaVersion<8||((catalog.schemaVersion===5||catalog.schemaVersion===6)&&manifest.schemaVersion<12)||(catalog.schemaVersion===6&&manifest.schemaVersion===12);
      if(!legacyProjection && canonicalJson(manifest.plan.catalog)!==canonicalJson(approvedCatalog))
        throw new Error("Use the saved map data that belongs to this bundle before mounting it");
      if(legacyProjection){
        const sourceIds=new Set(manifest.files.filter(file=>file.kind==='PMTILES'||file.kind==='ORTHOPHOTO_MOSAIC')
          .map(file=>file.sourceId));
        const products=new Set(manifest.plan.catalog.sources.filter(source=>sourceIds.has(source.sourceId)).flatMap(source=>
          source.role==='IMAGERY_BASEMAP'?['ORTHOPHOTO']:source.role==='VECTOR_BASEMAP'?['VECTOR']:
          source.role==='TRAIL_OVERLAY'?['TRAILS']:source.role==='GEOLOGY_OVERLAY'?['GEOLOGY']:
          source.role==='LIDAR_DEM'?['terrainModel' in source?source.terrainModel:'DTM']:[]));
        const archiveUrls=new Set(manifest.plan.catalog.sources.filter(source=>sourceIds.has(source.sourceId))
          .flatMap(source=>'archiveUrl' in source?[source.archiveUrl]:[]));
        const stable=(value:RockdevNationalMapCatalog)=>({schemaVersion:value.schemaVersion,contract:value.contract,
          territory:value.territory,use:value.use,
          coverage:value.coverage.filter(coverage=>products.has(coverage.product)||
            [...sourceIds].some(id=>coverage.sourceId===id||coverage.sourceId.startsWith(`${id}:`))||
            coverage.hosted.some(archive=>archiveUrls.has(archive.archiveUrl))).sort((a,b)=>a.sourceId.localeCompare(b.sourceId)),
          sources:value.sources.filter(source=>sourceIds.has(source.sourceId)).sort((a,b)=>a.sourceId.localeCompare(b.sourceId))});
        if(canonicalJson(stable(manifest.plan.catalog))!==canonicalJson(stable(approvedCatalog)))
          throw new Error('The saved map sources differ from the approved source index');
      }
      const b=manifest.plan.request.bounds;
      const coverage=manifest.plan.catalog.coverage.filter(s=>s.product==="ORTHOPHOTO" &&
        polygonBounds(s.coverage).some(p=>boundsIntersect(p,[b.west,b.south,b.east,b.north])));
      const hashes=new Map<string,string>();
      for(const value of [coverage,...manifest.plan.mapLayers.layers])hashes.set(canonicalJson(value),await digest(value));
      if(manifest.schemaVersion>=11){const sources={coverage,imagery:manifest.plan.imagery};hashes.set(canonicalJson(sources),await digest(sources));}
      for(const network of manifest.plan.approachNetworks??[])hashes.set(canonicalJson(network.manifest),await digest(network.manifest));
      const expected=createNationalMapPackPlan(manifest.plan.catalog,manifest.plan.request,manifest.plan.packId,manifest.plan.createdAt,value=>{const hash=hashes.get(canonicalJson(value));if(!hash)throw Error("Unbound map source");return hash;},manifest.plan.geographicSearch,manifest.plan.mapLayers,manifest.plan.scanCoverage,manifest.plan.geology,manifest.plan.approachNetworks,manifest.plan.imagery);
      if(canonicalJson(expected)!==canonicalJson(manifest.plan))throw new Error("Offline plan differs from the approved map data and selection");
    } else {
      const binding=manifest!.files[index]!;
      if(binding.byteSize!==entry.byteSize)throw new Error("Map file size differs from its manifest");
      if(await hashPortableBlob(file.slice(offset,offset+entry.byteSize),8_589_934_592)!==binding.sha256)
        throw new Error("Map file digest differs from its manifest");
      if(binding.kind==='IMAGERY_PROVENANCE'){
        if(entry.byteSize>8*1024**2)throw Error('Imagery provenance exceeds its byte bound');
        const text=new TextDecoder('utf8',{fatal:true}).decode(await file.slice(offset,offset+entry.byteSize).arrayBuffer());
        const proof=assertPackImageryProvenance(JSON.parse(text),manifest!.plan);
        if(text!==canonicalJson(proof))throw Error('Imagery provenance must be canonical');
      }else if(binding.kind==="ROUTING"||binding.kind==='NAVIGATION_BUNDLE') {
        if(binding.sha256!==binding.sourceSha256||binding.byteSize!==binding.sourceByteSize)throw new Error("Offline routing differs from its frozen graph");
      } else if(binding.kind==='APPROACH_NETWORK_MANIFEST'){
        if(entry.byteSize>8*1024**2)throw Error('Approach manifest exceeds its size bound');
        const text=new TextDecoder('utf-8',{fatal:true}).decode(await file.slice(offset,offset+entry.byteSize).arrayBuffer());
        const network=manifest!.plan.approachNetworks?.find(n=>n.binding.manifestSha256===binding.sha256);
        if(!network||text!==canonicalJson(network.manifest)||binding.sourceVersion!==network.binding.releaseId)
          throw Error('Approach manifest differs from its frozen release');
      } else if(binding.kind==='APPROACH_NETWORK_SHARD'){
        const network=manifest!.plan.approachNetworks?.find(n=>n.binding.releaseId===binding.sourceVersion);
        const descriptor=network?.manifest.shards.find(s=>s.sha256===binding.sha256&&network.shardIds.includes(s.shardId));
        if(!network||!descriptor)throw Error('Approach shard is absent from the frozen selection');
        const blob=file.slice(offset,offset+entry.byteSize,'application/json');
        await verifyApproachShardBlob(network.manifest,descriptor.shardId,blob);
        networkFiles.set(binding.sha256,blob);
      } else if(binding.kind==='GEOLOGY_CONTEXT'){
        if(entry.byteSize>32*1024**2)throw Error('Offline geology exceeds its size bound');
        const text=new TextDecoder('utf-8',{fatal:true}).decode(await file.slice(offset,offset+entry.byteSize).arrayBuffer());
        geology=OfflineGeologyPacketSchema.parse(JSON.parse(text));
        if(geology.schemaVersion!==(manifest!.schemaVersion>=7?2:1))throw Error('Offline geology packet version differs from the bundle');
        assertOfflineGeologyAssets(geology,manifest!.plan.geology!);
        if(text!==canonicalJson(geology)||binding.sha256!==manifest!.plan.geology?.contextSha256||
          canonicalJson(geology.bounds)!==canonicalJson(manifest!.plan.request.bounds)||geology.revision!==manifest!.plan.geology?.revision||
          geology.releaseId!==manifest!.plan.geology?.releaseId||geology.manifestSha256!==manifest!.plan.geology?.manifestSha256)
          throw Error('Offline geology differs from its frozen release or extent');
      } else if(binding.kind==='GEOLOGY_ASSET'||binding.kind==='AUTHORITY_ROUTE_EVIDENCE'){
        if(binding.sha256!==binding.sourceSha256||binding.byteSize!==binding.sourceByteSize)throw Error('Carta document differs from its retained original');
      } else if(binding.kind==="GEOGRAPHIC_SEARCH") {
        if(entry.byteSize>32*1024**2)throw new Error("Offline place search exceeds its byte bound");
        const text=new TextDecoder("utf-8",{fatal:true}).decode(await file.slice(offset,offset+entry.byteSize).arrayBuffer());
        geographic=GeographicOfflineRegionSchema.parse(JSON.parse(text));
        if(text!==canonicalJson(geographic)||canonicalJson(geographic.snapshot)!==canonicalJson(manifest!.plan.geographicSearch)||
          canonicalJson(geographic.bounds)!==canonicalJson(manifest!.plan.request.bounds))
          throw new Error("Offline place search differs from its frozen source or extent");
      } else {
        const header=parsePortablePmtilesHeader(new Uint8Array(await file.slice(offset,offset+127).arrayBuffer()),entry.byteSize);
        if(header.minimumZoom<binding.minimumZoom!||header.maximumZoom>binding.maximumZoom!)throw new Error("Offline tile zoom differs from its plan");
      }
      entries.push({offset,size:entry.byteSize});
    }
    offset+=entry.byteSize;const padding=paddedUstarSize(entry.byteSize)-entry.byteSize;
    if(new Uint8Array(await file.slice(offset,offset+padding).arrayBuffer()).some(b=>b!==0))throw new Error("Offline bundle padding is invalid");
    offset+=padding;
  }
  if(!manifest||offset+1024!==file.size||new Uint8Array(await file.slice(offset).arrayBuffer()).some(b=>b!==0))
    throw new Error("Offline bundle has trailing or missing bytes");
  await beforeMount?.(manifest);
  const navigationIndex=manifest.files.findIndex(binding=>binding.kind==='NAVIGATION_BUNDLE');
  let navigation:MountedNationalMapPack['navigation'];
  if(navigationIndex>=0){const entry=entries[navigationIndex]!;
    const installed=await installNavigationDataset(manifest.plan.navigationDataset!,new AbortController().signal,undefined,file.slice(entry.offset,entry.offset+entry.size));
    navigation={id:installed.id,datasetId:installed.dataset.datasetId};
  }
  // Validate all bytes before publishing any source into the map protocol.
  const mapBindings=manifest.files.flatMap((binding,index)=>{
    if(binding.kind==='AUTHORITY_ROUTE_EVIDENCE'||binding.kind==='NAVIGATION_BUNDLE'||binding.kind==='IMAGERY_PROVENANCE'||binding.kind==="GEOLOGY_CONTEXT"||binding.kind==="GEOLOGY_ASSET"||binding.kind==="GEOLOGY_USAGE"||binding.kind==="ROUTING"||binding.kind==="GEOGRAPHIC_SEARCH"||binding.kind==="DERIVED_RASTER"||binding.kind==="DERIVED_VALUES"||binding.kind==='APPROACH_NETWORK_MANIFEST'||binding.kind==='APPROACH_NETWORK_SHARD')return [];
    const source=manifest.plan.catalog.sources.find(s=>s.sourceId===binding.sourceId),entry=entries[index]!;
    if(!source||source.sourceVersion!==binding.sourceVersion)throw new Error("Offline map source differs from the source index");
    const url=binding.kind==="ORTHOPHOTO_MOSAIC"?`https://rockdev.invalid/portable/${outerSha256}/${index}.pmtiles`
      :"archiveUrl" in source?source.archiveUrl:undefined;
    if(!url)throw new Error("Offline source has no archive binding");
    return [{binding,source,url,archive:new PMTiles(new PortableBundleSource(url,file,entry.offset,entry.size))}];
  });
  const rasterBindings=manifest.files.flatMap((binding,index)=>{
    if(binding.kind!=='DERIVED_RASTER'&&binding.kind!=='DERIVED_VALUES')return [];
    const entry=entries[index]!,url=`https://rockdev.invalid/portable/${outerSha256}/${index}.pmtiles`;
    return [{binding,url,archive:new PMTiles(new PortableBundleSource(url,file,entry.offset,entry.size))}];
  });
  const usageBinding=manifest.files.flatMap((binding,index)=>{
    if(binding.kind!=='GEOLOGY_USAGE')return [];
    const entry=entries[index]!,url=`https://rockdev.invalid/portable/${outerSha256}/${index}.pmtiles`;
    return [new PMTiles(new PortableBundleSource(url,file,entry.offset,entry.size))];
  })[0];
  if(manifest.schemaVersion>=7&&!usageBinding)throw Error('Version 7 bundle lacks frozen map usage');
  if(manifest.schemaVersion>=6&&!geology)throw Error('Map bundle lacks frozen geology');
  if(!geographic)throw new Error("This map bundle lacks its frozen place search data");
  await storeGeographicSearchRegion(geographic);
  // All validation and fallible storage work is complete. Publish synchronously.
  for(const key of nationalArchiveKeys) {
    const url=key.slice(key.indexOf("\u0000")+1);
    archives.delete(key);protocol.tiles.delete(url);
  }
  nationalArchiveKeys.clear();clearPortableImagery();
  replacePortableMapSources(mapBindings.map(({source})=>source));
  for(const {binding,source,url,archive} of mapBindings) {
    const key=`${source.sourceVersion}\u0000${url}`;
    protocol.add(archive);archives.set(key,archive);nationalArchiveKeys.add(key);
    if(binding.kind==="ORTHOPHOTO_MOSAIC")mountPortableImagery(source.sourceId,source.sourceVersion,
      {url,minimumZoom:binding.minimumZoom!,maximumZoom:binding.maximumZoom!});
  }
  const valueArchives=new Map<string,PMTiles>();
  for(const {binding,url,archive} of rasterBindings){protocol.add(archive);const key=`${binding.sourceVersion}\u0000${url}`;
    archives.set(key,archive);nationalArchiveKeys.add(key);
    if(binding.kind==='DERIVED_VALUES'||!valueArchives.has(binding.layerId!))valueArchives.set(binding.layerId!,archive);}
  const layers=manifest.plan.mapLayers.layers.flatMap(layer=>{
    const display=rasterBindings.find(b=>b.binding.layerId===layer.id&&b.binding.kind==='DERIVED_RASTER');if(!display)return [];
    const values=rasterBindings.find(b=>b.binding.layerId===layer.id&&b.binding.kind==='DERIVED_VALUES');
    return [{...layer,tiles:'pmtiles://'+display.url,minimumZoom:display.binding.minimumZoom!,maximumZoom:display.binding.maximumZoom!,
      ...(values?{valueTiles:'pmtiles://'+values.url}:{})}];
  });
  const cartaAssets=new Map<string,string>();
  for(const [index,binding] of manifest.files.entries())if(binding.kind==='GEOLOGY_ASSET'){
    const entry=entries[index]!,artifact=manifest.plan.geology?.assets.find(a=>a.sha256===binding.sha256);
    if(!artifact)throw Error('Unbound carta artifact');
    cartaAssets.set(binding.sha256,URL.createObjectURL(file.slice(entry.offset,entry.offset+entry.size,artifact.mediaType)));
  }
  mountOfflineGeology(geology,cartaAssets,usageBinding);
  mountFrozenMapLayers({...manifest.plan.mapLayers,layers},manifest.plan.scanCoverage,valueArchives);
  mountPortableApproachNetworks(manifest.plan.approachNetworks??[],networkFiles);
  return {schemaVersion:manifest.schemaVersion,catalogVersion:catalog.catalogVersion,outerSha256,byteSize:file.size,manifest,navigation};
}
