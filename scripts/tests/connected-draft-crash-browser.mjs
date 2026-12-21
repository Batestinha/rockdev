import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtemp, mkdir, readFile, writeFile, rm } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { build } from 'esbuild';
import { chromium, firefox } from 'playwright-core';

const engine = process.env.ROCKDEV_BROWSER_ENGINE ?? 'chromium';
const browserType = engine === 'firefox' ? firefox : chromium;
const root = path.resolve(import.meta.dirname, '../..');
const output = path.resolve(process.argv[2] ?? '/tmp/rockdev-connected-draft-crash');
await mkdir(output, { recursive: true });
const run = await mkdtemp(path.join(output, `${engine}-`));
const profile = await mkdtemp(path.join(os.tmpdir(), `rockdev-${engine}-profile-`));
const actorId = '11111111-1111-4111-8111-111111111111';
const problemId = '22222222-2222-4222-8222-222222222222';
const { outputFiles } = await build({
  absWorkingDir: root,
  stdin: { contents: `import React from 'react';
    import {createRoot} from 'react-dom/client';
    import {Application} from '@topomare/ui';
    import {RockdevOfflineProvider} from './apps/rockdev-web/src/RockdevOfflineContext.tsx';
    import {CollaborativeProblemEditor} from './apps/rockdev-web/src/CollaborativeProblemEditor.tsx';
    import {saveConnectedDraft,readConnectedDraft,clearConnectedDraft} from './apps/rockdev-web/src/connected-draft-store.ts';
    window.drafts={saveConnectedDraft,readConnectedDraft,clearConnectedDraft};
    const problem={id:'${problemId}',problemName:'Fixture line',gradeValue:null,
      description:'Fixture description',characteristics:[]};
    createRoot(document.getElementById('root')).render(
      React.createElement(Application,null,
        React.createElement(RockdevOfflineProvider,{session:{authenticated:true,
          user:{id:'${actorId}',displayName:'Synthetic operator'}}},
          React.createElement(CollaborativeProblemEditor,{problem,onActivity:()=>{}}))));`,
    resolveDir: root, sourcefile: 'connected-draft-crash-entry.tsx', loader: 'tsx' },
  bundle: true, write: false, format: 'esm', platform: 'browser', target: 'es2022',
  define: { 'process.env.NODE_ENV': '"production"', 'import.meta.env': '{}' },
  alias: { '@topomare/rockdev-contracts': path.join(root, 'packages/contracts/src/index.ts') },
});
const code = outputFiles[0].contents;
let allowCommit = false;
let acceptedWrites = 0;
let serverValue = 'Fixture description';
let fieldRevision = 1;
const fieldPath = `/api/v11/rockdev/collaboration/PROBLEM/${problemId}/DESCRIPTION`;
const server = createServer((request, response) => {
  if (request.url === '/') { response.writeHead(200, { 'content-type': 'text/html' });
    response.end('<!doctype html><html><body><div id="root"></div><script type="module" src="/test.js"></script></body></html>'); return; }
  if (request.url === '/test.js') { response.writeHead(200, { 'content-type': 'text/javascript' }); response.end(code); return; }
  const send = (status, data) => { response.writeHead(status, { 'content-type': 'application/json' });
    response.end(JSON.stringify(data)); };
  if (request.url === '/api/health/live') return send(200, { status: 'ok' });
  if (request.url === '/platform-api/v1/auth/session') return send(200, { authenticated: true,
    user: { id: actorId, displayName: 'Synthetic operator' } });
  if (request.url === fieldPath && request.method === 'GET') return send(200, { placeId: problemId,
    fieldRevision, value: serverValue, projection: 'VERIFIED' });
  if (request.url === `${fieldPath}/lease` && request.method === 'POST') return send(200, {
    leaseId: '55555555-5555-4555-8555-555555555555', fieldRevision,
    expiresAt: new Date(Date.now() + 45_000).toISOString() });
  if (request.url?.startsWith(`${fieldPath}/lease/`) && request.method === 'DELETE') return send(200, { released: true });
  if (request.url === fieldPath && request.method === 'PATCH') {
    const parts = [];
    request.on('data', part => parts.push(part));
    request.on('end', () => {
      if (!allowCommit) return send(503, { error: 'provider_unavailable', message: 'Synthetic save unavailable' });
      const input = JSON.parse(Buffer.concat(parts).toString('utf8'));
      assert.equal(input.expectedFieldRevision, fieldRevision);
      assert.equal(input.value, 'Protected text after a process crash');
      acceptedWrites += 1; serverValue = input.value; fieldRevision += 1;
      send(200, { fieldRevision, projection: 'PENDING' });
    });
    return;
  }
  response.writeHead(404); response.end();
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const address = `http://127.0.0.1:${server.address().port}`;
const target = { actorId, recordKind: 'PROBLEM', recordId: problemId, fieldKey: 'DESCRIPTION' };
const draftValue = 'Protected text after a process crash';
const launchOptions = { headless: true, viewport: { width: 1100, height: 800 },
  ...(engine === 'chromium' ? { executablePath: process.env.CHROMIUM_BINARY ?? '/usr/lib64/chromium-browser/chromium-browser',
    args: ['--no-sandbox', '--disable-dev-shm-usage', '--disable-background-networking'] } : {}) };
let context;
const errors = [];
try {
  context = await browserType.launchPersistentContext(profile, launchOptions);
  let page = context.pages()[0] ?? await context.newPage();
  page.on('pageerror', error => errors.push(error.message));
  await page.goto(address);
  await page.waitForFunction(() => Boolean(window.drafts));
  const description = page.locator('textarea[id$="-DESCRIPTION"]');
  await description.waitFor({ state: 'visible' });
  await description.focus();
  await page.getByText('Editing', { exact: true }).waitFor();
  await description.fill(draftValue);
  await page.getByText('Draft saved on this device', { exact: true }).waitFor();
  const draft = await page.evaluate(target => window.drafts.readConnectedDraft(target), target);
  assert.equal(draft?.value, draftValue);
  assert.equal(draft?.baseRevision, 1);
  assert.match(draft?.mutationId, /^[0-9a-f-]{36}$/u);
  const childIds = (await readFile(`/proc/self/task/${process.pid}/children`, 'utf8')).trim().split(/\s+/u);
  const candidates = await Promise.all(childIds.map(async value => ({ pid: Number(value),
    command: await readFile(`/proc/${value}/cmdline`, 'utf8').catch(() => '') })));
  const child = candidates.find(value => value.command.includes(profile));
  assert(child?.pid, 'The launched browser process must be available for the crash gate');
  process.kill(child.pid, 'SIGKILL');
  for (let attempt = 0; attempt < 50; attempt++) {
    const state = await readFile(`/proc/${child.pid}/status`, 'utf8').catch(() => '');
    if (!state || /^State:\s+Z/mu.test(state)) break;
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  context = undefined;
  allowCommit = true;

  context = await browserType.launchPersistentContext(profile, launchOptions);
  page = context.pages()[0] ?? await context.newPage();
  page.on('pageerror', error => errors.push(error.message));
  await page.goto(address);
  await page.waitForFunction(() => Boolean(window.drafts));
  const restored = page.locator('textarea[id$="-DESCRIPTION"]');
  await restored.waitFor({ state: 'visible' });
  await page.waitForFunction(() => document.querySelector('textarea[id$="-DESCRIPTION"]')?.value ===
    'Protected text after a process crash');
  assert.deepEqual(await page.evaluate(target => window.drafts.readConnectedDraft(target), target), draft);
  assert.equal(await page.evaluate(target => window.drafts.readConnectedDraft(target),
    { ...target, actorId: '44444444-4444-4444-8444-444444444444' }), undefined);
  await restored.focus();
  await page.getByText('Saved · Mergin projection pending', { exact: true }).waitFor({ timeout: 15_000 });
  assert.equal(acceptedWrites, 1);
  assert.equal(await page.evaluate(target => window.drafts.readConnectedDraft(target), target), undefined);
  await page.screenshot({ path: path.join(run, 'recovered.png') });
  assert.deepEqual(errors, []);
  await writeFile(path.join(run, 'report.json'), JSON.stringify({ passed: true, engine,
    checks: ['editor confirms strict IndexedDB commit before SIGKILL', 'browser process restart with the same profile',
      'same-actor encrypted draft restored in editor', 'other actor cannot read draft',
      'fresh lease saves restored draft once', 'acknowledged draft cleared', 'no browser exception'], errors }, null, 2));
  process.stdout.write(JSON.stringify({ passed: true, engine, report: path.join(run, 'report.json') }) + '\n');
} catch (error) {
  await writeFile(path.join(run, 'failure.json'), JSON.stringify({ error: String(error), errors }, null, 2));
  throw error;
} finally {
  await context?.close().catch(() => undefined);
  await new Promise(resolve => server.close(resolve));
  await rm(profile, { recursive: true, force: true });
}
