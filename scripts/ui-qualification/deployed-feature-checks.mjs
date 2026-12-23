// Production App -> registered HTTP routes -> API-role PostGIS. Candidate and
// place responses are real; the cave website and harness Platform/raster are synthetic.
import assert from 'node:assert/strict';
import {createHash,randomInt,randomUUID} from 'node:crypto';
import {readFile,mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {runDiscoveryImport} from '../../services/api/src/rockdev/discovery-import-worker.ts';
import {candidatePipelineSettings,publishCandidateImport,updateCandidatePipeline} from '../../services/api/src/rockdev/candidate-import-service.ts';

export const deployedFeatureSteps=[
  'search-area-create-with-radius',
  'search-area-radius-save-reload-and-replay',
  'search-area-stale-radius-needs-reload',
  'search-area-viewer-cannot-edit',
  'imported-candidates-merge-and-negotiate-contracts',
  'imported-cave-sources-and-registered-photo-route',
  'imported-cave-review-retains-evidence-without-copying-photos',
  'imported-source-failure-keeps-stored-details',
  'imported-area-keeps-outline-and-busted-filter',
  'discovery-source-upload-preview-activate-and-filter',
  'discovery-source-viewer-cannot-administer',
  'list-shows-saved-rows-while-opportunities-are-pending',
];

export async function runDeployedFeatureChecks({page,base,owner,pool,actorId,engine,width,requests,step,navigate,reload,activate,eventual,setRole,holdPlaceDetails,holdCandidateBrowse}) {
  const selected=process.env.UI_QUAL_STEPS?.split(',');
  if(selected&&!deployedFeatureSteps.some(name=>selected.includes(name)))return;
  const request=async(path,body)=>page.evaluate(async({path,body})=>{
    const response=await fetch(path,{...(body?{method:'POST',headers:{'content-type':'application/json','x-topomare-csrf':'synthetic-ui'},body:JSON.stringify(body)}:{})});
    return {status:response.status,body:await response.json()};
  },{path,body});
  const radiusPath='/api/v3/rockdev/place-geometry-previews';
  const radiusField=()=>page.getByRole('spinbutton',{name:'Radius (m)',exact:true});
  const savedRadius=async id=>(await owner.query(`SELECT aggregate_revision,geometry_revision,
    ST_AsGeoJSON(label_point)::jsonb center,
    (SELECT avg(ST_Distance(label_point::geography,p.geom::geography)) FROM ST_DumpPoints(ST_ExteriorRing(footprint)) p) radius
    FROM rockdev.development_place_containers WHERE id=$1`,[id])).rows[0];
  const openAreaDetails=async()=>{
    await activate(page.locator('.explorer-detail-panel:not([hidden]) .rockexplorer-sections').getByRole('button',{name:'Details',exact:true}));
    const editor=page.locator('.explorer-detail-panel:not([hidden]) .rockdev-record-authoring');
    await editor.waitFor();
    if(!(await editor.evaluate(e=>e.open)))await activate(editor.locator(':scope > summary'));
  };
  let areaId;
  await step(deployedFeatureSteps[0],async()=>{
    await navigate(base+'/?view=map');
    await activate(page.locator(width<600?'.workspace-mobile-menu-toggle':'.workspace-menu-toggle'));
    await activate(page.getByRole('button',{name:'Add',exact:true}));
    const item=page.getByRole('menuitem',{name:'Mark scouting area',exact:true});
    await item.focus();await item.press('Enter');
    const form=page.locator('.create-location-card');
    await activate(form.getByText('Coordinates',{exact:true}));
    await form.getByLabel('Location name (optional)',{exact:true}).fill(`Radius journey ${engine} ${width}`);
    await form.getByRole('spinbutton',{name:'Latitude',exact:true}).fill('38.44043');
    await form.getByRole('spinbutton',{name:'Longitude',exact:true}).fill('-9.10066');
    assert.equal(await radiusField().inputValue(),'25','The default radius is visible before editing');
    await radiusField().fill('75');
    const response=page.waitForResponse(r=>new URL(r.url()).pathname==='/api/v4/rockdev/places/point-proposals'&&r.request().method()==='POST');
    await activate(form.getByRole('button',{name:'Create scouting area',exact:true}));
    const created=await response;assert.equal(created.status(),201);
    const result=await created.json();areaId=result.place.placeId;
    assert.equal(result.place.kind,'SEARCH_AREA');
    assert.equal(created.request().postDataJSON().radiusMetres,75);
    const persisted=await savedRadius(areaId);
    assert(Math.abs(persisted.radius-75)<.5);
    assert.deepEqual(persisted.center.coordinates,[-9.10066,38.44043]);
    await navigate(base+'/?place='+areaId);await openAreaDetails();
    await radiusField().waitFor();assert.equal(await radiusField().inputValue(),'75');
  });
  await step(deployedFeatureSteps[1],async()=>{
    assert(areaId,'Search area creation must succeed');
    await navigate(base+'/?place='+areaId);await openAreaDetails();
    const before=await savedRadius(areaId),start=requests.length;
    await radiusField().fill('');
    assert(await page.getByRole('button',{name:'Save radius',exact:true}).isDisabled());
    await radiusField().fill('120');
    assert.deepEqual(await savedRadius(areaId),before,'Editing a preview must not persist geometry');
    assert.equal(requests.slice(start).filter(r=>r.body?.operation==='SEARCH_AREA_RADIUS').length,0);
    const response=page.waitForResponse(r=>new URL(r.url()).pathname===radiusPath&&r.request().method()==='POST');
    await activate(page.getByRole('button',{name:'Save radius',exact:true}));
    const saved=await response;assert.equal(saved.status(),201);
    const command=saved.request().postDataJSON();
    assert.equal(command.operation,'SEARCH_AREA_RADIUS');assert.equal(command.placeId,areaId);
    assert.equal(command.radiusMetres,120);
    await page.getByText('Search area radius updated.',{exact:true}).waitFor();
    const after=await savedRadius(areaId);
    assert.equal(Number(after.geometry_revision),Number(before.geometry_revision)+1);
    assert.equal(Number(after.aggregate_revision),Number(before.aggregate_revision)+1);
    assert.deepEqual(after.center,before.center);assert(Math.abs(after.radius-120)<.5);
    const replay=await request(radiusPath,command);assert.equal(replay.status,200);assert.equal(replay.body.replayed,true);
    assert.deepEqual(await savedRadius(areaId),after,'An acknowledged retry must not add another revision');
    const history=await owner.query('SELECT count(*)::int count FROM rockdev.place_geometry_revisions WHERE place_id=$1',[areaId]);
    assert.equal(history.rows[0].count,2,'Retain original and resized footprints');
    await reload();await openAreaDetails();await radiusField().waitFor();assert.equal(await radiusField().inputValue(),'120');
    assert.equal(requests.slice(start).some(r=>r.path.includes('/search-area-radius')),false,
      'Use the registered geometry operation; a dedicated radius URL is not in the Platform catalogue');
  });
  await step(deployedFeatureSteps[2],async()=>{
    assert(areaId);await navigate(base+'/?place='+areaId);await openAreaDetails();await radiusField().waitFor();
    // Hold background detail refreshes, as on a slow client, so the UI submits
    // its genuinely stale revision even if the change feed is fast. Requests
    // resume unchanged after the conflict; no API response is fabricated.
    const release=holdPlaceDetails(areaId);
    try{
      const before=await savedRadius(areaId);
      const result=await request(radiusPath,{operation:'SEARCH_AREA_RADIUS',placeId:areaId,mutationId:randomUUID(),
        expectedAggregateRevision:Number(before.aggregate_revision),expectedGeometryRevision:Number(before.geometry_revision),radiusMetres:150});
      assert.equal(result.status,201);
      await radiusField().fill('180');await radiusField().press('Tab');
      assert.equal(await radiusField().inputValue(),'180');
      const [response]=await Promise.all([
        page.waitForResponse(r=>new URL(r.url()).pathname===radiusPath&&r.request().method()==='POST'),
        activate(page.getByRole('button',{name:'Save radius',exact:true})),
      ]);
      assert.equal(response.status(),409);
      await page.getByText('This search area changed before the radius was saved.',{exact:true}).waitFor();
      assert(Math.abs((await savedRadius(areaId)).radius-150)<.5,'The stale form must not overwrite the other edit');
      assert.equal(await radiusField().inputValue(),'180','Keep the unsaved value visible with the conflict');
    }finally{release();}
    await reload();await openAreaDetails();await radiusField().waitFor();assert.equal(await radiusField().inputValue(),'150');
  });
  await step(deployedFeatureSteps[3],async()=>{
    assert(areaId);setRole('viewer');
    try{
      await navigate(base+'/?place='+areaId);await openAreaDetails();
      await page.getByText('Radius (m): 150',{exact:true}).waitFor();
      assert.equal(await radiusField().count(),0);assert.equal(await page.getByRole('button',{name:'Save radius',exact:true}).count(),0);
      const before=await savedRadius(areaId);
      const denied=await request(radiusPath,{operation:'SEARCH_AREA_RADIUS',placeId:areaId,mutationId:randomUUID(),
        expectedAggregateRevision:Number(before.aggregate_revision),expectedGeometryRevision:Number(before.geometry_revision),radiusMetres:200});
      assert.equal(denied.status,403);assert.deepEqual(await savedRadius(areaId),before);
    }finally{setRole('admin');}
  });

  // Each browser/viewport imports a new immutable synthetic snapshot. Never
  // mutate the deployed imports or bypass their immutability constraints.
  const caveNumber=String(randomInt(100000000,900000000)),fallbackNumber=String(Number(caveNumber)+1);
  const caveUrl=`https://espeleopt.com/cave.php?id=${caveNumber}`;
  const fallbackUrl=`https://espeleopt.com/cave.php?id=${fallbackNumber}`;
  const latitude=38.44+(['chromium','firefox','webkit'].indexOf(engine)*2+(width<600?1:0))*.005;
  const cavePoint={type:'Point',coordinates:[-9.08066,latitude+.001]};
  const footprint={type:'Polygon',coordinates:[[[-9.087,latitude-.001],[-9.085,latitude-.001],[-9.085,latitude+.001],[-9.087,latitude+.001],[-9.087,latitude-.001]]]};
  const photo=await readFile('scripts/tests/workspace-grid-background.png');
  const upstreamRequests=[],unexpectedUpstreams=[],nativeFetch=globalThis.fetch;
  // A strict outbound boundary: no request can escape to a public service.
  globalThis.fetch=async(input,options)=>{
    const url=new URL(input instanceof Request?input.url:input);
    if(url.protocol==='http:'&&url.hostname==='127.0.0.1')return nativeFetch(input,options);
    upstreamRequests.push(url.href);
    if(url.href===fallbackUrl)return new Response('Synthetic upstream unavailable',{status:503});
    if(url.href===caveUrl)return new Response(`<table><tr><th>Distrito</th><td>Fixture district</td></tr>
      <tr><th>Desenvolvimento 3D (m)</th><td>321</td></tr></table>
      <img class="entrance-photo" src="/fotos_entrada_cavidades/entrada_${caveNumber}.jpg">
      <div class="sidebar-photo-meta">Synthetic entrance</div>
      <a class="thumb-item" href="/fotos_cavidades/foto_${caveNumber}.jpg"><span class="thumb-desc">Synthetic gallery</span><span class="thumb-autor">Fixture photographer</span></a>`,{headers:{'content-type':'text/html'}});
    if([`https://espeleopt.com/fotos_entrada_cavidades/entrada_${caveNumber}.jpg`,`https://espeleopt.com/fotos_cavidades/foto_${caveNumber}.jpg`].includes(url.href))
      return new Response(photo,{headers:{'content-type':'image/png'}});
    unexpectedUpstreams.push(url.href);throw Error('Unexpected external request: '+url.href);
  };
  let cave,osm,area,fallback,winnerId;
  const mapPath='/api/v6/rockdev/detector/candidates/map?west=-9.12&south=38.42&east=-9.06&north=38.49&limit=500';
  const candidatePath=id=>`/api/v6/rockdev/detector/candidates/${id}`;
  const openCandidate=async id=>{await navigate(base+'/?candidate='+id);await page.locator('.candidate-place-review').waitFor();};
  const saveReview=async(id,name)=>{
    await openCandidate(id);
    const panel=page.getByRole('region',{name:'Review candidate into place',exact:true});
    await panel.getByRole('textbox',{name:'Reviewed place name',exact:true}).fill(name);
    assert.equal(await panel.getByRole('combobox',{name:'Reviewed place stage'}).innerText().then(s=>s.trim()),'Early');
    const response=page.waitForResponse(r=>new URL(r.url()).pathname===`/api/v7/rockdev/detector/candidates/${id}/review`&&r.request().method()==='POST');
    await activate(panel.getByRole('button',{name:'Save',exact:true}));
    const saved=await response;assert.equal(saved.status(),200);return (await saved.json()).place;
  };
  try{
    await step(deployedFeatureSteps[4],async()=>{
      setRole('admin');
      const record={scope:'DIRECT',location:cavePoint,footprint:null,uncertaintyMetres:25,scoreAdjustment:0};
      const publish=async(pipeline,records)=>publishCandidateImport(pool,{
        contract:'topomare.rockdev.candidate-import.v1',pipeline,records,
        sourceSha256:createHash('sha256').update(JSON.stringify(records)).digest('hex'),
        sourceUrl:'https://candidate-fixture.invalid/synthetic-snapshot',fetchedAt:new Date().toISOString(),
      },actorId);
      await publish('ESPELEO_PT',[
        {...record,recordKey:caveNumber,label:'Synthetic cave source',recordUrl:caveUrl,details:{developmentMetres:120}},
        {...record,recordKey:fallbackNumber,label:'Unavailable cave source',recordUrl:fallbackUrl,
          location:{type:'Point',coordinates:[-9.095,latitude+.002]},details:{developmentMetres:47}},
      ]);
      await publish('OSM_FEATURES',[
        {...record,recordKey:'node/'+caveNumber,label:'Synthetic OSM cave',recordUrl:'https://www.openstreetmap.org/node/'+caveNumber,
          uncertaintyMetres:10,details:{natural:'cave_entrance'}},
        {scope:'AREA',recordKey:'way/'+caveNumber,areaType:'EXPOSED_BEDROCK',location:{type:'Point',coordinates:[-9.086,latitude]},
          footprint,label:'Synthetic bare rock',recordUrl:null,scoreAdjustment:0,details:{natural:'bare_rock'}},
      ]);
      for(const key of ['ESPELEO_PT','OSM_FEATURES']){
        const current=(await candidatePipelineSettings(owner)).pipelines.find(p=>p.key===key);
        if(!current.enabled)await updateCandidatePipeline(pool,actorId,{key,expectedRevision:current.revision,enabled:true});
      }
      const rows=(await owner.query(`SELECT id,object_id,payload#>>'{origin,label}' label
        FROM rockdev.discovery_candidates WHERE payload#>>'{origin,label}' IN
        ('Synthetic cave source','Synthetic OSM cave','Synthetic bare rock','Unavailable cave source')
        AND source_record_key IN ($1,$2,$3,$4)`,[caveNumber,fallbackNumber,'node/'+caveNumber,'way/'+caveNumber])).rows;
      cave=rows.find(r=>r.label==='Synthetic cave source');osm=rows.find(r=>r.label==='Synthetic OSM cave');
      area=rows.find(r=>r.label==='Synthetic bare rock');fallback=rows.find(r=>r.label==='Unavailable cave source');
      assert(cave&&osm&&area&&fallback,'Find all synthetic imported records');assert.equal(cave.object_id,osm.object_id);
      await navigate(base+'/?view=map');
      const current=await request(mapPath+'&detailContract=10&geometry=footprint');assert.equal(current.status,200);
      const fused=current.body.candidates.filter(c=>c.objectId===cave.object_id);assert.equal(fused.length,1,'One marker for co-located imports');
      winnerId=fused[0].candidateId;
      assert(current.body.candidates.some(c=>c.objectId===area.object_id&&c.candidateKind==='SCOUTING_AREA'&&c.footprint));
      const old=await request(mapPath+'&detailContract=9');assert.equal(old.status,200);
      assert(!old.body.candidates.some(c=>[cave.object_id,area.object_id,fallback.object_id].includes(c.objectId)));
      const detail=await request(candidatePath(winnerId)+'?detailContract=11');assert.equal(detail.status,200);
      assert.deepEqual(detail.body.sources.map(s=>s.origin.pipeline).sort(),['ESPELEO_PT','OSM_FEATURES']);
      const incompatible=await request(candidatePath(winnerId)+'?detailContract=9');assert.equal(incompatible.status,409);
      assert.equal(incompatible.body.error,'workspace_upgrade_required');
    });
    await step(deployedFeatureSteps[5],async()=>{
      assert(cave&&winnerId);await openCandidate(winnerId);
      await activate(page.locator('.explorer-detail-panel:not([hidden])').getByRole('button',{name:'Sources',exact:true}));
      await page.getByText('Imported from the espeleoPT cave database',{exact:true}).waitFor();
      await page.getByText('Imported from OpenStreetMap',{exact:true}).waitFor();
      await page.getByText('Fixture district',{exact:false}).waitFor();
      const photos=page.locator('.candidate-source-photo img');
      await eventual(async()=>await photos.count()===2&&await photos.evaluateAll(images=>images.every(img=>img.complete&&img.naturalWidth>0)));
      for(const src of await photos.evaluateAll(images=>images.map(img=>img.src))){const u=new URL(src);
        assert.equal(u.origin,base);assert.equal(u.pathname,candidatePath(cave.id));assert.equal(u.searchParams.get('detail'),'source-photo');}
      await page.getByText('Fixture photographer',{exact:false}).waitFor();
      // Source images keep attribution while opening a full-size, keyboard-accessible gallery.
      await page.getByRole('button',{name:'Enlarge source image: Synthetic entrance',exact:true}).focus();
      await page.keyboard.press('Enter');
      await page.locator('[data-ui=modal-body] img').waitFor();
      await eventual(async()=>await page.locator('[data-ui=modal-body] img').evaluate(img=>img.complete&&img.naturalWidth>0));
      await page.locator('[data-ui=modal-footer] button[aria-label="Zoom in"]').click();
      await page.getByRole('button',{name:'Next',exact:true}).click();
      await page.locator('[data-ui=modal-footer]').getByText('Fixture photographer',{exact:false}).waitFor();
      await page.keyboard.press('Escape');
      await page.locator('[data-ui=modal-body] img').waitFor({state:'hidden'});

      await page.getByText('These cave photographs come from the source record. They do not count as Rockdev boulder photos.',{exact:true}).waitFor();
      assert(upstreamRequests.includes(caveUrl));
      const forbiddenPhoto=await request(candidatePath(cave.id)+'?detail=source-photo&role=gallery&photoId=999999999');
      assert.equal(forbiddenPhoto.status,404,'Only photographs listed by the source record can be read');
      assert(!upstreamRequests.some(url=>url.includes('999999999')));
      assert(!requests.some(r=>/\/candidates\/[^/?]+\/source-(record|photo)/u.test(r.path)),
        'Browser source requests must use the existing authorized candidate URL');
    });
    await step(deployedFeatureSteps[6],async()=>{
      assert(winnerId);const place=await saveReview(winnerId,`Reviewed cave ${engine} ${width}`);
      assert.equal(place.kind,'BOULDER');
      await navigate(base+'/?place='+place.placeId);await page.getByText(place.name,{exact:true}).first().waitFor();
      await reload();await page.getByText(place.name,{exact:true}).first().waitFor();
      const stored=(await request(`/api/v5/rockdev/places/${place.placeId}?detailContract=6`));assert.equal(stored.status,200);
      assert.equal(stored.body.place.name,place.name);
      const consumed=(await owner.query('SELECT place_id,outcome,evidence FROM rockdev.opportunity_consumptions WHERE object_id=$1',[osm.object_id])).rows[0];
      assert.equal(consumed.place_id,place.placeId);assert.equal(consumed.outcome,'SUCCEEDED');
      assert.equal(consumed.evidence.sources.length,2);
      assert.equal((await owner.query('SELECT count(*)::int n FROM rockdev.photo_submissions WHERE boulder_id=$1',[place.placeId])).rows[0].n,0);
      assert.equal((await owner.query('SELECT count(*)::int n FROM rockdev.discovery_point_examples WHERE object_id=$1',[osm.object_id])).rows[0].n,0);
      assert.equal((await owner.query('SELECT rockdev.discovery_object_label_policy($1) policy',[osm.object_id])).rows[0].policy,'NONE');
      assert.equal(consumed.evidence.candidateId,winnerId);
      assert.equal((await owner.query('SELECT count(*)::int n FROM rockdev.boulders WHERE id=$1',[place.placeId])).rows[0].n,0);
    });
    await step(deployedFeatureSteps[7],async()=>{
      assert(fallback);await openCandidate(fallback.id);
      await activate(page.locator('.explorer-detail-panel:not([hidden])').getByRole('button',{name:'Sources',exact:true}));
      await page.getByText('Reading the source record…',{exact:true}).waitFor({state:'hidden'});
      await page.getByText('Unavailable cave source',{exact:true}).waitFor();
      await page.getByText('Development (m)',{exact:true}).waitFor();
      assert((await page.locator('[data-ui=alert] > div:first-of-type > div:nth-child(2)').filter({hasText:'Unavailable cave source'}).innerText()).includes('47'));
      assert.equal(await page.locator('.candidate-source-photo').count(),0);
      assert(upstreamRequests.includes(fallbackUrl));
      await activate(page.locator('.explorer-detail-panel:not([hidden])').getByRole('button',{name:'Review',exact:true}));
      assert(await page.locator('.candidate-place-review').getByRole('button',{name:'Save',exact:true}).isEnabled());
    });
    await step(deployedFeatureSteps[8],async()=>{
      assert(area);await navigate(base+'/?candidate='+area.id);
      // A negative area decision retains the imported evidence. It does not
      // manufacture a mutable, busted climbing place.
      const panel=page.getByRole('region',{name:'Area opportunity',exact:true});
      const [response]=await Promise.all([
        page.waitForResponse(r=>new URL(r.url()).pathname===`/api/v7/rockdev/detector/candidates/${area.id}/review`&&r.request().method()==='POST'),
        activate(panel.getByRole('button',{name:'Mark opportunity busted',exact:true}))
      ]);
      assert.equal(response.status(),200);
      const receipt=await response.json();assert.equal(receipt.outcome,'BUSTED');assert.equal(receipt.placeId,null);
      const retained=async()=> (await owner.query(`SELECT o.outcome,o.place_id,ST_Equals(
        ST_SetSRID(ST_GeomFromGeoJSON(o.evidence->>'footprint'),4326),c.footprint) same
        FROM rockdev.opportunity_consumptions o JOIN rockdev.discovery_candidates c ON c.id=o.candidate_id
        WHERE o.object_id=$1`,[area.object_id])).rows[0];
      assert.deepEqual(await retained(),{outcome:'BUSTED',place_id:null,same:true});
      await navigate(base+'/?view=map&map=-9.086,'+latitude+',17,0');
      await activate(page.locator('.rockdev-map-key > summary'));
      const filter=page.getByRole('switch',{name:'Show busted opportunities',exact:true});await filter.waitFor();
      const requestStart=requests.length;
      assert.equal(await filter.getAttribute('aria-checked'),'false');await activate(filter);
      await eventual(()=>requests.slice(requestStart).some(r=>r.path.includes('/candidates/map?')&&r.path.includes('includeBusted=true')));
      assert.equal(await filter.getAttribute('aria-checked'),'true');
      const viewport=mapPath.split('&limit=')[0]+'&summaryContract=1&zoom=18';
      const visible=await request(viewport+'&includeBusted=true');assert.equal(visible.status,200);
      assert(visible.body.candidates.some(c=>c.objectId===area.object_id&&c.status==='BUSTED'));
      const hidden=await request(viewport+'&includeBusted=false');assert.equal(hidden.status,200);
      assert(!hidden.body.candidates.some(c=>c.objectId===area.object_id));
      await activate(filter);assert.equal(await filter.getAttribute('aria-checked'),'false');
      await reload();assert.deepEqual(await retained(),{outcome:'BUSTED',place_id:null,same:true});
    });
    assert.deepEqual(unexpectedUpstreams,[]);
  }finally{globalThis.fetch=nativeFetch;setRole('admin');}
  let sourceKey;
  const sourceName=`Survey ${engine} ${width}`;
  const sourceUrl=base+'/?panel=discovery&discoveryView=sources&map=-9.09066,38.44043,17,0';
  await step(deployedFeatureSteps[9],async()=>{
    const root=await mkdtemp(join(tmpdir(),'rockdev-source-browser-'));
    console.log(JSON.stringify({owner:'discovery-source-browser',root,removalCondition:'step finally'}));
    try{
      await navigate(sourceUrl);
      await page.getByRole('button',{name:'Add source',exact:true}).click();
      await page.getByLabel('Source name',{exact:true}).fill(sourceName);
      await page.getByLabel('Attribution',{exact:true}).fill('Synthetic survey contributors');
      const configured=page.waitForResponse(r=>new URL(r.url()).pathname==='/api/v1/rockdev/discovery/sources'&&r.request().method()==='POST');
      await page.getByRole('button',{name:'Save source',exact:true}).click();
      const created=await configured;assert.equal(created.status(),200);sourceKey=(await created.json()).key;
      const card=page.getByRole('article',{name:sourceName,exact:true});await card.waitFor();
      const document={type:'FeatureCollection',features:[{type:'Feature',id:'survey-1',properties:{name:'Synthetic survey opportunity'},
        geometry:{type:'Point',coordinates:[-9.09066,38.44043]}}]};
      await card.getByLabel('Opportunity GeoJSON file',{exact:true}).setInputFiles({name:'survey.geojson',mimeType:'application/geo+json',buffer:Buffer.from(JSON.stringify(document))});
      await card.getByRole('button',{name:'Check file',exact:true}).click();
      await card.getByText('1 records · 0 invalid',{exact:true}).waitFor();
      const queued=page.waitForResponse(r=>new URL(r.url()).pathname===`/api/v1/rockdev/discovery/sources/${sourceKey}/imports`&&r.request().method()==='POST');
      await card.getByRole('button',{name:'Prepare preview',exact:true}).click();
      const response=await queued;assert.equal(response.status(),200);const jobId=(await response.json()).id;
      assert.equal((await owner.query('SELECT count(*)::int n FROM rockdev.candidate_import_activations WHERE pipeline=$1',[sourceKey])).rows[0].n,0);
      await runDiscoveryImport(pool,{root,scripts:resolve('scripts'),jobId,signal:new AbortController().signal});
      await page.getByRole('region',{name:'Discovery sources',exact:true}).getByRole('button',{name:'Refresh',exact:true}).click();
      await card.getByText('1 added · 0 changed · 0 removed · 0 unchanged',{exact:true}).waitFor();
      await card.getByRole('img',{name:'Import location preview'}).waitFor();
      const activating=page.waitForResponse(r=>new URL(r.url()).pathname===`/api/v1/rockdev/discovery/imports/${jobId}/activate`);
      await card.getByRole('button',{name:'Activate import',exact:true}).click();assert.equal((await activating).status(),200);
      await runDiscoveryImport(pool,{root,scripts:resolve('scripts'),jobId,signal:new AbortController().signal});
      await page.getByRole('region',{name:'Discovery sources',exact:true}).getByRole('button',{name:'Refresh',exact:true}).click();
      await card.getByText('1 records in the active import',{exact:true}).waitFor();
      await card.getByRole('button',{name:'Show opportunities',exact:true}).click();
      await page.getByRole('heading',{name:'Opportunities in this view',exact:true}).waitFor();
      assert.equal(new URL(page.url()).searchParams.get('discoverySources'),sourceKey);
      await page.getByRole('button',{name:'LiDAR scanning',exact:true}).click();
      await page.getByRole('navigation',{name:'LiDAR scanning tasks',exact:true}).waitFor();
      await page.getByRole('button',{name:'Sources',exact:true}).click();
      await card.getByRole('button',{name:'Disable source',exact:true}).click();
      await card.getByRole('button',{name:'Enable source',exact:true}).waitFor();
      await runDiscoveryImport(pool,{root,scripts:resolve('scripts'),signal:new AbortController().signal});
    }finally{await rm(root,{recursive:true,force:true});}
  });
  await step(deployedFeatureSteps[10],async()=>{
    setRole('viewer');try{
      await navigate(sourceUrl);await page.getByRole('region',{name:'Discovery sources',exact:true}).waitFor();
      assert.equal(await page.getByRole('button',{name:'Add source',exact:true}).count(),0);
      assert.equal(await page.getByRole('button',{name:'Update now',exact:true}).count(),0);
      const denied=await request('/api/v1/rockdev/discovery/sources',{requestId:randomUUID(),expectedRevision:0,label:'Denied',attribution:'Fixture',referenceUrl:null});
      assert.equal(denied.status,403);
    }finally{setRole('admin');}
  });
  await step(deployedFeatureSteps[11],async()=>{
    const hold=holdCandidateBrowse();
    try{
      await navigate(base+'/?view=browse&mode=flat');
      await eventual(async()=>hold.started&&await page.locator('.explorer-inventory [data-node-id^="place:"]').count()>0);
      await page.getByText('Loading unreviewed opportunities…',{exact:true}).waitFor();
    }finally{hold.release();}
    await page.getByText('Loading unreviewed opportunities…',{exact:true}).waitFor({state:'hidden'});
  });
}
