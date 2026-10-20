import {describe,expect,it} from 'vitest';
import {placeArtworkModule} from '../../../scripts/build-place-artwork.mjs';
import {readFile} from 'node:fs/promises';
import path from 'node:path';

describe('place artwork',()=>{
  it('keeps the generated text module in step with the artwork files',async()=>{
    expect(await readFile(path.resolve(import.meta.dirname,'../src/place-artwork-svg.ts'),'utf8')).toBe(await placeArtworkModule());
  });
});
