import {describe,it,expect} from 'vitest';
import {parseImageryDiagnostics} from '../src/imagery-tile-diagnostics.js';
describe('bounded imagery diagnostic metadata',()=>{
  it('keeps informational no-data reasons separate from failures and validates their bounds',()=>{
    const value={tile:[0,0,0],failures:[],notices:[{sourceId:'madeira',sourceVersion:'2023',reason:'subpixel_coverage'}]};
    const parse=(v:unknown)=>parseImageryDiagnostics(encodeURIComponent(JSON.stringify(v)));
    expect(parse(value)).toEqual(value);
    expect(parse({...value,notices:Array.from({length:9},()=>value.notices[0])})).toBeUndefined();
    expect(parse({...value,notices:[{...value.notices[0],reason:'provider_empty_image'}]})).toBeUndefined();
    expect(parse({...value,notices:[{...value.notices[0],sourceId:'https://secret.test'}]})).toBeUndefined();
  });
  it('accepts source/version/coordinate metadata and rejects malformed or sensitive strings',()=>{
    const value={tile:[2,1,1],failures:[{sourceId:'dgt',sourceVersion:'2025',reason:'provider_request_timeout'}]};
    expect(parseImageryDiagnostics(encodeURIComponent(JSON.stringify(value)))).toEqual(value);
    expect(parseImageryDiagnostics('x'.repeat(3501))).toBeUndefined();
    expect(parseImageryDiagnostics(encodeURIComponent(JSON.stringify({...value,tile:[2,8,1]})))).toBeUndefined();
    value.failures[0]!.reason='https://example.test/?token=secret';
    expect(parseImageryDiagnostics(encodeURIComponent(JSON.stringify(value)))).toBeUndefined();
  });
});
