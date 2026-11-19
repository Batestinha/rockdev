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
  it('renders a place again only when its inputs change, and every place after the recheck interval',async()=>{
    const {ClimbingRenderSync,RENDER_RECHECK_MS,RENDER_FAILURE_RETRY_MS,FOLLOW_INTERVAL_MS}=await import('../src/rockdev/climbing-render-sync.js');
    let rows=[{id:'a',fingerprint:'1'},{id:'b',fingerprint:'1'}];
    const pool={query:async(sql:string)=>({rows:sql.includes('fingerprint')?rows:[]})};
    const sync=new ClimbingRenderSync(pool as never);
    const rendered:string[]=[];let fail=false;
    (sync as unknown as {place:(id:string)=>Promise<boolean>}).place=async id=>{if(fail&&id==='b')throw Error('render failed');rendered.push(id);return true;};
    const at=10*FOLLOW_INTERVAL_MS;
    await sync.poll(at);expect(rendered).toEqual(['a','b']);
    await sync.poll(at+1);expect(rendered).toEqual(['a','b']);
    rows=[{id:'a',fingerprint:'1'},{id:'b',fingerprint:'2'}];
    await sync.poll(at+2);expect(rendered).toEqual(['a','b','b']);
    rows=[{id:'a',fingerprint:'1'},{id:'b',fingerprint:'3'}];fail=true;
    await expect(sync.poll(at+3)).rejects.toMatchObject({message:'render failed',placeId:'b'});
    // A failing place waits before it retries the same inputs, so it cannot hot-loop the 5 s pass.
    fail=false;rendered.length=0;await sync.poll(at+4);expect(rendered).toEqual([]);
    await sync.poll(at+3+RENDER_FAILURE_RETRY_MS);expect(rendered).toEqual(['b']);
    // New inputs retry at once.
    rows=[{id:'a',fingerprint:'1'},{id:'b',fingerprint:'4'}];fail=true;
    await expect(sync.poll(at+5+RENDER_FAILURE_RETRY_MS)).rejects.toThrow('render failed');
    rows=[{id:'a',fingerprint:'1'},{id:'b',fingerprint:'5'}];fail=false;
    await sync.poll(at+6+RENDER_FAILURE_RETRY_MS);expect(rendered.at(-1)).toBe('b');
    // After the recheck interval every place is checked again. The check only reads; a place whose committed render
    // still matches its inputs is not rendered (that is, locked) again, and is next checked one interval later.
    const checked:string[]=[];let stale=new Set<string>();
    (sync as unknown as {unchanged:(id:string)=>Promise<boolean>}).unchanged=async id=>{checked.push(id);return !stale.has(id);};
    rendered.length=0;await sync.poll(at+RENDER_RECHECK_MS);expect(checked).toEqual(['a']);expect(rendered).toEqual([]);
    await sync.poll(at+RENDER_RECHECK_MS+1);expect(checked).toEqual(['a']);
    stale=new Set(['b']);await sync.poll(at+6+RENDER_FAILURE_RETRY_MS+RENDER_RECHECK_MS);expect(checked).toEqual(['a','b']);expect(rendered).toEqual(['b']);
  });
});
