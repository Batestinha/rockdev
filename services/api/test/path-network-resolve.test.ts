import {describe,it,expect} from 'vitest';
import type {ApproachSection} from '@topomare/rockdev-contracts';
import {resolveNetworkSections} from '../src/rockdev/path-network-service.js';

// Connectors without network metadata never query the database.
const db={query:async()=>{throw Error('unexpected query');}} as unknown as Parameters<typeof resolveNetworkSections>[0];

describe('re-resolving saved approach sections',()=>{
  it('keeps a FOLLOW section whose snapped points left separate connectors',async()=>{
    const follow={mode:'FOLLOW',anchors:[[-8.935,38.489],[-8.9348,38.4893]],steps:[],
      coordinates:[[-8.935,38.489],[-8.9349,38.4891],[-8.9348,38.4893]],
      connectors:[{mode:'FREE',coordinates:[[-8.9351,38.4889],[-8.935,38.489]]},
        {mode:'FREE',coordinates:[[-8.9348,38.4893],[-8.9347,38.4894]]}]} as unknown as ApproachSection;
    const resolved=await resolveNetworkSections(db,[follow]);
    expect(resolved).toHaveLength(1);
    expect((resolved[0] as Extract<ApproachSection,{mode:'FOLLOW'}>).connectors).toHaveLength(2);
  });
});
