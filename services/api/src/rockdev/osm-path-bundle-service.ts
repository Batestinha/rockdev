import {publishingAccount,canReconcileUpload} from './osm-publishing-account.js';
import {randomUUID,createHash} from 'node:crypto';
import {z} from 'zod';
import type {PoolClient} from 'pg';
import * as C from '@topomare/rockdev-contracts';
import type {DatabasePool} from '../database.js';
import type {OsmLease} from '../platform-osm.js';
import {OsmClient,OsmApiError,diffResult,reconcileOsmXml} from './osm-client.js';
import {OsmContributionService} from './osm-contribution-service.js';
import {pathNetworkHead,lockPathNetwork} from './path-network-service.js';
type Db=Pick<PoolClient,'query'>;
const sha=(v:unknown)=>createHash('sha256').update(C.canonicalJson(v)).digest('hex');
const dependencyIds=(sections:C.PathNetworkSection[])=>[...new Set(sections.flatMap(s=>[s.metadata.segmentId,...s.metadata.derivedFrom.map(parent=>parent.segmentId)]))];
export class OsmPathBundleService{
 private evidence:OsmContributionService;
 constructor(private pool:DatabasePool,readonly client:OsmClient,readonly publishingEnabled=false){this.evidence=new OsmContributionService(pool,client,publishingEnabled);}
 async list(){return (await this.pool.query<{payload:unknown}>('SELECT payload FROM rockdev.osm_change_bundles WHERE origin=$1 ORDER BY updated_at DESC LIMIT 100',[this.client.origin])).rows.map(r=>C.OsmPathBundleSchema.parse(r.payload));}
 async get(id:string,db:Db=this.pool,lock=false){const row=(await db.query<{payload:unknown}>(`SELECT payload FROM rockdev.osm_change_bundles WHERE id=$1 AND origin=$2${lock?' FOR UPDATE':''}`,[C.UuidSchema.parse(id),this.client.origin])).rows[0];if(!row)throw Error('OSM change bundle not found');return C.OsmPathBundleSchema.parse(row.payload);}
 private async store(db:Db,actor:string,action:string,value:C.OsmPathBundle){
  const v=C.OsmPathBundleSchema.parse(value);await db.query(`INSERT INTO rockdev.osm_change_bundles(id,origin,revision,payload) VALUES($1,$2,$3,$4::jsonb)
   ON CONFLICT(id) DO UPDATE SET revision=$3,payload=$4::jsonb,updated_at=clock_timestamp()`,[v.id,v.origin,v.revision,C.canonicalJson(v)]);
  await db.query('INSERT INTO rockdev.osm_change_bundle_events(bundle_id,actor_user_id,action,payload) VALUES($1,$2,$3,$4::jsonb)',[v.id,actor,action,C.canonicalJson(v)]);return v;
 }
 private async mutate(actor:string,id:string,revision:number,action:string,change:(v:C.OsmPathBundle,db:PoolClient)=>Promise<C.OsmPathBundle>){
  const db=await this.pool.connect();try{await db.query('BEGIN');await lockPathNetwork(db);const v=await this.get(id,db,true);if(v.revision!==revision)throw Error('The contribution changed. Refresh it before continuing.');
   const result=await this.store(db,actor,action,{...await change(v,db),revision:v.revision+1});await db.query('COMMIT');return result;
  }catch(e){await db.query('ROLLBACK');throw e;}finally{db.release();}
 }
 async propose(actor:string,raw:unknown){const input=C.OsmPathBundleRequestSchema.parse(raw),sections=await this.sections(input.sections);
  const db=await this.pool.connect();try{await db.query('BEGIN');await db.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',['osm-path-bundle:'+input.mutationId]);
   const prior=(await db.query<{payload:unknown}>('SELECT payload FROM rockdev.osm_change_bundles WHERE id=$1',[input.mutationId])).rows[0];
   if(prior){const v=C.OsmPathBundleSchema.parse(prior.payload);if(v.origin!==this.client.origin||C.canonicalJson(v.sections)!==C.canonicalJson(input.sections))throw Error('This contribution identity belongs to different paths');await db.query('COMMIT');return v;}
   const active=(await db.query(`SELECT 1 FROM rockdev.osm_change_bundles WHERE origin=$1 AND payload->>'state' IN('APPROVED','PUBLISHING','UNCERTAIN')
    AND EXISTS(SELECT 1 FROM jsonb_array_elements(payload->'review'->'sections') s WHERE s->'metadata'->>'segmentId'=ANY($2::text[])
      OR EXISTS(SELECT 1 FROM jsonb_array_elements(s->'metadata'->'derivedFrom') p WHERE p->>'segmentId'=ANY($2::text[]))) LIMIT 1`,[this.client.origin,dependencyIds(sections)])).rowCount;
   if(active)throw Error('An approved or uncertain contribution already includes one of these paths. Resolve it first.');
   const v=await this.store(db,actor,'proposed',{id:input.mutationId,origin:this.client.origin,revision:1,sections:input.sections,state:'READY',issues:[]});await db.query('COMMIT');return v;
  }catch(e){await db.query('ROLLBACK');throw e;}finally{db.release();}
 }
 private async sections(refs:C.OsmPathBundle['sections']){
  const result=new Map<string,C.PathNetworkSection>();
  for(const ref of refs){const head=await pathNetworkHead(this.pool,ref.segmentId);if(!head||head.children.length||head.record.metadata.revision!==ref.revision)throw Error('A physical section changed or was split. Select its current sections.');result.set(ref.segmentId,head.record);}
  // Include complete original ways and shared junction dependencies for one atomic upload.
  for(let round=0;round<3;round++){
   const records=[...result.values()],ways=[...new Set(records.flatMap(s=>s.topology.osm?[s.topology.osm.wayId]:[]))],nodes=[...new Set(records.flatMap(s=>s.topology.nodeIds))];
   const rows=(await this.pool.query<{payload:unknown}>(`SELECT payload FROM rockdev.path_network_sections WHERE superseded_by='{}' AND (
    (payload->'topology'->'osm'->>'origin'=$1 AND (payload->'topology'->'osm'->>'wayId')::bigint=ANY($2::bigint[])) OR
    (payload->'topology' ? 'osm' AND payload->'topology'->'nodeIds' ?| $3::text[])) LIMIT 129`,[this.client.origin,ways,nodes])).rows;
   let added=false;for(const row of rows){const section=C.PathNetworkSectionSchema.parse(row.payload);if(!result.has(section.metadata.segmentId)){result.set(section.metadata.segmentId,section);added=true;}}
   if(result.size>128||rows.length>128)throw Error('Review a smaller connected set of paths');if(!added)return [...result.values()].sort((a,b)=>a.metadata.segmentId.localeCompare(b.metadata.segmentId));
  }
  throw Error('The connected edit exceeds its bounded dependency closure');
 }
 async snapshot(sections:C.PathNetworkSection[]){
  const values=new Map<string,C.OsmElement>();let requests=0;
  const read=async(path:string)=>{if(++requests>128)throw Error('Review fewer OSM dependencies');const elements=z.object({elements:z.array(C.OsmElementSchema).max(10000)}).parse(JSON.parse(await this.client.request(path))).elements;
   for(const e of elements){const key=e.type+':'+e.id,old=values.get(key);if(old&&old.version!==e.version)throw Error('OSM changed during the download. Retry the review.');values.set(key,e);}if(values.size>10000)throw Error('The review area is too large');return elements;};
  const points=sections.flatMap(s=>s.coordinates),xs=points.map(p=>p[0]),ys=points.map(p=>p[1]),bbox=[Math.min(...xs)-.001,Math.min(...ys)-.001,Math.max(...xs)+.001,Math.max(...ys)+.001];
  if((bbox[2]!-bbox[0]!)*(bbox[3]!-bbox[1]!)>.0025)throw Error('Review a smaller area');
  await read('/api/0.6/map.json?bbox='+bbox.join(','));
  for(const id of new Set(sections.flatMap(s=>s.topology.osm?[s.topology.osm.wayId]:[]))){await read(`/api/0.6/way/${id}/full.json`);await read(`/api/0.6/way/${id}/relations.json`);}
  for(const e of [...values.values()])if(e.type==='relation'&&e.members.some(m=>m.type==='way'&&sections.some(s=>s.topology.osm?.wayId===m.ref)))
   for(const member of e.members)if(member.type==='way'&&!values.has('way:'+member.ref))await read(`/api/0.6/way/${member.ref}/full.json`);
  for(const s of sections)if(s.topology.osm)for(const [i,id] of s.topology.osm.nodeIds.entries())if(id){const node=values.get('node:'+id),coordinate=s.coordinates[i]!;
   if(node?.type==='node'&&(Math.abs(node.lon-coordinate[0])>.00000005||Math.abs(node.lat-coordinate[1])>.00000005))await read(`/api/0.6/node/${id}/ways.json`);}
  return [...values.values()].sort((a,b)=>a.type.localeCompare(b.type)||a.id-b.id);
 }
 private async sourceRegistry(sections:C.PathNetworkSection[],baseline:C.OsmElement[]){
  const sources=new Map<string,Awaited<ReturnType<OsmContributionService['sourceRegistry']>>[number]>();
  for(const section of sections){const osm=section.topology.osm,way=osm?baseline.find(e=>e.type==='way'&&e.id===osm.wayId):undefined;
   const unchanged=way?.type==='way'&&C.canonicalJson(C.pathTags(section.metadata))===C.canonicalJson(way.tags??{})&&section.coordinates.every((p,i)=>{
    const id=osm!.nodeIds[i];if(id===null)return sections.some(other=>other.metadata.segmentId!==section.metadata.segmentId&&!other.topology.osm&&other.topology.nodeIds.includes(section.topology.nodeIds[i]!));
    const n=baseline.find(e=>e.type==='node'&&e.id===id);return n?.type==='node'&&Math.abs(n.lon-p[0])<=.00000005&&Math.abs(n.lat-p[1])<=.00000005;
   });
   if(unchanged)continue;
   if(section.metadata.sources.some(s=>s.kind==='OSM'&&s.edition!==this.client.origin))throw Error('OSM evidence belongs to another server');
   const registry=await this.evidence.sourceRegistry(section.metadata);
   const issues=C.pathReadiness({...section.metadata,sources:section.metadata.sources.map(source=>({...source,permission:registry.some(s=>s.sourceId===source.sourceId&&s.edition===source.edition)?'ALLOWED':source.permission}))});if(issues.length)throw Error(issues.join(' '));
   for(const source of registry)sources.set(source.sourceId+':'+source.edition,source);
  }return [...sources.values()].sort((a,b)=>(a.sourceId+':'+a.edition).localeCompare(b.sourceId+':'+b.edition));
 }
 async prepare(actor:string,id:string,raw:unknown){const input=C.OsmPathBundlePrepareSchema.parse(raw),v=await this.get(id);
  if(v.revision!==input.expectedRevision||['PUBLISHING','UNCERTAIN','PUBLISHED'].includes(v.state))throw Error('Refresh or reconcile this contribution before preparing it');
  const sections=await this.sections(v.sections),baseline=await this.snapshot(sections),sourceRegistry=await this.sourceRegistry(sections,baseline),plan=C.osmPathChanges(sections,baseline,this.client.origin);
  const binding={origin:this.client.origin,sections,baseline,sourceRegistry,comment:input.comment,...plan};
  return this.mutate(actor,id,input.expectedRevision,'prepared',async current=>{const {approvedBy:_,...rest}=current;return {...rest,state:'READY',issues:[],review:{...plan,comment:input.comment,publicRelease:true,sections,baseline,sourceRegistry,fetchedAt:new Date().toISOString(),approvalSha256:sha(binding)}};});
 }
 private async fresh(v:C.OsmPathBundle){if(!v.review)throw Error('Prepare a review first');const sections=await this.sections(v.sections),baseline=await this.snapshot(sections),sourceRegistry=await this.sourceRegistry(sections,baseline);
  if(sha(sections)!==sha(v.review.sections)||sha(baseline)!==sha(v.review.baseline)||sha(sourceRegistry)!==sha(v.review.sourceRegistry))throw Error('Paths, OSM, or source permissions changed. Prepare a new review.');}
 async approve(actor:string,id:string,revision:number,hash:string){return this.mutate(actor,id,revision,'approved',async v=>{if(v.state!=='READY'||v.review?.approvalSha256!==hash)throw Error('Approve the current exact review');await this.fresh(v);return {...v,state:'APPROVED',approvedBy:actor};});}
 async requestChanges(actor:string,id:string,revision:number,message:string){return this.mutate(actor,id,revision,'changes-requested',async v=>{
  if(['PUBLISHING','UNCERTAIN','PUBLISHED'].includes(v.state))throw Error('Reconcile the retained upload before changing its review');return {...v,state:'CHANGES_REQUESTED',issues:[z.string().min(1).max(2000).parse(message)]};});}
 private lease(actor:string,hash:string,lease:OsmLease){if(lease.actorUserId!==actor||lease.approvalSha256!==hash||lease.origin!==this.client.origin||Date.parse(lease.expiresAt)<=Date.now())throw Error('OSM publishing authorization expired');}
 private async link(db:Db,v:C.OsmPathBundle,mapping:ReturnType<typeof diffResult>){
  const review=v.review!;if(!v.changesetId)throw Error('The upload has no changeset identity');
  for(const binding of review.bindings){const mapped=(type:string,ref:number)=>mapping.find(m=>m.type===type&&m.oldId===ref),way=mapped('way',binding.wayRef),old=review.baseline.find(e=>e.type==='way'&&e.id===binding.wayRef);
   const id=way?.id??old?.id,version=way?.version??old?.version;if(!id||!version)throw Error('OSM omitted a contributed way identity');
   const nodeIds=binding.nodeRefs.map(ref=>{const id=mapped('node',ref)?.id??(ref>0?ref:undefined);if(!id)throw Error('OSM omitted a contributed node identity');return id;});
   await db.query(`INSERT INTO rockdev.path_osm_bindings(segment_id,origin,published_revision,way_id,way_version,node_ids,changeset_id,publication)
    VALUES($1,$2,$3,$4,$5,$6::bigint[],$7,$8::jsonb) ON CONFLICT(segment_id,origin) DO UPDATE SET
    published_revision=$3,way_id=$4,way_version=$5,node_ids=$6::bigint[],changeset_id=$7,publication=$8::jsonb`,[binding.segmentId,v.origin,binding.sectionRevision,id,version,nodeIds,v.changesetId,C.canonicalJson({bundleId:v.id,section:review.sections.find(s=>s.metadata.segmentId===binding.segmentId),binding})]);
   const head=await pathNetworkHead(db,binding.segmentId),published=review.sections.find(s=>s.metadata.segmentId===binding.segmentId)!;
   if(head&&!head.children.length){const byUuid=new Map(published.topology.nodeIds.map((uuid,i)=>[uuid,nodeIds[i]!])),topology={...head.record.topology,osm:{origin:v.origin,wayId:id,version,nodeIds:head.record.topology.nodeIds.map(uuid=>byUuid.get(uuid)??null)}};
    await db.query('UPDATE rockdev.path_network_sections SET payload=$2::jsonb WHERE segment_id=$1',[binding.segmentId,C.canonicalJson({...head.record,topology})]);}
  }
 }
 async publish(actor:string,id:string,revision:number,hash:string,lease:OsmLease){
  if(!this.publishingEnabled)throw Error('OSM publishing is disabled. Your review is retained.');this.lease(actor,hash,lease);
  let v=await this.mutate(actor,id,revision,'upload-started',async(current,db)=>{if(current.state!=='APPROVED'||current.review?.approvalSha256!==hash)throw Error('Approve the exact current review');
   const overlap=await db.query(`SELECT 1 FROM rockdev.osm_change_bundles WHERE id<>$1 AND origin=$2 AND payload->>'state' IN('PUBLISHING','UNCERTAIN')
    AND EXISTS(SELECT 1 FROM jsonb_array_elements(payload->'review'->'sections') s WHERE s->'metadata'->>'segmentId'=ANY($3::text[])
      OR EXISTS(SELECT 1 FROM jsonb_array_elements(s->'metadata'->'derivedFrom') p WHERE p->>'segmentId'=ANY($3::text[]))) LIMIT 1`,[id,current.origin,dependencyIds(current.review.sections)]);
   if(overlap.rowCount)throw Error('A connected path has an upload in progress. Reconcile it before publishing another bundle.');
   await this.fresh(current);this.lease(actor,hash,lease);return {...current,state:'PUBLISHING',publishedBy:actor,...publishingAccount(lease),attemptId:randomUUID(),attemptAt:new Date().toISOString()};});
  try{const changesetId=await this.client.createChangeset(lease.accessToken,v.review!.comment,v.review!.sourceRegistry.map(s=>s.sourceId).join(';'),v.attemptId!);
   v=await this.mutate(actor,id,v.revision,'changeset-opened',async current=>({...current,changesetId}));
   this.lease(actor,hash,lease);
   const xml=C.osmPathChanges(v.review!.sections,v.review!.baseline,v.origin,changesetId).diffXml,result=await this.client.request(`/api/0.6/changeset/${changesetId}/upload`,'POST',xml,lease.accessToken),mapping=diffResult(result,xml);
   v=await this.mutate(actor,id,v.revision,'published',async(current,db)=>{await lockPathNetwork(db);await this.link(db,current,mapping);return {...current,state:'PUBLISHED',issues:[],result:JSON.stringify({mapping})};});
   await this.client.request(`/api/0.6/changeset/${changesetId}/close`,'PUT','',lease.accessToken).catch(()=>undefined);return v;
  }catch(e){if(v.state==='PUBLISHED')return v;const rejected=e instanceof OsmApiError&&[400,401,403,409,410,412].includes(e.status)&&!!v.changesetId;
   return this.mutate(actor,id,v.revision,'upload-outcome',async current=>({...current,state:rejected?'CHANGES_REQUESTED':'UNCERTAIN',issues:[rejected?'OSM rejected these changes. Refresh the review.':'The upload outcome is uncertain. Reconcile the retained changeset before retrying.']}));}
 }
 async reconcile(actor:string,id:string,revision:number,hash:string,lease:OsmLease){this.lease(actor,hash,lease);let v=await this.get(id);
  if(v.revision!==revision||!['PUBLISHING','UNCERTAIN'].includes(v.state)||v.review?.approvalSha256!==hash||!canReconcileUpload(v,actor,lease))throw Error('An authorized curator using the original publishing account must reconcile this upload');
  if(!v.changesetId){const response=z.object({changesets:z.array(z.object({id:z.number().int().positive(),tags:z.record(z.string()).optional()})).max(100)}).parse(JSON.parse(await this.client.request(`/api/0.6/changesets.json?user=${lease.osmUserId}&time=${encodeURIComponent(v.attemptAt!)}&limit=100`)));
   const matches=response.changesets.filter(c=>c.tags?.['rockdev:upload']===v.attemptId);if(matches.length!==1)throw Error('No unique changeset was found. Keep this upload for manual reconciliation.');
   v=await this.mutate(actor,id,v.revision,'changeset-recovered',async current=>({...current,changesetId:String(matches[0]!.id)}));}
  const request=C.osmPathChanges(v.review!.sections,v.review!.baseline,v.origin,v.changesetId).diffXml,mapping=reconcileOsmXml(request,await this.client.request(`/api/0.6/changeset/${v.changesetId}/download`));
  const result=await this.mutate(actor,id,v.revision,'upload-reconciled',async(current,db)=>{await lockPathNetwork(db);await this.link(db,current,mapping);return {...current,state:'PUBLISHED',issues:[],result:JSON.stringify({mapping,reconciled:true})};});
  await this.client.request(`/api/0.6/changeset/${v.changesetId}/close`,'PUT','',lease.accessToken).catch(()=>undefined);return result;
 }
}
