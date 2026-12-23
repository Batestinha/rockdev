import test from 'node:test'
import assert from 'node:assert/strict'
import {allowed,connected,matches,reviewBody,sectionRef} from '../src/osm-actions.ts'

const origin='https://master.apis.dev.openstreetmap.org'
const caps={origin,canReview:true,canPublish:true,publishingEnabled:true}
const permissions=['rockdev.osm.review','rockdev.osm.publish']
const approvalSha256='f'.repeat(64)
const review={diffXml:'<osmChange/>',approvalSha256,comment:'Surveyed footpath'}
const segmentId='25d79eb7-b51e-4c48-bdf4-0daac24dbb12'
const data={origin,id:'22ce2a19-ae97-42c5-929d-e9cd131345ab',revision:4,state:'READY',sections:[{segmentId,revision:1}],review}

test('path proposal sends the current reference without coordinates, owner names or tags',()=>{
  const section={metadata:{segmentId,revision:3,attributes:{realName:'Path'}},coordinates:[[1,2],[3,4]]}
  assert.deepEqual(sectionRef(section),{segmentId,revision:3})
  assert.equal(matches({id:data.id,kind:'PATH_BUNDLE'},data),true)
  assert.equal(matches({id:segmentId,kind:'PATH_BUNDLE'},data),false)
  assert.equal(matches({id:data.id,kind:'EDIT'},data),false)
  assert.equal(matches({id:data.id,kind:'POINT'},data),false)
})

test('preparation and change requests are revision-bound and validate public release separately',()=>{
  assert.equal(reviewBody(data,'prepare','Surveyed footpath',false,''),null)
  assert.equal(reviewBody(data,'prepare','  too short  ',true,''),null)
  assert.deepEqual(reviewBody(data,'prepare',' Surveyed footpath ',true,''),
    {expectedRevision:4,publicRelease:true,comment:'Surveyed footpath'})
  assert.deepEqual(reviewBody(data,'request-changes',' Add evidence ',false,''),{expectedRevision:4,message:'Add evidence'})
  for (const text of ['   ','x'.repeat(2001)]) assert.equal(reviewBody(data,'request-changes',text,false,''),null)
})

test('candidate preparation keeps a linked object and prevents an accidental duplicate',()=>{
  const point={...data,feature:{preset:'PARKING'},publishedObject:{type:'node',id:23,origin}}
  for (const id of ['','24','23.0','-1','1e2']) assert.equal(reviewBody(point,'prepare',review.comment,true,id),null)
  assert.deepEqual(reviewBody(point,'prepare',review.comment,true,'23'),{
    expectedRevision:4,publicRelease:true,comment:review.comment,target:{type:'node',id:23},tagChanges:{},junctions:[]
  })
})

test('review and publication require both the capability and the corresponding permission',()=>{
  assert.deepEqual(allowed(data,caps,[]),[])
  assert.deepEqual(allowed(data,{...caps,canReview:false},permissions),[])
  assert.deepEqual(allowed(data,{...caps,origin:'https://www.openstreetmap.org'},permissions),[])
  assert.deepEqual(allowed({...data,review:undefined},caps,permissions),['prepare','request-changes'])
  assert.deepEqual(allowed(data,caps,permissions),['approve','prepare','request-changes'])
  const approved={...data,state:'APPROVED'}
  assert.deepEqual(allowed(approved,caps,['rockdev.osm.publish']),['publish'])
  assert.equal(allowed(approved,caps,['rockdev.osm.review']).includes('publish'),false)
  for (const off of [{canPublish:false},{publishingEnabled:false}]) {
    assert.equal(allowed(approved,{...caps,...off},permissions).includes('publish'),false)
  }
  for (const state of ['UNCERTAIN','PUBLISHING']) {
    assert.deepEqual(allowed({...data,state},caps,permissions),['reconcile'])
  }
  assert.deepEqual(allowed({...data,state:'PUBLISHED'},caps,permissions),[])
})

test('confirmation binds each decision to the exact preview digest and revision',()=>{
  for (const action of ['approve','publish','reconcile']) {
    assert.equal(reviewBody(data,action,'',false,''),null)
    assert.deepEqual(reviewBody(data,action,'',true,''),{expectedRevision:4,approvalSha256})
    for (const bad of [undefined,{...review,diffXml:''},{...review,approvalSha256:'wrong'}]) {
      assert.equal(reviewBody({...data,review:bad},action,'',true,''),null)
    }
  }
})

test('only the configured shared account on this OSM origin may be used',()=>{
  const account={accountMode:'SHARED',configured:true,connected:true,origin,osmUserId:'4',displayName:'Shared'}
  assert.equal(connected(account,origin),true)
  for (const invalid of [{configured:false},{connected:false},{origin:'https://www.openstreetmap.org'},{accountMode:'PERSONAL'},{osmUserId:undefined}]) {
    assert.equal(connected({...account,...invalid},origin),false)
  }
})
