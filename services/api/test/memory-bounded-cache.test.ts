import {describe,it,expect,vi} from 'vitest';
import {MemoryBoundedCache} from '../src/rockdev/memory-bounded-cache.js';

describe('completed geology cache memory',()=>{
  it('evicts by retained bytes and recency before the entry count is reached',()=>{
    const cache=new MemoryBoundedCache<string>(10,128);
    cache.set('a','first',4);cache.set('b','second',4);expect(cache.get('a')).toBe('first');
    cache.set('c','third',4);
    expect(cache.get('b')).toBeUndefined();expect(cache.get('a')).toBe('first');
    expect(cache.retainedBytes).toBe(8);expect(cache.size).toBe(2);
    cache.set('a','replacement',2);expect(cache.retainedBytes).toBe(6);
    cache.set('large','served without retaining',11);expect(cache.get('large')).toBeUndefined();
    expect(cache.retainedBytes).toBe(6);
  });
  it('releases all expired geometry when a different map window is requested',()=>{
    const clock=vi.spyOn(Date,'now').mockReturnValue(1000);
    try{
      const cache=new MemoryBoundedCache<string>(100,128,300000);
      cache.set('old','old window',80);clock.mockReturnValue(301000);
      expect(cache.get('new')).toBeUndefined();expect(cache.size).toBe(0);expect(cache.retainedBytes).toBe(0);
      cache.set('new','new window',20);expect(cache.retainedBytes).toBe(20);
    }finally{clock.mockRestore();}
  });
});
