import {describe,it,expect,vi} from 'vitest';
import {mergedContainerNames,formatContainerNames,localizeContainerNames} from '../src/rockdev/container-names.js';
const id='60000000-0000-4000-8000-000000000001';
describe('merged container names',()=>{
  it('flattens repeated merges, preserves punctuation and removes only duplicate names and generated placeholders',()=>{
    const names=mergedContainerNames([{id,kind:'SECTOR',name:'Amores',name_components:['Amores','Pedra, Mar e Sol']},
      {id,kind:'SECTOR',name:'Amores'},{id,kind:'SECTOR',name:'Califórnia'},
      {id,kind:'SECTOR',name:'Sector 60000000'}]);
    expect(names).toEqual(['Amores','Pedra, Mar e Sol','Califórnia']);
    expect(formatContainerNames(names,'en')).toBe('Amores, Pedra, Mar e Sol and Califórnia');
    expect(formatContainerNames(names,'pt')).toBe('Amores, Pedra, Mar e Sol e Califórnia');
    expect(formatContainerNames(['Amores','Califórnia'],'en')).toBe('Amores and Califórnia');
    expect(formatContainerNames(['Amores','Califórnia'],'pt')).toBe('Amores e Califórnia');
  });
  it('localizes only already-authorized place IDs, including breadcrumbs and map child summaries',async()=>{
    const query=vi.fn().mockResolvedValue({rows:[{id,name_components:['A','B','C']}]});
    const payload={place:{placeId:id,name:'A'},ancestorChain:[{placeId:id,name:'A'}],
      nodes:[{nodeId:'place:'+id,name:'A'}],unrelated:{name:'Keep this and that'}};
    expect(await localizeContainerNames({query} as never,payload,'pt')).toEqual({
      place:{placeId:id,name:'A, B e C'},ancestorChain:[{placeId:id,name:'A, B e C'}],
      nodes:[{nodeId:'place:'+id,name:'A, B e C'}],unrelated:{name:'Keep this and that'}});
    expect(query.mock.calls[0][1]).toEqual([[id]]);
  });
  it('does not query the database for responses with no place names',async()=>{
    const query=vi.fn();await localizeContainerNames({query} as never,{error:'denied'},'en');expect(query).not.toHaveBeenCalled();
  });
});
