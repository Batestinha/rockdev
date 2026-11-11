import {randomUUID} from 'node:crypto';
import {describe,it,expect,vi} from 'vitest';
import type {DiscoveryCandidate} from '@topomare/rockdev-contracts';
import type {ClimbingClient} from '@topomare/rockexplorer/climbing/client';
import {ClimbingRecordSchema,type ClimbingRecord} from '@topomare/rockexplorer/climbing/model';
import {ClimbingExplorerIndex} from '@topomare/rockexplorer/climbing/explorer';
import {ClimbingEditorPlacesIndex} from '@topomare/rockexplorer/climbing/editor-places';
import type {DatabasePool} from '../src/database.js';
import {reviewPotentialCliff} from '../src/rockdev/cliff-review.js';
describe('reviewing scanner cliff evidence',()=>{
 it('uses one owner identity across a lost reply, retains evidence, and checks access on replay',async()=>{
  const candidate={objectId:randomUUID(),candidateId:randomUUID(),candidateKind:'POTENTIAL_CLIFF',superseded:false,location:{type:'Point',coordinates:[-8,40]}} as DiscoveryCandidate;
  const request={requestId:randomUUID(),expectedObservationRevision:3,parentId:'sector',lifecycle:'POTENTIAL_UNVISITED',name:'Unverified wall'},actor=randomUUID();
  let prior:unknown,intent:unknown,created:ClimbingRecord|undefined,lose=true,revoked=false;
  const query=vi.fn(async(sql:string,args?:unknown[])=>{
   if(sql.includes('SELECT request_sha256,record,evidence'))return {rows:intent?[intent]:[]};
   if(sql.startsWith('SELECT request_sha256'))return {rows:prior?[prior]:[]};
   if(sql.includes('INSERT INTO rockdev.cliff_candidate_review_intents'))intent={request_sha256:args![3],record:JSON.parse(String(args![5])),evidence:JSON.parse(String(args![6]))};
   if(sql.startsWith('SELECT coalesce(revision'))return {rows:[{revision:3,kind:'POTENTIAL_CLIFF'}]};
   if(sql.includes('INSERT INTO rockdev.cliff_candidate_reviews')){prior={request_sha256:args![4],response_snapshot:JSON.parse(String(args![7]))};expect(JSON.parse(String(args![6]))).toEqual({...candidate,superseded:false});}
   return {rows:[]};
  });
  const pool={connect:async()=>({query,release(){}})} as unknown as DatabasePool;
  const owner={editorRecord:vi.fn(async(credential:string,id:string)=>{expect(credential).toBe('human');if(revoked)throw Error('revoked');return id==='sector'?{id,kind:'SECTOR',stage:'SCOUTED'}:created;}),
   batch:vi.fn(async(credential:string,batch:any)=>{expect(credential).toBe('human');expect(batch.mutationId).toBe(request.requestId);
    const record=batch.commands[0].record;if(created)expect(record).toEqual(created);else created={...record,revision:1};
    if(lose){lose=false;throw Error('lost acknowledgement');}return {records:[created],replayed:true,sequence:'1'};}),
   editorPlace:async()=>new ClimbingEditorPlacesIndex(new ClimbingExplorerIndex([ClimbingRecordSchema.parse({...created!,cliff:undefined,id:'sector',kind:'SECTOR',parentId:null}),created!].map(record=>({record,updatedAt:new Date().toISOString()})),new Map(),'one')).detail(created!.id),
  } as unknown as ClimbingClient;
  await expect(reviewPotentialCliff(pool,owner,'human',actor,candidate,request)).rejects.toThrow('lost acknowledgement');
  expect(prior).toBeUndefined();expect(created).toMatchObject({kind:'CLIFF',stage:'POTENTIAL_UNVISITED',visibility:'PRIVATE',sources:[],establishment:[]});
  candidate.superseded=true;
  const receipt=await reviewPotentialCliff(pool,owner,'human',actor,candidate,request);expect(receipt.replayed).toBe(true);
  expect(await reviewPotentialCliff(pool,owner,'human',actor,candidate,request)).toMatchObject({replayed:true});
  expect(owner.batch).toHaveBeenCalledTimes(2);
  revoked=true;await expect(reviewPotentialCliff(pool,owner,'human',actor,candidate,request)).rejects.toThrow('revoked');
  await expect(reviewPotentialCliff(pool,owner,'human',actor,candidate,{...request,lifecycle:'DEVELOPMENT_ADVANCED'})).rejects.toMatchObject({status:400});
 });
});
