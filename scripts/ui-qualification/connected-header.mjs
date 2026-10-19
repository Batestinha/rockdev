import assert from 'node:assert/strict';

export function httpCompletionBarrier(){
  const pending=new Map(),recent=[];let sequence=0,changed=0;
  const observe=(path,response)=>{
    if(!(path.startsWith('/api/')||path.startsWith('/platform-api/'))||path.endsWith('/events'))return;
    const id=++sequence;pending.set(id,path);changed=Date.now();
    recent.push({path,at:changed});if(recent.length>12)recent.shift();
    const finished=()=>{if(pending.delete(id))changed=Date.now();};
    response.once('finish',finished);response.once('close',finished);
  };
  const settle=async page=>{
    if(process.env.ROCKDEV_BROWSER_HEADED==='1')await page.bringToFront();
    const deadline=Date.now()+12000;
    for(;;){
      if(!pending.size&&Date.now()-changed>=500){
        await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
        if(!pending.size&&Date.now()-changed>=500)return;
      }
      assert(Date.now()<deadline,'Background HTTP did not settle: '+JSON.stringify({pending:[...pending.values()],quietForMilliseconds:Date.now()-changed,recent}));
      await new Promise(resolve=>setTimeout(resolve,100));
    }
  };
  return {observe,settle};
}

export async function waitForConnectedWorkspace(page){
  await page.waitForFunction(()=>{
    const paths=['/api/health/live','/api/v6/rockdev/map-catalog','/api/v5/rockdev/workspace-bootstrap'];
    const resources=performance.getEntriesByType('resource');
    const received=paths.every(path=>resources.some(entry=>new URL(entry.name).pathname===path&&entry.decodedBodySize>0));
    const offline=/Connection required for live Rockdev actions|É necessária ligação para ações RockDev em tempo real/u.test(document.body.innerText);
    const refreshing=document.querySelector('button[aria-label="Refresh locations"],button[aria-label="Atualizar locais"]')?.classList.contains('ant-btn-loading');
    return received&&!offline&&!refreshing;
  },null,{timeout:30000});
  await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
}

export async function qualifyCompactHeader(page,options){
  if(options.width>800&&!(options.width<=1000&&options.height<=500))return {compact:false};
  const geometry=await page.evaluate(()=>{
    const header=document.querySelector('.app-shell-header').getBoundingClientRect();
    const controls=[...document.querySelectorAll('.workspace-bottom-navigation button,.workspace-mobile-navigation > button,.app-shell-account-trigger')]
      .map(element=>{const r=element.getBoundingClientRect(),owner=(element.closest('.workspace-bottom-navigation')??document.querySelector('.app-shell-header')).getBoundingClientRect();return {owner:{x:owner.x,y:owner.y,width:owner.width,height:owner.height},label:element.getAttribute('aria-label')??element.textContent.trim(),
        x:r.x,y:r.y,width:r.width,height:r.height,hit:element.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2))};})
      .filter(r=>r.width>0&&r.height>0);
    return {header:{x:header.x,y:header.y,width:header.width,height:header.height},controls};
  });
  assert(geometry.controls.length>=4,'View, search and account controls must be present');
  for(const control of geometry.controls){
    assert(control.width>=44&&control.height>=44,`${control.label} must retain a 44px touch target`);
    assert(control.hit,`${control.label} must receive input at its centre`);
    assert(control.x>=control.owner.x&&control.x+control.width<=control.owner.x+control.owner.width+.5&&control.y>=control.owner.y&&control.y+control.height<=control.owner.y+control.owner.height+.5,
      `${control.label} must fit inside its navigation surface`);
  }
  for(let a=0;a<geometry.controls.length;a++)for(let b=a+1;b<geometry.controls.length;b++){
    const x=geometry.controls[a],y=geometry.controls[b];
    const horizontal=Math.min(x.x+x.width,y.x+y.width)-Math.max(x.x,y.x);
    const vertical=Math.min(x.y+x.height,y.y+y.height)-Math.max(x.y,y.y);
    assert(horizontal<=.5||vertical<=.5,`${x.label} overlaps ${y.label}`);
  }
  const activate=locator=>options.width<600?locator.tap():locator.click();
  const labels=page.locator('.workspace-mobile-view-switch .ant-segmented-item-label');
  await activate(labels.filter({hasText:/^(List|Lista)$/u}));
  await page.locator('.place-inventory').waitFor({state:'visible'});
  await activate(labels.filter({hasText:/^(Map|Mapa)$/u}));
  await page.locator('.site-map').waitFor({state:'visible'});
  return {compact:true,...geometry,nativeViewSwitch:true};
}
