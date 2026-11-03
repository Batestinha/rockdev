import {describe,it,expect} from 'vitest';
import {ROCKDEV_LITHOLOGY_REFERENCE} from './rockdev-geology.js';
import {ROCK_TYPE_LEAVES,ROCK_TYPE_TREE,DEFAULT_ROCK_TYPE_SELECTION,encodeRockTypeSelection,decodeRockTypeSelection,
  rockTypeLeaves,toggleRockType,classifyRockTypeUnit,buildRockTypeIndex,colorRockTypeIndex,rockTypeIndexPixels,type RockTypeFeature} from './rockdev-rock-types.js';
function feature(id:string,name:string,scale:50000|200000|1000000=1000000,west=-.1,east=1.5):RockTypeFeature{
  return {unit:{collectionId:`lneg-${scale}`,featureId:id,scale,name,lithology:name,age:null},geometry:{type:'Polygon',coordinates:[[[west,-1.5],[east,-1.5],[east,.1],[west,.1],[west,-1.5]]]}};
}
describe('rock type filtering and raster pixels',()=>{
  it('does not spend the tile dictionary on thousands of invisible subpixel units',()=>{
    const tiny=Array.from({length:4500},(_,i)=>feature(String(i),'limestone',50000,.000001,.000002));
    for(const item of tiny)if(item.geometry.type==='Polygon')item.geometry.coordinates=[[[.000001,-.000001],[.000002,-.000001],[.000002,-.000002],[.000001,-.000002],[.000001,-.000001]]];
    const result=buildRockTypeIndex(8,128,128,tiny);
    expect(result.dictionary).toEqual([]);expect(result.indices.every(value=>value===0)).toBe(true);
    const replaced=buildRockTypeIndex(8,128,128,[feature('coarse','granite'),feature('fine','limestone',50000)]);
    expect(replaced.dictionary).toHaveLength(1);expect(replaced.dictionary[0]!.typeIds).toEqual(['limestone']);
  });
  it('covers every existing rock exactly once and keeps andesite volcanic / quartzite metamorphic',()=>{
    const leafIds=ROCK_TYPE_LEAVES.map(r=>r.id);expect(new Set(leafIds).size).toBe(leafIds.length);
    expect(leafIds.filter(id=>!id.startsWith('unspecified_')&&id!=='unclassified').sort()).toEqual(ROCKDEV_LITHOLOGY_REFERENCE.map(r=>r.id).sort());
    const igneous=ROCK_TYPE_TREE.find(r=>r.id==='igneous')!;
    expect(rockTypeLeaves(igneous.children!.find(r=>r.id==='volcanic')!).map(r=>r.id)).toContain('andesite');
    expect(rockTypeLeaves(ROCK_TYPE_TREE.find(r=>r.id==='metamorphic')!).map(r=>r.id)).toContain('quartzite');
  });
  it('selects parents, removes children and round trips all/none bits',()=>{
    const sedimentary=ROCK_TYPE_TREE[0]!,all=toggleRockType([],sedimentary,true);
    expect(all).toContain('limestone');expect(all).toContain('sandstone');expect(all).not.toContain('granite');
    expect(toggleRockType(all,rockTypeLeaves(sedimentary).find(l=>l.id==='limestone')!,false)).not.toContain('limestone');
    for(const selected of [[],DEFAULT_ROCK_TYPE_SELECTION,ROCK_TYPE_LEAVES.map(l=>l.id)])expect(decodeRockTypeSelection(encodeRockTypeSelection(selected))).toEqual([...selected]);
  });
  it('retains Portuguese mixed constituents and does not fabricate specific rocks',()=>{
    expect(classifyRockTypeUnit({name:'Arenitos, calcários, margas e dolomitos',lithology:'sandstone'})).toEqual(expect.arrayContaining(['sandstone','limestone','marl','dolostone']));
    expect(classifyRockTypeUnit({name:'Igneous rock',lithology:null})).toEqual(['unspecified_igneous']);
    expect(classifyRockTypeUnit({name:'alluvium',lithology:null})).toEqual(['unclassified']);
  });
  it('never shows coarse granite beneath filtered fine limestone or unknown geology',()=>{
    for(const name of ['limestone','unmapped lithology']){
      const tile=buildRockTypeIndex(8,128,128,[feature('coarse','granite'),feature('fine',name,50000,-.1,.7)]);
      const pixels=colorRockTypeIndex(tile.indices,tile.dictionary,['granite']);
      expect(pixels[(128*256+30)*4+3]).toBe(0);expect(pixels[(128*256+230)*4+3]).toBe(255);
      expect(tile.dictionary[tile.indices[128*256+30]!-1]!.units[0]!.scale).toBe(50000);
    }
  });
  it('preserves holes and stable source precedence independently of feature order',()=>{
    const fine=feature('fine','limestone',50000);if(fine.geometry.type!=='Polygon')throw Error('Expected polygon');fine.geometry.coordinates.push([[.4,-1],[1,-1],[1,-.4],[.4,-.4],[.4,-1]]);
    const coarse=feature('coarse','granite');
    const a=buildRockTypeIndex(8,128,128,[fine,coarse]),b=buildRockTypeIndex(8,128,128,[coarse,fine]);expect(a).toEqual(b);
    expect(a.dictionary[a.indices[128*256+128]!-1]!.typeIds).toEqual(['granite']);
  });
  it('hatches mixed and overlapping units while matching any selected constituent',()=>{
    const tile=buildRockTypeIndex(8,128,128,[feature('a','limestone',50000),feature('b','sandstone',50000)]);
    expect(tile.dictionary[tile.indices[0]!-1]!.mixed).toBe(true);
    expect(colorRockTypeIndex(tile.indices,tile.dictionary,['limestone'])[3]).toBe(255);
    expect(colorRockTypeIndex(tile.indices,tile.dictionary,[]).every(v=>v===0)).toBe(true);
    const indexed=rockTypeIndexPixels(tile.indices);expect(indexed[0]!+indexed[1]!*256).toBe(tile.indices[0]);
  });
});

it('treats Portuguese rock terms as rock, and loose deposits as non-rock material',()=>{
  const types=(name:string,lithology:string|null=null)=>classifyRockTypeUnit({name,lithology});
  expect(types('Ortognaisses de Alagoa/Portalegre : Ortognaisses graníticos, biotíticos porfiróides')).toEqual(['gneiss']);
  expect(types('Ortognaisses, granitos e dioritos deformados','orthogneiss')[0]).toBe('gneiss');
  expect(types('Metavulcanitos básicos')).toEqual(['unspecified_metamorphic']);
  expect(types('Pórfiro granítico de grão médio')[0]).toBe('unspecified_subvolcanic');
  expect(types('Pelitos, psamitos avermelhados e quarzofilitos')).toContain('phyllite');
  expect(types('Sequência negativa de turbiditos')).toEqual(['unspecified_sedimentary']);
  expect(types('Liditos')).toEqual(['chert']);expect(types('Intercalações de Metatufos ácidos')).toEqual(['tuff']);
  for(const loose of ['Areias eólicas','Cascalheiras, areias e siltes','Aluviões e sapais indiferenciados','Depósitos de vertente'])expect(types(loose)).toEqual(['unclassified']);
});
