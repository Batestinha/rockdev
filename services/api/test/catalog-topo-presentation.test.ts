import {describe,it,expect} from 'vitest';
import {RockdevTopoPresentationSchema} from '@topomare/rockdev-contracts';
import {catalogTopoPresentation,hasVisibleTopoInk} from '../src/rockdev/catalog-topo-presentation.js';
const id='118fd3dd-7f55-7c33-b2c7-66c6f7f14d2b';
const drawing={id,photo_id:id,revision_id:id,sha256:'a'.repeat(64)};
const proof={schemaVersion:3,policy:'PROBLEM_COLOR_NUMBERED_ROUTES_V1',palette:['#ff00e3'],defaultColor:'#ff00e3',
  routes:[{lineId:id,number:7,labelColor:'#00ff00',labelDrawn:true}]};
describe('catalog topo presentation',()=>{
  it('does not present a background-only verified image as a ready topo',()=>{
    expect(hasVisibleTopoInk({activeLinePixelCounts:{[id]:0}})).toBe(false);
    expect(hasVisibleTopoInk({activeLinePixelCounts:{}})).toBe(false);
    expect(hasVisibleTopoInk({activeLinePixelCounts:{[id]:120}})).toBe(true);
    expect(hasVisibleTopoInk({activeLinePixelCounts:{[id]:'120'}})).toBe(false);
  });
  it('carries the signed renderer numbering, even when the current stable code differs',()=>{
    expect(catalogTopoPresentation({...drawing,verification_result:{presentation:proof}},[
      {id,problem_name:'Traverse',stable_code:'R000002',grade_system:'FONT',grade_value:'6A'},
    ])).toMatchObject({revisionId:id,sha256:drawing.sha256,routes:[{problemId:id,number:7,color:'#00ff00',labelDrawn:true,name:'Traverse',grade:'FONT 6A'}]});
  });
  it('does not invent legends for legacy or malformed render evidence',()=>{
    expect(catalogTopoPresentation(drawing,[])).toBeUndefined();
    expect(catalogTopoPresentation({...drawing,verification_result:{presentation:{...proof,routes:[...proof.routes,...proof.routes]}}},[])).toBeUndefined();
  });
  it('retains a historical rendered line identity when current metadata is unavailable',()=>{
    expect(catalogTopoPresentation({...drawing,verification_result:{presentation:proof}},[])).toMatchObject({routes:[{problemId:id,number:7,name:null,grade:null}]});
  });
  it('carries the guide\'s printed label the image shows, and names an unnamed problem by it',()=>{
    const labelled={schemaVersion:5,policy:'BOULDER_PHOTO_ORDER_V1',palette:['#ff00e3'],defaultColor:'#ff00e3',
      numbering:{boulderId:id,revision:1,offset:2,labels:{[id]:"2'"}},
      routes:[{lineId:id,number:3,labelColor:'#ff00e3',labelDrawn:true,startPosition:[1,1],label:"2'"}]};
    expect(catalogTopoPresentation({...drawing,verification_result:{presentation:labelled}},[
      {id,problem_name:null,stable_code:'R000002',grade_system:null,grade_value:null}]))
      .toMatchObject({routes:[{problemId:id,number:3,label:"2'",name:"Problem 2'"}]});
    expect(catalogTopoPresentation({...drawing,verification_result:{presentation:proof}},[])!.routes[0]).not.toHaveProperty('label');
  });
  it('passes the preview contract with a printed label, as every labelled topo must',()=>{
    const labelled={schemaVersion:5,policy:'BOULDER_PHOTO_ORDER_V1',palette:['#ff00e3'],defaultColor:'#ff00e3',
      numbering:{boulderId:id,revision:1,offset:2,labels:{[id]:"2'"}},
      routes:[{lineId:id,number:3,labelColor:'#ff00e3',labelDrawn:true,startPosition:[1,1],label:"2'"}]};
    const presentation=catalogTopoPresentation({...drawing,verification_result:{presentation:labelled}},
      [{id,problem_name:'Pirata das Caraíbas',stable_code:'R000702',grade_system:'Font',grade_value:'7B+'}]);
    expect(RockdevTopoPresentationSchema.parse(presentation).routes[0]).toMatchObject({label:"2'",number:3});
  });
});
