// Visual audit of the real Workspace in Portuguese: screenshots of each main state plus automatic
// detection of duplicated, overlapping, covered and clipped controls. Synthetic API boundary only.
import {writeFile,mkdir} from 'node:fs/promises';
import {join} from 'node:path';

// Runs in the page: every visible, outermost interactive control with its geometry and problems.
const inspect=`(()=>{
  const shown=e=>{const r=e.getBoundingClientRect(),s=getComputedStyle(e);
    return r.width>1&&r.height>1&&s.visibility!=='hidden'&&s.display!=='none'&&Number(s.opacity)>0.05&&!e.closest('[hidden],[aria-hidden=true],[data-ui=tooltip],.sr-only,[inert]');};
  const label=e=>(e.getAttribute('aria-label')||e.innerText||e.getAttribute('title')||e.getAttribute('placeholder')||e.value||'').trim().replace(/\\s+/g,' ').slice(0,90);
  const all=[...document.querySelectorAll('button,a[href],[role=button],[role=tab],[role=menuitem],[role=switch],input:not([type=hidden]):not([type=radio]):not([type=checkbox]),select,summary,[data-ui=select],[role=radio],[data-ui=checkbox],[data-ui=radio-button],.maplibregl-ctrl button')].filter(shown);
  // Content of a closed <details> keeps layout but is neither painted nor focusable.
  const collapsed=e=>{const d=e.closest('details:not([open])');return !!d&&e.closest('summary')?.parentElement!==d;};
  const controls=all.filter(e=>!collapsed(e)&&!all.some(o=>o!==e&&o.contains(e)));
  // The part of a control its scrolling/clipping ancestors leave visible.
  const visibleRect=e=>{let [l,t,r,b]=(({left,top,right,bottom})=>[left,top,right,bottom])(e.getBoundingClientRect());
    for(let n=e.parentElement;n&&n!==document.documentElement;n=n.parentElement){const s=getComputedStyle(n);
      if(s.overflowX!=='visible'||s.overflowY!=='visible'){const c=n.getBoundingClientRect();l=Math.max(l,c.left);t=Math.max(t,c.top);r=Math.min(r,c.right);b=Math.min(b,c.bottom);}}
    return {left:l,top:t,width:Math.max(0,r-l),height:Math.max(0,b-t),right:r,bottom:b};};
  const path=e=>{const parts=[];for(let n=e;n&&n!==document.body&&parts.length<4;n=n.parentElement)parts.unshift(n.tagName.toLowerCase()+(n.id?'#'+n.id:'')+(typeof n.className==='string'&&n.className?'.'+n.className.trim().split(/\\s+/).filter(c=>!c.startsWith('css-')).slice(0,2).join('.'):''));return parts.join(' > ');};
  const scrollable=n=>{const s=getComputedStyle(n);return /(auto|scroll)/.test(s.overflowY+s.overflowX)&&(n.scrollHeight>n.clientHeight+1||n.scrollWidth>n.clientWidth+1);};
  const rows=controls.map(e=>{const full=e.getBoundingClientRect(),r=visibleRect(e);const problems=[];
    const visibleShare=r.width*r.height/Math.max(1,full.width*full.height);
    if(visibleShare>0.3&&(full.left<-1||full.right>innerWidth+1)&&!e.closest('[data-ui=segmented],[class*=scroll]'))problems.push('beyond-viewport-x');
    let clipper=null;for(let n=e.parentElement;n&&n!==document.documentElement;n=n.parentElement){const s=getComputedStyle(n);
      if(/(hidden|clip)/.test(s.overflowX+s.overflowY)&&!scrollable(n)){const c=n.getBoundingClientRect();
        const w=Math.max(0,Math.min(full.right,c.right)-Math.max(full.left,c.left)),h=Math.max(0,Math.min(full.bottom,c.bottom)-Math.max(full.top,c.top));
        if(w*h<full.width*full.height*0.9&&w*h>0){clipper=path(n);break;}}}
    if(clipper)problems.push('clipped-by '+clipper);
    const inView=visibleShare>0.3&&r.bottom>0&&r.top<innerHeight&&r.right>0&&r.left<innerWidth;
    if(inView){const pts=[[.5,.5],[.15,.5],[.85,.5]].map(([fx,fy])=>[r.left+r.width*fx,r.top+r.height*fy]).filter(([x,y])=>x>=0&&y>=0&&x<innerWidth&&y<innerHeight);
      const covers=pts.map(([x,y])=>document.elementFromPoint(x,y)).filter(t=>t&&!e.contains(t)&&!t.contains(e));
      if(covers.length)problems.push('covered-by '+[...new Set(covers.map(path))].join(' | '));}
    return {label:label(e),tag:e.tagName.toLowerCase(),path:path(e),rect:[Math.round(r.left),Math.round(r.top),Math.round(r.width),Math.round(r.height)],inView,problems};});
  const named=rows.filter(r=>r.inView&&r.label);const groups={};
  for(const r of named)(groups[r.label.toLowerCase()]??=[]).push(r.path);
  const duplicates=Object.entries(groups).filter(([,v])=>v.length>1).map(([label,paths])=>({label,count:paths.length,paths:[...new Set(paths)]}));
  const overlaps=[];const vis=rows.filter(r=>r.inView);
  for(let i=0;i<vis.length;i++)for(let j=i+1;j<vis.length;j++){const [a,b]=[vis[i].rect,vis[j].rect];
    const w=Math.min(a[0]+a[2],b[0]+b[2])-Math.max(a[0],b[0]),h=Math.min(a[1]+a[3],b[1]+b[3])-Math.max(a[1],b[1]);
    if(w>2&&h>2&&w*h>0.15*Math.min(a[2]*a[3],b[2]*b[3]))overlaps.push([vis[i].label||vis[i].path,vis[j].label||vis[j].path]);}
  return {viewport:[innerWidth,innerHeight],pageWidth:document.documentElement.scrollWidth,
    problems:rows.filter(r=>r.problems.length&&r.inView),duplicates,overlaps,controls:rows.filter(r=>r.inView).map(r=>r.label||r.path)};
})()`;

export async function runWorkspaceUiAudit({cdp,evaluate,eventually,delay,runtime,tapPoint,query='?phone&'}){
  const out=join(runtime,'audit');await mkdir(out,{recursive:true});
  const report=[];
  const snap=async(name)=>{await delay(900);
    const shot=await cdp('Page.captureScreenshot',{format:'png'});await writeFile(join(out,name+'.png'),Buffer.from(shot.data,'base64'));
    const data=await evaluate(inspect);report.push({state:name,...data});console.log(JSON.stringify({state:name,problems:data.problems.length,duplicates:data.duplicates.length,overlaps:data.overlaps.length}));};
  // Click the first visible control whose accessible text matches; returns false when absent.
  const press=async(pattern,scope='body')=>evaluate(`(()=>{const re=new RegExp(${JSON.stringify(pattern)},'i');
    const e=[...document.querySelector(${JSON.stringify(scope)})?.querySelectorAll('button,[role=button],[role=tab],summary,[role=radio],a[href],[role=menuitem]')??[]]
      .find(e=>e.getClientRects().length&&re.test((e.getAttribute('aria-label')||e.innerText||'').trim()));if(!e)return false;e.click();return true;})()`);
  const step=async(name,actions)=>{try{for(const a of actions){const ok=await a();if(ok===false)throw Error('control not found');}await snap(name);}
    catch(error){report.push({state:name,unreachable:String(error)});console.log(JSON.stringify({state:name,unreachable:String(error)}));}};
  const reset=async(query='')=>{await evaluate(`location.href=location.pathname+${JSON.stringify(query)}`);await delay(1500);
    await eventually(()=>evaluate("!!document.querySelector('.rockdev-map-legend > summary')"));await delay(1200);};
  const sizes=[['phone',412,915,true],['phone-320',320,700,true],['desktop',1400,950,false]];
  const only=process.env.ROCKDEV_UI_AUDIT_DEVICES?.split(',');
  for(const [device,width,height,mobile] of sizes.filter(([device])=>!only||only.includes(device))){
    await cdp('Emulation.setDeviceMetricsOverride',{width,height,deviceScaleFactor:1,mobile});
    await cdp('Emulation.setTouchEmulationEnabled',{enabled:mobile,maxTouchPoints:mobile?5:1});
    const base=`${query}map=-9.09066,38.44043,13,0`;
    await reset(base);
    await step(`${device}-01-map`,[]);
    report.push({state:`${device}-layout`,boxes:await evaluate(`[...['[data-ui=layout]','.app-shell-content','.rockdev-map-workspace','.rockdev-results','.rockdev-results > div','.rockdev-map-frame','[data-map-renderer=maplibre]','.site-map-surface','.site-map','.maplibregl-canvas','.workspace-task-rail','.workspace-top-bar','#workspace-context']].map(sel=>{
      const e=document.querySelector(sel);if(!e)return {sel,missing:true};const r=e.getBoundingClientRect(),c=getComputedStyle(e);
      return {sel,rect:[r.left,r.top,r.width,r.height].map(Math.round),position:c.position,display:c.display,height:c.height,offsetParent:e.offsetParent?.className?.toString().slice(0,60)??null,hidden:e.hidden};})`)});
    await step(`${device}-02-measure`,[()=>press('^Medir distância$','.map-toolbar')]);
    await reset(base);
    await step(`${device}-03-route`,[()=>press('^Itinerário$','.map-toolbar')]);
    await reset(base);
    await step(`${device}-04-legend`,[()=>evaluate("(()=>{const s=document.querySelector('.rockdev-map-legend > summary');s.click();return true;})()")]);
    await reset(base);
    await step(`${device}-04b-key`,[()=>evaluate("(()=>{const s=document.querySelector('.rockdev-map-key > summary');if(!s)return false;s.click();return true;})()")]);
    await evaluate("(()=>{const d=document.querySelector('.rockdev-map-key');if(d?.open)d.querySelector('summary').click();return true;})()");
    await reset(base);
    await step(`${device}-05-list`,[()=>press('^Lista$')]);
    await step(`${device}-06-filters`,[()=>press('^Filtros$')]);
    await reset(base);
    await step(`${device}-07-place`,[()=>press('^Lista$'),async()=>{await delay(800);return evaluate(`(()=>{const e=[...document.querySelectorAll('[role=treeitem] > div a,[role=treeitem] button a,.browse-result a,[data-ui=list-item] a, [role=treeitem] button button')].find(e=>e.getClientRects().length);if(!e)return false;e.click();return true;})()`);}]);
    for(const [index,dest] of [['08','work'],['09','paths'],['10','discovery'],['11','offline'],['11b','osm']]){
      await reset(base);
      await step(`${device}-${index}-${dest}`,[()=>evaluate(`(()=>{const e=[...document.querySelectorAll('[data-destination=${dest}]')].find(e=>e.getClientRects().length);if(!e)return false;e.click();return true;})()`)]);
      if(!mobile&&index==='08'){await reset(base);await step(`${device}-08b-menu`,[()=>evaluate("(()=>{const b=document.querySelector('.workspace-menu-toggle');if(!b)return false;b.click();return true;})()")]);}
    }
    await reset(base);
    await step(`${device}-12-add`,[async()=>{await evaluate("document.querySelector('.workspace-menu-toggle[aria-expanded=false],.workspace-mobile-menu-toggle[aria-expanded=false]')?.click()");await delay(300);return true;},()=>evaluate(`(()=>{const e=[...document.querySelectorAll('.workspace-rail-add button')].find(e=>e.getClientRects().length);if(!e)return false;e.click();return true;})()`)]);
    await reset(base);
    await step(`${device}-13-account`,[()=>press('^(Mais|Conta|More|Account)','.app-shell-header')]);
    await reset(base);
    await step(`${device}-14-search`,[()=>evaluate(`(()=>{const b=[...document.querySelectorAll('button')].find(b=>/Pesquisar|Search/i.test(b.getAttribute('aria-label')||'')&&b.getClientRects().length);b?.click();return true;})()`),
      async()=>{await delay(400);return evaluate(`(()=>{const i=document.querySelector('.rockdev-command-bar input');if(!i)return false;i.focus();return true;})()`);}]);
  }
  await writeFile(join(out,'audit.json'),JSON.stringify(report,null,2)+'\n');
  return report;
}
