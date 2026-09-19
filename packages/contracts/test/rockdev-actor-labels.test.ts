import {describe,expect,it} from 'vitest';
import {RockdevActorLabelsRequestSchema,RockdevActorLabelsResponseSchema} from '../src/rockdev-actor-labels.js';

describe('actor label boundary',()=>{
  it('accepts bounded UUID requests and labels',()=>{
    const id='018fd3dd-7f55-7c33-b2c7-66c6f7f14d2a';
    expect(RockdevActorLabelsRequestSchema.parse({ids:[id]})).toEqual({ids:[id]});
    expect(RockdevActorLabelsResponseSchema.parse({labels:[{id,displayName:'Ana'}]}).labels[0]?.displayName).toBe('Ana');
    expect(RockdevActorLabelsRequestSchema.safeParse({ids:['wrong']}).success).toBe(false);
    expect(RockdevActorLabelsRequestSchema.safeParse({ids:Array(101).fill(id)}).success).toBe(false);
  });
});
