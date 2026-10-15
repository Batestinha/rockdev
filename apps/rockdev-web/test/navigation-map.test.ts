import {describe,expect,it,vi} from 'vitest';
import type {Map} from 'maplibre-gl';
import {applyNavigationMap,followNavigationMap} from '../src/navigation-map.js';
import type {NavigationState} from '../src/navigation-controller.js';
const state:NavigationState={phase:'NAVIGATING',pending:false,follow:true,position:[-9.1,38.4],horizontalAccuracy:1200,locationStatus:'APPROXIMATE'};
describe('navigation location display',()=>{
  it('fits approximate location uncertainty and resumes street-level follow only for an accurate fix',()=>{
    const easeTo=vi.fn(),map={easeTo,getZoom:()=>17,getContainer:()=>({clientWidth:390,clientHeight:784})} as unknown as Map;
    followNavigationMap(map,state);
    const coarse=easeTo.mock.calls[0]![0];expect(coarse.center).toEqual(state.position);
    expect(coarse.zoom).toBeGreaterThan(10);expect(coarse.zoom).toBeLessThan(14);
    followNavigationMap(map,{...state,position:[-9.11,38.41],horizontalAccuracy:5,locationStatus:'TRACKING'});
    expect(easeTo.mock.calls[1]![0]).toMatchObject({center:[-9.11,38.41],zoom:17});
    followNavigationMap(map,{...state,follow:false});followNavigationMap(map,{...state,position:undefined});
    expect(easeTo).toHaveBeenCalledTimes(2);
  });
  it('preserves the route while shared location owns the position and accuracy artwork',()=>{
    let data:GeoJSON.FeatureCollection|undefined;
    const source={setData:(next:GeoJSON.FeatureCollection)=>{data=next;}},layers:unknown[][]=[];
    const map={getSource:()=>data?source:undefined,getLayer:()=>true,
      addSource:(_id:string,value:{data:GeoJSON.FeatureCollection})=>{data=value.data;},
      addLayer:(...args:unknown[])=>layers.push(args)} as unknown as Map;
    const route={geometry:[{lng:-9.1,lat:38.4},{lng:-9.11,lat:38.41}]} as NonNullable<NavigationState['route']>;
    applyNavigationMap(map,{...state,route});
    expect(data!.features).toHaveLength(1);expect(data!.features[0]!.geometry).toEqual({type:'LineString',coordinates:[[-9.1,38.4],[-9.11,38.41]]});
    expect(layers.map(layer=>(layer[0] as {id:string}).id)).toEqual(['rockdev-navigation-casing','rockdev-navigation-route']);
    applyNavigationMap(map,{...state,route,position:[-9.2,38.5],locationStatus:'WAITING'});
    expect(data!.features).toHaveLength(1);expect(layers).toHaveLength(2);
    applyNavigationMap(map,{phase:'IDLE',pending:false,follow:false});expect(data!.features).toEqual([]);
  });
});
