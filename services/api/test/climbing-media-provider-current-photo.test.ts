import {createHash,randomUUID} from 'node:crypto';
import Fastify from 'fastify';
import {describe,it,expect,vi} from 'vitest';
import {registerClimbingMediaProvider} from '../src/rockdev/climbing-media-provider.js';
import type {DatabasePool} from '../src/database.js';
import type {RockdevMediaGateway} from '../src/rockdev/photo-service.js';

describe('current native media proof vs retained historical bytes',()=>{
  it('requires current presented-photo membership in both proof forms without hiding exact frozen bytes',async()=>{
    const photo=randomUUID(),drawing=randomUUID(),place=randomUUID(),requestId=randomUUID();
    const bytes=Buffer.from('synthetic exact historical bytes'),sha=createHash('sha256').update(bytes).digest('hex');
    let shown=true;const queries:{sql:string;args:unknown[]}[]=[];
    const row={place_id:place,photo_id:photo,revision_id:null,object_key:'protected/synthetic',sha256:sha,byte_size:String(bytes.length),
      mime_type:'image/jpeg',revision_number:1,verification_result:null,captured_at:new Date('2026-12-05T00:00:00Z')};
    const pool={query:async(sql:string,args:unknown[])=>{
      queries.push({sql,args});
      if(sql.includes('JOIN rockdev.drawing_revisions r ON r.drawing_document_id'))return {rows:[]};
      const current=args.at(-1)===true;
      // SQL-sensitive boundary: without current presentation membership this
      // active retained native photo would incorrectly still be current.
      if(current&&sql.includes('climbing_presented_photos')&&!shown)return {rows:[]};
      return {rows:[row]};
    }} as unknown as DatabasePool;
    const gateway={authorizeRead:vi.fn(async()=>({url:'https://private.invalid/signed',expiresAt:'2026-12-05T00:00:30Z'}))} as unknown as RockdevMediaGateway;
    const fetcher=vi.fn(async()=>new Response(bytes,{status:200,headers:{'content-type':'image/jpeg'}}));vi.stubGlobal('fetch',fetcher);
    const app=Fastify();
    registerClimbingMediaProvider({server:app,pool,media:gateway},async()=>{});
    try{
      const proof=()=>app.inject({method:'POST',url:'/v1/providers/rockdb-explorer/climbing-media-proof',payload:{requestId,assetId:photo,versionId:null}});
      expect((await proof()).statusCode).toBe(200);
      shown=false;
      expect((await proof()).statusCode).toBe(404);
      expect(queries.at(-1)?.sql).toContain('climbing_presented_photos');
      expect(queries.at(-1)?.args.at(-1)).toBe(true);
      const topo=await app.inject({method:'POST',url:'/v1/providers/rockdb-explorer/climbing-media-proof',
        payload:{requestId,assetId:drawing,versionId:randomUUID()}});
      expect(topo.statusCode).toBe(404);
      expect(queries.at(-1)?.sql).toContain('climbing_presented_photos');
      expect(queries.at(-1)?.sql).toContain('presented_drawing_revisions');
      const historical=await app.inject({method:'GET',url:'/v1/providers/rockdb-explorer/media/climbing/'+photo+'/photo/'+sha});
      expect(historical.statusCode).toBe(200);expect(historical.rawPayload).toEqual(bytes);
      expect(queries.at(-1)?.args.at(-1)).toBe(false);
      expect(fetcher).toHaveBeenCalledTimes(1);
    }finally{await app.close();vi.unstubAllGlobals();}
  });
});

it('returns only original photo fingerprints, excluding importer and restyled guide assets even on mixed rocks',async()=>{
  const id=randomUUID(),other=randomUUID(),requestId=randomUUID(),sha256='c'.repeat(64)
  const query=vi.fn(async(sql:string,args:unknown[])=>{
    expect(args[0]).toEqual([id,other])
    for(const key of ['p.uploader_user_id<>','s.uploader_user_id<>','source_topo_imports','source_topo_restyles',
      'climbing_presented_photos','p.deleted_at IS NULL','s.archived_at IS NULL','b.purged_at IS NULL'])expect(sql).toContain(key)
    return {rows:[{id,sha256}]}
  })
  const server=Fastify(),auth=vi.fn(async()=>{})
  registerClimbingMediaProvider({server,pool:{query} as unknown as DatabasePool},auth)
  try{
    const response=await server.inject({method:'POST',url:'/v1/providers/rockdb-explorer/original-photos',
      payload:{requestId,ids:[id,other]}})
    expect(response.statusCode).toBe(200)
    expect(response.json()).toEqual({requestId,photos:[{id,sha256}]})
    expect(auth).toHaveBeenCalledOnce()
  }finally{await server.close()}
})
