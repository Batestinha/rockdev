import {randomUUID} from "node:crypto";
import {describe,expect,it} from "vitest";
import {createServer} from "../src/server.js";
import {PlatformRockdevAuthorizationError} from "../src/platform-rockdev-authorization-provider.js";
import {AccessService} from "../src/access-service.js";
import {RockdevPlaceService} from "../src/rockdev/place-service.js";
import {discoveryDatabaseFixture} from "./discovery-database-fixture.js";
import {ownerFixture} from './climbing-owner-fixture.js';

const file=process.env.ROCKDEV_DISCOVERY_TEST_DATABASE_FILE;

describe.skipIf(!file)("two API collaboration streams against PostGIS",()=>{
  it.each([false,true])("replays live edits, syncs v8 fields, reports stale drafts and stops revoked writes (owner=%s)",async(owned)=>{
    await discoveryDatabaseFixture(file!,async(client,pool)=>{
      const first=randomUUID(),second=randomUUID();
      await client.query(`SELECT rockdev.activate_hierarchy_epoch_v2($1,$1,$1,
        'isolated-collaboration-http',$2::uuid) WHERE NOT EXISTS
        (SELECT 1 FROM rockdev.hierarchy_epoch_cutovers WHERE epoch=2)`,['a'.repeat(64),first]);
      const grants=new Map([[first,true],[second,true]]);
      const deniedWrites=new Set<string>();
      let secondWriteChecks=0;
      const access=new AccessService({authorize:async(input)=>{
          const actor=input.credential.kind==='BROWSER_SESSION'
            ?input.credential.cookie.slice('session='.length):undefined;
          if(actor===second&&input.permissionKey==='rockdev.location.transition')secondWriteChecks++;
          if(!actor||!grants.get(actor)||
            (deniedWrites.has(actor)&&input.permissionKey==='rockdev.location.transition'))
            throw new PlatformRockdevAuthorizationError('denied','synthetic grant revoked','GRANT_REVOKED');
          return {topomareUserId:actor,displayName:actor===first?'First operator':'Second operator',
            credentialKind:'BROWSER_SESSION' as const,providerDecisionId:randomUUID(),
            providerDecisionSha256:'a'.repeat(64)};
        }});
      const place=(await access.runAuthorized({credential:{kind:'BROWSER_SESSION',
        cookie:`session=${first}`,host:'localhost',origin:'https://rockdev.topomare.de',csrf:'synthetic-csrf'},
        method:'POST',path:'/fixture/create',permissionKey:'rockdev.location.create'},
      ()=>new RockdevPlaceService(pool,access).createBoulder(first,{
        mutationId:randomUUID(),name:'HTTP collaboration',parentPlaceId:null,
        expectedParentAggregateRevision:null,featureKind:'BOULDER',
        location:{type:'Point',coordinates:[-8.5,40]},positionSource:'MANUAL',
      }))).place;
      const owner=owned?ownerFixture(place.placeId,'HTTP collaboration',{parentId:null}):undefined;
      if(owner)await owner.replicate(client);
      const servers=[0,1].map(()=>createServer({pool,access,catalogProposals:{} as never,logger:false,...(owner?{sharedClimbing:owner.client}:{}),
        catalogEvidenceToken:'catalog-evidence-service-token-000001'}));
      const bases=await Promise.all(servers.map(server=>server.listen({host:'127.0.0.1',port:0})));
      const headers=(actor:string,json=false)=>({cookie:`session=${actor}`,origin:'https://rockdev.topomare.de',
        'x-topomare-csrf':'synthetic-csrf',...(json?{'content-type':'application/json'}:{})});
      const target=(field:string)=>`/v11/rockdev/collaboration/PLACE/${place.placeId}/${field}`;
      const request=(base:string,path:string,actor:string,method:string,body?:unknown)=>fetch(base+path,{
        method,headers:headers(actor,body!==undefined),...(body===undefined?{}:{body:JSON.stringify(body)})});
      const readCommit=async(base:string,after:number,actor:string)=>{
        const abort=new AbortController();
        const timeout=setTimeout(()=>abort.abort(),7_000);
        let stage='headers';
        try{
          const response=await fetch(`${base}/v11/rockdev/places/${place.placeId}/events?after=${after}`,{
            headers:headers(actor),signal:abort.signal});
          stage='events';
          if(response.status!==200)throw new Error(`stream returned ${response.status}: ${await response.text()}`);
          expect(response.headers.get('content-type')).toContain('text/event-stream');
          const reader=response.body!.getReader(),decoder=new TextDecoder();
          let buffered='';
          while(true){
            const chunk=await reader.read();
            if(chunk.done)throw new Error('collaboration stream closed before replaying a commit');
            buffered+=decoder.decode(chunk.value,{stream:true});
            while(buffered.includes('\n\n')){
              const boundary=buffered.indexOf('\n\n'),event=buffered.slice(0,boundary);
              buffered=buffered.slice(boundary+2);
              if(!event.includes('event: change')||!event.includes('"event_kind":"COMMIT"'))continue;
              const id=Number(event.match(/^id: (\d+)$/mu)?.[1]);
              expect(Number.isSafeInteger(id)&&id>after).toBe(true);
              return id;
            }
          }
        }catch(error){throw new Error(`collaboration stream ${stage} failed: ${String(error)}`,{cause:error});}
        finally{clearTimeout(timeout);abort.abort();}
      };
      const streams:AbortController[]=[];
      try{
        const name=await request(bases[0]!,target('NAME')+'/lease',first,'POST',{});
        expect(name.status).toBe(200);
        const nameLease=await name.json() as {leaseId:string;fieldRevision:number};
        expect((await request(bases[1]!,target('NAME')+'/lease',second,'POST',{})).status).toBe(423);
        const tide=await request(bases[1]!,target('CHARACTERISTIC_TIDE_DEPENDENT')+'/lease',second,'POST',{});
        expect(tide.status).toBe(200);
        const tideLease=await tide.json() as {leaseId:string;fieldRevision:number};
        // A completed GET must keep its SSE response open. Otherwise both
        // workspace subscribers reconnect and refresh their panels every 2s.
        const steady=new AbortController();streams.push(steady);
        const snapshot=await (await request(bases[1]!,`/v11/rockdev/places/${place.placeId}/collaboration`,second,'GET')).json() as {sequence:number};
        const response=await fetch(`${bases[1]}/v11/rockdev/places/${place.placeId}/events?after=${snapshot.sequence}`,{
          headers:headers(second),signal:steady.signal});
        expect(response.status).toBe(200);
        let ended=false,heartbeats=0;
        const reader=response.body!.getReader(),decoder=new TextDecoder();
        const consuming=(async()=>{try{for(;;){const chunk=await reader.read();
          if(chunk.done){ended=true;break;}
          heartbeats+=(decoder.decode(chunk.value,{stream:true}).match(/event: heartbeat/gu)??[]).length;
        }}catch{if(!steady.signal.aborted)ended=true;}})();
        await new Promise(resolve=>setTimeout(resolve,4_500));
        expect(ended).toBe(false);expect(heartbeats).toBeGreaterThanOrEqual(1);
        steady.abort();await consuming;
        const saved=await request(bases[0]!,target('NAME'),first,'PATCH',{
          mutationId:randomUUID(),leaseId:nameLease.leaseId,
          expectedFieldRevision:nameLease.fieldRevision,value:'Edited by first operator'});
        expect(saved.status,await saved.clone().text()).toBe(200);
        if(owner)await owner.replicate(client);
        const firstCursor=await readCommit(bases[1]!,0,second);
        const secondSave=await request(bases[1]!,target('CHARACTERISTIC_TIDE_DEPENDENT'),second,'PATCH',{
          mutationId:randomUUID(),leaseId:tideLease.leaseId,
          expectedFieldRevision:tideLease.fieldRevision,
          value:{key:'TIDE_DEPENDENT',valueSchemaVersion:1,value:{}}});
        expect(secondSave.status).toBe(200);
        if(owner)await owner.replicate(client);
        expect(await readCommit(bases[0]!,firstCursor,first)).toBeGreaterThan(firstCursor);
        const malformed=await fetch(bases[0]!+target('NAME')+'/lease/'+nameLease.leaseId,{
          method:'DELETE',headers:headers(first,true)});
        expect(malformed.status).toBe(400);
        const releaseName=await request(bases[0]!,target('NAME')+'/lease/'+nameLease.leaseId,
          first,'DELETE');
        expect([releaseName.status,await releaseName.text()]).toEqual([200,'{"released":true}']);
        const releaseTide=await request(bases[1]!,target('CHARACTERISTIC_TIDE_DEPENDENT')+'/lease/'+
          tideLease.leaseId,second,'DELETE');
        expect([releaseTide.status,await releaseTide.text()]).toEqual([200,'{"released":true}']);
        const observedAt=new Date().toISOString();
        const offlineName={recordKind:'PLACE',recordId:place.placeId,fieldKey:'NAME',
          mutationId:randomUUID(),expectedFieldRevision:nameLease.fieldRevision+1,
          value:'Saved after reconnect',observedAt};
        const offlineTide={recordKind:'PLACE',recordId:place.placeId,
          fieldKey:'CHARACTERISTIC_TIDE_DEPENDENT',mutationId:randomUUID(),
          expectedFieldRevision:tideLease.fieldRevision+1,value:null,observedAt};
        const batch=(operations:unknown[])=>({schemaVersion:8,
          contract:'topomare.rockdev.offline-sync.v8',batchId:randomUUID(),
          deviceId:randomUUID(),createdAt:observedAt,operations});
        const checksBeforeSync=secondWriteChecks;
        const synced=await request(bases[0]!,'/v8/rockdev/offline/field-batches',second,
          'POST',batch([offlineName,offlineTide]));
        expect(synced.status).toBe(200);
        expect(secondWriteChecks-checksBeforeSync).toBe(2);
        expect(await synced.json()).toMatchObject({schemaVersion:8,
          results:[{mutationId:offlineName.mutationId,status:'APPLIED',fieldRevision:3},
            {mutationId:offlineTide.mutationId,status:'APPLIED',fieldRevision:3}]});
        const stale=await request(bases[1]!,'/v8/rockdev/offline/field-batches',second,
          'POST',batch([{...offlineName,mutationId:randomUUID(),value:'Disconnected draft'}]));
        expect(stale.status).toBe(200);
        expect(await stale.json()).toMatchObject({results:[{status:'STALE',fieldRevision:3,
          currentValue:'Saved after reconnect',draftValue:'Disconnected draft'}]});
        const invalid=await request(bases[0]!,'/v8/rockdev/offline/field-batches',second,'POST',batch([
          {...offlineName,mutationId:randomUUID(),expectedFieldRevision:3,value:123},offlineName]));
        expect(invalid.status).toBe(200);
        expect(await invalid.json()).toMatchObject({results:[
          {status:'REJECTED',draftValue:123,reason:'invalid_field_value'},
          {status:'APPLIED',fieldRevision:3}]});
        deniedWrites.add(second);
        const revoked=await request(bases[1]!,'/v8/rockdev/offline/field-batches',second,
          'POST',batch([{...offlineName,mutationId:randomUUID(),
            expectedFieldRevision:3,value:'Revoked offline draft'}]));
        expect(revoked.status).toBe(200);
        expect(await revoked.json()).toMatchObject({results:[{status:'REVOKED',
          draftValue:'Revoked offline draft',reason:'grant_revoked'}]});
        expect((await (await request(bases[0]!,target('NAME'),first,'GET')).json()))
          .toMatchObject({value:'Saved after reconnect',fieldRevision:3});
        grants.set(first,false);
        const denied=await request(bases[0]!,target('NAME'),first,'PATCH',{
          mutationId:randomUUID(),leaseId:nameLease.leaseId,
          expectedFieldRevision:nameLease.fieldRevision+1,value:'Revoked edit'});
        expect(denied.status).toBe(403);
        expect(await denied.json()).toEqual({error:'permission_denied',reason:'GRANT_REVOKED'});
        if(owner){
          expect(owner.writes).toBe(4);
          expect(owner.credentials.length).toBeGreaterThan(4);
          for(const encoded of owner.credentials){
            const credential=JSON.parse(Buffer.from(encoded,'base64url').toString('utf8'));
            expect(credential.kind).toBe('BROWSER_SESSION');
            expect([`session=${first}`,`session=${second}`]).toContain(credential.cookie);
          }
          deniedWrites.delete(second);owner.revoke();
          const ownerDenied=await request(bases[1]!,'/v8/rockdev/offline/field-batches',second,
            'POST',batch([{...offlineName,mutationId:randomUUID(),expectedFieldRevision:3,value:'Preserve my draft'}]));
          expect(ownerDenied.status).toBe(200);
          expect(await ownerDenied.json()).toMatchObject({results:[{status:'REVOKED',draftValue:'Preserve my draft'}]});
        }
      }finally{streams.forEach(stream=>stream.abort());await Promise.all(servers.map(server=>server.close()));}
    });
  },30_000);
});
