import {readFile} from 'node:fs/promises';
import {GeographyProfileSchema,publicGeography} from '@topomare/rockdev-contracts';

// The workspace waits for /api/v1/rockdev/geography before showing the map;
// browser fixtures serve the production Portugal profile.
const profile=new URL('../../ops/geography/portugal.json',import.meta.url);
let cached;
export async function geographyFixture(){
  cached??=publicGeography(GeographyProfileSchema.parse(JSON.parse(await readFile(profile,'utf8'))));
  return cached;
}
