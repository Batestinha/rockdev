import {describe,it,expect,vi} from 'vitest';
import {attachAccessOverlayEvents} from '../src/access-overlay-events.js';

function fixture(present=true){
  let removed=false;
  const handlers={click:vi.fn(),enter:vi.fn(),leave:vi.fn()};
  const map={getLayer:vi.fn(()=>{
    if(removed)throw new TypeError("Cannot read properties of undefined (reading 'getLayer')");
    return present?{id:'rockdev-access-paths'}:undefined;
  }),on:vi.fn(),off:vi.fn()};
  const attach=()=>attachAccessOverlayEvents(map as unknown as Parameters<typeof attachAccessOverlayEvents>[0],handlers);
  return {map,handlers,attach,removeStyle:()=>{removed=true;}};
}

describe('saved access overlay event lifetime',()=>{
  it('detaches exact handlers after the owning map has destroyed its style',()=>{
    const f=fixture(),detach=f.attach();f.removeStyle();
    expect(()=>detach()).not.toThrow();
    expect(f.map.getLayer).toHaveBeenCalledTimes(1);
    expect(f.map.off.mock.calls).toEqual([
      ['click','rockdev-access-paths',f.handlers.click],
      ['mouseenter','rockdev-access-paths',f.handlers.enter],
      ['mouseleave','rockdev-access-paths',f.handlers.leave],
    ]);
    detach();expect(f.map.off).toHaveBeenCalledTimes(3);
  });
  it('does not inspect a destroyed style when no access layer was attached',()=>{
    const f=fixture(false),detach=f.attach();f.removeStyle();
    expect(()=>detach()).not.toThrow();expect(f.map.on).not.toHaveBeenCalled();
    expect(f.map.off).not.toHaveBeenCalled();expect(f.map.getLayer).toHaveBeenCalledTimes(1);
  });
  it('keeps old-renderer cleanup separate from the replacement renderer',()=>{
    const old=fixture(),replacement=fixture(),detachOld=old.attach();old.removeStyle();
    const detachNew=replacement.attach();detachOld();
    expect(replacement.map.off).not.toHaveBeenCalled();
    expect(replacement.map.on).toHaveBeenCalledTimes(3);
    detachNew();expect(replacement.map.off).toHaveBeenCalledTimes(3);
  });
});
