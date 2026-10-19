import assert from 'node:assert/strict';
import {test} from 'node:test';
import {expectedReloadNetworkDiagnostic} from './navigation-diagnostics.mjs';

const original={engine:'webkit',base:'http://127.0.0.1:33113',
  stack:'Fetch API cannot load http://127.0.0.1:33113/api/v1/rockdev/notifications due to access control checks.\n    at fetch',
  navigation:{kind:'reload',outgoingUrl:'http://127.0.0.1:33113/?place=fixture',dropNameCommitResponses:true,committed:false}};
test('retains the known outgoing-document network diagnostic separately',()=>{
  assert.equal(expectedReloadNetworkDiagnostic(original),true);
  assert.equal(expectedReloadNetworkDiagnostic({...original,navigation:{...original.navigation,dropNameCommitResponses:false}}),true);
});
test('new-document, initial-load and non-reload failures stay qualification errors',()=>{
  for(const navigation of [undefined,{...original.navigation,kind:'goto'},
    {...original.navigation,outgoingUrl:'about:blank'},{...original.navigation,committed:true}])
    assert.equal(expectedReloadNetworkDiagnostic({...original,navigation}),false);
});
test('other engines and ordinary JavaScript errors stay qualification errors',()=>{
  assert.equal(expectedReloadNetworkDiagnostic({...original,engine:'chromium'}),false);
  assert.equal(expectedReloadNetworkDiagnostic({...original,stack:'TypeError: failed application update'}),false);
  assert.equal(expectedReloadNetworkDiagnostic({...original,stack:undefined}),false);
});
test('unexpected origins and non-API URLs stay qualification errors',()=>{
  for(const url of ['http://elsewhere.invalid/api/v1/rockdev/notifications','http://127.0.0.1:33113/assets/app.js','http://:'])
    assert.equal(expectedReloadNetworkDiagnostic({...original,stack:`Fetch API cannot load ${url} due to access control checks.`}),false);
});
