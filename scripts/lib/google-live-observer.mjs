// Read-only qualification of the real SDK. Install before it loads. Keep
// closed shadow roots closed; retain references only for browser attribution
// inspection. No provider data, pixels, credentials or mesh bodies are stored.
export function installGoogleLiveObserver(){
  if(window.__rockdevGoogleLive)return;
  const roots=new WeakMap(),originals=[],contexts=new Set();
  let map,enabled=true,draws=0,textures=0,steady=false,firstSteadyEpochMs,createdEpochMs,errorCount=0;
  const attach=Element.prototype.attachShadow;
  Element.prototype.attachShadow=function(options){const root=attach.call(this,options);roots.set(this,root);return root;};
  originals.push(()=>{Element.prototype.attachShadow=attach;});
  const owned=canvas=>{
    for(let element=canvas,depth=0;element&&depth<16;depth++){
      if(element===map||map?.contains(element))return true;
      element=element.getRootNode?.().host;
    }
    return false;
  };
  const bind=()=>{
    const found=document.querySelector('gmp-map-3d');if(!found||map)return;
    map=found;createdEpochMs=performance.timeOrigin+performance.now();observer.disconnect();
    map.addEventListener('gmp-steadychange',event=>{
      steady=event.isSteady===true;
      if(steady)firstSteadyEpochMs??=performance.timeOrigin+performance.now();
    });
    for(const name of ['gmp-error','gmp-map-id-error'])map.addEventListener(name,()=>{errorCount++;});
  };
  const observer=new MutationObserver(bind);observer.observe(document,{subtree:true,childList:true});
  for(const prototype of [window.WebGLRenderingContext?.prototype,window.WebGL2RenderingContext?.prototype]){
    if(!prototype)continue;
    for(const key of ['drawArrays','drawElements','drawArraysInstanced','drawElementsInstanced','texImage2D','texSubImage2D','compressedTexImage2D']){
      if(!Object.hasOwn(prototype,key)||typeof prototype[key]!=='function')continue;
      const original=prototype[key];
      prototype[key]=function(...args){
        const result=original.apply(this,args);
        if(enabled&&map?.isConnected&&owned(this.canvas)){
          if(contexts.size<4)contexts.add(this);
          if(key.startsWith('draw')){
            const count=key==='drawArrays'||key==='drawArraysInstanced'?args[2]:args[1];
            if([this.TRIANGLES,this.TRIANGLE_STRIP,this.TRIANGLE_FAN].includes(args[0])&&count>=3)draws++;
          }else{
            const image=args.at(-1),sourceForm=key==='texImage2D'?args.length===6:key==='texSubImage2D'?args.length===7:false;
            const width=sourceForm?image?.width:args[key==='texSubImage2D'?4:3],
              height=sourceForm?image?.height:args[key==='texSubImage2D'?5:4];
            if(width>=128&&height>=128)textures++;
          }
        }
        return result;
      };
      originals.push(()=>{prototype[key]=original;});
    }
  }
  const nativeCredits=()=>{
    if(!map?.isConnected)throw Error('Native map is not connected');
    const sdkRoot=roots.get(map)??map.shadowRoot;if(!sdkRoot)throw Error('Native SDK attribution DOM is unobservable');
    // Inspect only SDK-owned shadow content, never Rockdev's slotted overlays.
    const mapRect=map.getBoundingClientRect(),nodes=[...sdkRoot.children],credits=[];let visited=0;
    while(nodes.length){
      const node=nodes.pop();if(++visited>10000)throw Error('Native credit inspection exceeded its DOM bound');
      const root=roots.get(node)??node.shadowRoot;if(root)nodes.push(...root.children);
      nodes.push(...node.children);
      const rect=node.getBoundingClientRect(),style=getComputedStyle(node);
      if(rect.width<=0||rect.height<=0||style.display==='none'||style.visibility==='hidden'||Number(style.opacity)===0)continue;
      if(rect.top<mapRect.bottom-120||rect.bottom>mapRect.bottom+1)continue;
      const text=(node.textContent??'').trim(),alt=node.getAttribute('alt')??node.getAttribute('aria-label')??'';
      const link=node.tagName==='A'?node.getAttribute('href')??'':'';
      if((node.children.length===0&&/Google|©|copyright|terms|termos/i.test(text+' '+alt))||
        (/Google/i.test(alt)&&rect.width<=200&&rect.height<=60)||/\/.*(?:terms|copyright)/i.test(link)){
        const image=node.tagName==='IMG';
        credits.push({tag:node.tagName,text:text.slice(0,200),alt:alt.slice(0,100),terms:/terms|termos/i.test(link+' '+text),
          loaded:!image||node.complete&&node.naturalWidth>0,fontSize:parseFloat(style.fontSize),rect:rect.toJSON()});
      }
    }
    return {map:mapRect.toJSON(),credits};
  };
  window.__rockdevGoogleLive={
    snapshot:()=>({native:map?.tagName==='GMP-MAP-3D',sameNative:map===document.querySelector('gmp-map-3d'),
      connected:map?.isConnected===true,createdEpochMs,firstSteadyEpochMs,steady,errorCount,draws,textures,
      contexts:[...contexts].map(gl=>{const debug=gl.getExtension('WEBGL_debug_renderer_info');
        return {width:gl.drawingBufferWidth,height:gl.drawingBufferHeight,
          renderer:debug?gl.getParameter(debug.UNMASKED_RENDERER_WEBGL):gl.getParameter(gl.RENDERER)};})}),
    credits:nativeCredits,
    suspendCounters:()=>{enabled=false;},
    dispose:()=>{enabled=false;observer.disconnect();for(const restore of originals.reverse())restore();delete window.__rockdevGoogleLive;},
  };
  bind();
}
