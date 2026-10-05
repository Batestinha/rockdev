import assert from 'node:assert/strict';

export function observeEmbeddedDrawpile(page) {
  let popups = 0;
  const opened = () => { popups++; };
  page.on('popup', opened);
  return {
    assertNoPopups() { assert.equal(popups, 0, 'Drawpile opened a new browser tab'); },
    dispose() { page.off('popup', opened); },
  };
}

export async function waitForEmbeddedDrawpile(page, monitor) {
  const modal = page.locator('.drawpile-workflow-modal');
  await modal.waitFor({state: 'visible', timeout: 120_000});
  const canvas = modal.locator('iframe.drawpile-workflow-canvas.ready');
  await canvas.waitFor({state: 'visible', timeout: 120_000});
  // Frame-local controls can be stable while the parent modal is still moving.
  // Wait for the iframe itself to be stable and unobstructed before clicking it.
  await canvas.click({trial: true, timeout: 15_000});
  monitor.assertNoPopups();
  assert.equal(await page.evaluate(() => window.crossOriginIsolated), true);
  const frame = await (await canvas.elementHandle()).contentFrame();
  assert(frame, 'Embedded Drawpile frame is missing');
  assert.equal(new URL(frame.url()).origin, 'https://rockdevdraw.topomare.de');
  assert.equal(await frame.evaluate(() => window.crossOriginIsolated), true);
  await frame.locator('canvas').first().waitFor({state: 'visible'});
  return frame;
}

export async function finishEmbeddedDrawpile(page, frame, problemId, monitor) {
  const response = page.waitForResponse(reply => reply.request().method() === 'POST' &&
    new URL(reply.url()).pathname === `/api/v6/rockdev/topo-problems/${problemId}/editor-done`,
  {timeout: 60_000});
  const [completed] = await Promise.all([response,
    frame.getByRole('button', {name: 'Done', exact: true}).click({timeout: 15_000})]);
  assert.equal(completed.status(), 200, 'Embedded editor completion failed');
  const body = await completed.json();
  assert.equal(body.problemId, problemId);
  assert.equal(body.released, true, 'Drawing lease was not released after native disconnection');
  await page.locator('.drawpile-workflow-modal').waitFor({state: 'hidden', timeout: 60_000});
  monitor.assertNoPopups();
  return body;
}

export async function embeddedDrawingRegion(frame) {
  const bounds = await frame.locator('#screen').boundingBox();
  assert(bounds && bounds.width > 200 && bounds.height > 200, 'Native drawing surface is too small');
  // Coordinates are in the parent page, including the iframe/modal offset.
  return {x: Math.ceil(bounds.x + bounds.width * .25), y: Math.ceil(bounds.y + bounds.height * .3),
    width: Math.floor(bounds.width * .45), height: Math.floor(bounds.height * .45)};
}

export async function drawEmbeddedStroke(page, region) {
  await page.mouse.move(region.x + region.width * .15, region.y + region.height * .85);
  await page.mouse.down();
  await page.mouse.move(region.x + region.width * .45, region.y + region.height * .55, {steps: 20});
  await page.mouse.move(region.x + region.width * .85, region.y + region.height * .15, {steps: 25});
  await page.mouse.up();
  await page.mouse.move(region.x - 10, region.y - 10);
}
