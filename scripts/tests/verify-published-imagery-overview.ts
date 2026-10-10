// Native Python writer -> production TypeScript reader contract. Called only
// with the private TemporaryDirectory owned by the Python regression fixture.
import assert from 'node:assert/strict';
import {basename,isAbsolute} from 'node:path';
import {ImageryOverviewReceiptSchema} from '@topomare/rockdev-contracts';
import {PublishedRasterReader,retainedMapArtifactPath} from '../../packages/map-delivery/src/published.js';
const root=process.argv[2];assert(root&&isAbsolute(root)&&basename(root).startsWith('rockdev-overview-test-'));
const chunks:Buffer[]=[];let length=0;
for await(const chunk of process.stdin){length+=chunk.length;assert(length<=65536);chunks.push(Buffer.from(chunk));}
const receipt=ImageryOverviewReceiptSchema.parse(JSON.parse(Buffer.concat(chunks).toString('utf8')));
const reader=new PublishedRasterReader(artifact=>retainedMapArtifactPath(root,artifact));
await reader.verifyImageryOverview(receipt);
const pixels=await reader.artifactPixels(receipt.display,1,0,0);assert(pixels);
assert.deepEqual([...pixels.subarray((150*256+150)*4,(150*256+150)*4+4)],[255,30,50,255]);
assert.equal(pixels[3],0);
await assert.rejects(()=>reader.verifyImageryOverview({...receipt,input:{...receipt.input,sourceSha256:'c'.repeat(64)}}),/immutable input/);
console.log('Native overview metadata, alpha and immutable source binding verified');
