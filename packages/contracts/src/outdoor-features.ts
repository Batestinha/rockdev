import {outdoorPoiCategory,outdoorPoiIcon,outdoorWayFacts} from './outdoor-presentation.js';

export const OUTDOOR_TAGS=['name','name:pt','ref','ele','highway','surface','tracktype','smoothness','width','incline',
  'sac_scale','via_ferrata_scale','ferrata','assisted_trail','safety_rope','ladder','rungs','stemples','handrail','trail_visibility','access','foot','bicycle','horse','motor_vehicle','bridge','tunnel','layer','ford',
  'natural','landuse','water','waterway','intermittent','seasonal','wetland','tidal','building','building:levels',
  'height','min_height','railway','power','man_made','barrier','boundary','admin_level','protect_class','leisure',
  'addr:housenumber','addr:street','addr:place','addr:city','aeroway','iata','icao','route','network','operator','place','@relation_members','@label_suppressed','amenity','tourism','shop','historic','opening_hours','wheelchair','description','@type','@id'] as const;
export type OutdoorFeatureLayer='roads'|'trails'|'landcover'|'water'|'natural'|'buildings'|'boundaries'|'infrastructure'|'barriers'|'pois'|'label_points'|'label_lines';
export interface OutdoorFeatureClass {layer:OutdoorFeatureLayer;minimumZoom:number;properties:Record<string,string|number|boolean>}

/** Display classification only. No routing permission or analytical eligibility is inferred. */
export function classifyOutdoorFeature(tags:Record<string,unknown>,geometry:'Point'|'LineString'|'MultiLineString'|'Polygon'|'MultiPolygon'):OutdoorFeatureClass[]{
  const p:Record<string,string|number|boolean>={};
  for(const key of OUTDOOR_TAGS){const value=tags[key];if(typeof value==='string'||typeof value==='number'||typeof value==='boolean')p[key]=value;}
  const result:OutdoorFeatureClass[]=[];
  const add=(layer:OutdoorFeatureLayer,minimumZoom:number,extra:Record<string,string|number|boolean>={})=>result.push({layer,minimumZoom,properties:{...p,...extra}});
  const polygon=geometry==='Polygon'||geometry==='MultiPolygon',point=geometry==='Point',line=!polygon&&!point;
  if(line&&p.highway&&!['construction','proposed','abandoned','disused','platform'].includes(String(p.highway))){
    const facts=outdoorWayFacts(p);add(facts.trail?'trails':'roads',facts.trail?10:['motorway','trunk','primary'].includes(facts.highway)?6:8);
  }
  if(polygon){
    if(p.natural==='water'||p.water||p.waterway==='riverbank'||p.landuse==='reservoir')add('water',6);
    else if(p.natural||p.landuse||['park','nature_reserve'].includes(String(p.leisure)))add('landcover',7);
    if(p.building&&p.building!=='no')add('buildings',13);
  }
  if(line){
    if(p.waterway)add('water',['river','canal'].includes(String(p.waterway))?8:12);
    if(p.boundary)add('boundaries',p.boundary==='administrative'?6:9);
    if(p.railway||p.power||['pipeline','embankment','pier','breakwater'].includes(String(p.man_made)))add('infrastructure',11);
    if(['cliff','ridge','arete','gully','earth_bank'].includes(String(p.natural)))add('natural',12);
    if(p.barrier)add('barriers',15);
  }
  if(point){
    if(p.barrier)add('barriers',15);
    const kind=String(p.amenity??p.tourism??p.shop??p.historic??p.natural??p.man_made??
      (['bus_stop','elevator'].includes(String(p.highway))?p.highway:undefined)??
      (['station','halt','tram_stop'].includes(String(p.railway))?p.railway:undefined)??
      (['tower','pole'].includes(String(p.power))?p.power:undefined)??'');
    if(kind){const minimumZoom=['peak','saddle','viewpoint'].includes(kind)?10:['tree','pole','stone'].includes(kind)?16:14;
      add('pois',minimumZoom,{kind,category:outdoorPoiCategory(kind),icon:outdoorPoiIcon(kind),min_zoom:minimumZoom,rank:minimumZoom});}
  }
  return result;
}
