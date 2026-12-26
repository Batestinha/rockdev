import test from 'node:test'
import assert from 'node:assert/strict'
import {controlKeys, decodeDraft, draftKey, encodeDraft, hasContent, pendingFields, DRAFT_MAX_AGE, DRAFT_MAX_CHARACTERS} from '../src/drafts.ts'

const now = Date.UTC(2026, 11, 26, 12)
const draft = (changes = {}) => ({version: 1, savedAt: now - 60_000, fields: [{key: 'input:text:Name', value: 'Fern'}, {key: 'input:checkbox:Sit start', checked: true}],
  drawing: {id: 'boundary:sector', geometry: {type: 'Polygon', coordinates: [[[-9, 38], [-9, 38.01], [-8.99, 38], [-9, 38]]]}}, ...changes})

test('controls are named by what they are and how they are labelled, and numbered where two look alike', () => {
  assert.deepEqual(controlKeys([{tag: 'input', type: 'text', label: ' Name \n of  the place '}, {tag: 'textarea', type: 'textarea', label: 'Note'},
    {tag: 'input', type: 'text', label: 'Name of the place'}, {tag: 'input', type: 'text', label: ''}, {tag: 'input', type: 'text', label: ''}]),
    ['input:text:Name of the place', 'textarea:textarea:Note', 'input:text:Name of the place#1', 'input:text:', 'input:text:#1'])
})

test('a draft survives storage unchanged, per person and tool', () => {
  assert.deepEqual(decodeDraft(encodeDraft(draft()), now), draft())
  assert.notEqual(draftKey('a', 'edit?selected=1'), draftKey('b', 'edit?selected=1'))
  assert.notEqual(draftKey('a', 'edit?selected=1'), draftKey('a', 'edit?selected=2'))
})

test('a damaged, foreign, too old, future or oversized draft is not offered', () => {
  for (const text of [null, '', '{', '[]', '"x"', JSON.stringify(draft({version: 2})), JSON.stringify(draft({fields: 'x'})),
    JSON.stringify(draft({fields: [{key: '', value: 'x'}]})), JSON.stringify(draft({fields: [{key: 'a'}]})), JSON.stringify(draft({fields: [null]})),
    JSON.stringify(draft({drawing: {id: 'x'}})), JSON.stringify(draft({drawing: 'x'})), JSON.stringify(draft({savedAt: 'yesterday'})),
    JSON.stringify(draft({savedAt: now - DRAFT_MAX_AGE - 1})), JSON.stringify(draft({savedAt: now + 3600_000}))])
    assert.equal(decodeDraft(text, now), null, String(text).slice(0, 60))
  assert.equal(encodeDraft(draft({fields: [{key: 'textarea:textarea:Note', value: 'x'.repeat(DRAFT_MAX_CHARACTERS)}]})), null)
  assert.deepEqual(decodeDraft(JSON.stringify({...draft({drawing: null}), extra: 1}), now), draft({drawing: null}))
})

test('a restore puts back only what is on the page and differs', () => {
  const kept = [{key: 'input:text:Name', value: 'Fern'}, {key: 'input:checkbox:Sit start', checked: true}, {key: 'select:select-one:Kind', value: 'CLIFF'}, {key: 'input:text:Gone', value: 'x'}]
  assert.deepEqual(pendingFields(kept, [{key: 'input:text:Name', value: ''}, {key: 'input:checkbox:Sit start', checked: true}, {key: 'select:select-one:Kind', value: 'BOULDER'}]),
    [{key: 'input:text:Name', value: 'Fern'}, {key: 'select:select-one:Kind', value: 'CLIFF'}])
  assert.deepEqual(pendingFields(kept, [{key: 'input:text:Name', value: 'Fern'}, {key: 'input:checkbox:Sit start', checked: true}, {key: 'select:select-one:Kind', value: 'CLIFF'}]), [])
  // A control that changed its nature is left alone.
  assert.deepEqual(pendingFields([{key: 'a', value: 'x'}], [{key: 'a', checked: false}]), [])
})

test('only a draft with something in it is offered', () => {
  assert.equal(hasContent(draft()), true)
  assert.equal(hasContent(draft({drawing: null, fields: [{key: 'a', value: '  '}, {key: 'b', checked: false}]})), false)
  assert.equal(hasContent(draft({drawing: null, fields: [{key: 'b', checked: true}]})), true)
  assert.equal(hasContent(draft({fields: []})), true)
})
