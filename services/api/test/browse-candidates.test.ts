import {describe,it,expect} from 'vitest';
import {RockdevBrowseQueryV2Schema} from '@topomare/rockdev-contracts';
import {browseCandidates,type CandidateRow} from '../src/rockdev/browse-candidates.js';
const id=(n:number)=>`00000000-0000-4000-8000-${String(n).padStart(12,'0')}`;
describe('candidate batch ordering',()=>{
 it('passes excluded identities and does not emit a later effective name before unread sources',async()=>{
  const seeds=Array.from({length:503},(_,i)=>({object_id:id(i+1),name:'Potential boulder',edited:'1700000000000000'}));
  const visible=[1,501,502,503].map(n=>({...seeds[n-1]!,id:id(n+1000),kind:'BOULDER',created_at:new Date('2023-11-14T22:13:20Z'),name:n===1?'Potential rock cluster':'Potential boulder'}));
  let offset=0;const batches:number[]=[];
  const client={query:async(sql:string,args?:unknown[])=>{
   if(sql.startsWith('FETCH')){const rows=seeds.slice(offset,offset+500);offset+=500;return {rows};}
   if(sql.includes('discovery_effective_candidate_read')){const ids=args![0] as string[];batches.push(ids.length);return {rows:visible.filter(r=>ids.includes(r.object_id))};}
   return {rows:[]};
  }};
  const rows=await browseCandidates(client as never,RockdevBrowseQueryV2Schema.parse({records:'CANDIDATES',limit:2}),{offset:0,after:null});
  expect(rows.map(r=>r.object_id)).toEqual([id(501),id(502),id(503)]);expect(batches).toEqual([500,3]);
  offset=0;
  const next=await browseCandidates(client as never,RockdevBrowseQueryV2Schema.parse({records:'CANDIDATES',limit:2}),{offset:0,after:'candidate:'+id(502)});
  expect(next.map((r:CandidateRow)=>r.object_id)).toEqual([id(503),id(1)]);
 });
});
