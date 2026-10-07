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
  // Never trial-click the iframe: Playwright dispatches real pointer events and
  // intercepts them in the parent document, which cannot stop input delivered
  // inside a cross-origin Firefox frame. That can paint a dot on a real drawing.
  // Geometry stability is a read-only check; actual toolbar actions independently
  // check their own visibility, stability and hit targets inside the child frame.
  const handle = await canvas.elementHandle();
  assert(handle, 'Embedded Drawpile iframe is missing');
  await handle.waitForElementState('stable', {timeout: 15_000});
  monitor.assertNoPopups();
  assert.equal(await page.evaluate(() => window.crossOriginIsolated), true);
  const frame = await handle.contentFrame();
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
  // Done acknowledges the close request before the authoritative native socket
  // snapshot arrives. A connected editor can therefore correctly return false
  // here; verify the actual lease transition rather than require a synchronous
  // acknowledgement (or mistake the 90-second watchdog for a clean disconnect).
  if (!body.released) {
    let released = false;
    const deadline = Date.now() + 15_000;
    while (Date.now() < deadline) {
      released = await page.evaluate(async id => {
        const response = await fetch(`/api/v6/rockdev/topo-problems/${id}/editor-lease`, {cache: 'no-store'});
        if (!response.ok) return false;
        const lease = await response.json();
        return ['AVAILABLE', 'RECONCILING'].includes(lease.state);
      }, problemId);
      if (released) break;
      await page.waitForTimeout(500);
    }
    assert(released, 'Native disconnection did not release the drawing lease promptly');
  }
  await page.locator('.drawpile-workflow-modal').waitFor({state: 'hidden', timeout: 60_000});
  monitor.assertNoPopups();
  return {...body, released: true, synchronousRelease: body.released};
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
