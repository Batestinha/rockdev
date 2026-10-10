import assert from 'node:assert/strict';
import sharp from 'sharp';
import {googleMapFrame,googleNativeView} from '../tests/google-map-navigation.mjs';
import {assertCreditGeometry,workspaceCreditGeometry} from '../tests/browser-map-credits.mjs';

export async function googleLiveCredits(page){
  const dataCredits=assertCreditGeometry(await workspaceCreditGeometry(page));
  const frame=await googleMapFrame(page),native=await frame.evaluate(()=>window.__rockdevGoogleLive.credits());
  const box=await page.locator('[data-map-renderer="google-maps"] iframe').boundingBox();assert(box);
  const application=await page.evaluate(()=>{
    const rect=selector=>document.querySelector(selector).getBoundingClientRect().toJSON();
    return {footer:rect('.map-unified-attribution'),legend:rect('.rockdev-map-legend'),width:innerWidth,height:innerHeight};
  });
  const credits=native.credits.map(credit=>({...credit,rect:{left:credit.rect.left+box.x,right:credit.rect.right+box.x,
    top:credit.rect.top+box.y,bottom:credit.rect.bottom+box.y,width:credit.rect.width,height:credit.rect.height}}));
  assert(credits.some(credit=>/Google/i.test(credit.text+' '+credit.alt)),'Native Google logo or credit must be visibly rendered');
  assert(credits.some(credit=>credit.terms),'Native terms link must remain available');
  const overlaps=(a,b)=>Math.min(a.right,b.right)>Math.max(a.left,b.left)&&Math.min(a.bottom,b.bottom)>Math.max(a.top,b.top);
  for(const credit of credits){
    assert(credit.loaded,'Native attribution image must be loaded');
    assert(credit.rect.left>=-1&&credit.rect.right<=application.width+1&&credit.rect.top>=0&&credit.rect.bottom<=application.height+1);
    assert(!overlaps(credit.rect,application.footer)&&!overlaps(credit.rect,application.legend)&&
      (!dataCredits.fabRect||!overlaps(credit.rect,dataCredits.fabRect)),'Native provider attribution must not be covered');
  }
  assert(application.footer.bottom<=application.height+1&&application.legend.bottom+4<=application.footer.top);
  return {nativeCredits:credits,application,dataCredits,insideNativeViewport:true};
}

// A transient screenshot sample, never a tile cache. The region excludes the
// right-side controls and bottom credits; raw provider pixels are not retained.
export async function googleVisibleMapPixels(page){
  const map=(await googleMapFrame(page)).locator('gmp-map-3d'),box=await map.boundingBox();assert(box);
  assert(box.width>=150&&box.height>=150,'A useful native map viewport is required');
  const clip={x:Math.round(box.x+box.width*.1),y:Math.round(box.y+box.height*.3),
    width:Math.round(Math.min(box.width*.25,200)),height:Math.round(Math.min(box.height*.35,180))};
  const screenshot=await page.screenshot({clip}),pixels=await sharp(screenshot).removeAlpha().raw().toBuffer();
  let mean=0;for(const value of pixels)mean+=value;mean/=pixels.length;
  let variance=0;for(const value of pixels)variance+=(value-mean)**2;variance/=pixels.length;
  const colours=new Set();for(let i=0;i<pixels.length;i+=3)colours.add((pixels[i]>>3)*1024+(pixels[i+1]>>3)*32+(pixels[i+2]>>3));
  assert(colours.size>=24&&variance>=30,'A blank/untextured canvas cannot qualify as photorealistic imagery');
  return {clip,quantizedColours:colours.size,variance,view:await googleNativeView(page)};
}

export function safeGoogleError(error){
  return String(error?.message??error).split('\n')[0]
    .replace(/https?:\/\/[^\s)"']+/gu,'[URL]').replace(/\beyJ[\w.-]+/gu,'[private]')
    .replace(/\bAIza[\w-]+/gu,'[private]').slice(0,300);
}

export async function liveMapLibrePixels(page){
  return page.evaluate(()=>{
    const map=window.__retentionNative?.maplibre;if(!map)throw Error('Native fallback map required');
    return new Promise((resolve,reject)=>{
      const timer=setTimeout(()=>{map.off('render',sample);reject(Error('No native fallback render'));},5000);
      const sample=()=>{
        clearTimeout(timer);map.off('render',sample);const canvas=map.getCanvas(),gl=canvas.getContext('webgl2'),pixels=[];
        if(!gl){reject(Error('Native WebGL2 fallback required'));return;}
        for(const [x,y] of [[.2,.4],[.3,.4],[.2,.6],[.3,.6]]){
          const patch=new Uint8Array(8*8*4);gl.readPixels(Math.floor(canvas.width*x),Math.floor(canvas.height*y),8,8,gl.RGBA,gl.UNSIGNED_BYTE,patch);pixels.push(...patch);
        }
        resolve(pixels);
      };
      map.on('render',sample);map.triggerRepaint();
    });
  });
}
