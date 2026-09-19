import {describe,expect,it} from 'vitest';
import {GeologyContextRequestSchema,GeologyContextResponseSchema} from '../src/rockdev-geology-context.js';

describe('geological point context contract',()=>{
  it('preserves mapped scale, fallback status and source for each point',()=>{
    expect(GeologyContextResponseSchema.parse({schemaVersion:1,contract:'topomare.rockdev.geology-context.v1',
      samples:[{coordinate:[-9.1,38.4],status:'MAPPED',degradedFallback:true,boundaryUncertain:false,
        units:[{unitId:'CGP1M:1',name:'Granite',lithology:'granite',age:'Carboniferous',scaleDenominator:1_000_000,
          sourceId:'lneg-cgp1m',sourceSha256:'a'.repeat(64),boundary:false}]}]}).samples[0]?.degradedFallback).toBe(true);
    expect(()=>GeologyContextRequestSchema.parse({coordinates:Array.from({length:101},()=>[-9,38])})).toThrow();
  });
});
