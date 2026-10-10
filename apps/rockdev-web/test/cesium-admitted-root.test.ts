import {describe,it,expect,vi,afterEach} from 'vitest';
import {Credit,Resource} from 'cesium';
import {AdmittedRootResource} from '../src/cesium-admitted-root.js';
afterEach(()=>vi.restoreAllMocks());
describe('one-use admitted root across Cesium Resource cloning',()=>{
  const url='https://tile.googleapis.com/v1/3dtiles/root.json?key=synthetic-test-key';
  const root={asset:{version:'1.0'},geometricError:100,root:{boundingVolume:{sphere:[0,0,0,1]},geometricError:0}};
  it('serves repeated/derived root reads without a second network request',async()=>{
    const fetch=vi.spyOn(Resource.prototype,'fetchJson');
    const resource=new AdmittedRootResource({url},url,root);
    const cloned=resource.getDerivedResource({}).getDerivedResource({});
    expect(await cloned.fetchJson()).toEqual(root);expect(await cloned.fetchJson()).toEqual(root);
    expect(fetch).not.toHaveBeenCalled();
  });
  it('keeps standard Google child resource query inheritance and streaming',async()=>{
    const fetch=vi.spyOn(Resource.prototype,'fetchJson').mockResolvedValue({child:true});
    const resource=new AdmittedRootResource({url},url,root);
    const child=resource.getDerivedResource({url:'tiles/child.json?session=synthetic'});
    expect(new URL(child.url).searchParams.get('key')).toBe('synthetic-test-key');
    expect(await child.fetchJson()).toEqual({child:true});expect(fetch).toHaveBeenCalledOnce();
  });
  it('rejects a different root instead of silently reusing a paid admission',async()=>{
    const resource=new AdmittedRootResource({url},url,root);
    await expect(resource.getDerivedResource({url:'root.json?session=another'}).fetchJson()).rejects.toThrow('new admission');
  });
  it('preserves mandatory provider attribution through the pinned engine’s supplied-result cloning path',()=>{
    const credit=new Credit('Required synthetic provider credit',true),options={url,credits:[credit]};
    const resource=new AdmittedRootResource(options,url,root);
    const clone=resource.getDerivedResource({}).getDerivedResource({}) as Resource&{credits:Credit[]};
    expect(clone.credits).toEqual([credit]);expect(clone.credits).not.toBe(options.credits);
    expect(clone.credits[0]?.showOnScreen).toBe(true);
    expect(()=>resource.clone(new Resource({url}))).toThrow('unguarded Resource');
  });
});
