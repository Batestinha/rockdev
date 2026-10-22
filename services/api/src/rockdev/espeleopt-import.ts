import {DOMParser} from '@xmldom/xmldom';
import {CandidateImportRecordSchema,type CandidateImportRecord} from '@topomare/rockdev-contracts';

export const ESPELEO_PT_KML_URL='https://espeleopt.com/data/caves.kml';
export const ESPELEO_PT_MAX_BYTES=16*1024**2;
export const ESPELEO_PT_CANDIDATE_OUTPUT={scope:'DIRECT'} as const;
/** Entrance coordinates are published to five decimals and are not measured outlines. */
const ENTRANCE_UNCERTAINTY_METRES=25;
/** Unexplored prospects rank below documented caves; a low field rating ranks lower still. */
const POTENTIAL_SCORE={alto:-.05,medio:-.1,'médio':-.1,baixo:-.15} as const;

const inPortugal=([lng,lat]:[number,number])=>(lng>=-10&&lng<=-6&&lat>=36.7&&lat<=42.4)||
  (lng>=-17.5&&lng<=-15.5&&lat>=29.3&&lat<=33.3)||(lng>=-31.5&&lng<=-24.5&&lat>=36.5&&lat<=40);

/**
 * Parse the espeleoPT export into direct candidate records. Caves keep their
 * public record link; unexplored "Potencial" sites become lower-ranked leads.
 * Records without usable coordinates are counted and skipped.
 */
export function parseEspeleoPtKml(text:string):{records:CandidateImportRecord[];skipped:number} {
  if(text.length>ESPELEO_PT_MAX_BYTES)throw Error('espeleoPT export exceeds the import bound');
  const document=new DOMParser({onError:(level,message)=>{if(level==='fatalError')throw Error(`espeleoPT export is not valid XML: ${message}`);}})
    .parseFromString(text,'application/xml');
  const records:CandidateImportRecord[]=[];let skipped=0;
  const placemarks=document.getElementsByTagName('Placemark');
  for(let index=0;index<placemarks.length;index++){
    const placemark=placemarks.item(index)!,field=(name:string)=>placemark.getElementsByTagName(name).item(0)?.textContent?.trim()||undefined;
    const type=field('type'),id=field('id_ref'),coordinates=field('coordinates')?.split(',').map(Number);
    if((type!=='cave'&&type!=='hole')||!id||!/^\d{1,9}$/u.test(id)||!coordinates||coordinates.length<2||!coordinates.slice(0,2).every(Number.isFinite)){skipped++;continue;}
    const point:[number,number]=[coordinates[0]!,coordinates[1]!];
    if(!inPortugal(point)){skipped++;continue;}
    const number=(name:string)=>{const value=Number(field(name));return field(name)!==undefined&&Number.isFinite(value)?value:undefined;};
    const details:Record<string,string|number>={};
    let label:string,recordUrl:string|null,scoreAdjustment=0;
    if(type==='cave'){
      label=field('nome')??field('name')??`Cavidade ${id}`;recordUrl=`https://espeleopt.com/cave.php?id=${id}`;
      const development=number('desenv_3d'),drop=number('desnivel_t'),synonyms=field('sinonimia'),source=field('origem_coord');
      if(development!==undefined)details.developmentMetres=development;
      if(drop!==undefined)details.dropMetres=drop;
      if(synonyms)details.alsoKnownAs=synonyms.slice(0,300);
      if(source)details.coordinateSource=source.slice(0,300);
    }else{
      const potential=field('potencial')?.toLowerCase();
      label=field('name')??`Potencial #${id}`;recordUrl=null;
      scoreAdjustment=POTENTIAL_SCORE[potential as keyof typeof POTENTIAL_SCORE]??-.15;
      details.prospect='unexplored';
      if(potential)details.potential=potential.slice(0,40);
      const visited=field('data_campo');if(visited)details.fieldVisit=visited.slice(0,40);
    }
    records.push(CandidateImportRecordSchema.parse({...ESPELEO_PT_CANDIDATE_OUTPUT,recordKey:`${type}:${id}`,location:{type:'Point',coordinates:point},
      footprint:null,uncertaintyMetres:ENTRANCE_UNCERTAINTY_METRES,label:label.slice(0,200),recordUrl,scoreAdjustment,details}));
  }
  const keys=new Set<string>();
  return {records:records.filter(record=>keys.has(record.recordKey)?(skipped++,false):(keys.add(record.recordKey),true)),skipped};
}
