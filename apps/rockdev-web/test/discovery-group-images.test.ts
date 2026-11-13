import {describe,expect,it} from 'vitest';
import {parseDiscoveryGroupImageId} from '@topomare/rockexplorer/map/group-artwork';
import {DISCOVERY_CLUSTER_LAYERS,DISCOVERY_CLUSTER_SOURCES,discoveryClusterFamily,discoveryClusterIconSize,discoveryClusterImageExpression} from '../src/discovery-group-images.js';
import {SEARCH_AREA_HIT_LAYER_IDS,DETECTOR_CANDIDATE_HIT_LAYER_IDS} from '../src/site-map-policy.js';

/** Evaluate the small concat/case/get subset the cluster image expression uses. */
function evaluate(expression:unknown,properties:Record<string,unknown>):unknown{
  if(!Array.isArray(expression))return expression;
  const [op,...args]=expression as [string,...unknown[]];
  if(op==='concat')return args.map(arg=>String(evaluate(arg,properties))).join('');
  if(op==='to-string')return String(evaluate(args[0],properties));
  if(op==='get')return properties[args[0] as string];
  if(op==='coalesce')return args.map(arg=>evaluate(arg,properties)).find(value=>value!==undefined&&value!==null);
  if(op==='>')return Number(evaluate(args[0],properties))>Number(evaluate(args[1],properties));
  if(op==='case')return evaluate(args[0],properties)?evaluate(args[1],properties):evaluate(args[2],properties);
  throw Error('unexpected '+op);
}
describe('discovery clusters (user, 2026-11-13)',()=>{
  it('keeps search areas and opportunities in separate sources, layers and hit lists',()=>{
    expect(DISCOVERY_CLUSTER_SOURCES.SEARCH_AREA).not.toBe(DISCOVERY_CLUSTER_SOURCES.OPPORTUNITY);
    expect(discoveryClusterFamily('rockdev-search-areas')).toBe('SEARCH_AREA');
    expect(discoveryClusterFamily('rockdev-detector-candidates')).toBe('OPPORTUNITY');
    expect(discoveryClusterFamily('rockdev-places')).toBeUndefined();
    expect(Object.values(DISCOVERY_CLUSTER_LAYERS)).toEqual(['rockdev-search-area-clusters','rockdev-detector-clusters']);
    expect(SEARCH_AREA_HIT_LAYER_IDS.some(id=>(DETECTOR_CANDIDATE_HIT_LAYER_IDS as readonly string[]).includes(id))).toBe(false);
  });
  it('asks each cluster for its family marker by abbreviated count and selection',()=>{
    for(const family of ['SEARCH_AREA','OPPORTUNITY'] as const){
      const id=evaluate(discoveryClusterImageExpression(family),{point_count:1250,point_count_abbreviated:'1.3k',selectedCount:0}) as string;
      expect(parseDiscoveryGroupImageId(id)).toEqual({family,label:'1.3k',selected:false});
      const selected=evaluate(discoveryClusterImageExpression(family),{point_count:3,point_count_abbreviated:3,selectedCount:1}) as string;
      expect(parseDiscoveryGroupImageId(selected)).toEqual({family,label:'3',selected:true});
    }
  });
  it('draws clusters at the place marker size whatever their selection',()=>{
    expect(JSON.stringify(discoveryClusterIconSize)).not.toContain('selected');
    const stops=(discoveryClusterIconSize as unknown[]).slice(3).filter((_,i)=>i%2===1) as number[];
    for(const size of stops)expect(size*120).toBeCloseTo(44,5);
  });
});
