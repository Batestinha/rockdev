import assert from 'node:assert/strict';

export async function runExplorationChecks({cdp,evaluate,click,record,eventually,delay,fixtureRole,exploration,base,entry,tapSelector}){
  const target=exploration.target,reads=()=>exploration.requests.filter(r=>r.path.endsWith('/browse')).length;
  for(const [width,height,language,theme] of [[1440,900,'en','light'],[390,844,'pt','dark']]){
    const previousOrigin=await evaluate('performance.timeOrigin');
    const phone=width<600,prefix=`exploration-${fixtureRole}-${width}`;
    await cdp('Emulation.setDeviceMetricsOverride',{width,height,deviceScaleFactor:1,mobile:phone});
    await cdp('Emulation.setTouchEmulationEnabled',{enabled:phone,...(phone?{maxTouchPoints:1}:{})});
    await evaluate(`(()=>{const value=JSON.stringify({version:1,language:${JSON.stringify(language)},theme:${JSON.stringify(theme)}});localStorage.setItem('topomare-ui-preferences-v1',value);document.cookie='topomare-ui-preferences-v1='+encodeURIComponent(value)+'; Path=/';})()`);
    const url=`${base}/${entry}?${phone?'phone&':''}view=browse&mode=flat&sort=grade&q=Fixture&kind=BOULDER&map=-9.09066,38.44043,17,0`;
    await cdp('Page.navigate',{url});
    await eventually(()=>evaluate(`performance.timeOrigin!==${previousOrigin}&&document.documentElement.lang===${JSON.stringify(language==='pt'?'pt-PT':'en')}&&document.querySelector('.rockexplorer-list-surface:not([hidden])')?.innerText.includes('Fixture boulder 01')`));
    const activate=async selector=>{
      if(!phone)return click(selector);
      return tapSelector(selector);
    };
    const named=async(text,selector='button')=>{
      await eventually(()=>evaluate(`(()=>{document.querySelector('[data-exploration-action]')?.removeAttribute('data-exploration-action');
        const e=[...document.querySelectorAll(${JSON.stringify(selector)})].find(e=>(e.textContent.trim()===${JSON.stringify(text)}||e.getAttribute('aria-label')===${JSON.stringify(text)})&&e.getClientRects().length&&!e.disabled);
        if(!e)return false;e.dataset.explorationAction='true';return true;})()`));
      await activate('[data-exploration-action]');
    };
    const back=language==='pt'?'Voltar à lista':'Back to list';
    const switchView=async view=>{
      if(phone)await named(view==='map'?'Mapa':'Lista','.explorer-mobile-navigation .rockexplorer-views-nav button');
      else await named(view==='map'?'Map':'List','[data-explorer-toolbar] .rockexplorer-views-nav button');
      await eventually(()=>evaluate(`new URLSearchParams(location.search).get('view')===${JSON.stringify(view)}`));
    };
    const row=phone?`.explorer-inventory-mobile-card[data-node-id="place:${target.placeId}"]`:`.explorer-inventory-desktop-table tr[data-node-id="place:${target.placeId}"]`;
    const count=()=>evaluate(phone?"document.querySelectorAll('.explorer-inventory-mobile-card').length":"document.querySelectorAll('.explorer-inventory-desktop-table tbody tr[data-node-id]').length");
    const search='.rockexplorer-toolbar input[maxlength="240"]';

    await activate(search);
    await cdp('Input.insertText',{text:' boulder'});
    await eventually(()=>evaluate("new URLSearchParams(location.search).get('q')==='Fixture boulder'"));
    assert.equal(await evaluate("new URLSearchParams(location.search).get('view')"),'browse','Searching List must retain the list view');

    await eventually(async()=>await count()===18);
    await named(phone?'Carregar mais resultados':'Load more results');
    await eventually(async()=>await count()===36);
    await evaluate("window.__explorationList=document.querySelector('.rockexplorer-list-surface');undefined");
    await activate(row+' button[data-variant=link]');
    await eventually(()=>evaluate(`document.querySelector('.explorer-detail-panel:not([hidden])')?.getAttribute('aria-label')===${JSON.stringify(target.name)}`));
    assert(await evaluate(`document.querySelector(${JSON.stringify(row)})?.getAttribute(${JSON.stringify(phone?'data-selected':'aria-selected')})==='true'`));
    assert(await evaluate(`document.querySelector('.explorer-detail-panel:not([hidden]) .explorer-panel-back').textContent===${JSON.stringify(back)}`));
    await record(prefix+'-search-paging-selection',true);
    const beforeEdit=reads();
    const trigger='.explorer-detail-panel:not([hidden]) .rockexplorer-record-actions [aria-haspopup='+(phone?'dialog':'menu')+']';
    const menu=phone?'[data-ui=drawer][data-open] [role=menu]':'[data-ui=dropdown]:not([hidden])';
    const item=menu+' [data-ui=dropdown-item]';
    await activate(trigger);
    await eventually(()=>evaluate(`!!document.querySelector(${JSON.stringify(item)})`));
    if(fixtureRole==='viewer'){
      assert(await evaluate(`document.querySelector(${JSON.stringify(item)}).matches(':disabled,[aria-disabled=true]')`));
      await activate(phone?'[data-ui=drawer][data-open] [data-ui=drawer-close] button':trigger);
      assert(!exploration.requests.some(r=>r.method==='PATCH'),'Viewer must not send name writes');
    }else{
      await activate(item+':first-child');
      const input='[data-ui=modal]:not([style*="display: none"]) input[maxlength="240"]';
      await eventually(()=>evaluate(`!!document.querySelector(${JSON.stringify(input)})&&!document.querySelector(${JSON.stringify(input)}).disabled`));
      // The dialog can still be animating in when first tapped; tap again until the field takes focus.
      await eventually(async()=>{if(await evaluate(`document.activeElement===document.querySelector(${JSON.stringify(input)})`))return true;
        await activate(input);return evaluate(`document.activeElement===document.querySelector(${JSON.stringify(input)})`);});
      await cdp('Input.dispatchKeyEvent',{type:'keyDown',key:'a',code:'KeyA',windowsVirtualKeyCode:65,modifiers:2});
      await cdp('Input.dispatchKeyEvent',{type:'keyUp',key:'a',code:'KeyA',windowsVirtualKeyCode:65,modifiers:2});
      const name=`Fixture boulder 36 ${width}`;
      await cdp('Input.insertText',{text:name});
      await eventually(()=>exploration.requests.some(r=>r.method==='PATCH'&&r.body?.value===name));
      await eventually(async()=>await count()===36&&reads()>=beforeEdit+2&&await evaluate(`document.querySelector(${JSON.stringify(row)})?.textContent.includes(${JSON.stringify(name)})`));
      await activate('[data-ui=modal] [data-ui=modal-footer] button:last-child');
      await eventually(()=>evaluate("!document.querySelector('[data-ui=modal] input[maxlength=\"240\"]')"));
      assert.equal(target.name,name);
    }
    await record(prefix+'-permissions-and-edit-keeps-loaded-pages',true);
    const beforeSwitch=reads(),scroll=await evaluate("document.querySelector('.rockexplorer-list-surface-body').scrollTop");
    await switchView('map');await eventually(()=>evaluate("!!document.querySelector('canvas.maplibregl-canvas')"));
    assert(await evaluate("document.querySelector('.rockexplorer-list-surface')===window.__explorationList&&document.querySelector('.rockexplorer-list-surface').hidden"));
    await switchView('browse');await eventually(async()=>await count()===36);
    assert.equal(reads(),beforeSwitch,'View switching must reuse loaded pages');
    assert(Math.abs(await evaluate("document.querySelector('.rockexplorer-list-surface-body').scrollTop")-scroll)<3,'View switching moved the list');
    await named(back,'.explorer-detail-panel:not([hidden]) button');
    await eventually(()=>evaluate("document.querySelector('#workspace-context').hidden"));
    assert(await evaluate("document.activeElement.closest('.rockexplorer-list-surface')!==null"),'Return must restore keyboard focus to the retained list');
    // Locate is a deliberate view change. Its Back action retains the list as
    // the origin even after an actual browser Back/Forward or a map URL update.
    await named(phone?'Mostrar no mapa':'Show on map',row+' button');
    await eventually(()=>evaluate("new URLSearchParams(location.search).get('view')==='map'&&!!document.querySelector('canvas.maplibregl-canvas')"));
    await named(back,'.explorer-detail-panel:not([hidden]) button');
    await eventually(()=>evaluate("new URLSearchParams(location.search).get('view')==='browse'&&!new URLSearchParams(location.search).has('place')"));
    const historyLength=await evaluate('history.length');
    await evaluate('history.back()');
    await eventually(()=>evaluate(`new URLSearchParams(location.search).get('place')===${JSON.stringify(target.placeId)}&&new URLSearchParams(location.search).get('view')==='map'`));
    await eventually(()=>evaluate(`document.querySelector('.explorer-detail-panel:not([hidden]) .explorer-panel-back')?.textContent===${JSON.stringify(back)}`));
    await evaluate('history.forward()');
    await eventually(()=>evaluate("new URLSearchParams(location.search).get('view')==='browse'&&!new URLSearchParams(location.search).has('place')"));
    assert.equal(await evaluate('history.length'),historyLength,'Back/Forward must not create new navigation entries');
    assert.equal(await count(),36);assert.equal(reads(),beforeSwitch);
    await record(prefix+'-map-list-focus-and-browser-history',true);
    const origin=await evaluate('performance.timeOrigin');await cdp('Page.reload',{ignoreCache:true});
    await eventually(()=>evaluate(`performance.timeOrigin!==${origin}&&document.querySelector('.rockexplorer-list-surface:not([hidden])')?.innerText.includes('Fixture boulder 01')`));
    assert.deepEqual(await evaluate("(()=>{const q=new URLSearchParams(location.search);return [q.get('q'),q.get('kind'),q.get('mode'),q.get('sort'),q.get('view')];})()"),['Fixture boulder','BOULDER','flat','grade','browse']);
    assert.equal(await evaluate(`document.querySelector(${JSON.stringify(search)}).value`),'Fixture boulder');
    assert(await evaluate('document.documentElement.scrollWidth<=innerWidth'),'Exploration must fit the viewport');
    await record(prefix+'-reload-retains-criteria',true);
  }
}
