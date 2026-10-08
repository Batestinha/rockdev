import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';

const patch=await readFile(new URL('../rockdev-overlay/native-scoped-layout.patch',import.meta.url),'utf8');
test('scoped native layout is reapplied without resetting the selected drawing tool',()=>{
  const body=patch.slice(0,patch.indexOf('void MainWindow::updateInterfaceMode()'));
  assert.match(body,/const bool newlyScoped = !m_topomareScopedMode/);
  assert.match(body,/m_topomareScopedMode = true/);
  assert.match(body,/if\(!newlyScoped\) return/);
  assert(body.indexOf('if(!newlyScoped) return')>body.indexOf('m_topomareScopedMode = true'));
});
test('retained iframe resizing cannot select the desktop workspace in scoped mode',()=>{
  const body=patch.slice(patch.indexOf('void MainWindow::updateInterfaceMode()'));
  assert.match(body,/#ifdef __EMSCRIPTEN__[\s\S]*if\(m_topomareScopedMode\) \{[\s\S]*enableTopomareScopedMode\(\);[\s\S]*return;[\s\S]*#endif/);
  assert(body.indexOf('enableTopomareScopedMode();')<body.indexOf('if(!m_updatingInterfaceMode'));
});
test('an in-flight desktop transition also restores the scoped layout',()=>{
  assert.match(patch,/emit smallScreenModeChanged\(smallScreenMode\);[\s\S]*#ifdef __EMSCRIPTEN__[\s\S]*if\(m_topomareScopedMode\) enableTopomareScopedMode\(\);/);
});
