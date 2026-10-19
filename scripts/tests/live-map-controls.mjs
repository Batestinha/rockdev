import assert from 'node:assert/strict';

// Drive the released controls through their normal disclosure buttons. Hidden
// switches are not evidence that a user can reach or operate a layer.
export async function openMapControls(page){
  const controls=page.locator('.rockdev-map-legend');
  if(!await controls.evaluate(element=>element.open))await controls.locator(':scope > summary').click();
  return controls;
}
// Layers are grouped by purpose; older scripts' section names map onto those groups.
const sectionAliases={underlays:'environment',overlays:'environment',rasters:'environment',datasets:'environment',osm:'paths',rockdev:'paths',tools:'analysis'};
export async function openMapControlSection(page,requested){
  const section=sectionAliases[requested]??requested;
  assert(['paths','environment','analysis'].includes(section),'Unknown map control section '+requested);
  const controls=await openMapControls(page),group=controls.locator(`[data-map-control-section="${section}"]`);
  if(!await group.evaluate(element=>element.open))await group.locator(':scope > summary').click();
  return group;
}
export async function savedNormalUnderlays(page){
  const saved=await page.evaluate(()=>JSON.parse(localStorage.getItem('rockdev-map-underlays-v3')??'null'));
  assert(Array.isArray(saved),'The current versioned 2D underlay preferences must exist');
  assert.deepEqual(saved.map(state=>state.id).sort(),['lneg-geological-sheets','lneg-rock-types','ortofotos']);
  for(const state of saved)assert(typeof state.visible==='boolean'&&Number.isFinite(state.opacity)&&state.opacity>=0&&state.opacity<=1);
  return saved;
}
