import assert from 'node:assert/strict';

const network=/^https?:\/\//u;

export async function disconnectBrowserNetwork(page,engine){
  // Playwright WebKit's emulated offline mode rejects local blob images too.
  // Block every HTTP transport while preserving local protected-file rendering.
  // The enrolled-device fixture separately emits the application's offline state.
  if(engine.name()!=='webkit')await page.context().setOffline(true);
  await page.route(network,route=>route.abort());
  assert.equal(await page.evaluate(()=>fetch('/offline-network-boundary-probe')
    .then(()=>false,()=>true)),true,'HTTP must fail before exercising saved work');
}

export async function reconnectBrowserNetwork(page){
  await page.unroute(network);
  await page.context().setOffline(false);
}
