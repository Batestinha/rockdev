import {readFileSync} from 'node:fs';
import {randomUUID} from 'node:crypto';
import {beforeEach,describe,expect,it,vi} from 'vitest';
import {ropedCreationRecord} from '@topomare/rockexplorer/climbing/roped-command';
import {ClimbingCommandBatchSchema} from '@topomare/rockexplorer/climbing/record-state';
import {ropedEditorBatch} from '../src/roped-editor-batch.js';

const saved:unknown[]=[];
let cliffKinds:string[]|undefined;
vi.mock('../src/roped-api.js',()=>({
  loadRopedRecord:async(id:string)=>({...ropedCreationRecord(id,'CLIFF','sector','Cliff'),cliff:{schemaVersion:1,heightMetres:null,aspectDegrees:null,notes:'',...(cliffKinds?{routeKinds:cliffKinds}:{})}}),
  saveRopedBatch:async(batch:{commands:{record:{id:string}}[]})=>{saved.push(batch);return {records:batch.commands.map(c=>({...c.record,revision:1}))};},
}));
vi.mock('@topomare/rockdev-web-ui',()=>({apiRequest:async()=>new Response('{}',{status:200})}));
const {addRouteOnPhoto}=await import('../src/roped-topo-actions.js');

const workspace=readFileSync(new URL('../src/RockdevWorkspace.tsx',import.meta.url),'utf8');
const menu=readFileSync(new URL('../src/AddPlaceMenu.tsx',import.meta.url),'utf8');

describe('one Add climbing place (user, 2026-11-12)',()=>{
  beforeEach(()=>{saved.length=0;cliffKinds=undefined;});
  it('offers one climbing-place entry on the map and in Add; routes come from inside their cliff',()=>{
    expect(workspace).toContain("label:t('Add climbing place here')");
    for(const gone of ["t('Add boulder here')","t('Add cliff here')","t('Add route here')"])expect(workspace).not.toContain(gone);
    expect(menu).toContain("CLIMBING_PLACE:t('Add climbing place')");
    expect(menu).not.toMatch(/BOULDER:t\('Add boulder'\)|CLIFF:t\('Add cliff'\)/u);
    // What it is, and what kind of routes a cliff has, are asked inside the task.
    expect(workspace).toContain('label={t("What is it?")}');
    expect(workspace).toContain('name="routeKinds"');
  });
  it('writes a cliff the shared model accepts, with the kinds of routes recorded',()=>{
    const base=ropedCreationRecord(randomUUID(),'CLIFF',randomUUID(),'Cliff 38.780000, -9.500000');
    const record={...base,cliff:{...base.cliff!,notes:'Seen from the road',routeKinds:['sport' as const,'multipitch' as const]}};
    const batch=ClimbingCommandBatchSchema.parse(ropedEditorBatch([{record,original:null}],randomUUID()));
    expect(batch.commands[0]).toMatchObject({operation:'CREATE',record:{kind:'CLIFF',cliff:{routeKinds:['sport','multipitch']}}});
  });
  it('gives a route added on a sport-only or trad-only cliff photo that protection, and leaves a mix to be filled in',async()=>{
    const style=async(kinds:string[]|undefined)=>{cliffKinds=kinds;saved.length=0;
      await addRouteOnPhoto({cliffId:'cliff',photoId:'photo',name:'Route 1',pending:{current:undefined}});
      return (saved[0] as {commands:{record:{roped?:{protectionStyle:string}}}[]}).commands[0]!.record.roped?.protectionStyle;};
    expect(await style(['sport'])).toBe('SPORT');
    expect(await style(['trad','multipitch'])).toBe('TRAD');
    expect(await style(['sport','trad'])).toBe('UNKNOWN');
    expect(await style(undefined)).toBe('UNKNOWN');
  });
});
