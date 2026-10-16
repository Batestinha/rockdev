import {describe,expect,it} from 'vitest';
import {LAND_OVERLAYS,type OverlayLayer} from '@topomare/rockdev-contracts';
import {updateThematicDisplay,visibleThematicFeatures} from '../src/thematic-display.js';
import {THEMATIC_FEATURE_LIMIT,thematicCoordinateCount,type ThematicFeature,type ThematicLoadResult} from '../src/thematic-features.js';
const layers:OverlayLayer[]=Object.values(LAND_OVERLAYS).map(layer=>({...layer,snapshotId:'edition',tiles:'/tiles/{z}/{x}/{y}',
  status:'READY',color:'#99b86b',group:'PLANNING',failure:null,selectable:false,featureCount:1,
  license:'Fixture',attribution:'Fixture',sourceUrl:null,metadataUrl:null,acquiredAt:null,sourceDate:null}));
const [classification,ownership]=layers as [OverlayLayer,OverlayLayer];
const states=layers.map(layer=>({id:layer.id,visible:true,opacity:1}));
const view={west:-9.091,east:-9.089,south:38.439,north:38.441,zoom:13};
const feature=(layer:OverlayLayer,key:string):ThematicFeature=>({key,layerId:layer.id,snapshotId:layer.snapshotId,name:key,
  color:'#99b86b',opacity:1,highlight:false,geometry:{type:'Polygon',coordinates:[[[-9,38],[-8,38],[-8,39],[-9,38]]]}});
const old=layers.map(layer=>feature(layer,'old:'+layer.id));
const previous:ThematicLoadResult={features:old,limited:false,statuses:Object.fromEntries(layers.map(layer=>[layer.id,'READY']))};
describe('continuous thematic viewport replacement',()=>{
  it('retains the same geometry while a new zoom loads, including partial sibling results',()=>{
    const loading=updateThematicDisplay(previous,layers,states,{...view,zoom:14});
    expect(loading.features).toBe(previous.features);expect(Object.values(loading.statuses)).toEqual(['LOADING','LOADING']);
    const next=feature(classification,'new classification');
    const partial=updateThematicDisplay(loading,layers,states,view,{features:[next,feature(ownership,'incomplete ownership')],
      limited:false,statuses:{[classification.id]:'READY',[ownership.id]:'LOADING'}});
    expect(partial.features).toEqual([next,old[1]]);
  });
  it('keeps the previous complete layer on failure or density limits and still updates successful siblings',()=>{
    for(const status of ['ERROR','ZOOM_IN'] as const){
      const next=feature(ownership,'new ownership');
      const result=updateThematicDisplay(previous,layers,states,view,{features:[feature(classification,'partial'),next],
        limited:status==='ZOOM_IN',statuses:{[classification.id]:status,[ownership.id]:'READY'}});
      expect(result.features).toEqual([old[0],next]);expect(result.statuses[classification.id]).toBe(status);
    }
  });
  it('removes old geometry after a complete empty response',()=>{
    const result=updateThematicDisplay(previous,layers,states,view,{features:[],limited:false,
      statuses:{[classification.id]:'EMPTY',[ownership.id]:'LOADING'}});
    expect(result.features).toEqual([old[1]]);expect(result.statuses[classification.id]).toBe('EMPTY');
  });
  it('immediately removes disabled, revoked, changed-edition geometry while retaining all zoom levels',()=>{
    expect(visibleThematicFeatures(old,layers,[{...states[0]!,visible:false},states[1]!],view)).toEqual([old[1]]);
    expect(visibleThematicFeatures(old,[ownership],states,view)).toEqual([old[1]]);
    expect(visibleThematicFeatures(old,[{...classification,snapshotId:'new edition'},ownership],states,view)).toEqual([old[1]]);
    expect(visibleThematicFeatures(old,layers,states,{...view,zoom:11})).toEqual(old);
    expect(visibleThematicFeatures(old,layers,states,{...view,zoom:0})).toEqual(old);
  });
  it('applies opacity immediately without changing the retained geometry',()=>{
    const result=visibleThematicFeatures(old,layers,states.map(state=>({...state,opacity:.25})),view);
    expect(result.map(item=>item.opacity)).toEqual([.25,.25]);expect(result[0]!.geometry).toBe(old[0]!.geometry);
    expect(old[0]!.opacity).toBe(1);
  });
  it('does not double the shared feature budget when one layer finishes first',()=>{
    const half=THEMATIC_FEATURE_LIMIT/2;
    const retained={...previous,features:[...Array.from({length:half},(_,i)=>feature(classification,'old-c:'+i)),
      ...Array.from({length:half},(_,i)=>feature(ownership,'old-o:'+i))]};
    const result=updateThematicDisplay(retained,layers,states,view,{features:Array.from({length:half*1.5},(_,i)=>feature(classification,'new:'+i)),
      limited:false,statuses:{[classification.id]:'READY',[ownership.id]:'LOADING'}});
    expect(result.features.length).toBe(THEMATIC_FEATURE_LIMIT);expect(result.features).toBe(retained.features);
    expect(result.limited).toBe(true);expect(result.statuses[classification.id]).toBe('ZOOM_IN');
  });
  it('bounds retained and replacement coordinates including separate outlines',()=>{
    const dense={...old[0]!,outline:[Array.from({length:60000},()=>[-9,38])]},other={...old[1]!,outline:[Array.from({length:30000},()=>[-9,38])]};
    const result=updateThematicDisplay({...previous,features:[dense,other]},layers,states,view,
      {features:[{...dense,key:'new',outline:[Array.from({length:80000},()=>[-9,38])]}],limited:false,
        statuses:{[classification.id]:'READY',[ownership.id]:'LOADING'}});
    expect(result.features.reduce((sum,f)=>sum+thematicCoordinateCount(f),0)).toBeLessThanOrEqual(100000);
    expect(result.features).toEqual([dense,other]);expect(result.limited).toBe(true);
  });
  it('swaps completed siblings together when a shrinking layer makes room for a growing one',()=>{
    const quarter=THEMATIC_FEATURE_LIMIT/4;
    const retained={...previous,features:[...Array.from({length:quarter},(_,i)=>feature(classification,'old-c:'+i)),
      ...Array.from({length:quarter*3},(_,i)=>feature(ownership,'old-o:'+i))]};
    const next=[...Array.from({length:quarter*3},(_,i)=>feature(classification,'new-c:'+i)),
      ...Array.from({length:quarter},(_,i)=>feature(ownership,'new-o:'+i))];
    const result=updateThematicDisplay(retained,layers,states,view,{features:next,limited:false,statuses:previous.statuses});
    expect(result.features).toEqual(next);expect(result.limited).toBe(false);
    expect(Object.values(result.statuses)).toEqual(['READY','READY']);
  });
});
