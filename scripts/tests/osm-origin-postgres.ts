import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import pg from 'pg';
import * as C from '@topomare/rockdev-contracts';
import {OsmContributionService} from '../../services/api/src/rockdev/osm-contribution-service.js';
import {OsmClient} from '../../services/api/src/rockdev/osm-client.js';
const socket=process.env.ROCKDEV_OSM_ORIGIN_FIXTURE_SOCKET;
assert(socket?.startsWith('/home/sidecar/rockdev-trail-editor-20261016-evidence/origin-postgres/'));
const pool=new pg.Pool({host:socket,database:'osm_origin_fixture',user:'sidecar',port:55493,max:3,options:'-c role=rockdev_api'});
const production='https://www.openstreetmap.org',sandbox='https://master.apis.dev.openstreetmap.org';
let reads=0,writes=0;
const fetcher:typeof fetch=async(input,init)=>{
 const url=new URL(String(input));assert([production,sandbox].includes(url.origin));
 if(url.pathname.endsWith('/map.json')){reads++;return Response.json({elements:[]});}
 if(url.pathname.endsWith('/changeset/create')){writes++;return new Response('789');}
 if(url.pathname.endsWith('/upload')){writes++;return new Response('<diffResult><node old_id="-1" new_id="17" new_version="1"/></diffResult>');}
 if(url.pathname.endsWith('/close')){writes++;return new Response('');}
 throw Error('Unexpected fixture request '+url.pathname);
};
try{
 const actor=randomUUID(),at=new Date().toISOString();
 const feature=C.OsmFeatureSchema.parse({featureKey:'point:'+randomUUID(),revision:1,preset:'ROCK',coordinates:[[-9,38]],metadata:{schemaVersion:1,segmentId:randomUUID(),revision:1,classification:'PHYSICAL_PATH',sources:[{sourceId:'own-gps',edition:'original',kind:'GPS',permission:'ALLOWED',recordedAt:at}],evidence:{method:'GPS',surveyedAt:at.slice(0,10),observerUserId:actor,notes:'Synthetic database fixture only',photoIds:[]},attributes:{},derivedFrom:[]}});
 const live=new OsmContributionService(pool,new OsmClient(production,fetcher),true),test=new OsmContributionService(pool,new OsmClient(sandbox,fetcher),true);
 let a=await live.propose(actor,feature),b=await test.propose(actor,feature);
 assert.notEqual(a.id,b.id);assert.equal(a.origin,production);assert.equal(b.origin,sandbox);
 assert.deepEqual((await live.list()).map(v=>v.id),[a.id]);assert.deepEqual((await test.list()).map(v=>v.id),[b.id]);
 assert.equal((await live.propose(actor,feature)).id,a.id);assert.equal((await test.propose(actor,feature)).id,b.id);
 const input={expectedRevision:1,comment:'Synthetic server isolation fixture',publicRelease:true as const,target:null,junctions:[],tagChanges:{}};
 a=await live.prepare(actor,a.id,input);b=await test.prepare(actor,b.id,input);
 assert.notEqual(a.review!.approvalSha256,b.review!.approvalSha256);
 assert(!C.OsmCandidateSchema.safeParse({...b,review:{...b.review,origin:production}}).success);
 const lease=(origin:string,sha:string)=>({origin,approvalSha256:sha,accessToken:'fixture-only-token',osmUserId:'42',actorUserId:actor,expiresAt:new Date(Date.now()+60000).toISOString()});
 b=await test.approve(actor,b.id,b.revision,b.review!.approvalSha256);
 const previousReads=reads,previousWrites=writes;
 await assert.rejects(live.get(b.id),/different OSM server/);
 await assert.rejects(live.prepare(actor,b.id,{...input,expectedRevision:b.revision}),/different OSM server/);
 await assert.rejects(live.approve(actor,b.id,b.revision,b.review!.approvalSha256),/different OSM server/);
 await assert.rejects(live.publish(actor,b.id,b.revision,b.review!.approvalSha256,lease(production,b.review!.approvalSha256)),/different OSM server/);
 await assert.rejects(live.reconcile(actor,b.id,b.revision,b.review!.approvalSha256,lease(production,b.review!.approvalSha256)),/different OSM server/);
 assert.equal(reads,previousReads);assert.equal(writes,previousWrites);assert.equal((await test.get(b.id)).state,'APPROVED');
 b=await test.publish(actor,b.id,b.revision,b.review!.approvalSha256,lease(sandbox,b.review!.approvalSha256));
 assert.equal(b.state,'PUBLISHED');assert.equal(b.publishedObject!.origin,sandbox);assert.equal(b.publishedObject!.id,17);
 await assert.rejects(live.upstream(b.id),/different OSM server/);assert.equal((await live.get(a.id)).state,'READY');
 const legacyFeature={...feature,featureKey:'point:'+randomUUID()};const legacy=await live.propose(actor,legacyFeature);
 await pool.query("UPDATE rockdev.osm_candidates SET feature_key=$2,payload=payload-'origin' WHERE id=$1",[legacy.id,legacyFeature.featureKey]);
 assert.equal((await live.get(legacy.id)).origin,production);await assert.rejects(test.get(legacy.id),/different OSM server/);
 assert.notEqual((await test.propose(actor,legacyFeature)).id,legacy.id);
 const edited=await live.propose(actor,{...legacyFeature,revision:2,metadata:{...legacyFeature.metadata,revision:2}});assert.equal(edited.id,legacy.id);
 assert.equal((await pool.query('SELECT feature_key FROM rockdev.osm_candidates WHERE id=$1',[legacy.id])).rows[0].feature_key,production+'\n'+legacyFeature.featureKey);
 console.log(JSON.stringify({passed:true,externalRequests:0,checks:['independent candidates for identical feature keys','origin-bound exact review hashes','cross-server read/review/approve/upload/reconcile rejected before upstream access','published references preserve their server','legacy records stay production-scoped']}));
}finally{await pool.end();}
