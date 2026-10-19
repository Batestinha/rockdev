import {afterEach,describe,expect,it,vi} from 'vitest';
import {loadLocalCarta,cartaArtifactUrl} from '../src/local-carta-api.js';
import {mountOfflineGeology} from '../src/offline-geology.js';

afterEach(()=>{mountOfflineGeology(undefined,new Map());vi.unstubAllGlobals();});
describe('retained sheet boundary',()=>{
  it('gives an explicit recovery path without requesting a retired API',async()=>{
    const request=vi.fn();vi.stubGlobal('fetch',request);
    await expect(loadLocalCarta('34-B')).rejects.toThrow('Open Map & layers');
    await expect(loadLocalCarta('../secret')).rejects.toThrow();
    expect(request).not.toHaveBeenCalled();
  });
  it('serves exact mounted document bytes and leaves missing documents unavailable',()=>{
    const sha='a'.repeat(64),url='blob:retained-sheet';
    mountOfflineGeology(undefined,new Map([[sha,url]]));
    expect(cartaArtifactUrl(sha)).toBe(url);
    expect(cartaArtifactUrl('b'.repeat(64))).toBeUndefined();
    expect(()=>cartaArtifactUrl('../secret')).toThrow();
  });
});
