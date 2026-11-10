import {createHash} from 'node:crypto';

/** The largest guide-map image RockDB stores (its intake limit). */
const MAXIMUM_BYTES = 32 * 1_048_576;
const ASSET = /^[-_.:A-Za-z0-9]{1,200}$/u, SHA256 = /^[0-9a-f]{64}$/u;

export class SourceMapUnavailableError extends Error {}

/** A place's original guide map image, fetched from RockDB under the projection token and checked against its
 * digest. undefined when RockDB has no delivery naming that asset and digest. */
export function sourceMapBytes(origin:string, token:string, fetchImplementation:typeof fetch=fetch){
  return async (assetId:string, sha256:string):Promise<Buffer|undefined> => {
    if(!ASSET.test(assetId) || !SHA256.test(sha256)) return undefined;
    const response = await fetchImplementation(`${origin}/v1/rockdev-projections/source-maps/${encodeURIComponent(assetId)}/${sha256}`,
      {headers:{authorization:`Bearer ${token}`}, redirect:'error', signal:AbortSignal.timeout(30_000)});
    if(response.status === 404){await response.body?.cancel().catch(()=>undefined); return undefined;}
    if(!response.ok){await response.body?.cancel().catch(()=>undefined); throw new SourceMapUnavailableError(`rockdb_${response.status}`);}
    const length = Number(response.headers.get('content-length') ?? 0);
    if(length > MAXIMUM_BYTES){await response.body?.cancel().catch(()=>undefined); throw new SourceMapUnavailableError('source_map_too_large');}
    const bytes = Buffer.from(await response.arrayBuffer());
    if(bytes.length > MAXIMUM_BYTES) throw new SourceMapUnavailableError('source_map_too_large');
    if(createHash('sha256').update(bytes).digest('hex') !== sha256) throw new SourceMapUnavailableError('source_map_digest_mismatch');
    return bytes;
  };
}
