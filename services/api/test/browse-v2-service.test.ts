import {describe,expect,it} from "vitest";
import {RockdevBrowseV2Service} from "../src/rockdev/browse-v2-service.js";
import type {DatabasePool} from "../src/database.js";

const id="11111111-1111-4111-8111-111111111111",second="22222222-2222-4222-8222-222222222222";
function row(placeId:string){return {node_id:`place:${placeId}`,parent_node_id:"branch:ungrouped",kind:"BOULDER",name:`Place ${placeId}`,
  path:[{nodeId:"branch:ungrouped",name:"Ungrouped",kind:"BRANCH"},{nodeId:`place:${placeId}`,name:`Place ${placeId}`,kind:"BOULDER"}],
  place_id:placeId,candidate_id:null,photo_id:null,problem_id:null,map_place_id:placeId,stage:"DEVELOPMENT_ADVANCED",
  archive_state:"ACTIVE",last_edited_at:new Date("2026-09-24T00:00:00Z"),grade:null,description:null,
  characteristics:[],has_children:false};}

describe("Browse v2 boundary",()=>{
  it('loads saved rows without evaluating the nationwide discovery query',async()=>{
    const sql:string[]=[];
    const client={query:async(text:string)=>{sql.push(text);return {rows:text.includes('WITH RECURSIVE')?[row(id)]:[]};},release:()=>undefined};
    const service=new RockdevBrowseV2Service({connect:async()=>client} as unknown as DatabasePool);
    const saved=await service.page({records:'PLACES',characteristicFilters:[]});
    expect(saved.nodes).toHaveLength(1);
    expect(sql.join('\n')).not.toContain('discovery_effective_candidate_read');
    sql.length=0;await service.page({records:'CANDIDATES',characteristicFilters:[]});
    expect(sql.join('\n')).toContain('DECLARE candidate_seeds');
    expect(sql.join('\n')).not.toContain('WITH RECURSIVE');
  });
  it("returns stable namespaced identities and cursor tied to the filter scope",async()=>{
    const calls:unknown[][]=[];
    const client={query:async(sql:string,values?:unknown[])=>{
      if(!sql.includes('WITH RECURSIVE'))return {rows:[]};
      calls.push(values??[]);return {rows:calls.length===1?[row(id),row(second)]:[row(second)]};
    },release:()=>undefined};
    const pool={connect:async()=>client} as unknown as DatabasePool;
    const service=new RockdevBrowseV2Service(pool);
    const first=await service.page({mode:"FLAT",limit:1,characteristicFilters:[]});
    expect(first.nodes.map(node=>node.nodeId)).toEqual([`place:${id}`]);
    expect(first.nodes[0]?.parentNodeId).toBe("branch:ungrouped");
    expect(first.nextCursor).toBeTruthy();
    const next=await service.page({mode:"FLAT",limit:1,characteristicFilters:[],cursor:first.nextCursor});
    expect(next.nodes.map(node=>node.nodeId)).toEqual([`place:${second}`]);
    await expect(service.page({mode:"FLAT",limit:1,q:"changed",characteristicFilters:[],cursor:first.nextCursor}))
      .rejects.toMatchObject({code:"invalid_cursor"});
    expect(calls[0]?.[6]).toBe("[]");
  });
});
