import {createHash} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import {describe,expect,it} from 'vitest';
import {RockdevGeospatialDeploymentV4Schema,rectangle,canonicalJson} from '@topomare/rockdev-contracts';
import {prepareMainlandImageryDeployment,MAINLAND_IMAGERY_OVERVIEW_ID} from '../prepare-mainland-imagery-deployment.js';
import {DGT_ONLINE_SCALES,ORTHOPHOTO_DELIVERY_POLICY,applyReviewedDgtScales} from '../lib/orthophoto-delivery-policy.js';
import {reviewedOrthophotoFallbacks} from '../lib/reviewed-orthophoto-fallbacks.js';
import {nationalCoverageSeed} from '../tests/national-map-catalog-fixture.js';
const template=RockdevGeospatialDeploymentV4Schema.parse(JSON.parse(await readFile(new URL('../tests/discovery-geospatial-fixture.json',import.meta.url),'utf8')));
const dgt=nationalCoverageSeed()[0]!,sha=(v:unknown)=>createHash('sha256').update(canonicalJson(v)).digest('hex');
const sites:Record<string,readonly[number,number]>={Lisbon:[-9.14,38.73],Porto:[-8.61,41.16],Evora:[-7.91,38.57],Faro:[-7.94,37.03],Sesimbra:[-9.10,38.45],Braga:[-8.42,41.55]};
const tile=(site:string,z:number)=>{const [lon,lat]=sites[site]!;return [z,Math.floor((lon+180)/360*2**z),Math.floor((1-Math.asinh(Math.tan(lat*Math.PI/180))/Math.PI)/2*2**z)];};
function input(){
  const previous=structuredClone(template);
  previous.catalog.sources.push({sourceId:'ortofotos',sourceVersion:'previous-imagery',title:'Orthophotos',role:'IMAGERY_BASEMAP',kind:'XYZ_RASTER',mosaic:true,
    coverage:previous.catalog.territory,minimumZoom:0,maximumZoom:22,defaultPriority:1000,tileSize:256,
    urlTemplate:previous.publicMapOrigin+'/api/v4/rockdev/map-tiles/ortofotos/previous-imagery/{z}/{x}/{y}.png',attribution:dgt.attribution,rights:dgt.rights});
  const policy=DGT_ONLINE_SCALES[0];
  previous.catalog.coverage.push({...dgt,sourceId:policy.sourceId,sourceVersion:policy.predecessors[0],resolutionMetres:.25,hosted:[],online:{...dgt.online!,baseUrl:policy.baseUrl,layers:policy.layers}},...reviewedOrthophotoFallbacks());
  return {previous,build:{passed:true,archiveSha256:'a'.repeat(64),archiveByteSize:10000,minimumZoom:0,maximumZoom:13,bounds:[-9.52,36.96,-6.18,42.16],
    qualificationSha256:'b'.repeat(64),sourceTiles:4125,tiles:140,zoomInventory:Array.from({length:14},(_,z)=>[z,10]),nativeSha256:'c'.repeat(64)},
    qualification:{passed:true,year:2018,nativeResolutionMetres:18.768310546888,
      samples:['Porto','Evora','Faro','Sesimbra'].map(name=>({name,col:1,row:1,sha256:'d'.repeat(64),opaquePixels:65536})),capabilitiesSha256:'e'.repeat(64),boundarySha256:'f'.repeat(64)},
    sourceBinding:{boundaryId:'10000000-0000-4000-8000-000000000001',sourceSha256:'1'.repeat(64),boundaryFileSha256:'f'.repeat(64),displayCoverageSha256:'2'.repeat(64),
      displayGeneralisationMetres:5,official:[{name:'capabilities.xml',url:'https://cartografia.dgterritorio.gov.pt/ortos2018/service?SERVICE=WMTS&REQUEST=GetCapabilities',sha256:'e'.repeat(64),byteSize:1000},
        {name:'snig-2018.xml',url:'https://snig.dgterritorio.gov.pt/rndg/srv/api/records/daf5479d-29c8-4e0c-b7b8-0e1791891186/formatters/xml',sha256:'3'.repeat(64),byteSize:1000}],
      image:'registry.test/terrain@sha256:'+'4'.repeat(64),builderScriptSha256:'5'.repeat(64)},coverage:rectangle([-9.52,36.96,-6.18,42.16]),
    wmsQualification:{policy:ORTHOPHOTO_DELIVERY_POLICY,observedAt:'2026-10-10T11:00:00.000Z',rounds:2,passed:true,samples:[1,2].flatMap(round=>DGT_ONLINE_SCALES.flatMap(policy=>
      (policy.sourceId==='dgt-ortofotos-2021'?['Porto','Braga']:['Lisbon','Porto','Evora','Faro','Sesimbra']).flatMap(site=>[policy.minimumZoom,policy.minimumZoom===5?13:16].map(z=>
        ({round,sourceId:policy.sourceId,site,tile:tile(site,z),milliseconds:10,byteSize:1000,sha256:'6'.repeat(64),nontransparent:500,centreAlpha:255,passed:true})))))},
    expectedBuilderScriptSha256:'5'.repeat(64),generatedAt:'2026-10-10T11:30:00.000Z',deploymentId:'10000000-0000-4000-8000-000000000010',environment:'STAGING' as const};
}
describe('immutable, scale-qualified mainland orthophotos',()=>{
  it('adds a separate honest 18.77 m overview, binds immutable tile URLs and leaves unrelated sources unchanged',()=>{
    const data=input(),next=prepareMainlandImageryDeployment(data),overview=next.catalog.coverage.find(s=>s.sourceId===MAINLAND_IMAGERY_OVERVIEW_ID)!;
    expect(overview.resolutionMetres).toBeCloseTo(18.76831);expect(overview).toMatchObject({acquiredAt:'2018-01-01T00:00:00.000Z',datePrecision:'YEAR',detectorEligible:false,
      rights:{offlineAllowed:true,redistributionAllowed:true,analysisAllowed:false},hosted:[{minimumZoom:0,maximumZoom:13}]});
    expect(overview.online).toBeUndefined();expect(next.catalog.sources.some(s=>s.sourceId===overview.sourceId)).toBe(false);
    expect(next.catalog.sources.find(s=>s.sourceId==='ortofotos')).toMatchObject({sourceVersion:next.catalog.catalogVersion,
      urlTemplate:next.publicMapOrigin+'/api/v4/rockdev/map-tiles/ortofotos/'+next.catalog.catalogVersion+'/{z}/{x}/{y}.png'});
    for(const source of data.previous.catalog.coverage.filter(s=>!DGT_ONLINE_SCALES.some(p=>p.sourceId===s.sourceId)))
      expect(next.catalog.coverage.find(s=>s.sourceId===source.sourceId)).toEqual(source);
    for(const policy of DGT_ONLINE_SCALES)expect(next.catalog.coverage.find(s=>s.sourceId===policy.sourceId)).toMatchObject({sourceVersion:policy.sourceVersion,online:{minimumZoom:policy.minimumZoom}});
    expect(next.artifacts.at(-1)?.fileName).toContain(overview.hosted[0]!.archiveSha256);
    const receipt=next.nationalDerivations.at(-1)!;expect(receipt.receiptSha256).toBe(sha(receipt.receipt));
    expect(data.previous.catalog.coverage.some(s=>s.sourceId===overview.sourceId)).toBe(false);
  });
  it('refuses failed, incomplete, duplicated or falsely fine qualification and unbound geometry provenance',()=>{
    for(const mutate of [
      (v:ReturnType<typeof input>)=>{v.qualification.nativeResolutionMetres=.25;},
      (v:ReturnType<typeof input>)=>{v.qualification.boundarySha256='0'.repeat(64);},
      (v:ReturnType<typeof input>)=>{v.qualification.samples[1]=v.qualification.samples[0]!;},
      (v:ReturnType<typeof input>)=>{v.wmsQualification.samples[0]!.passed=false;},
      (v:ReturnType<typeof input>)=>{v.wmsQualification.samples[1]=v.wmsQualification.samples[0]!;},
      (v:ReturnType<typeof input>)=>{v.wmsQualification.samples.pop();},
      (v:ReturnType<typeof input>)=>{v.wmsQualification.samples[0]!.tile=[5,1,1];},
      (v:ReturnType<typeof input>)=>{v.coverage=rectangle([-17,32,-16,33]);},
      (v:ReturnType<typeof input>)=>{v.expectedBuilderScriptSha256='0'.repeat(64);},
      (v:ReturnType<typeof input>)=>{v.build.zoomInventory[0]=[1,10];},
    ]){const value=input();mutate(value);expect(()=>prepareMainlandImageryDeployment(value)).toThrow();}
  });
  it('will not publish a stale mosaic URL or overwrite the existing overview',()=>{
    const data=input(),source=data.previous.catalog.sources.find(s=>s.sourceId==='ortofotos')!;source.sourceVersion='mismatched';
    expect(()=>prepareMainlandImageryDeployment(data)).toThrow(/revision/i);
    const next=prepareMainlandImageryDeployment(input());expect(()=>prepareMainlandImageryDeployment({...input(),previous:next})).toThrow(/overwrite/i);
  });
  it('refuses changed provider bindings instead of applying scale metadata to a different product',()=>{
    const sources=input().previous.catalog.coverage;
    sources.find(s=>s.sourceId===DGT_ONLINE_SCALES[0].sourceId)!.online!.layers='Ortos2018-IRG';
    expect(()=>applyReviewedDgtScales(sources)).toThrow(/binding changed/);
    expect(()=>applyReviewedDgtScales([])).toThrow(/missing/);
  });
});
