import {describe,it,expect} from 'vitest';
import {parseImageryDiagnostics} from '../src/imagery-tile-diagnostics.js';
describe('bounded imagery diagnostic metadata',()=>{
  it('accepts source/version/coordinate metadata and rejects malformed or sensitive strings',()=>{
    const value={tile:[2,1,1],failures:[{sourceId:'dgt',sourceVersion:'2025',reason:'provider_request_timeout'}]};
    expect(parseImageryDiagnostics(encodeURIComponent(JSON.stringify(value)))).toEqual(value);
    expect(parseImageryDiagnostics('x'.repeat(3501))).toBeUndefined();
    expect(parseImageryDiagnostics(encodeURIComponent(JSON.stringify({...value,tile:[2,8,1]})))).toBeUndefined();
    value.failures[0]!.reason='https://example.test/?token=secret';
    expect(parseImageryDiagnostics(encodeURIComponent(JSON.stringify(value)))).toBeUndefined();
  });
});
