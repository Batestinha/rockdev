import test from 'node:test'
import assert from 'node:assert/strict'
import {createRecord, fields, hasParent, initial, link, segment} from '../src/records.ts'

test('opaque identity stays within one route segment', () => {
  for (const id of ['', '.', '..', '../edit', 'a\\b', '%2f', 'a?b', 'a#b', 'a\nb', 'a'.repeat(513)]) {
    assert.equal(segment(id), null)
  }
  assert.equal(segment('dataset:bloco-ã'), 'dataset%3Abloco-%C3%A3')
})

test('handoff accepts HTTPS URLs without embedded credentials', () => {
  for (const url of ['javascript:alert(1)', '//host', 'https://u:p@host', null]) {
    assert.equal(link(url), undefined)
  }
  assert.equal(link('https://host/drawpile/?launch=123'), 'https://host/drawpile/?launch=123')
})

const input = {name:'Test', description:'', grade:'6A'}
const record = createRecord('id','PROBLEM',input,{id:'parent'},null)

test('a focused edit leaves owner fields and locked consensus intact', () => {
  assert.deepEqual(fields(record.kind,initial(record),record), {})
  const locked = {...record,ratings:{grade:{editableInRockDev:false,baseline:null}}}
  assert.deepEqual(fields(record.kind,{...input,grade:'6B',name:' New '},locked),{name:'New'})
  assert.deepEqual(fields(record.kind,{...input,grade:''},record),{grade:null})
  assert.deepEqual(fields(record.kind,{...input,description:'New'},record),{description:'New'})
})

test('a new route retains the chosen parent, grade system and unknown position', () => {
  assert.equal(hasParent('ROUTE','CLIFF'),true)
  assert.equal(hasParent('PITCH','ROUTE'),true)
  assert.equal(hasParent('PROBLEM','REGION'),false)
  const route = createRecord('test','ROUTE',{...input,grade:'6a'}, {id:'cliff'},null)
  assert.equal(route.parentId,'cliff')
  assert.deepEqual(route.grade,{system:'French',value:'6a'})
  assert.equal(route.spatial.point,null)
  assert.deepEqual(route.route.pitchIds,[])
})

import {parseTrail,outline} from '../src/trail.ts'

test('trail input preserves precision and serializes longitude first', () => {
  const shape = parseTrail('40,402 -9,1\n41 -9.1')
  assert.deepEqual(shape, {type:'LineString',coordinates:[[-9.1,40.402],[-9.1,41]]})
  assert.deepEqual(outline(shape),['160.00,145.00 160.00,15.00'])
  for (const bad of ['0 0','89 45\n56 23','2 3\n2 3','4 3\n0 181','0x55 3\n0 4']) {
    assert.equal(parseTrail(bad),null)
  }
})

import {area,changeQueue,changeSelection,scanActions} from '../src/scans.ts'

test('scan commands respect terminal selections, empty drafts and independent revision guards',()=>{
  const draft={id:'a',revision:4,state:'DRAFT',cellCount:0}
  assert.equal(changeSelection(draft,'QUEUE'),null)
  assert.deepEqual(changeSelection({...draft,cellCount:1},'QUEUE'),{selectionId:'a',expectedRevision:4,action:'QUEUE'})
  assert.deepEqual(changeQueue({queueGeneration:7,queuePaused:false}),{expectedGeneration:7,paused:true})
  for(const state of ['COMPLETED','CANCELLED']) assert.deepEqual(scanActions({...draft,state}),[])
  assert.equal(changeSelection({...draft,state:'PAUSED'},'PAUSE'),null)
  assert.equal(changeSelection({...draft,state:'QUEUED'},'RESUME'),null)
})

test('scan extent requires ordered bounds and produces a closed GeoJSON polygon',()=>{
  const bounds={west:'-9',east:'-8',north:'40',south:'39'}
  assert.deepEqual(area(bounds),{type:'Polygon',coordinates:[[[-9,39],[-8,39],[-8,40],[-9,40],[-9,39]]]})
  for(const invalid of [{east:''},{north:'91'},{west:'-7'},{south:'40'}]) assert.equal(area({...bounds,...invalid}),null)
})
