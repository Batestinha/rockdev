import {publishingAccount,canReconcileUpload} from './osm-publishing-account.js';
import {randomUUID} from 'node:crypto';
import {z} from 'zod';
import * as C from '@topomare/rockdev-contracts';
import type {PoolClient} from 'pg';
import type {DatabasePool} from '../database.js';
import {pathDigest,retainPathSections} from './path-section-service.js';
import {lockPathNetwork} from './path-network-service.js';
import {OsmClient,diffResult,reconcileOsmXml,OsmApiError} from './osm-client.js';
import type {OsmLease} from '../platform-osm.js';
export class OsmContributionService{
 constructor(private pool:DatabasePool,readonly client:OsmClient,readonly publishingEnabled=false){}
 async segment(id:string,revision?:number){C.UuidSchema.parse(id);const row=(await this.pool.query<{payload:unknown}>(`SELECT payload FROM rockdev.path_segment_revisions WHERE segment_id=$1 AND ($2::bigint IS NULL OR revision=$2) ORDER BY revision DESC LIMIT 1`,[id,revision??null])).rows[0];
  if(!row)throw Error('This reusable section was not found.');return C.PathSegmentRecordSchema.parse(row.payload);}
 async segments(){const rows=(await this.pool.query<{payload:unknown}>(`SELECT DISTINCT ON(segment_id) payload FROM rockdev.path_segment_revisions ORDER BY segment_id,revision DESC LIMIT 100`)).rows;return rows.map(r=>C.PathSegmentRecordSchema.parse(r.payload));}
 async evidence(actor:string,id:string,raw:unknown){const input=z.object({expectedRevision:z.number().int().positive(),classification:C.PathSectionMetadataSchema.shape.classification,
  evidence:C.PathEvidenceSchema,attributes:C.PathAttributesSchema}).strict().parse(raw),current=await this.segment(id);
  if(current.metadata.revision!==input.expectedRevision)throw Error('The section changed. Refresh before editing its evidence.');
  const metadata:C.PathSectionMetadata={...current.metadata,revision:current.metadata.revision+1,classification:input.classification,
   evidence:{...input.evidence,observerUserId:actor},attributes:input.attributes};
  const db=await this.pool.connect();try{await db.query('BEGIN');await lockPathNetwork(db);const exists=(await db.query('SELECT 1 FROM rockdev.authored_trails WHERE id=$1',[id])).rowCount;await retainPathSections(db,actor,randomUUID(),[{mode:'FREE',coordinates:current.coordinates,path:metadata}],{kind:'TRAIL',id,revision:metadata.revision},!!exists);await db.query('COMMIT');}
  catch(e){await db.query('ROLLBACK');throw e;}finally{db.release();}return this.segment(id);
 }
 async sourceRegistry(metadata:C.PathSectionMetadata){
  const records=new Map<string,{sourceId:string;edition:string;revision:number;permission:'ALLOWED';permissionReference:string}>(),visited=new Set<string>();
  const visit=async(value:C.PathSectionMetadata,ancestors:Set<string>):Promise<void>=>{
   const key=value.segmentId+':'+value.revision;
   if(ancestors.has(key)||ancestors.size>32||visited.size>256)throw Error('Source lineage needs manual review.');
   if(visited.has(key))return;
   const next=new Set(ancestors);next.add(key);
   for(const source of [...value.sources,...Object.values(value.evidence.attributeSources??{}).flat()]){
    if(/google/i.test(source.sourceId)||source.permission==='BLOCKED')throw Error('Google-derived or blocked source geometry cannot be published. Redraw from independent permitted evidence.');
    const sourceKey=source.sourceId+':'+source.edition;if(records.has(sourceKey))continue;
    const row=(await this.pool.query<{revision:string;permission:string;permission_reference:string}>(`SELECT revision::text,permission,permission_reference FROM rockdev.osm_sources WHERE source_id=$1 AND edition=$2 ORDER BY revision DESC LIMIT 1`,[source.sourceId,source.edition])).rows[0];
    if(!row||row.permission!=='ALLOWED')throw Error(`Source permission needs review: ${source.sourceId} (${source.edition}).`);
    records.set(sourceKey,{sourceId:source.sourceId,edition:source.edition,revision:Number(row.revision),permission:'ALLOWED',permissionReference:row.permission_reference});
   }
   for(const parent of value.derivedFrom)await visit((await this.segment(parent.segmentId,parent.revision)).metadata,next);
   visited.add(key);
  };
  await visit(metadata,new Set());return [...records.values()].sort((a,b)=>(a.sourceId+':'+a.edition).localeCompare(b.sourceId+':'+b.edition));
 }
 private async issues(feature:C.OsmFeature){let registry:Awaited<ReturnType<OsmContributionService['sourceRegistry']>>=[];const issues:string[]=[];
  try{registry=await this.sourceRegistry(feature.metadata);}catch(e){issues.push(e instanceof Error?e.message:String(e));}
  issues.push(...C.pathReadiness({...feature.metadata,sources:feature.metadata.sources.map(s=>({...s,permission:registry.some(r=>r.sourceId===s.sourceId&&r.edition===s.edition)?'ALLOWED':s.permission}))})
    .filter(i=>feature.preset==='PATH'||(!i.includes('physical path')&&!i.includes('path type'))));if(feature.preset!=='PATH'&&feature.metadata.classification!=='PHYSICAL_PATH')issues.push('Verify the existing physical feature on the ground.');return [...new Set(issues)];}

 private scopedKey(featureKey:string){return this.client.origin+'\n'+featureKey;}
 private assertOrigin(item:C.OsmCandidate){if(item.origin!==this.client.origin)throw Error('This contribution belongs to a different OSM server. Switch back to that server to continue.');}
 async list(){return (await this.pool.query<{payload:unknown}>("SELECT payload FROM rockdev.osm_candidates WHERE COALESCE(payload->>'origin','https://www.openstreetmap.org')=$1 ORDER BY updated_at DESC LIMIT 100",[this.client.origin])).rows.map(r=>{const item=C.OsmCandidateSchema.parse(r.payload);this.assertOrigin(item);return item;});}
 async get(id:string,db:Pick<PoolClient,'query'>=this.pool,lock=false){C.UuidSchema.parse(id);const row=(await db.query<{payload:unknown}>(`SELECT payload FROM rockdev.osm_candidates WHERE id=$1${lock?' FOR UPDATE':''}`,[id])).rows[0];if(!row)throw Error('Contribution not found.');const item=C.OsmCandidateSchema.parse(row.payload);this.assertOrigin(item);return item;}
 private async save(db:Pick<PoolClient,'query'>,actor:string,action:string,value:C.OsmCandidate){const item=C.OsmCandidateSchema.parse(value);
  this.assertOrigin(item);
  await db.query(`INSERT INTO rockdev.osm_candidates(id,feature_key,revision,payload,state,approval_sha256,changeset_id) VALUES($1,$2,$3,$4::jsonb,$5,$6,$7)
   ON CONFLICT(id) DO UPDATE SET feature_key=$2,revision=$3,payload=$4::jsonb,state=$5,approval_sha256=$6,changeset_id=$7,updated_at=clock_timestamp()`,
   [item.id,this.scopedKey(item.feature.featureKey),item.revision,C.canonicalJson(item),item.state,item.review?.approvalSha256??null,item.changesetId??null]);
  await db.query(`INSERT INTO rockdev.osm_candidate_events(candidate_id,actor_user_id,action,payload) VALUES($1,$2,$3,$4::jsonb)`,[item.id,actor,action,C.canonicalJson(item)]);return item;
 }
 async proposeSegment(actor:string,id:string,revision:number){const record=await this.segment(id,revision);return this.propose(actor,{featureKey:'path:'+id,revision,preset:'PATH',coordinates:record.coordinates,metadata:record.metadata});}
 async propose(actor:string,raw:unknown,subject?:C.OsmSubject){const feature=C.OsmFeatureSchema.parse(raw),issues=await this.issues(feature),db=await this.pool.connect();
  try{await db.query('BEGIN');await db.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',['rockdev:osm:'+this.scopedKey(feature.featureKey)]);
   const row=(await db.query<{payload:C.OsmCandidate}>("SELECT payload FROM rockdev.osm_candidates WHERE feature_key=$1 OR (feature_key=$2 AND NOT (payload ? 'origin') AND $3='https://www.openstreetmap.org') FOR UPDATE",[this.scopedKey(feature.featureKey),feature.featureKey,this.client.origin])).rows[0];
   if(row){row.payload=C.OsmCandidateSchema.parse(row.payload);this.assertOrigin(row.payload);}
   if(row&&['PUBLISHING','UNCERTAIN'].includes(row.payload.state))throw Error('Reconcile this contribution before preparing another upstream change.');
   if(row&&C.canonicalJson(row.payload.feature)===C.canonicalJson(feature)){await db.query('COMMIT');return row.payload;}
   const value=await this.save(db,actor,'proposed',{id:row?.payload.id??randomUUID(),origin:this.client.origin,revision:(row?.payload.revision??0)+1,feature,issues,...(row?.payload.publishedObject?{publishedObject:row.payload.publishedObject}:{}),
    ...(subject??row?.payload.subject?{subject:subject??row!.payload.subject!}:{}),state:issues.length?'NEEDS_EVIDENCE':'READY'});
   await db.query('COMMIT');return value;
  }catch(e){await db.query('ROLLBACK');throw e;}finally{db.release();}
 }
 async prepare(actor:string,id:string,raw:unknown){const input=C.OsmReviewInputSchema.parse(raw),current=await this.get(id);
  if(input.expectedRevision!==current.revision||['PUBLISHING','UNCERTAIN','PUBLISHED'].includes(current.state))throw Error('Refresh this contribution before reviewing it.');
  if(current.publishedObject&&(input.target?.type!==current.publishedObject.type||input.target.id!==current.publishedObject.id))throw Error('This feature is already linked to OSM. Select its existing OSM object to avoid a duplicate.');
  await this.assertCurrent(current.feature);const issues=await this.issues(current.feature);if(issues.length)throw Error(issues.join(' '));
  const sourceRegistry=await this.sourceRegistry(current.feature.metadata),baseline=await this.client.snapshot(current.feature,input),diffXml=C.buildOsmDiff(current.feature,input,baseline);
  const binding={origin:this.client.origin,feature:current.feature,input,baseline,sourceRegistry,diffXml},review={...binding,approvalSha256:pathDigest(binding),fetchedAt:new Date().toISOString()};
  return this.mutate(actor,id,input.expectedRevision,'review-prepared',v=>({...v,state:'READY',issues:[],review}));
 }
 async approve(actor:string,id:string,revision:number,sha:string){return this.mutate(actor,id,revision,'approved',async v=>{
  if(v.state!=='READY')throw Error('Prepare a fresh review before approving. Published or uncertain uploads cannot be reopened.');
  if(!v.review||v.review.approvalSha256!==sha)throw Error('Review the exact prepared changes before approving.');await this.assertFresh(v);
  return {...v,state:'APPROVED',approvedBy:actor,issues:[]};});}
 async requestChanges(actor:string,id:string,revision:number,message:string){return this.mutate(actor,id,revision,'changes-requested',v=>{
  if(['PUBLISHING','UNCERTAIN','PUBLISHED'].includes(v.state))throw Error('Reconcile this upload before changing its review.');
  const {review:_review,approvedBy:_approved,...rest}=v;return {...rest,state:'CHANGES_REQUESTED',issues:[z.string().trim().min(1).max(2000).parse(message)]};});}
 private async mutate(actor:string,id:string,revision:number,action:string,change:(v:C.OsmCandidate)=>C.OsmCandidate|Promise<C.OsmCandidate>){const db=await this.pool.connect();
  try{await db.query('BEGIN');const v=await this.get(id,db,true);if(v.revision!==revision)throw Error('This contribution changed. Refresh it before continuing.');
   const result=await this.save(db,actor,action,{...await change(v),revision:v.revision+1});await db.query('COMMIT');return result;
  }catch(e){await db.query('ROLLBACK');throw e;}finally{db.release();}}
 private async assertCurrent(feature:C.OsmFeature){if(feature.featureKey.startsWith('path:')){
  const current=await this.segment(feature.featureKey.slice(5));if(current.metadata.revision!==feature.revision||C.canonicalJson(current.coordinates)!==C.canonicalJson(feature.coordinates)||C.canonicalJson(current.metadata)!==C.canonicalJson(feature.metadata))throw Error('This RockDev section changed. Prepare a new review.');}}
 private async assertFresh(v:C.OsmCandidate){if(!v.review)throw Error('Prepare the OSM review first.');await this.assertCurrent(v.feature);
  const registry=await this.sourceRegistry(v.feature.metadata),baseline=await this.client.snapshot(v.feature,v.review.input);
  if(pathDigest(registry)!==pathDigest(v.review.sourceRegistry)||pathDigest(baseline)!==pathDigest(v.review.baseline))throw Error('OSM or source permissions changed. Refresh the review before publishing.');}
 private assertLease(actor:string,sha:string,lease:OsmLease){if(lease.actorUserId!==actor||lease.approvalSha256!==sha||lease.origin!==this.client.origin||Date.parse(lease.expiresAt)<=Date.now())throw Error('The OSM publishing account authorization expired.');}
 async publish(actor:string,id:string,revision:number,sha:string,lease:OsmLease){
  if(!this.publishingEnabled)throw Error('OSM publishing is not enabled. The prepared review is retained.');this.assertLease(actor,sha,lease);
  let v=await this.mutate(actor,id,revision,'upload-started',async current=>{
   if(current.state!=='APPROVED'||current.review?.approvalSha256!==sha)throw Error('Approve the current exact review before publishing.');await this.assertFresh(current);this.assertLease(actor,sha,lease);
   return {...current,state:'PUBLISHING',publishedBy:actor,...publishingAccount(lease),attemptId:randomUUID(),attemptAt:new Date().toISOString()};});
  try{const changesetId=await this.client.createChangeset(lease.accessToken,v.review!.input.comment,v.review!.sourceRegistry.map(s=>s.sourceId).join(';'),v.attemptId!);
   v=await this.mutate(actor,id,v.revision,'changeset-opened',current=>({...current,changesetId}));
   const request=C.buildOsmDiff(v.feature,v.review!.input,v.review!.baseline,changesetId);
   this.assertLease(actor,sha,lease);
   const result=await this.client.request(`/api/0.6/changeset/${changesetId}/upload`,'POST',request,lease.accessToken);const mapping=diffResult(result,request);
   v=await this.mutate(actor,id,v.revision,'published',current=>({...current,state:'PUBLISHED',publishedObject:this.binding(current,mapping),result:JSON.stringify({diffResult:result,mapping}),issues:[]}));
   await this.client.request(`/api/0.6/changeset/${changesetId}/close`,'PUT','',lease.accessToken).catch(()=>undefined);return v;
  }catch(e){if(v.state==='PUBLISHED')return v;
   const definitelyRejected=e instanceof OsmApiError&&[400,401,403,409,410,412].includes(e.status)&&!!v.changesetId;
   return this.mutate(actor,id,v.revision,definitelyRejected?'upload-rejected':'upload-uncertain',current=>({...current,state:definitelyRejected?'CHANGES_REQUESTED':'UNCERTAIN',issues:[definitelyRejected?'OSM rejected the changes. Refresh and review again.':'The upload outcome is uncertain. Reconcile the retained changeset before doing anything else.']}));}
 }
 private binding(v:C.OsmCandidate,mapping:Array<{type:string;oldId:number;id:number;version:number}>){
  const type=v.feature.preset==='PATH'?'way' as const:'node' as const,target=v.review?.input.target;
  const match=mapping.find(m=>m.type===type&&(target?m.oldId===target.id:m.oldId<0));
  if(!match||!v.changesetId)throw Error('The upload has no unique feature identity. Reconcile its outcome.');
  return {origin:this.client.origin,type,id:match.id,version:match.version,changesetId:v.changesetId};
 }
 async upstream(id:string){const value=await this.get(id),binding=value.publishedObject;if(!binding)throw Error('This contribution has not been linked to OSM.');
  const result=z.object({elements:z.array(C.OsmElementSchema).max(1)}).parse(JSON.parse(await this.client.request(`/api/0.6/${binding.type}/${binding.id}.json`))),current=result.elements[0];
  if(!current||current.type!==binding.type||current.id!==binding.id)throw Error('The linked OSM object is no longer available.');
  return {type:binding.type,id:binding.id,publishedVersion:binding.version,currentVersion:current.version,changed:binding.version!==current.version};
 }
 async reconcile(actor:string,id:string,revision:number,sha:string,lease:OsmLease){this.assertLease(actor,sha,lease);let v=await this.get(id);
  if(v.revision!==revision||!['PUBLISHING','UNCERTAIN','PUBLISHED'].includes(v.state)||!v.review||v.review.approvalSha256!==sha||!canReconcileUpload(v,actor,lease))throw Error('An authorized curator using the original publishing account must reconcile this upload.');
  if(!v.changesetId){const response=JSON.parse(await this.client.request(`/api/0.6/changesets.json?user=${lease.osmUserId}&time=${encodeURIComponent(v.attemptAt!)}&limit=100`)) as {changesets?:{id:number;tags?:Record<string,string>}[]};
   const matches=response.changesets?.filter(c=>c.tags?.['rockdev:upload']===v.attemptId)??[];
   if(matches.length!==1)throw Error('No unique retained changeset was found. Keep this contribution for manual reconciliation; it will not be retried.');
   v=await this.mutate(actor,id,v.revision,'changeset-recovered',current=>({...current,changesetId:String(matches[0]!.id)}));}
  const request=C.buildOsmDiff(v.feature,v.review!.input,v.review!.baseline,v.changesetId),download=await this.client.request(`/api/0.6/changeset/${v.changesetId}/download`),mapping=reconcileOsmXml(request,download);
  const result=await this.mutate(actor,id,v.revision,'upload-reconciled',current=>({...current,state:'PUBLISHED',publishedObject:this.binding(current,mapping),issues:[],result:JSON.stringify({mapping,reconciled:true})}));
  await this.client.request(`/api/0.6/changeset/${v.changesetId}/close`,'PUT','',lease.accessToken).catch(()=>undefined);return result;
 }
}
