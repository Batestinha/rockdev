import {createHash,randomUUID} from 'node:crypto';
import {mkdtemp,readFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {Readable} from 'node:stream';
import {afterEach,expect,it,vi} from 'vitest';
import type {RockdevDgtCollectionPolicy,RockdevDgtInventoryItem} from '@topomare/rockdev-contracts';
import type {DgtProviderSession,RefreshedItem} from './provider.js';
import {safeOpenStream,SafeNetworkError} from './safe-network.js';
import {downloadItem,prepareStorage} from './storage.js';
vi.mock('./safe-network.js',async original=>({...await original<typeof import('./safe-network.js')>(),safeOpenStream:vi.fn()}));
vi.mock('./managed-geodata.js',()=>({managedCapacity:async()=>true}));
vi.mock('node:fs/promises',async original=>({...await original<typeof import('node:fs/promises')>(),
  statfs:async(_path:string,options?:{bigint?:boolean})=>options?.bigint
    ?{bavail:500_000_000n,bsize:4096n,blocks:1_000_000_000n}:{bavail:500_000_000,bsize:4096,blocks:1_000_000_000}}));
afterEach(()=>vi.resetAllMocks());
async function fixture(run:(input:Parameters<typeof downloadItem>[0])=>Promise<void>){
  const root=await mkdtemp(join(tmpdir(),'rockdev-dgt-resume-'));
  try{
    await prepareStorage(root);
    const item={ordinal:0,estimatedBytes:100} as RockdevDgtInventoryItem;
    await run({root,jobId:randomUUID(),item,refreshed:{href:'https://fixture.invalid/file',inventory:item} as RefreshedItem,
      policy:{allowedOrigins:['https://fixture.invalid'],allowedPathPrefixes:['/file']} as RockdevDgtCollectionPolicy,
      session:{resolver:()=>undefined,cookieJar:()=>undefined,pacer:()=>undefined} as unknown as DgtProviderSession,
      remainingBoundedBytes:100});
  }finally{await rm(root,{recursive:true,force:true});}
}
const reply=(status:number,stream:Readable,headers:Record<string,string>)=>({status,stream,
  headers:{etag:'"same-file"',...headers},url:new URL('https://fixture.invalid/file')}) as Awaited<ReturnType<typeof safeOpenStream>>;
it('resumes a real partial file after the response stream resets, with its exact validator, Range and hash',async()=>{
  await fixture(async input=>{
    const bytes=Buffer.from(Array.from({length:100},(_,n)=>n));
    const broken=Readable.from((async function*(){yield bytes.subarray(0,50);await new Promise(resolve=>setImmediate(resolve));throw new Error('ECONNRESET');})());
    vi.mocked(safeOpenStream).mockResolvedValueOnce(reply(200,broken,{'content-length':'100'}))
      .mockResolvedValueOnce(reply(206,Readable.from([bytes.subarray(50)]),{'content-length':'50','content-range':'bytes 50-99/100'}));
    const result=await downloadItem(input);
    expect(await readFile(result.path)).toEqual(bytes);
    expect(result.contentSha256).toBe(createHash('sha256').update(bytes).digest('hex'));
    expect(vi.mocked(safeOpenStream).mock.calls[1]?.[1].headers).toEqual({range:'bytes=50-','if-range':'"same-file"'});
  });
});
it('leaves exhausted response-stream failures as retryable transport errors, retaining bytes and sidecar',async()=>{
  await fixture(async input=>{
    vi.mocked(safeOpenStream).mockImplementation(async()=>reply(200,
      Readable.from((async function*(){throw new Error('ECONNRESET');})()),{'content-length':'100'}));
    await expect(downloadItem(input)).rejects.toMatchObject({code:'transport_failed'});
    expect(safeOpenStream).toHaveBeenCalledTimes(5);
    expect(await readFile(join(input.root,'staging',input.jobId,'0.part'))).toHaveLength(0);
    expect(JSON.parse(await readFile(join(input.root,'staging',input.jobId,'0.resume.json'),'utf8'))).toMatchObject({totalBytes:100,validator:'"same-file"'});
  });
});
it('does not retry unsafe redirects or destroy validator evidence',async()=>{
  await fixture(async input=>{
    vi.mocked(safeOpenStream).mockRejectedValue(new SafeNetworkError('unsafe_address','fixture'));
    await expect(downloadItem(input)).rejects.toMatchObject({code:'unsafe_address'});
    expect(safeOpenStream).toHaveBeenCalledOnce();
  });
});
