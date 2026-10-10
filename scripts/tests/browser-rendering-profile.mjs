import assert from 'node:assert/strict';
import {firefoxGraphics} from './firefox-graphics-probe.mjs';

export function acceptanceRenderingProfile(profile){
  return profile.requested==='hardware'&&profile.headed&&profile.compositor==='hardware'&&profile.webgl==='hardware';
}
export function browserLaunchOptions(name,{software=false,headed=!software,firefoxPort}={}){
  return {headless:!headed,...(name==='chromium'?{
    executablePath:process.env.ROCKDEV_TEST_CHROMIUM??'/home/sidecar/.local/bin/chromium',
    args:['--no-sandbox','--disable-dev-shm-usage',...(software?
      ['--enable-unsafe-swiftshader','--use-gl=angle','--use-angle=swiftshader']:['--enable-gpu','--use-gl=angle','--use-angle=gl'])],
  }:{...(firefoxPort?{args:['--marionette','--remote-allow-system-access'],
      env:{...process.env,MOZ_MARIONETTE_PREF_STATE_ACROSS_RESTARTS:JSON.stringify({'marionette.port':firefoxPort})}}:{}),
    firefoxUserPrefs:{...(software?{'webgl.force-enabled':true,'gfx.webrender.software':true}:{}),
      ...(firefoxPort?{'marionette.port':firefoxPort}:{})}})};
}
export async function inspectBrowserRendering(browser,name,{software=false,headed=!software,firefoxPort}={}){
  const profile={requested:software?'software':'hardware',headed,browser:name,version:browser.version(),compositor:'unverified',webgl:'unverified'};
  const isSoftware=value=>/swiftshader|llvmpipe|softpipe|software|swrast/iu.test(value??'');
  if(name==='chromium'){
    const session=await browser.newBrowserCDPSession();
    try{
      const {gpu}=await session.send('SystemInfo.getInfo');
      const renderer=gpu.auxAttributes?.glRenderer??'';
      profile.renderer=renderer;profile.compositor=gpu.featureStatus?.gpu_compositing==='enabled'?'hardware':'software';
      profile.webgl=renderer&&!isSoftware(renderer)&&gpu.featureStatus?.webgl==='enabled'?'hardware':'software';
    }finally{await session.detach();}
  }else{
    assert(Number.isInteger(firefoxPort),'Firefox graphics diagnostics require our own loopback port');
    // Marionette waits for a real browser window; Playwright launches -silent.
    const page=await browser.newPage();let graphics;
    try{graphics=await firefoxGraphics(firefoxPort);}finally{await page.close();}
    profile.graphics=graphics;
    profile.compositor=graphics.compositor==='WebRender'?'hardware':isSoftware(graphics.compositor)?'software':'unverified';
    profile.webgl=graphics.renderer&&graphics.renderer!=='-'&&!isSoftware(graphics.renderer)&&
      !/blocked|unavailable|failed|error/iu.test(graphics.renderer)?'hardware':'unverified';
  }
  profile.qualified=acceptanceRenderingProfile(profile);return profile;
}
export function requireHardwareAcceptance(profile){assert(acceptanceRenderingProfile(profile),
  'Hardware rendering qualification failed: '+JSON.stringify(profile));}
