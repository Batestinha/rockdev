import {readFile} from 'node:fs/promises';
import {afterEach,beforeAll,describe,expect,it,vi} from 'vitest';
import * as core from '@stadiamaps/ferrostar/ferrostar_bg.js';
import {RockdevNavigationController,type NavigationProvider} from '../src/navigation-controller.js';
let bytes:Uint8Array;
beforeAll(async()=>{
  const {instance}=await WebAssembly.instantiate(await readFile(new URL('../../../node_modules/@stadiamaps/ferrostar/ferrostar_bg.wasm',import.meta.url)),{'./ferrostar_bg.js':core});
  core.__wbg_set_wasm(instance.exports);(instance.exports.__wbindgen_start as ()=>void)();
  bytes=new Uint8Array(await readFile(new URL('./fixtures/navigation/valhalla-osrm.json',import.meta.url)));
});
afterEach(()=>{vi.unstubAllGlobals();vi.restoreAllMocks();});
describe('Ferrostar foreground navigation',()=>{
  it('parses real Valhalla instructions and releases location and provider resources',async()=>{
    vi.stubGlobal('document',{visibilityState:'visible'});
    let callback:PositionCallback|undefined;const clear=vi.fn();
    const geo={watchPosition:vi.fn((fn:PositionCallback)=>{callback=fn;return 7;}),clearWatch:clear} as unknown as Geolocation;
    const provider:NavigationProvider={route:async()=>bytes,stop:vi.fn()};
    const controller=new RockdevNavigationController(provider,()=>{},geo,async()=>core);
    await controller.preview({origin:[-93.2,44.9],destination:[-93.3,45],mode:'walking',language:'en-US'});
    expect(controller.state.phase).toBe('PREVIEW');expect(controller.state.route!.steps.length).toBeGreaterThan(2);
    controller.start();controller.start();expect(geo.watchPosition).toHaveBeenCalledTimes(1);
    const point=controller.state.route!.geometry[0]!;
    callback!({coords:{longitude:point.lng,latitude:point.lat,accuracy:5},timestamp:Date.now()} as GeolocationPosition);
    expect(controller.state.progress?.distanceRemaining).toBeGreaterThan(0);
    expect(controller.state.instruction).toBeTruthy();
    controller.stop();expect(clear).toHaveBeenCalledWith(7);expect(controller.state.phase).toBe('IDLE');expect(provider.stop).toHaveBeenCalled();
  });
  it('keeps approximate fixes visible, pauses guidance, and resumes progress with a fresh accurate fix',async()=>{
    vi.stubGlobal('document',{visibilityState:'visible'});
    let callback!:PositionCallback;
    const geo={watchPosition:(fn:PositionCallback)=>{callback=fn;return 11;},clearWatch:vi.fn()} as unknown as Geolocation;
    const provider={route:vi.fn(async()=>bytes),stop:vi.fn()};
    const controller=new RockdevNavigationController(provider,()=>{},geo,async()=>core);
    await controller.preview({origin:[24.7,59.4],destination:[24.73,59.45],mode:'walking',language:'en-US'});
    const geometry=controller.state.route!.geometry,first=geometry[0]!,next=geometry[10]!,last=geometry.at(-1)!;
    const fix=(point:typeof first,accuracy:number,timestamp=Date.now())=>callback({coords:{longitude:point.lng,latitude:point.lat,accuracy},timestamp} as GeolocationPosition);
    controller.start();
    fix(first,1200);
    expect(controller.state.position).toEqual([first.lng,first.lat]);
    expect(controller.state.horizontalAccuracy).toBe(1200);
    expect(controller.state.locationStatus).toBe('APPROXIMATE');
    expect(controller.state.progress).toBeUndefined();expect(controller.state.error).toMatch(/accuracy is low/);
    fix(first,5);const initialProgress=controller.state.progress!;
    expect(initialProgress.distanceRemaining).toBeGreaterThan(0);expect(controller.state.locationStatus).toBe('TRACKING');
    expect(controller.state.error).toBeUndefined();
    fix(last,1200);
    expect(controller.state.position).toEqual([last.lng,last.lat]);
    expect(controller.state.progress).toEqual(initialProgress);expect(controller.state.phase).toBe('NAVIGATING');
    expect(geo.clearWatch).not.toHaveBeenCalled();expect(provider.route).toHaveBeenCalledOnce();
    fix(first,5,Date.now()-31_000);
    expect(controller.state.position).toEqual([last.lng,last.lat]);expect(controller.state.locationStatus).toBe('WAITING');
    controller.follow(false);fix(next,5);
    expect(controller.state.position).toEqual([next.lng,next.lat]);expect(controller.state.follow).toBe(false);
    expect(controller.state.progress!.distanceRemaining).toBeLessThan(initialProgress.distanceRemaining);
    expect(controller.state.locationStatus).toBe('TRACKING');expect(controller.state.error).toBeUndefined();
    controller.follow(true);expect(controller.state.follow).toBe(true);controller.stop();
    expect(geo.clearWatch).toHaveBeenCalledWith(11);
  });
  it('does not resurrect a route after stop',async()=>{
    vi.stubGlobal('document',{visibilityState:'visible'});
    let resolve!:(value:Uint8Array)=>void;const provider={route:()=>new Promise<Uint8Array>(r=>{resolve=r;}),stop:vi.fn()};
    const controller=new RockdevNavigationController(provider,()=>{},{} as Geolocation,async()=>core);
    const result=controller.preview({origin:[0,0],destination:[1,1],mode:'walking',language:'en-US'});
    controller.stop();resolve(bytes);await result;expect(controller.state).toEqual({phase:'IDLE',pending:false,follow:false});
  });
  it('recovers missed short steps, reaches arrival, and clears the location watch',async()=>{
    vi.stubGlobal('document',{visibilityState:'visible'});
    let callback:PositionCallback|undefined;const clear=vi.fn();
    const geo={watchPosition:(fn:PositionCallback)=>{callback=fn;return 9;},clearWatch:clear} as unknown as Geolocation;
    const controller=new RockdevNavigationController({route:async()=>bytes,stop:vi.fn()},()=>{},geo,async()=>core);
    await controller.preview({origin:[24.7,59.4],destination:[24.73,59.45],mode:'walking',language:'en-US'});
    const geometry=controller.state.route!.geometry;controller.start();
    for(const p of [...geometry,...Array(10).fill(geometry.at(-1))])callback!({coords:{longitude:p.lng,latitude:p.lat,accuracy:5},timestamp:Date.now()} as GeolocationPosition);
    expect(controller.state.phase).toBe('ARRIVED');expect(clear).toHaveBeenCalledOnce();
    expect(controller.state.instruction).toBe('You have arrived');
  });
  it('ignores queued location and permission callbacks from a stopped watch',async()=>{
    vi.stubGlobal('document',{visibilityState:'visible'});
    const watches:{success:PositionCallback;error:PositionErrorCallback}[]=[];
    const geo={watchPosition:(success:PositionCallback,error:PositionErrorCallback)=>{watches.push({success,error});return watches.length;},clearWatch:vi.fn()} as unknown as Geolocation;
    const controller=new RockdevNavigationController({route:async()=>bytes,stop:vi.fn()},()=>{},geo,async()=>core);
    const request={origin:[-93.2,44.9],destination:[-93.3,45],mode:'walking',language:'en-US'} as const;
    await controller.preview({...request,origin:[...request.origin],destination:[...request.destination]});controller.start();
    const point=controller.state.route!.geometry[0]!;
    const fix={coords:{longitude:point.lng,latitude:point.lat,accuracy:5},timestamp:Date.now()} as GeolocationPosition;
    controller.stop();watches[0]!.error({code:1} as GeolocationPositionError);
    expect(controller.state).toEqual({phase:'IDLE',pending:false,follow:false});
    await controller.preview({...request,origin:[...request.origin],destination:[...request.destination]});controller.start();
    watches[0]!.success(fix);watches[0]!.error({code:1} as GeolocationPositionError);
    expect(controller.state.position).toBeUndefined();expect(controller.state.error).toBeUndefined();
    watches[1]!.success(fix);expect(controller.state.position).toEqual([point.lng,point.lat]);controller.stop();
  });
  it.each(['background','resumed','expired'] as const)('waits for a fresh fix when a reroute completes with a %s location',async(condition)=>{
    let visibility!:()=>void;
    const document={visibilityState:'visible',addEventListener:(_name:string,fn:()=>void)=>{visibility=fn;},removeEventListener:vi.fn()};
    vi.stubGlobal('document',document);
    let callback!:PositionCallback,complete!:(value:Uint8Array)=>void;
    const geo={watchPosition:(fn:PositionCallback)=>{callback=fn;return 1;},clearWatch:vi.fn()} as unknown as Geolocation;
    const provider={route:vi.fn().mockResolvedValueOnce(bytes).mockImplementationOnce(()=>new Promise<Uint8Array>(resolve=>{complete=resolve;})),stop:vi.fn()};
    const controller=new RockdevNavigationController(provider,()=>{},geo,async()=>core);
    await controller.preview({origin:[-93.2,44.9],destination:[-93.3,45],mode:'walking',language:'en-US'});controller.start();
    const point=controller.state.route!.geometry[0]!;
    const fix={coords:{longitude:point.lng+.003,latitude:point.lat+.003,accuracy:5},timestamp:Date.now()} as GeolocationPosition;
    for(let i=0;i<4;i++)callback(fix);
    expect(provider.route).toHaveBeenCalledTimes(2);expect(controller.state.pending).toBe(true);
    if(condition==='expired')vi.spyOn(Date,'now').mockReturnValue(Date.now()+60_000);
    else{
      document.visibilityState='hidden';visibility();
      if(condition==='resumed'){document.visibilityState='visible';visibility();}
    }
    complete(bytes);
    await vi.waitFor(()=>expect(controller.state.pending).toBe(false));
    expect(controller.state.error).toMatch(condition==='background'?/background/:/fresh/);
    document.visibilityState='visible';visibility();expect(controller.state.error).toMatch(/fresh/);
    callback({...fix,coords:{...fix.coords,longitude:point.lng,latitude:point.lat},timestamp:Date.now()});
    expect(controller.state.error).toBeUndefined();controller.stop();
  });
});
