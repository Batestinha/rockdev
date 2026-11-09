import {describe,it,expect} from 'vitest';
import {followOwnerBoulder} from '../src/rockdev/climbing-render-sync.js';

const client=(moves:{submission:string;target:string;owner:string}[],refuse=new Set<string>())=>{
  const calls:string[]=[];
  return {calls,query:async(sql:string,values:unknown[]=[])=>{
    calls.push(sql.trim().split(/\s+/).slice(0,3).join(' '));
    if(sql.includes('FROM rockdev.climbing_media_bindings binding'))return {rows:moves};
    if(sql.startsWith('UPDATE rockdev.photo_submissions')&&refuse.has(values[0] as string))throw Error('busted site');
    return {rows:[],rowCount:1};
  }};
};
describe('a photo follows its problems to the boulder the owner keeps',()=>{
  it('moves the photo and its guide import',async()=>{
    const c=client([{submission:'s1',target:'b2',owner:'b2'}]);
    expect(await followOwnerBoulder(c,'b1')).toBe(1);
    expect(c.calls).toEqual(['WITH line AS','SAVEPOINT follow_owner_boulder','UPDATE rockdev.photo_submissions SET',
      'UPDATE rockdev.source_topo_imports i','RELEASE SAVEPOINT follow_owner_boulder']);
  });
  it('leaves a photo the database refuses to move where it is and moves the others',async()=>{
    const c=client([{submission:'s1',target:'b2',owner:'b2'},{submission:'s2',target:'b2',owner:'b2'}],new Set(['s1']));
    expect(await followOwnerBoulder(c,'b1')).toBe(1);
    expect(c.calls).toContain('ROLLBACK TO SAVEPOINT');
  });
  it('does nothing when no photo has all its problems on one other boulder',async()=>{
    const c=client([]);expect(await followOwnerBoulder(c,'b1')).toBe(0);expect(c.calls).toHaveLength(1);
  });
  it('runs the candidate scan at most once a minute, not on every render pass',async()=>{
    const {ClimbingRenderSync,FOLLOW_INTERVAL_MS}=await import('../src/rockdev/climbing-render-sync.js');
    const scans:string[]=[];
    const pool={query:async(sql:string)=>{if(sql.includes('DISTINCT binding.canonical_id id'))scans.push(sql);return {rows:[]};},
      connect:async()=>{throw Error('no place should be followed');}};
    const sync=new ClimbingRenderSync(pool as never) as unknown as {follow:(now?:number)=>Promise<number>};
    await sync.follow(1_000_000);await sync.follow(1_000_000+FOLLOW_INTERVAL_MS-1);
    expect(scans).toHaveLength(1);
    await sync.follow(1_000_000+FOLLOW_INTERVAL_MS);
    expect(scans).toHaveLength(2);
  });
});
