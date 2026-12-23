import test from 'node:test'
import assert from 'node:assert/strict'
import {localCaptureTime,maxBytes,movePhoto,photoUpload,validPhoto} from '../src/field-photos.ts'

test('reordering retains the original revision order and rejects missing or out-of-range moves',()=>{
  const ids = ['a','b','c']
  assert.deepEqual(movePhoto(ids,'b',-1),['b','a','c'])
  assert.deepEqual(movePhoto(ids,'b',1),['a','c','b'])
  for (const [id,delta] of [['a',-1],['c',1],['missing',1]]) assert.equal(movePhoto(ids,id,delta),ids)
  assert.deepEqual(ids,['a','b','c'])
})

const file = new File(['abc'],'field.jpg',{type:'image/jpeg',lastModified:Date.parse('2026-03-20T14:00:00Z')})
const capturedAt = localCaptureTime(file.lastModified)
const digest = 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad'
const intent = {uploadId:'one',uploadMethod:'PUT',uploadUrl:'https://gateway.test/one',
  expiresAt:'2099-01-01T00:00:00.000Z',requiredHeaders:{'content-type':file.type}}
const signal = new AbortController().signal
function mockBitmap(t) {
  globalThis.createImageBitmap = async () => ({width:800,height:500,close(){}})
  t.after(()=>delete globalThis.createImageBitmap)
}

test('photo limits are checked before decoding',()=>{
  const photo = {name:file.name,size:file.size,type:file.type}
  assert.equal(validPhoto(file),true)
  for(const override of [{type:'image/svg+xml'},{name:' '},{name:'a'.repeat(256)},{size:0},{size:maxBytes+1}])
    assert.equal(validPhoto({...photo,...override}),false)
})

test('protected transfer retries reuse the declaration and never retransmit after a successful PUT',async t=>{
  mockBitmap(t)
  const requests = [], puts = [], stages = []
  let completions = 0
  const send = photoUpload(file,capturedAt,{
    authorize:async body=>{requests.push(body);return intent},
    put:async (url,options)=>{puts.push({url,options});return {ok:puts.length>1}},
    complete:async id=>{
      assert.equal(id,intent.uploadId)
      if (++completions===1) throw Error('timeout')
      return {photoId:'photo',uploadId:id,blobSha256:digest}
    }
  })
  const run = ()=>send(signal,stage=>stages.push(stage))
  await assert.rejects(run,/upload_incomplete/)
  assert.equal(completions,0)
  await assert.rejects(run,/timeout/)
  assert.equal(await run(),'photo')
  assert.equal(requests.length,2)
  assert.deepEqual(requests[0],requests[1])
  assert.equal(requests[0].sha256,digest)
  assert.equal(Date.parse(requests[0].capturedAt),file.lastModified)
  assert.equal(puts.length,2)
  assert.deepEqual(puts[0],{url:intent.uploadUrl,options:{method:'PUT',body:file,headers:intent.requiredHeaders,
    credentials:'omit',referrerPolicy:'no-referrer',redirect:'error',signal}})
  assert.equal(stages.at(-1),'verify')
})

test('invalid authorizations and mismatched receipts cannot confirm a photo',async t=>{
  mockBitmap(t)
  const run = overrides=>photoUpload(file,capturedAt,{
    authorize:async()=>({...intent,...overrides}),put:async()=>({ok:true}),
    complete:async id=>({photoId:'photo',uploadId:id,blobSha256:'0'.repeat(64)})
  })(signal,()=>{})
  for(const override of [{uploadMethod:'POST'},{uploadUrl:'http://gateway.test/'},
    {uploadUrl:'https://u:p@gateway.test/'},{expiresAt:'2020-01-01T00:00:00Z'}])
    await assert.rejects(run(override),/invalid_upload/)
  await assert.rejects(run({}),/invalid_receipt/)
})
