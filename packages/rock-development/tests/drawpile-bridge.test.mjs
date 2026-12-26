import test from 'node:test'
import assert from 'node:assert/strict'
import {createHash} from 'node:crypto'
import {BRIDGE_CONTRACT, drawpileOrigin, loadWorkflowEntry, parseLaunch, trustedFrameEvent, validateScopedLaunch} from '../src/drawpile-bridge.ts'

const origin = 'https://rockdevdraw.topomare.de'
const workflowId = '11111111-1111-4111-8111-111111111111', launchId = '22222222-2222-4222-8222-222222222222', problemId = '33333333-3333-4333-8333-333333333333'
const frame = {}, common = {schemaVersion:1, contract:BRIDGE_CONTRACT, workflowId}
const event = (data, extra = {}) => ({origin, source:frame, data, ...extra})

test('the editor origin is the sibling of the application host, and nothing else', () => {
  assert.equal(drawpileOrigin({protocol:'https:', hostname:'rockdb.topomare.de'}), origin)
  assert.equal(drawpileOrigin({protocol:'https:', hostname:'rockdev.topomare.de'}), origin)
  assert.equal(drawpileOrigin({protocol:'https:', hostname:'rockdb.example.org.au'}), 'https://rockdevdraw.example.org.au')
  for (const hostname of ['rockdb', 'localhost', 'evil-rockdb.topomare.de', 'rockdb.topomare.de.', 'gallery.topomare.de'])
    assert.equal(drawpileOrigin({protocol:'https:', hostname}), null)
  assert.equal(drawpileOrigin({protocol:'http:', hostname:'rockdb.topomare.de'}), null)
})

test('only the editor frame at the editor origin is heard, for this workflow and the open launch', () => {
  const launch = {launchId, problemId}
  assert.deepEqual(trustedFrameEvent(event({...common, type:'INITIALIZED'}), frame, origin, workflowId), {type:'INITIALIZED'})
  const ready = {...common, type:'CANVAS_READY', launchId, problemId}
  assert.deepEqual(trustedFrameEvent(event(ready), frame, origin, workflowId, launch), {type:'CANVAS_READY', launchId, problemId})
  // Wrong window, wrong origin, another workflow, another launch, extra keys, or no open launch: ignored.
  assert.equal(trustedFrameEvent(event(ready, {source:{}}), frame, origin, workflowId, launch), undefined)
  assert.equal(trustedFrameEvent(event(ready, {origin:origin + '.attacker.example'}), frame, origin, workflowId, launch), undefined)
  assert.equal(trustedFrameEvent(event(ready, {origin:'https://rockdev.topomare.de'}), frame, origin, workflowId, launch), undefined)
  assert.equal(trustedFrameEvent(event({...ready, workflowId:launchId}), frame, origin, workflowId, launch), undefined)
  assert.equal(trustedFrameEvent(event(ready), frame, origin, workflowId, {launchId:workflowId, problemId}), undefined)
  assert.equal(trustedFrameEvent(event({...ready, editorUrl:'https://attacker.example'}), frame, origin, workflowId, launch), undefined)
  assert.equal(trustedFrameEvent(event(ready), frame, origin, workflowId), undefined)
  assert.equal(trustedFrameEvent(event(ready), null, origin, workflowId, launch), undefined)
})

test('colours, numbers and errors are accepted only in their exact shapes', () => {
  const launch = {launchId, problemId}, target = {...common, launchId, problemId}
  const hear = data => trustedFrameEvent(event(data), frame, origin, workflowId, launch)
  assert.equal(hear({...target, type:'COLOR_REQUEST', mutationId:workflowId, color:'#bb0000'}).color, '#bb0000')
  assert.equal(hear({...target, type:'COLOR_REQUEST', mutationId:workflowId, color:'#000000'}), undefined)
  assert.deepEqual(hear({...target, type:'ROUTE_NUMBERS', routes:[{problemId, number:2}]}).routes, [{problemId, number:2}])
  assert.equal(hear({...target, type:'ROUTE_NUMBERS', routes:[{problemId, number:2}, {problemId, number:3}]}), undefined)
  assert.equal(hear({...target, type:'ROUTE_NUMBERS', routes:[{problemId, number:0}]}), undefined)
  assert.equal(hear({...target, type:'ERROR', message:'Layer locked'}).message, 'Layer locked')
  // An unidentified error belongs to start-up: it is not accepted while a drawing is open.
  assert.equal(hear({...common, type:'FATAL_ERROR', message:'Out of memory'}), undefined)
  assert.equal(trustedFrameEvent(event({...common, type:'FATAL_ERROR', message:'Out of memory'}), frame, origin, workflowId).type, 'FATAL_ERROR')
  assert.equal(hear({...common, type:'ERROR', launchId, message:'half identified'}), undefined)
  assert.equal(hear({...target, type:'OPEN', editorUrl:origin}), undefined)
})

test('a launch must point at this editor, for exactly its own session, launch, problem and layer', () => {
  const url = (changes = {}, base = origin + '/drawpile/') => {
    const params = new URLSearchParams({session:'01hzy3k9m2n4p6q8r0s2t4v6w8', launch:launchId, problem:problemId, code:'R001', layer:'257', ...changes})
    return base + '?' + params
  }
  const launch = editorUrl => parseLaunch({launchId, problemId, editorUrl, expiresAt:'2026-12-25T12:00:00Z', drawingDocumentId:'x', preset:{}})
  assert.equal(validateScopedLaunch(launch(url()), origin).launchId, launchId)
  assert.equal(validateScopedLaunch(launch(url({}, origin + '/drawpile/releases/' + 'a'.repeat(64) + '/index.html')), origin).problemId, problemId)
  for (const bad of [url({}, 'https://rockdevdraw.attacker.example/drawpile/'), url({launch:workflowId}), url({problem:workflowId}), url({layer:'0'}),
    url({layer:'8388608'}), url({code:'X1'}), url({session:'short'}), url() + '&extra=1', url() + '#fragment', url({}, origin + '/other/'),
    url({}, 'https://user:pw@rockdevdraw.topomare.de/drawpile/')])
    assert.throws(() => validateScopedLaunch(launch(bad), origin), /scoped target/)
  assert.throws(() => parseLaunch({launchId:'no', problemId, editorUrl:url(), expiresAt:''}), /not valid/)
})

test('the editor application is opened only when its manifest matches its own digest', async () => {
  const names = ['assets.bundle', 'drawpile.css', 'drawpile.js', 'drawpile.svg', 'drawpile.wasm', 'drawpile.worker.js', 'favicon.ico', 'index.html', 'init.js', 'qtloader.js']
  const files = names.map((name, i) => ({name, byteSize:100 + i, sha256:String(i).repeat(64).slice(0, 64).replace(/[^a-f0-9]/g, 'a')}))
  const applicationSha256 = createHash('sha256').update(JSON.stringify(files)).digest('hex')
  const manifest = {schemaVersion:1, contract:'topomare.rockdev.drawpile-workflow-assets.v1', applicationSha256, entryPath:`/drawpile/releases/${applicationSha256}/index.html`, files}
  const requests = []
  const serve = body => async (url, init) => { requests.push([url, init]); return new Response(JSON.stringify(body)) }
  const signal = new AbortController().signal
  assert.equal(await loadWorkflowEntry(origin, signal, serve(manifest)), `${origin}/drawpile/releases/${applicationSha256}/index.html`)
  assert.equal(requests[0][0], origin + '/drawpile/workflow-assets.json')
  assert.equal(requests[0][1].credentials, 'omit'); assert.equal(requests[0][1].redirect, 'error')
  const tampered = {...manifest, files:files.map((file, i) => i ? file : {...file, byteSize:999})}
  await assert.rejects(loadWorkflowEntry(origin, signal, serve(tampered)), /integrity/)
  await assert.rejects(loadWorkflowEntry(origin, signal, serve({...manifest, entryPath:'/drawpile/releases/' + 'b'.repeat(64) + '/index.html'})), /not valid/)
  await assert.rejects(loadWorkflowEntry(origin, signal, serve({...manifest, files:[...files.slice(1), files[1]]})), /not valid/)
  await assert.rejects(loadWorkflowEntry(origin, signal, async () => new Response('', {status:503})), /unavailable/)
})
