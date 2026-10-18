import {IDBFactory} from 'fake-indexeddb';
import {describe,expect,it,vi} from 'vitest';

const actorId='00000000-0000-4000-8000-000000000001',otherActorId='00000000-0000-4000-8000-000000000002';
const draft={id:'osm-point:1',actorId,kind:'OSM_POINT' as const,title:'Hidden parking draft',updatedAt:'2026-10-19T10:00:00.000Z',
  resume:{panel:'paths' as const,pathView:'osm' as const},payload:{coordinate:[-9,38.5]}};

describe('workspace draft registry',()=>{
  it('encrypts drafts, survives a module restart and isolates accounts',async()=>{
    vi.stubGlobal('indexedDB',new IDBFactory());vi.resetModules();
    const first=await import('../src/workspace-draft-registry.js');
    await first.saveWorkspaceDraft(draft);
    vi.resetModules();
    const second=await import('../src/workspace-draft-registry.js');
    expect(await second.readWorkspaceDraft(actorId,draft.id)).toEqual(draft);
    expect((await second.listWorkspaceDrafts(actorId)).drafts).toEqual([draft]);
    expect((await second.listWorkspaceDrafts(otherActorId)).drafts).toEqual([]);
    expect(await second.readWorkspaceDraft(otherActorId,draft.id)).toBeUndefined();
    const db=await new Promise<IDBDatabase>((resolve,reject)=>{const opening=indexedDB.open('topomare-rockdev-workspace-drafts-v1');
      opening.onsuccess=()=>resolve(opening.result);opening.onerror=()=>reject(opening.error);});
    const stored=await new Promise<unknown>((resolve,reject)=>{const reading=db.transaction('drafts').objectStore('drafts').get(`${actorId}:${draft.id}`);
      reading.onsuccess=()=>resolve(reading.result);reading.onerror=()=>reject(reading.error);});
    expect(JSON.stringify(stored)).not.toContain('Hidden parking draft');
    db.close();
  });
  it('orders newest first, notifies subscribers and discards explicitly',async()=>{
    vi.stubGlobal('indexedDB',new IDBFactory());vi.resetModules();
    const registry=await import('../src/workspace-draft-registry.js');
    const notified=vi.fn(),unsubscribe=registry.subscribeWorkspaceDrafts(notified);
    await registry.saveWorkspaceDraft(draft);
    await registry.saveWorkspaceDraft({...draft,id:'osm-point:2',updatedAt:'2026-10-19T11:00:00.000Z'});
    expect((await registry.listWorkspaceDrafts(actorId)).drafts.map(item=>item.id)).toEqual(['osm-point:2','osm-point:1']);
    await registry.discardWorkspaceDraft(actorId,'osm-point:2');
    expect((await registry.listWorkspaceDrafts(actorId)).drafts.map(item=>item.id)).toEqual(['osm-point:1']);
    expect(notified).toHaveBeenCalledTimes(3);unsubscribe();
  });
});
