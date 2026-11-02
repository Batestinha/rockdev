import {z} from 'zod';
import {LnegUnitSchema,type LnegUnit} from './lneg-coverage.js';
import {ROCKDEV_LITHOLOGY_REFERENCE,classifyLithologyTerms} from './rockdev-geology.js';
import {Sha256Schema,IsoDateTimeSchema} from './common.js';
import type {RockdevGeoJsonArea} from './rockdev-map.js';

export const ROCK_TYPE_TAXONOMY_VERSION='2026-09-29.1';
export const ROCK_TYPES_LAYER_ID='lneg-rock-types';
export interface RockTypeTaxon {id:string;name:string;portuguese:string;children?:readonly RockTypeTaxon[];color?:string;aliases?:readonly string[]}
const members:Record<string,string[]>={
  plutonic:['granite','granodiorite','tonalite','diorite','gabbro','norite','anorthosite','syenite','monzonite','peridotite','dunite','pyroxenite'],
  subvolcanic:['dolerite','aplite','pegmatite'],
  volcanic:['basalt','andesite','dacite','rhyolite','trachyte','phonolite','welded_tuff','tuff','volcanic_breccia','agglomerate','vesicular_lava','obsidian'],
  metamorphic:['quartzite','metasandstone','metagreywacke','gneiss','migmatite','amphibolite','granulite','eclogite','hornfels','schist','phyllite','slate','marble','serpentinite','metaconglomerate','metabreccia'],
  sedimentary:['sandstone','arkose','greywacke','conglomerate','sedimentary_breccia','limestone','dolostone','calcarenite','calcirudite','coquina','travertine','calcareous_tufa','siltstone','mudstone','shale','marl','chalk','chert','ironstone','gypsum','anhydrite','rock_salt','lignite'],
  other:['jasper','vein_quartz','silcrete','ferricrete','calcrete'],
};
const palette=['#b8873e','#a4454b','#b96335','#cf7054','#6668a0','#6b8272'];
function leaves(group:string,color:string):RockTypeTaxon[]{
  return members[group]!.map(id=>{
    const rock=ROCKDEV_LITHOLOGY_REFERENCE.find(r=>r.id===id)!;
    return {id,name:rock.name,portuguese:rock.portuguese,aliases:rock.aliases,color};
  }).sort((a,b)=>a.name.localeCompare(b.name)).map((leaf,i)=>{
    // Stable shades within each family; labels and inspection carry the precise type.
    const rgb=[1,3,5].map(at=>Math.min(255,Math.round(parseInt(color.slice(at,at+2),16)*(0.8+(i%5)*0.1))));
    return {...leaf,color:'#'+rgb.map(v=>v.toString(16).padStart(2,'0')).join('')};
  }).concat([{id:`unspecified_${group}`,name:'Unspecified',portuguese:'Não especificado',aliases:[],color}]);
}
export const ROCK_TYPE_TREE:readonly RockTypeTaxon[]=[
  {id:'sedimentary',name:'Sedimentary',portuguese:'Sedimentares',children:leaves('sedimentary',palette[0]!)},
  {id:'igneous',name:'Igneous',portuguese:'Ígneas / magmáticas',children:[
    {id:'plutonic',name:'Plutonic',portuguese:'Plutónicas',children:leaves('plutonic',palette[1]!)},
    {id:'volcanic',name:'Volcanic',portuguese:'Vulcânicas',children:leaves('volcanic',palette[3]!)},
    {id:'subvolcanic',name:'Subvolcanic / vein rocks',portuguese:'Subvulcânicas / filonianas',children:leaves('subvolcanic',palette[2]!)},
    {id:'unspecified_igneous',name:'Unspecified',portuguese:'Não especificado',color:palette[1]!},
  ]},
  {id:'metamorphic',name:'Metamorphic',portuguese:'Metamórficas',children:leaves('metamorphic',palette[4]!)},
  {id:'other',name:'Other rocks',portuguese:'Outras rochas',children:leaves('other',palette[5]!)},
  {id:'unclassified',name:'Non-rock materials',portuguese:'Materiais não rochosos',color:'#969b99'},
];
export function rockTypeLeaves(taxon:RockTypeTaxon):RockTypeTaxon[]{return taxon.children?taxon.children.flatMap(rockTypeLeaves):[taxon];}
export const ROCK_TYPE_LEAVES=ROCK_TYPE_TREE.flatMap(rockTypeLeaves);
const ids=new Set(ROCK_TYPE_LEAVES.map(leaf=>leaf.id));
export const RockTypeSelectionSchema=z.array(z.string().refine(id=>ids.has(id),'Unknown rock type')).max(96)
  .refine(values=>new Set(values).size===values.length,'Rock types must be unique');
export const DEFAULT_ROCK_TYPE_SELECTION=ROCK_TYPE_LEAVES.filter(leaf=>leaf.id!=='unclassified').map(leaf=>leaf.id);
export function encodeRockTypeSelection(selection:readonly string[]):string {
  const selected=new Set(RockTypeSelectionSchema.parse(selection));let result='';
  for(let i=0;i<ROCK_TYPE_LEAVES.length;i+=4){let nibble=0;for(let j=0;j<4;j++)if(ROCK_TYPE_LEAVES[i+j]&&selected.has(ROCK_TYPE_LEAVES[i+j]!.id))nibble|=1<<j;result+=nibble.toString(16);}
  return result;
}
export function decodeRockTypeSelection(key:string):string[]{
  if(!/^[0-9a-f]+$/u.test(key)||key.length!==Math.ceil(ROCK_TYPE_LEAVES.length/4))throw Error('Invalid rock-type selection');
  const selection=ROCK_TYPE_LEAVES.filter((_,i)=>(parseInt(key[Math.floor(i/4)]!,16)&1<<(i%4))!==0).map(leaf=>leaf.id);
  if(encodeRockTypeSelection(selection)!==key)throw Error('Unknown rock-type selection bits');return selection;
}
export function toggleRockType(selection:readonly string[],taxon:RockTypeTaxon,checked:boolean):string[]{
  const next=new Set(selection);for(const leaf of rockTypeLeaves(taxon))checked?next.add(leaf.id):next.delete(leaf.id);
  return ROCK_TYPE_LEAVES.filter(leaf=>next.has(leaf.id)).map(leaf=>leaf.id);
}
const SPECIFIC_ROCK_TERMS:readonly (readonly [RegExp,string])[]=[
  [/\bort(?:h?o)gn[ea]iss/u,'gneiss'],[/\bmetaquartzovaques?\b/u,'metagreywacke'],[/\bquart?zofilitos?\b/u,'phyllite'],
  [/\bliditos?\b/u,'chert'],[/\b(tufitos?|metatufos?|piroclastos?)\b/u,'tuff'],
];

export function classifyRockTypeUnit(unit:Pick<LnegUnit,'name'|'lithology'>):string[]{
  const text=`${unit.lithology??''};${unit.name}`.normalize('NFKD').replace(/\p{M}/gu,'').toLowerCase();
  // Portuguese and specific terms the lithology reference misses. These are rocks, not
  // superficial material. Listed first: they name the unit's main rock, which sets its colour.
  const specific=SPECIFIC_ROCK_TERMS.filter(([pattern])=>pattern.test(text)).map(([,id])=>id);
  const known=[...new Set([...specific,...classifyLithologyTerms(text).map(rock=>rock.id)])],result=[...known];
  const broad:Record<string,RegExp>={
    plutonic:/\b(plutonic|plutonicas?|intrusive|intrusivas?)\b/u,
    volcanic:/\b(volcanic|vulcanicas?|vulcanitos?)\b/u,
    subvolcanic:/\b(subvolcanic|subvulcanicas?|filoes|filonianas?|porfiros?|metaporfiros?)\b/u,
    igneous:/\b(igneous|igneas?|magmatic|magmaticas?|magmatismo)\b/u,
    metamorphic:/\b(metamorphic|metamorficas?|metavulcanitos?)\b/u,
    sedimentary:/\b(sedimentary|sedimentares?|evaporites?|evaporitos?|psamitos?|pelitos?|turbiditos?)\b/u,
  };
  for(const [group,pattern] of Object.entries(broad))if(pattern.test(text)&&
    !(group==='igneous'?[...members.plutonic!,...members.volcanic!,...members.subvolcanic!]:members[group]!).some(id=>known.includes(id)))result.push(`unspecified_${group}`);
  return result.length?[...new Set(result)]:['unclassified'];
}
export const RockTypeUnitGroupSchema=z.object({units:z.array(LnegUnitSchema).min(1).max(16),
  typeIds:RockTypeSelectionSchema.refine(ids=>ids.length>0),mixed:z.boolean()}).strict();
export type RockTypeUnitGroup=z.infer<typeof RockTypeUnitGroupSchema>;
export const RockTypeTileCoordinateSchema=z.object({z:z.coerce.number().int().min(8).max(15),
  x:z.coerce.number().int().nonnegative(),y:z.coerce.number().int().nonnegative()}).strict()
  .refine(p=>p.x<2**p.z&&p.y<2**p.z,'Tile coordinates exceed the zoom');
export const RockTypeTileV1Schema=z.object({schemaVersion:z.literal(1),contract:z.literal('topomare.rockdev.rock-type-tile.v1'),
  taxonomyVersion:z.literal(ROCK_TYPE_TAXONOMY_VERSION),z:z.number().int().min(8).max(15),x:z.number().int().nonnegative(),y:z.number().int().nonnegative(),
  observedAt:IsoDateTimeSchema,sourceDigest:Sha256Schema,indexPng:z.string().max(2_800_000).regex(/^[A-Za-z0-9+/]+={0,2}$/u),
  dictionary:z.array(RockTypeUnitGroupSchema).max(4096)}).strict()
  .refine(p=>p.x<2**p.z&&p.y<2**p.z,'Tile coordinates exceed the zoom');
export type RockTypeTileV1=z.infer<typeof RockTypeTileV1Schema>;
export interface RockTypeFeature {unit:LnegUnit;geometry:RockdevGeoJsonArea}
// Source geometry belongs to an immutable release. Weak keys let discarded
// windows release these derived values along with their original coordinates.
const geometryBounds=new WeakMap<RockdevGeoJsonArea,{west:number;east:number;south:number;north:number;vertices:number}>();
const polygonBounds=new WeakMap<object,{west:number;east:number;south:number;north:number}>();
const projectedLatitudes=new WeakMap<object,Float64Array>();

/** Shared online/offline scan conversion. Resolve source precedence before coloring. */
export function buildRockTypeIndex(z:number,x:number,y:number,input:readonly RockTypeFeature[]){
  RockTypeTileCoordinateSchema.parse({z,x,y});
  if(input.length>16000)throw Error('Geology feature budget exceeded');
  const n=2**z,west=x/n*360-180,east=(x+1)/n*360-180;
  const latitude=(row:number)=>Math.atan(Math.sinh(Math.PI*(1-2*row/n)))*180/Math.PI;
  const north=latitude(y),south=latitude(y+1),indices=new Uint16Array(256*256),dictionary:RockTypeUnitGroup[]=[];
  const identity=(unit:LnegUnit)=>`${unit.collectionId}:${unit.featureId}`;
  const seen=new Set<string>(),combinations=new Map<string,number>();
  let vertexBudget=0,intersectionBudget=0;
  const features=input.filter(f=>{
    if(seen.has(identity(f.unit)))return false;seen.add(identity(f.unit));
    let bounds=geometryBounds.get(f.geometry);
    if(!bounds){
      const polygons=f.geometry.type==='Polygon'?[f.geometry.coordinates]:f.geometry.coordinates;
      bounds={west:Infinity,south:Infinity,east:-Infinity,north:-Infinity,vertices:0};
      for(const polygon of polygons){
        const part={west:Infinity,south:Infinity,east:-Infinity,north:-Infinity};
        for(const ring of polygon)for(const p of ring){
          if(++bounds.vertices>4_000_000)throw Error('Geology vertex budget exceeded');
          part.west=Math.min(part.west,p[0]!);part.east=Math.max(part.east,p[0]!);
          part.south=Math.min(part.south,p[1]!);part.north=Math.max(part.north,p[1]!);
        }
        polygonBounds.set(polygon,part);
        bounds.west=Math.min(bounds.west,part.west);bounds.east=Math.max(bounds.east,part.east);
        bounds.south=Math.min(bounds.south,part.south);bounds.north=Math.max(bounds.north,part.north);
      }
      geometryBounds.set(f.geometry,bounds);
    }
    vertexBudget+=bounds.vertices;if(vertexBudget>4_000_000)throw Error('Geology vertex budget exceeded');
    return bounds.west<=east&&bounds.east>=west&&bounds.south<=north&&bounds.north>=south;
  }).sort((a,b)=>b.unit.scale-a.unit.scale||identity(a.unit).localeCompare(identity(b.unit)));
  const entry=(units:LnegUnit[])=>{
    const key=units.map(identity).sort().join('|'),hit=combinations.get(key);if(hit)return hit;
    if(dictionary.length>=65535||units.length>16)throw Error('Geology unit dictionary budget exceeded');
    const typeIds=[...new Set(units.flatMap(classifyRockTypeUnit))];
    dictionary.push({units,typeIds,mixed:typeIds.length>1||units.length>1});
    const index=dictionary.length;combinations.set(key,index);return index;
  };
  for(const feature of features){
    let index:number|undefined;
    const polygons=feature.geometry.type==='Polygon'?[feature.geometry.coordinates]:feature.geometry.coordinates;
    // An intersecting unit combination is the same across all its pixels.
    const replacements=new Map<number,number>();
    for(const polygon of polygons){
      const part=polygonBounds.get(polygon)!;
      if(part.west>east||part.east<west||part.south>north||part.north<south)continue;
      const rows:number[][]=Array.from({length:256},()=>[]);
      for(const ring of polygon){
        let projected=projectedLatitudes.get(ring);
        if(!projected){
          projected=Float64Array.from(ring,point=>(1-Math.asinh(Math.tan(Math.max(-85.05112878,Math.min(85.05112878,point[1]!))*Math.PI/180))/Math.PI)/2);
          projectedLatitudes.set(ring,projected);
        }
        for(let i=1;i<ring.length;i++){
        const a=ring[i-1]!,b=ring[i]!;
        const ay=projected[i-1]!*n*256-y*256,by=projected[i]!*n*256-y*256,
          ax=(a[0]!-west)/(east-west)*256,bx=(b[0]!-west)/(east-west)*256;
        const start=Math.max(0,Math.ceil(Math.min(ay,by)-.5)),end=Math.min(256,Math.ceil(Math.max(ay,by)-.5));
        for(let row=start;row<end;row++){
          if(++intersectionBudget>2_000_000)throw Error('Geology scan conversion budget exceeded');
          rows[row]!.push(ax+(row+.5-ay)/(by-ay)*(bx-ax));
        }
        }
      }
      for(let row=0;row<256;row++){
        const cuts=rows[row]!.sort((a,b)=>a-b);
        for(let i=0;i+1<cuts.length;i+=2)for(let col=Math.max(0,Math.ceil(cuts[i]!-.5));col<=Math.min(255,Math.floor(cuts[i+1]!-.5));col++){
          const offset=row*256+col,prior=indices[offset]!,previous=prior?dictionary[prior-1]:undefined;
          let replacement=replacements.get(prior);
          if(replacement===undefined){
            replacement=previous?.units.some(unit=>identity(unit)===identity(feature.unit))?prior:
              previous?.units[0]?.scale===feature.unit.scale?entry([...previous.units,feature.unit]):(index??=entry([feature.unit]));
            replacements.set(prior,replacement);
          }
          indices[offset]=replacement;
        }
      }
    }
  }
  // Coarser units replaced by finer coverage and subpixel polygons do not need
  // dictionary entries in the published tile. Compact only after precedence is
  // resolved; filtering must never expose a coarser unit underneath a fine one.
  const used:RockTypeUnitGroup[]=[],remap=new Map<number,number>();
  for(let i=0;i<indices.length;i++){
    const prior=indices[i]!;if(!prior)continue;
    let next=remap.get(prior);
    if(next===undefined){
      if(used.length>=4096)throw Error('Geology visible unit dictionary budget exceeded');
      used.push(dictionary[prior-1]!);next=used.length;remap.set(prior,next);
    }
    indices[i]=next;
  }
  return {indices,dictionary:used};
}
export function rockTypeIndexPixels(indices:Uint16Array){
  if(indices.length!==65536)throw Error('Geology index must be 256 by 256');
  const pixels=new Uint8Array(65536*4);
  for(let i=0;i<indices.length;i++){pixels[i*4]=indices[i]!&255;pixels[i*4+1]=indices[i]!>>8;pixels[i*4+3]=255;}
  return pixels;
}
export function colorRockTypeIndex(indices:Uint16Array,dictionary:readonly RockTypeUnitGroup[],selection:readonly string[],tileX=0,tileY=0){
  const selected=new Set(RockTypeSelectionSchema.parse(selection)),pixels=new Uint8Array(65536*4);
  const colors=new Map(ROCK_TYPE_LEAVES.map(leaf=>[leaf.id,[1,3,5].map(at=>parseInt(leaf.color!.slice(at,at+2),16))]));
  const matches=dictionary.map(group=>group.typeIds.filter(id=>selected.has(id)).map(id=>colors.get(id)!));
  for(let i=0;i<indices.length;i++){
    const index=indices[i]!;if(!index)continue;
    const group=dictionary[index-1],swatches=matches[index-1];if(!group||!swatches)throw Error('Unbound geology index');
    if(!swatches.length)continue;
    const stripe=Math.floor(((i%256)+tileX*256+Math.floor(i/256)+tileY*256)/4);
    const color=group.mixed&&stripe%3===0?[225,228,225]:swatches[stripe%swatches.length]!;
    pixels.set([...color,255],i*4);
  }
  return pixels;
}
