import {outdoorPoiCategory,outdoorWayFacts} from './outdoor-presentation.js';
export const OSM_LABEL_SCHEMA='topomare.rockdev.osm-labels.v1';
export const OSM_LABEL_REFERENCE='674f29971997da2a310e935ff5bcfa654881c2c8';
export const OSM_LABEL_LIMIT_3D=250;
export const OSM_LABEL_POLICY_VERSION=2;
export const OSM_LABEL_FONT='Noto Sans Regular';
export const OSM_LABEL_ITALIC_FONT='Noto Sans Italic';
/** Display zooms are independent of the archive's storage ceiling (16). */
export const OSM_LABEL_COVERAGE={
  settlement:{zoom:8,priority:0,color:'#303b32',italic:false},
  water:{zoom:12,priority:20,color:'#276d8c',italic:true},
  peak:{zoom:12,priority:25,color:'#53633d',italic:true},
  road:{zoom:13,priority:30,color:'#4c4a43',italic:false},
  trail:{zoom:14,priority:35,color:'#655744',italic:false},
  route:{zoom:11,priority:38,color:'#66566e',italic:false},
  boundary:{zoom:12,priority:40,color:'#795f7f',italic:true},
  landscape:{zoom:13,priority:50,color:'#41683d',italic:true},
  aviation:{zoom:12,priority:55,color:'#665b74',italic:false},
  poi:{zoom:15,priority:60,color:'#4b5860',italic:false},
  building:{zoom:16,priority:80,color:'#74706b',italic:false},
  address:{zoom:18,priority:90,color:'#74706b',italic:false},
} as const;
export type OsmLabelClass=keyof typeof OSM_LABEL_COVERAGE;
export type OsmLabelProperties=Record<string,string|number|boolean>&{label_id:string;label_class:OsmLabelClass;label_text:string;display_min_zoom:number;display_max_zoom:number;priority:number;label_group:string};
export const OSM_AMENITY_SYMBOLS:Record<string,string>={
  parking:'parking',bicycle_parking:'bicycle',drinking_water:'drinking-water',toilets:'toilet',shower:'water',
  shelter:'shelter',picnic_site:'picnic-site',camp_site:'campsite',caravan_site:'campsite',viewpoint:'viewpoint',
  peak:'mountain',volcano:'volcano',saddle:'mountain',cave_entrance:'entrance',waterfall:'waterfall',spring:'water',
  restaurant:'restaurant',cafe:'cafe',bar:'bar',pub:'beer',fast_food:'fast-food',supermarket:'grocery',
  hotel:'lodging',hostel:'lodging',alpine_hut:'lodging',wilderness_hut:'shelter',hospital:'hospital',
  pharmacy:'pharmacy',fuel:'fuel',bus_stop:'bus',station:'rail',halt:'rail',tram_stop:'rail',
  information:'information',museum:'museum',castle:'castle',place_of_worship:'place-of-worship',
  aerodrome:'airport',helipad:'heliport',school:'school',university:'college',swimming_pool:'swimming',
};
export function osmSourceName(p:Record<string,unknown>):string{
  return String(p.name??'').trim()||String(p['name:pt']??'').trim();
}
export function osmLabelText(p:Record<string,unknown>):string{
  return String(p.label_text??'').trim()||osmSourceName(p);
}
export function osmAmenityKind(p:Record<string,unknown>):string{
  return String(p.amenity??p.tourism??p.shop??p.historic??p.natural??p.aeroway??p.kind_detail??p.kind??p.highway??p.railway??'');
}
/** Semantic scope, independent of the label text and renderer. Administrative
 * area names are distinct from a town/peak/beach that happens to share a name. */
export function osmGeographicScope(p:Record<string,unknown>):'continent'|'country'|'region'|'district'|undefined{
  const place=String(p.place??''),kind=String(p.kind_detail??p.kind??'');
  if(place==='continent'||place==='region'&&!p.admin_level||['continent','macroregion'].includes(kind))return 'continent';
  if(place==='country'||kind==='country'||!place&&p.label_class==='settlement'&&Number(p.display_min_zoom)===3)return 'country';
  if(['state','province'].includes(place)||['region','state','province'].includes(kind)||!place&&p.label_class==='settlement'&&Number(p.display_min_zoom)===5)return 'region';
  if(['county','district'].includes(place)||['county','district','macrocounty','statistical'].includes(kind))return 'district';
  if(p.boundary==='administrative'||p.boundary==='statistical'){
    const level=Number(p.admin_level);
    return level>0&&level<=2?'country':level>0&&level<=4?'region':'district';
  }
}
export function osmGeographicMaximumZoom(p:Record<string,unknown>){
  const scope=osmGeographicScope(p);return scope?({continent:5,country:7,region:10,district:12} as const)[scope]:24;
}
/** Same conditions as osmGeographicScope, expressed for vector-style filters. */
export function osmGeographicMaximumZoomExpression():unknown[]{
  const place=['coalesce',['get','place'],''],kind=['coalesce',['get','kind_detail'],['get','kind'],''];
  return ['case',
    ['any',['==',place,'continent'],['all',['==',place,'region'],['!', ['has','admin_level']]],['in',kind,['literal',['continent','macroregion']]]],5,
    ['any',['==',place,'country'],['==',kind,'country'],['all',['==',place,''],['==',['get','label_class'],'settlement'],['==',['get','display_min_zoom'],3]]],7,
    ['any',['in',place,['literal',['state','province']]],['in',kind,['literal',['region','state','province']]],['all',['==',place,''],['==',['get','label_class'],'settlement'],['==',['get','display_min_zoom'],5]]],10,
    ['any',['in',place,['literal',['county','district']]],['in',kind,['literal',['county','district','macrocounty','statistical']]]],12,
    ['in',['coalesce',['get','boundary'],''],['literal',['administrative','statistical']]],
      ['case',['all',['>', ['to-number',['get','admin_level'],0],0],['<=',['to-number',['get','admin_level'],0],2]],7,
        ['all',['>', ['to-number',['get','admin_level'],0],0],['<=',['to-number',['get','admin_level'],0],4]],10,12],24];
}
export function osmCanonicalLabelIdentity(p:Record<string,unknown>,fallback:string):string{
  const relation=String(p['@relation_id']??'');
  if(/^\d+$/u.test(relation))return 'osm:relation:'+relation;
  const source=String(p.source_id??fallback),match=/^(osm:(?:relation|way|node):\d+)(?::(?:area|line|point|way:.*))?$/u.exec(source);
  return match?.[1]??source;
}
export function osmHistoricalLabelUsable(p:Record<string,unknown>,line:boolean){
  // Legacy relation-member anchors belong to fragments, not the whole area.
  // Keep those fragments out until an immutable display refresh supplies one
  // canonical point. Old non-boundary labels keep their compatibility path.
  return !(line&&(p.label_class==='boundary'||p.boundary||osmGeographicScope(p))&&Number(p.label_policy_version??0)<2);
}
export function classifyOsmLabels(p:Record<string,unknown>,identity:string):OsmLabelProperties[]{
  if(p['@label_suppressed'])return [];
  const name=osmSourceName(p),ref=String(p.ref??'').trim(),kind=osmAmenityKind(p);
  let cls:OsmLabelClass|undefined,minimum:number|undefined,text=name,group='names';
  const poi=Boolean(p.amenity||p.tourism||p.shop||p.historic||OSM_AMENITY_SYMBOLS[kind]);
  if(p.place){cls='settlement';minimum=({continent:0,region:2,country:3,state:5,province:5,county:8,district:8,city:6,town:9,village:12,hamlet:14,suburb:13,neighbourhood:15,locality:16} as Record<string,number>)[String(p.place)]??12;}
  else if(p.natural==='peak'||p.natural==='volcano'||p.natural==='saddle'){
    cls='peak';minimum=p.natural==='saddle'?15:12;const elevation=String(p.ele??'').trim();
    if(/^-?\d+(?:\.\d+)?$/u.test(elevation))text=[name,`${elevation} m`].filter(Boolean).join('\n');
  }
  else if(p.natural==='water'||p.waterway||p.landuse==='reservoir')cls='water';
  else if(p.highway&&!['bus_stop','services','rest_area','elevator','crossing'].includes(String(p.highway))){cls=outdoorWayFacts(p).trail?'trail':'road';group=cls==='trail'?'trails':'roads';text=[name,ref].filter(Boolean).join(' · ');}
  else if(p.route||p.railway&&!['station','halt','tram_stop'].includes(String(p.railway))){cls='route';text=name||ref;if(p.route==='via_ferrata')group='trails';}
  else if(p.boundary){cls='boundary';minimum=({country:3,region:5,district:8,continent:0} as Record<string,number>)[osmGeographicScope(p)??'']??12;}
  else if(p.aeroway){cls='aviation';minimum=({aerodrome:10,runway:14,taxiway:17,helipad:16} as Record<string,number>)[String(p.aeroway)]??15;text=[name,String(p.iata??p.icao??ref).trim()].filter(Boolean).join(' · ');}
  else if(poi){cls='poi';group='pois';}
  else if(p.leisure||p.landuse||p.natural)cls='landscape';
  else if(p.building&&p.building!=='no')cls='building';
  const labels:OsmLabelProperties[]=[];
  const emit=(role:OsmLabelClass,value:string,zoom:number,control:string)=>{
    const policy=OSM_LABEL_COVERAGE[role],category=outdoorPoiCategory(kind,p);
    labels.push({label_id:`${osmCanonicalLabelIdentity(p,identity)}:${role}`,label_class:role,label_text:value,name,ref,
      source_id:osmCanonicalLabelIdentity(p,identity),label_policy_version:OSM_LABEL_POLICY_VERSION,
      ...Object.fromEntries(['@type','@id','@relation_id','highway','via_ferrata_scale','ferrata','place','addr:street','addr:city','aeroway','iata','icao','route','network','operator','boundary','admin_level','water','natural','landuse','leisure','amenity','tourism','shop','building'].filter(key=>p[key]!==undefined).map(key=>[key,String(p[key])])),
      display_min_zoom:zoom,display_max_zoom:osmGeographicMaximumZoom(p),priority:policy.priority,label_group:control,
      kind,category,color:policy.color,italic:policy.italic,
      ...(p.ele!==undefined?{ele:String(p.ele)}:{}),
      ...(role==='poi'&&!value&&OSM_AMENITY_SYMBOLS[kind]?{symbol:OSM_AMENITY_SYMBOLS[kind]}:{})});
  };
  if(cls&&(text||cls==='poi'&&OSM_AMENITY_SYMBOLS[kind]))emit(cls,text,minimum??OSM_LABEL_COVERAGE[cls].zoom,group);
  if(p['addr:housenumber'])emit('address',String(p['addr:housenumber']).trim(),18,'names');
  return labels;
}
export function osmLabelVisible(p:Record<string,unknown>,zoom:number,controls:{names:boolean;pois:boolean;roads?:boolean;trails:boolean;poiCategories:readonly string[]}):boolean{
  if(zoom<Number(p.display_min_zoom??p.min_zoom??0)||zoom>=Math.min(Number(p.display_max_zoom??24),osmGeographicMaximumZoom(p)))return false;
  const group=String(p.label_group??(p.category?'pois':'names')),text=osmLabelText(p);
  if(group==='roads'&&!controls.roads||group==='trails'&&!controls.trails)return false;
  if(group==='pois'&&(!controls.pois||!controls.poiCategories.includes(String(p.category??outdoorPoiCategory(osmAmenityKind(p),p)))))return false;
  return text?controls.names:group==='pois'&&Boolean(p.symbol??OSM_AMENITY_SYMBOLS[osmAmenityKind(p)]);
}
export function osmLabelStyle(p:Record<string,unknown>){return OSM_LABEL_COVERAGE[p.label_class as OsmLabelClass]??OSM_LABEL_COVERAGE.poi;}
