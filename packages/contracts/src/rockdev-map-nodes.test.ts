import {describe,expect,it} from 'vitest';
import {buildMapNodesV1,contractMapNodeV1,MapNodeViewportV1Schema,ROCKDEV_MAP_NODES_V1_CONTRACT} from './rockdev-map-nodes.js';

const area=(id:string,lng:number,lat:number)=>({placeId:id,parentPlaceId:null,name:id,kind:'AREA' as const,labelPoint:{coordinates:[lng,lat] as [number,number]}});

describe('published map nodes (map-nodes.v1)',()=>{
  it('publishes grouped viewports in the strict v1 shape (every grouped view returned 400, 2026-11-12)',()=>{
    const places=[area('11111111-1111-4111-8111-111111111111',-9,38),area('22222222-2222-4222-8222-222222222222',-9.0001,38),
      area('33333333-3333-4333-8333-333333333333',-9.0002,38.0001)];
    const presented=buildMapNodesV1(places,6,{west:-10,south:37,east:-8,north:39});
    expect(presented.some(node=>node.kind==='COUNT_GROUP'&&node.children.some(child=>'family' in child))).toBe(true);
    const nodes=presented.map(contractMapNodeV1);
    expect(()=>MapNodeViewportV1Schema.parse({schemaVersion:1,contract:ROCKDEV_MAP_NODES_V1_CONTRACT,nodes,places:[],truncated:false})).not.toThrow();
    expect(nodes.find(node=>node.kind==='COUNT_GROUP')!.children.every(child=>!('family' in child))).toBe(true);
  });
});
