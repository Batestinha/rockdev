import assert from 'node:assert/strict';
import {mkdir,writeFile} from 'node:fs/promises';
import path from 'node:path';
import {buildAccessBrowserFixture} from './build-access-browser-fixture.mjs';
const output=process.argv[2];assert(output&&output===path.resolve(output),'An absolute new output directory is required');
const assets=await buildAccessBrowserFixture(undefined,'apps/rockdev-web/test/browser-manual-selections.tsx');
await mkdir(output,{mode:0o700});
for(const [name,bytes] of assets)await writeFile(path.join(output,name),bytes,{mode:0o600,flag:'wx'});
console.log(JSON.stringify({output,files:[...assets.keys()]}));
