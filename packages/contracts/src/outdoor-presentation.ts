import type {RockdevPoiCategory} from './rockdev-map-preferences.js';

export const OUTDOOR_DIFFICULTIES=[
  {tag:'hiking',grade:1,color:'#d5ad16',label:'T1 · Hiking'},
  {tag:'mountain_hiking',grade:2,color:'#2676c8',label:'T2 · Mountain hiking'},
  {tag:'demanding_mountain_hiking',grade:3,color:'#d44138',label:'T3 · Demanding mountain hiking'},
  {tag:'alpine_hiking',grade:4,color:'#ed7b1a',label:'T4 · Alpine hiking'},
  {tag:'demanding_alpine_hiking',grade:5,color:'#c02672',label:'T5 · Demanding alpine hiking'},
  {tag:'difficult_alpine_hiking',grade:6,color:'#242424',label:'T6 · Difficult alpine hiking'},
] as const;
export const OUTDOOR_NEUTRAL='#826a50';
export const OUTDOOR_VIA_FERRATA={color:'#a344c9',width:3,label:'Via ferrata'} as const;
export const OUTDOOR_OFFICIAL_ROUTE={color:'#0d9488',label:'Official routes'} as const;
const ferrataGrades=Array.from({length:7},(_,grade)=>[String(grade),grade+'+',grade+'-']).flat();
/** Fixed protection alone also occurs on hiking paths. Only explicit ferrata
 * tagging identifies a ferrata; relation membership can include approach paths. */
export function isViaFerrata(p:Record<string,unknown>):boolean {
  return p.highway==='via_ferrata'||p.ferrata==='yes'||
    ferrataGrades.includes(String(p.via_ferrata_scale??''));
}
export function viaFerrataExpression():unknown[]{
  return ['any',['==',['get','highway'],'via_ferrata'],['==',['get','ferrata'],'yes'],
    ['in',['to-string',['coalesce',['get','via_ferrata_scale'],'']],['literal',ferrataGrades]]];
}
export const OUTDOOR_WAY_COLORS={restricted:'#ac7772',paved:'#92928b',unpaved:'#a89275',unknown:'#b8b2a7'} as const;
export const OUTDOOR_ROAD_COLORS={motorway:'#eab47b',trunk:'#f4d399',primary:'#f4d399',secondary:'#fff4d5',other:'#fffdf5'} as const;
export const OUTDOOR_VISIBILITY={clear:[8,2],faint:[2,4],unknown:[6,2,1,2]} as const;
export const OUTDOOR_WAY_ZOOMS={motorway:6,trunk:6,primary:6,secondary:8,tertiary:10,track:11} as const;
export function outdoorWayMinimumZoom(properties:Record<string,unknown>):number {
  return isViaFerrata(properties)||properties.sac_scale?10:OUTDOOR_WAY_ZOOMS[String(properties.highway) as keyof typeof OUTDOOR_WAY_ZOOMS]??12;
}
export function outdoorWayZoomExpression():unknown[]{
  return ['case',['any',viaFerrataExpression(),['has','sac_scale']],10,['match',['get','highway'],...Object.entries(OUTDOOR_WAY_ZOOMS).flat(),12]];
}
/** Native Cesium dash materials use a 16-bit pattern. */
export function outdoorDashMask(pattern:readonly number[]):number {
  const length=pattern.reduce((a,b)=>a+b,0);let mask=0;
  for(let bit=0;bit<16;bit++){
    let position=(bit+.5)/16*length,index=0;
    while(index<pattern.length-1&&position>=pattern[index]!){position-=pattern[index]!;index++;}
    if(index%2===0)mask|=1<<(15-bit);
  }
  return mask;
}
export const OUTDOOR_POI_GROUPS:Record<RockdevPoiCategory,readonly string[]>={
  OUTDOORS:['beach','bare_rock','rock','stone','peak','cave_entrance','viewpoint','waterfall','spring','saddle','cliff','nature_reserve','tree','ridge'],
  TRANSPORT:['parking','bicycle_parking','bus_stop','bus_station','station','halt','ferry_terminal','taxi','airport','aerodrome'],
  FACILITIES:['drinking_water','water_point','toilets','shower','picnic_site','shelter','information','clinic','hospital','pharmacy','police'],
  FOOD:['restaurant','cafe','fast_food','bar','pub','supermarket','convenience','bakery','ice_cream'],
  STAY:['hotel','hostel','guest_house','motel','apartment','camp_site','caravan_site','alpine_hut'],OTHER:[],
};
export function outdoorPoiCategory(kind:string,properties:Record<string,unknown>={}):RockdevPoiCategory {
  if(properties.shop&&properties.shop!=='no'&&!properties.amenity&&!properties.tourism&&!properties.historic&&!properties.natural)return 'FOOD';
  return (Object.entries(OUTDOOR_POI_GROUPS).find(([,kinds])=>kinds.includes(kind))?.[0] as RockdevPoiCategory|undefined)??'OTHER';
}
/** Raw tags take precedence over the archive's precomputed category hint. */
export function outdoorPoiCategoryExpression():unknown[]{
  return ['case',['all',['!=',['coalesce',['get','shop'],''],''],['!=',['get','shop'],'no'],
    ...['amenity','tourism','historic','natural'].map(key=>['==',['coalesce',['get',key],''],''])],'FOOD',
    ['match',['get','kind'],...Object.entries(OUTDOOR_POI_GROUPS).filter(([,kinds])=>kinds.length).flatMap(([category,kinds])=>[[...kinds],category]),'OTHER']];
}
export const OUTDOOR_CATEGORY_COLORS:Record<RockdevPoiCategory,string>={OUTDOORS:'#36734b',TRANSPORT:'#315b9c',FACILITIES:'#237e91',FOOD:'#a85628',STAY:'#795b96',OTHER:'#69655b'};
export const OUTDOOR_PICTOGRAMS={
  mountain:'M3 21L10 6l4 8 3-5 8 12ZM7 13l3 2 3-2',
  water:'M14 3C12 7 6 13 6 18a8 8 0 0 0 16 0c0-5-6-11-8-15Z',
  tree:'M14 3L5 14h5l-6 7h20l-6-7h5ZM14 21v5',
  cave:'M3 23L7 9l7-5 8 7 3 12H3Zm6 0v-8l5-4 5 4v8',
  view:'M2 14s5-8 12-8 12 8 12 8-5 8-12 8S2 14 2 14Zm8 0a4 4 0 1 0 8 0 4 4 0 1 0-8 0',
  parking:'M10 25V4h6a6 6 0 0 1 0 12h-6',
  food:'M6 3v8m4-8v8M3 3v8a4 4 0 0 0 7 0M7 15v11M22 3v23m0-23c-6 3-6 12 0 12',
  bed:'M3 24V6m0 13h22v5m0-5V10H12v9M5 10h5v6H5Z',
  facility:'M14 6v2m0 4v11M4 4h20v22H4Z',
  landmark:'M14 3L3 11h22ZM5 13v10m6-10v10m6-10v10m6-10v10M2 26h24',
  gate:'M4 4v23M24 4v23M4 8h20v12H4m0-12l20 12',
} as const;
export type OutdoorIcon=keyof typeof OUTDOOR_PICTOGRAMS;
export function outdoorPoiIcon(kind:string,properties:Record<string,unknown>={}):OutdoorIcon {
  if(['spring','waterfall','drinking_water','water_point'].includes(kind))return 'water';
  if(kind==='tree')return 'tree';if(kind==='cave_entrance')return 'cave';if(kind==='viewpoint')return 'view';
  if(['gate','lift_gate','kissing_gate','stile','bollard'].includes(kind))return 'gate';
  return {OUTDOORS:'mountain',TRANSPORT:'parking',FACILITIES:'facility',FOOD:'food',STAY:'bed',OTHER:'landmark'}[outdoorPoiCategory(kind,properties)] as OutdoorIcon;
}
export function outdoorPoiSvg(kind:string,properties:Record<string,unknown>={}){return `<svg xmlns="http://www.w3.org/2000/svg" width="32" height="32" viewBox="0 0 32 32"><rect x="1" y="1" width="30" height="30" rx="7" fill="#fffdf7" stroke="${OUTDOOR_CATEGORY_COLORS[outdoorPoiCategory(kind,properties)]}"/><path transform="translate(2 2)" d="${OUTDOOR_PICTOGRAMS[outdoorPoiIcon(kind,properties)]}" fill="none" stroke="${OUTDOOR_CATEGORY_COLORS[outdoorPoiCategory(kind,properties)]}" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg>`;}
const paths=new Set(['path','footway','pedestrian','steps','bridleway','cycleway','track']);
export const OUTDOOR_PAVED_SURFACES=['paved','asphalt','concrete','concrete:lanes','concrete:plates','paving_stones','sett','cobblestone','metal','wood'] as const;
export const OUTDOOR_UNPAVED_SURFACES=['unpaved','gravel','fine_gravel','compacted','ground','dirt','earth','grass','sand','rock','pebblestone','mud','woodchips'] as const;
const paved=new Set<string>(OUTDOOR_PAVED_SURFACES),unpaved=new Set<string>(OUTDOOR_UNPAVED_SURFACES);
export function outdoorWayFacts(p:Record<string,unknown>){
  const highway=String(p.highway??({PATH:'path',TRACK:'track',FOOTWAY:'footway',BRIDLEWAY:'bridleway',STEPS:'steps',UNPAVED_ROAD:'service'}[String(p.trailClass) as 'PATH']??p.kind??''));
  const difficulty=OUTDOOR_DIFFICULTIES.find(d=>d.tag===p.sac_scale);
  const visibility=['excellent','good'].includes(String(p.trail_visibility))?'clear':['intermediate','bad','horrible','no'].includes(String(p.trail_visibility))?'faint':'unknown';
  const surface=paved.has(String(p.surface))?'paved':unpaved.has(String(p.surface))?'unpaved':'unknown';
  const track=/^grade[1-5]$/u.test(String(p.tracktype))?Number(String(p.tracktype).slice(-1)):null;
  const restricted=['private','no'].includes(String(p.access))||['private','no'].includes(String(p.foot))||['PRIVATE','PROHIBITED'].includes(String(p.accessClass));
  const viaFerrata=isViaFerrata(p),trail=viaFerrata||paths.has(highway);
  return {highway,trail,viaFerrata,viaFerrataGrade:viaFerrata?String(p.via_ferrata_scale??''):null,difficulty:difficulty?.grade??null,visibility,surface,track,restricted,
    casing:OUTDOOR_WAY_COLORS[restricted?'restricted':surface],
    color:viaFerrata?OUTDOOR_VIA_FERRATA.color:difficulty?.color??(trail?OUTDOOR_NEUTRAL:OUTDOOR_ROAD_COLORS[highway.replace(/_link$/u,'') as keyof typeof OUTDOOR_ROAD_COLORS]??OUTDOOR_ROAD_COLORS.other),width:viaFerrata?OUTDOOR_VIA_FERRATA.width:['motorway','trunk','primary'].includes(highway)?4:['secondary','tertiary'].includes(highway)?3.5:highway==='track'?3:2.5,
    dash:trail?OUTDOOR_VISIBILITY[visibility]:[1,0] as readonly number[]};
}
/** Original landscape glyphs, in a 20 × 20 viewBox. The map and legend use
 * the same paths; aliases describe mapped cover, never inferred vegetation. */
export const OUTDOOR_LANDSCAPES = [
  {id:'forest',label:'Woodland',kinds:['wood','forest'],color:'#a9cc91',ink:'#41653b',
    path:'M10 18V11M10 14L6 11M10 12L14 9M5 12C1 12 1 7 4 6C3 2 8 1 10 4C13 1 17 3 16 6C20 8 17 13 14 12Z'},
  {id:'scrub',label:'Scrub',kinds:['scrub'],color:'#c2d091',ink:'#64753c',
    path:'M2 15H18M4 15C0 10 4 7 7 10C6 3 14 3 13 10C17 7 20 12 16 15M10 15V10'},
  {id:'grass',label:'Grassland & meadows',kinds:['grassland','meadow','grass','park','village_green','recreation_ground'],color:'#d3e4a0',ink:'#6b863e',
    path:'M3 16H17M6 16Q6 9 2 8M10 16V5M10 10L13 7M14 16Q14 10 18 9'},
  {id:'heath',label:'Heath',kinds:['heath'],color:'#d8bdce',ink:'#956383',
    path:'M4 17H16M10 17V5M10 12L5 8M10 14L15 10M8 4L10 2L12 4L10 6ZM3 7L5 5L7 7L5 9ZM13 9L15 7L17 9L15 11Z'},
  {id:'rock',label:'Bare rock',kinds:['bare_rock'],color:'#c8c5bc',ink:'#797467',
    path:'M2 15L6 6L12 3L18 15ZM6 6L11 9L12 3M11 9L9 15M11 9L18 15'},
  {id:'scree',label:'Scree & shingle',kinds:['scree','shingle'],color:'#d7caba',ink:'#85735e',
    path:'M2 7L5 3L8 8ZM12 10L16 5L18 11ZM5 17L8 12L11 16ZM14 17L16 14L18 18Z'},
  {id:'sand',label:'Sand & beaches',kinds:['sand','beach'],color:'#efd390',ink:'#b18c4c',
    path:'M2 13Q6 8 10 12T18 11M4 5H4.5M13 4H13.5M7 17H7.5M16 16H16.5'},
  {id:'wetland',label:'Wetland',kinds:['wetland'],color:'#a6cbbd',ink:'#4c8b86',
    path:'M1 17H7M12 17H19M3 13H17M7 13V3M7 8L3 5M7 10L10 7M14 13V5M14 9L17 6'},
  {id:'farmland',label:'Farmland & allotments',kinds:['farmland','farm','allotments'],color:'#e5d09a',ink:'#a2894c',
    path:'M3 17V5M9 17V5M15 17V5M3 6L1 3M3 9L5 6M9 6L7 3M9 9L11 6M15 6L13 3M15 9L17 6'},
  {id:'orchard',label:'Orchards',kinds:['orchard'],color:'#bbcf88',ink:'#688440',
    path:'M5 17V12M15 17V12M1 17H9M11 17H19M5 3A4 4 0 1 0 5 11A4 4 0 1 0 5 3M15 3A4 4 0 1 0 15 11A4 4 0 1 0 15 3'},
  {id:'vineyard',label:'Vineyards',kinds:['vineyard'],color:'#c9d295',ink:'#75854b',
    path:'M2 4H18M2 15H18M5 3V17M15 3V17M5 9Q10 2 15 9M8 10A2 2 0 1 0 12 10A2 2 0 1 0 8 10M9 13L10 15L11 13'},
  {id:'fell',label:'Fell',kinds:['fell'],color:'#cfc6a6',ink:'#898064',
    path:'M1 15L5 10L9 15M12 16V10M12 13L16 10M14 6L17 3L19 7'},
  {id:'glacier',label:'Snow & ice',kinds:['glacier'],color:'#d1e8ee',ink:'#72a1b1',
    path:'M10 2V18M3 6L17 14M3 14L17 6M7 4L10 7L13 4M7 16L10 13L13 16'},
] as const;
export const OUTDOOR_LAND_COLORS:Record<string,string>=Object.fromEntries(
  OUTDOOR_LANDSCAPES.flatMap(landscape=>landscape.kinds.map(kind=>[kind,landscape.color])),
);
