import {afterEach,describe,expect,it,vi} from 'vitest';
import {validateStyleMin,featureFilter,type ICanonicalTileID} from '@maplibre/maplibre-gl-style-spec';
import {classifyOutdoorFeature,outdoorWayFacts,outdoorWayMinimumZoom,outdoorPoiCategory,outdoorPoiSvg,OUTDOOR_DIFFICULTIES,OUTDOOR_LANDSCAPES,rectangle,type RockdevMapCatalog} from '@topomare/rockdev-contracts';
import {outdoorMapLayers} from '../src/outdoor-map-style.js';
import {catalogStyle} from '../src/PlaceMap.js';
import {DEFAULT_MAP_ANNOTATIONS,mapAnnotationLayers,poiCategoryVisible} from '../src/map-annotations.js';
import {osmMapHit} from '../src/map-hits.js';
import {MapPreferenceQueue} from '../src/map-preferences.js';
import {abortableNavigation} from '@topomare/rockexplorer/map/offline-navigation';
import {boundedRouteBytes} from '@topomare/rockexplorer/map/navigation-provider';
import {outsideOutdoorFilter} from '../src/outdoor-sources.js';

function memoryStorage():Storage{const data=new Map<string,string>();return {get length(){return data.size;},key:i=>[...data.keys()][i]??null,
  getItem:k=>data.get(k)??null,setItem:(k,v)=>{data.set(k,v);},removeItem:k=>{data.delete(k);},clear:()=>data.clear()};}
const actor='11111111-1111-4111-8111-111111111111';
afterEach(()=>vi.restoreAllMocks());
describe('outdoor display semantics',()=>{
  it('toggles ferratas independently from ordinary trails in current and historical road layers',()=>{
    const catalog={sources:[{kind:'VECTOR_PMTILES',role:'VECTOR_BASEMAP',sourceId:'outdoor',outdoorContract:'topomare.rockdev.outdoor-vector.v1'}]} as unknown as RockdevMapCatalog;
    for(const [trailsEnabled,viaFerratasEnabled] of [[false,true],[true,false]]){
      const layers=outdoorMapLayers(catalog,{...DEFAULT_MAP_ANNOTATIONS,trailsEnabled:trailsEnabled!,viaFerratasEnabled:viaFerratasEnabled!},true,false);
      const ways=layers.filter(l=>/:(roads|trails)(-via-ferrata)?$/.test(l.id));
      const visible=(properties:Record<string,string>)=>ways.filter(l=>l.layout?.visibility==='visible'&&'filter' in l&&featureFilter(l.filter).filter({zoom:15},{type:2,properties}));
      expect(visible({highway:'via_ferrata'}).length>0).toBe(viaFerratasEnabled);
      expect(visible({highway:'path',via_ferrata_scale:'2+'}).length>0).toBe(viaFerratasEnabled);
      expect(visible({highway:'path',sac_scale:'demanding_mountain_hiking'}).some(l=>l.id.endsWith(':trails'))).toBe(trailsEnabled);
      expect(visible({highway:'path',assisted_trail:'yes'}).some(l=>l.id.endsWith('-via-ferrata'))).toBe(false);
    }
  });
  it('declutters minor ways at overview zooms while preserving rated hiking and larger roads',()=>{
    expect(outdoorWayMinimumZoom({highway:'primary'})).toBe(6);
    expect(outdoorWayMinimumZoom({highway:'track'})).toBe(11);
    expect(outdoorWayMinimumZoom({highway:'path',sac_scale:'hiking'})).toBe(10);
    expect(outdoorWayMinimumZoom({highway:'path'})).toBe(12);
    expect(outdoorWayMinimumZoom({highway:'residential'})).toBe(12);
  });
  it('validates the complete outdoor, legacy context, imagery and contour stack',()=>{
    const coverage=rectangle([-32,29,-5,43]);
    const vector={kind:'VECTOR_PMTILES',role:'VECTOR_BASEMAP',sourceVersion:'v1',coverage,minimumZoom:6,maximumZoom:16};
    const catalog={schemaVersion:5,catalogVersion:'qualification',sources:[
      {...vector,sourceId:'context',vectorSchema:'PROTOMAPS',archiveUrl:'https://example.test/context.pmtiles'},
      {...vector,sourceId:'outdoor',outdoorContract:'topomare.rockdev.outdoor-vector.v1',archiveUrl:'https://example.test/outdoor.pmtiles'},
      {...vector,sourceId:'contours',role:'LIDAR_CONTOURS',sourceLayer:'contours',archiveUrl:'https://example.test/contours.pmtiles'},
      {...vector,sourceId:'terrain',kind:'RASTER_DEM_PMTILES',role:'LIDAR_DEM',tileSize:256,encoding:'terrarium',
        resolutionClass:'RENDER',nativeResolutionMetres:10,terrainPurpose:'VISUALIZATION',archiveUrl:'https://example.test/terrain.pmtiles'},
      {...vector,kind:'VECTOR_TRAILS_PMTILES',sourceId:'trails',role:'TRAIL_OVERLAY',sourceLayer:'trails',archiveUrl:'https://example.test/trails.pmtiles'},
      {sourceId:'ortofotos',sourceVersion:'v1',kind:'XYZ_RASTER',role:'IMAGERY_BASEMAP',coverage,tileSize:256,minimumZoom:0,maximumZoom:19,
        urlTemplate:'https://example.test/{z}/{x}/{y}.png'},
    ]} as unknown as RockdevMapCatalog;
    for(const base of ['outdoor','ortofotos']){
      const style=catalogStyle(catalog,base,['outdoor','contours','trails'],false,true,DEFAULT_MAP_ANNOTATIONS,true);
      expect(validateStyleMin(style).map(e=>e.message)).toEqual([]);
      expect(style.layers.find(l=>l.id==='rockdev-base:context:landcover')).toHaveProperty('filter');
      const shade=style.layers.findIndex(l=>l.type==='hillshade');
      expect(shade).toBeGreaterThan(style.layers.findIndex(l=>l.id==='rockdev-outdoor:outdoor:landcover'));
      for(const id of ['rockdev-outdoor:outdoor:texture-forest','rockdev-overlay:contours:contours','rockdev-outdoor:outdoor:roads','rockdev-base:ortofotos:raster'])
        expect(style.layers.findIndex(l=>l.id===id),id+' must remain above relief').toBeGreaterThan(shade);
    }
  });
  it('gives each mapped landscape one matching symbol without decorating unknown cover or protected-area boundaries',()=>{
    const catalog={sources:[{kind:'VECTOR_PMTILES',role:'VECTOR_BASEMAP',sourceId:'outdoor',outdoorContract:'topomare.rockdev.outdoor-vector.v1'}]} as unknown as RockdevMapCatalog;
    const textures=outdoorMapLayers(catalog,DEFAULT_MAP_ANNOTATIONS,true,true).filter(l=>l.id.includes(':texture-'));
    const matches=(properties:Record<string,string>)=>textures.filter(layer=>'filter' in layer&&featureFilter(layer.filter).filter({zoom:14},{type:3,properties})).map(l=>l.id);
    for(const landscape of OUTDOOR_LANDSCAPES)for(const kind of landscape.kinds)
      for(const key of ['natural','landuse','leisure'])expect(matches({[key]:kind})).toEqual(['rockdev-outdoor:outdoor:texture-'+landscape.id]);
    expect(matches({natural:'unmapped_kind'})).toEqual([]);
    expect(matches({leisure:'nature_reserve',boundary:'protected_area'})).toEqual([]);
    expect(matches({natural:'wood',landuse:'farmland'})).toEqual(['rockdev-outdoor:outdoor:texture-forest']);
  });
  it('puts every tagged shop in Food & shops while preserving explicitly tagged facilities',()=>{
    for(const shop of ['outdoor','clothes','hardware','uncommon_local_shop']){
      const properties={kind:shop,shop,category:'OTHER',icon:'landmark'};
      expect(outdoorPoiCategory(shop,properties)).toBe('FOOD');
      expect(poiCategoryVisible(shop,['FOOD'],properties)).toBe(true);
      expect(poiCategoryVisible(shop,['OTHER'],properties)).toBe(false);
      expect(outdoorPoiSvg(shop,properties)).toContain('#a85628');
      expect(osmMapHit('POI',shop,{type:'Point',coordinates:[-9,39]},properties).properties).toMatchObject({category:'FOOD',icon:'food',shop});
    }
    expect(outdoorPoiCategory('pharmacy',{amenity:'pharmacy',shop:'chemist'})).toBe('FACILITIES');
  });
  it('keeps paved paths and source route metadata without assigning authority status',()=>{
    const paved=classifyOutdoorFeature({highway:'path',surface:'asphalt','mtb:scale':'4',network:'lwn',ref:'PR 1'},'LineString');
    expect(paved[0]?.layer).toBe('trails');expect(paved[0]?.properties).not.toHaveProperty('mtb:scale');
    expect(paved[0]?.properties.network).toBe('lwn');
    expect(paved[0]?.properties).not.toHaveProperty('authorityRoute');
    expect(outdoorWayFacts(paved[0]!.properties)).toMatchObject({surface:'paved',difficulty:null,visibility:'unknown',restricted:false});
    expect(outdoorWayFacts({highway:'footway'})).toMatchObject({surface:'unknown',track:null,difficulty:null});
  });
  it.each(OUTDOOR_DIFFICULTIES)('classifies $tag from its actual tag',difficulty=>{
    expect(outdoorWayFacts({highway:'path',sac_scale:difficulty.tag})).toMatchObject({color:difficulty.color,difficulty:difficulty.grade});
  });
  it('classifies intermittent water, natural lines, restrictions and opt-in services independently',()=>{
    expect(classifyOutdoorFeature({waterway:'stream',intermittent:'yes'},'LineString')[0]).toMatchObject({layer:'water',properties:{intermittent:'yes'}});
    expect(classifyOutdoorFeature({natural:'earth_bank'},'LineString')[0]?.layer).toBe('natural');
    expect(classifyOutdoorFeature({amenity:'drinking_water'},'Point')[0]?.properties).toMatchObject({category:'FACILITIES',icon:'water'});
    expect(classifyOutdoorFeature({natural:'spring'},'Point')[0]?.properties.category).toBe('OUTDOORS');
    expect(outdoorWayFacts({highway:'path',foot:'no'}).restricted).toBe(true);
  });
  it('produces a valid style and retains general place names with authoritative detail',()=>{
    const catalog={sources:[{kind:'VECTOR_PMTILES',role:'VECTOR_BASEMAP',sourceId:'outdoor',outdoorContract:'topomare.rockdev.outdoor-vector.v1',
      coverage:rectangle([-32,29,-5,43])},{kind:'VECTOR_PMTILES',role:'VECTOR_BASEMAP',sourceId:'context',vectorSchema:'PROTOMAPS'}]} as unknown as RockdevMapCatalog;
    const layers=[...outdoorMapLayers(catalog,DEFAULT_MAP_ANNOTATIONS,true,true),...mapAnnotationLayers(catalog,DEFAULT_MAP_ANNOTATIONS)];
    const land=layers.find(layer=>layer.id.endsWith(':landcover'))!;
    if(!('filter' in land))throw Error('Land cover filter missing');
    const landFilter=featureFilter(land.filter);
    expect(landFilter.filter({zoom:11},{type:3,properties:{leisure:'nature_reserve',boundary:'protected_area'}})).toBe(false);
    expect(landFilter.filter({zoom:11},{type:3,properties:{natural:'bare_rock'}})).toBe(true);
    const errors=validateStyleMin({version:8,glyphs:'https://example.test/{fontstack}/{range}.pbf',sources:{
      'rockdev-map-outdoor':{type:'vector',tiles:['https://example.test/{z}/{x}/{y}.pbf']},
      'rockdev-map-context':{type:'vector',tiles:['https://example.test/{z}/{x}/{y}.pbf']}},layers});
    expect(errors.map(e=>e.message)).toEqual([]);
    expect(layers.find(l=>l.id.endsWith('place-names'))).toBeDefined();
    expect(outdoorMapLayers(catalog,{...DEFAULT_MAP_ANNOTATIONS,poiCategories:[]},false,false)
      .filter(l=>l.id.includes('texture-')).every(l=>l.layout?.visibility==='none')).toBe(true);
  });
});

describe('outdoor source ownership at a coverage boundary',()=>{
  const catalog={sources:[{outdoorContract:'topomare.rockdev.outdoor-vector.v1',minimumZoom:6,
    coverage:{type:'MultiPolygon',coordinates:[rectangle([-9.6,36.9,-6.1,42.2]).coordinates,rectangle([-17.5,29.7,-15.7,33.3]).coordinates]}}]} as unknown as RockdevMapCatalog;
  const tilePoint=([longitude,latitude]:number[])=>({x:(longitude!+180)/360*8192,
    y:(1-Math.asinh(Math.tan(latitude!*Math.PI/180))/Math.PI)/2*8192});
  const canonical:ICanonicalTileID={z:0,x:0,y:0,key:'0',equals:id=>id.z===0&&id.x===0&&id.y===0,
    isChildOf:()=>false,toString:()=>'0/0/0',getTilePoint:coordinate=>({x:coordinate.x*8192,y:coordinate.y*8192}),
    url:()=>{throw Error('Geometry-only fixture must not request tiles');}};
  const feature=(type:1|2|3,coordinates:number[][][])=>({type,properties:{},geometry:coordinates.map(line=>line.map(tilePoint))});
  it('excludes a merged road when only one part crosses coverage, retaining roads wholly outside',()=>{
    const filter=featureFilter(outsideOutdoorFilter(catalog));
    expect(filter.needGeometry).toBe(true);
    // A single Protomaps feature can contain both a coastal and inland road.
    const merged=feature(2,[[[-9,39],[-8.5,40]],[[-7,39],[-5,40]]]);
    expect(filter.filter({zoom:10},merged,canonical)).toBe(false);
    expect(filter.filter({zoom:10},feature(2,[[[-5,39],[-4,40]]]),canonical)).toBe(true);
    expect(filter.filter({zoom:10},feature(2,[[[-17,32],[-16,32]]]),canonical)).toBe(false);
    // Both endpoints outside, but the segment traverses the covered area.
    expect(filter.filter({zoom:10},feature(2,[[[-10,39],[-5,39]]]),canonical)).toBe(false);
  });
  it('keeps overview land cover until detail begins, and handles polygon overlap',()=>{
    const filter=featureFilter(outsideOutdoorFilter(catalog,undefined,7));
    const forest=feature(3,[[[-9,39],[-8,39],[-8,40],[-9,40],[-9,39]]]);
    expect(filter.filter({zoom:9},forest,canonical)).toBe(true);
    expect(filter.filter({zoom:10},forest,canonical)).toBe(false);
    const outside=feature(3,[[[-5,39],[-4,39],[-4,40],[-5,40],[-5,39]]]);
    expect(filter.filter({zoom:10},outside,canonical)).toBe(true);
  });
});
describe('actor map preferences',()=>{
  it('preserves empty selections and ordered rapid edits across tabs and clock changes',()=>{
    const storage=memoryStorage(),a=new MapPreferenceQueue(actor,storage),b=new MapPreferenceQueue(actor,storage);
    vi.spyOn(Date,'now').mockReturnValue(100);
    a.change('OUTDOORS',false);b.change('OUTDOORS',true);a.change('OUTDOORS',false);
    expect(a.categories()).toEqual([]);expect(a.pending().map(p=>p.categories.OUTDOORS)).toEqual([false,true,false]);
    expect(new MapPreferenceQueue('22222222-2222-4222-8222-222222222222',storage).categories()).toEqual(['OUTDOORS']);
    expect(()=>a.accept({schemaVersion:1,actorId:crypto.randomUUID(),categories:[]})).toThrow(/different account/);
  });
  it('acks only its own mutation while retaining pending changes over a new server snapshot',()=>{
    const a=new MapPreferenceQueue(actor,memoryStorage());a.change('OUTDOORS',false);a.change('FOOD',true);
    a.accept({schemaVersion:1,actorId:actor,categories:['TRANSPORT']},a.pending()[0]!.mutationId);
    expect(a.categories()).toEqual(['TRANSPORT','FOOD']);expect(a.pending()).toHaveLength(1);
  });
});
describe('bounded navigation work',()=>{
  it('rejects a terminated worker even if the SDK promise never settles',async()=>{
    const controller=new AbortController(),result=abortableNavigation(new Promise(()=>{}),controller.signal);
    controller.abort();await expect(result).rejects.toMatchObject({name:'AbortError'});
  });
  it('bounds streamed responses without trusting content-length',async()=>{
    const response=new Response(new Uint8Array(4*1024**2+1));await expect(boundedRouteBytes(response)).rejects.toThrow(/bound/);
    expect(new TextDecoder().decode(await boundedRouteBytes(new Response('{}')))).toBe('{}');
  });
});
