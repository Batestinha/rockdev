import {describe,it,expect} from 'vitest';
import {RockdevTopoPresentationSchema} from '@topomare/rockdev-contracts';
import {catalogTopoPresentation,catalogTopoPublication,hasVisibleTopoInk} from '../src/rockdev/catalog-topo-presentation.js';
const id='118fd3dd-7f55-7c33-b2c7-66c6f7f14d2b',second='218fd3dd-7f55-7c33-b2c7-66c6f7f14d2b';
const drawing={id,photo_id:id,revision_id:id,sha256:'a'.repeat(64)};
const presentation={schemaVersion:6,policy:'ROCKSUITE_TOPO_V2',palette:['#ff00e3'],defaultColor:'#ff00e3',
  routes:[{lineId:id,number:1,labelColor:'#00ff00',labelDrawn:true,startPosition:[1,1]}]};
const proof={presentation,activeLineIds:[id],activeLinePixelCounts:{[id]:120},background:{blobSha256:'b'.repeat(64)}};
describe('catalog topo publication',()=>{
  it('requires the current renderer and actual ink and a label for every expected line',()=>{
    expect(hasVisibleTopoInk(proof)).toBe(true);
    for(const value of [{activeLinePixelCounts:{[id]:120}},
      {...proof,activeLinePixelCounts:{[id]:0}}, {...proof,activeLinePixelCounts:{[id]:'120'}},
      {...proof,activeLineIds:[id,second]},
      {...proof,presentation:{...presentation,routes:[{...presentation.routes[0],labelDrawn:false,startPosition:null}]}},
      {...proof,presentation:{...presentation,routes:[{...presentation.routes[0],number:7}]}},
    ])expect(hasVisibleTopoInk(value)).toBe(false);
  });
  it('carries fresh numbering independently of retained stable codes',()=>{
    expect(catalogTopoPresentation({...drawing,verification_result:proof},[
      {id,problem_name:'Traverse',stable_code:'R000702',grade_system:'Font',grade_value:'6A'},
    ])).toMatchObject({revisionId:id,sha256:drawing.sha256,routes:[{problemId:id,number:1,color:'#00ff00',labelDrawn:true,name:'Traverse',grade:'Font 6A'}]});
  });
  it('retains historical proof without presenting it as a current publication',()=>{
    expect(catalogTopoPresentation(drawing,[])).toBeUndefined();
    for(const schemaVersion of [3,5])expect(catalogTopoPresentation({...drawing,verification_result:{...proof,
      presentation:{...presentation,schemaVersion,policy:schemaVersion===3?'PROBLEM_COLOR_NUMBERED_ROUTES_V1':'BOULDER_PHOTO_ORDER_V1'}}},[])).toBeUndefined();
    expect(catalogTopoPresentation({...drawing,verification_result:{...proof,presentation:{...presentation,routes:[...presentation.routes,...presentation.routes]}}},[])).toBeUndefined();
  });
  it('preserves the rendered identity if current metadata has not arrived',()=>{
    expect(catalogTopoPresentation({...drawing,verification_result:proof},[])).toMatchObject({routes:[{problemId:id,number:1,name:null,grade:null}]});
  });
  it('uses counted numbers instead of source labels',()=>{
    const shown=catalogTopoPresentation({...drawing,verification_result:proof},[{id,problem_name:null,stable_code:'R000702',grade_system:null,grade_value:null}]);
    expect(RockdevTopoPresentationSchema.parse(shown).routes[0]).toMatchObject({number:1,name:'Climb 1'});
    expect(shown!.routes[0]).not.toHaveProperty('label');
  });
  it.each(['PROBLEM','ROUTE','PITCH'] as const)('publishes a typed %s binding and refuses an unmatched line',kind=>{
    const input={...drawing,revision_id:id,verification_result:proof};
    expect(catalogTopoPublication(input,new Map([[id,{id:second,kind}]]))).toMatchObject({expectedClimbIds:[second],routes:[{climbId:second,kind,number:1,inkPixels:120}]});
    expect(catalogTopoPublication(input,new Map())).toBeUndefined();
  });
});
