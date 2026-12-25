import test from 'node:test'
import assert from 'node:assert/strict'
import {discoveryBatch, photoBatch} from '../src/contribution-batches.ts'

let n = 0
const id = () => `00000000-0000-4000-8000-${String(++n).padStart(12,'0')}`
const photo = name => ({file:new Blob(['abcd']), declaration:{fileName:name, byteSize:4, mimeType:'image/jpeg', width:2, height:2,
  sha256:'a'.repeat(64), capturedAt:'2026-12-25T10:00:00.000Z'}})
const observedAt = '2026-12-25T10:01:00.000Z'

test('a boulder found in the field and its photographs are one ordered batch', () => {
  n = 0
  const batch = discoveryBatch({title:'New boulder', name:' Hidden block ', notes:' ', location:{type:'Point',coordinates:[-8.1,39.5]},
    positionSource:'GPS', photos:[photo('a.jpg'),photo('b.jpg')], observedAt}, id)
  const [create,first,second] = batch.operations
  assert.deepEqual(create, {operationId:create.operationId, observedAt, kind:'BOULDER_CREATE', localPlaceId:batch.localPlaceId,
    name:'Hidden block', featureKind:'BOULDER', location:{type:'Point',coordinates:[-8.1,39.5]}, positionSource:'GPS'})
  assert.equal('notes' in create, false, 'Empty notes are left out')
  for (const operation of [first,second]) {
    assert.equal(operation.kind, 'PHOTO_ADD')
    assert.deepEqual(operation.dependsOn, [create.operationId])
    assert.deepEqual(operation.boulder, {referenceKind:'LOCAL_PLACE',localPlaceId:batch.localPlaceId})
  }
  assert.deepEqual(batch.files.map(file=>[file.operationId,file.localPhotoId,file.fileName,file.byteSize]),
    [[first.operationId,first.localPhotoId,'a.jpg',4],[second.operationId,second.localPhotoId,'b.jpg',4]])
  assert.deepEqual(batch.locals, [batch.localPlaceId,first.localPhotoId,second.localPhotoId])
  assert.deepEqual(batch.target, {id:batch.localPlaceId,name:'Hidden block'})
  assert.equal(new Set([batch.id,batch.localPlaceId,...batch.operations.map(o=>o.operationId),...batch.files.map(f=>f.localPhotoId)]).size, 7)
  // Without photographs there are no files to keep.
  const bare = discoveryBatch({title:'New boulder', name:'Block', notes:'Mossy', location:{type:'Point',coordinates:[1,2]}, positionSource:'MANUAL', photos:[], observedAt}, id)
  assert.equal(bare.files, undefined); assert.equal(bare.operations.length, 1); assert.equal(bare.operations[0].notes, 'Mossy')
})

test('photographs name an existing place directly and a waiting place by its local identity', () => {
  const place = id()
  const existing = photoBatch({title:'Photograph', place:{id:place,name:'Stone'}, photos:[photo('c.jpg')], observedAt}, id)
  assert.deepEqual(existing.operations[0].boulder, {referenceKind:'PLACE',placeId:place})
  assert.equal(existing.operations[0].dependsOn, undefined)
  assert.equal(existing.needs, undefined)
  const waiting = photoBatch({title:'Photograph', place:{id:place,local:true}, photos:[photo('d.jpg')], observedAt}, id)
  assert.deepEqual(waiting.operations[0].boulder, {referenceKind:'LOCAL_PLACE',localPlaceId:place})
  assert.deepEqual(waiting.needs, [place])
  assert.throws(() => photoBatch({title:'Photograph', place:{id:place}, photos:[], observedAt}, id), /No photographs/)
})
