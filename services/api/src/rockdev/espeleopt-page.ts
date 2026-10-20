import {CandidateSourceRecordSchema,type CandidateSourceRecord} from '@topomare/rockdev-contracts';

const CAVE_URL=/^https:\/\/espeleopt\.com\/cave\.php\?id=(\d{1,9})$/u;
const PAGE_LABELS:Record<string,string>={
  Distrito:'District',Concelho:'Municipality',Freguesia:'Parish',Maciço:'Massif','Cota (m)':'Elevation (m)',
  'Desenvolvimento 3D (m)':'Development (m)','Desenvolvimento 2D (m)':'Plan length (m)','Desnível total (m)':'Depth (m)',
  'Desnível positivo (m)':'Positive depth (m)','Desnível negativo (m)':'Negative depth (m)',
  'Origem das coordenadas':'Coordinate source','Dispositivo GPS':'GPS device','Verificação coordenadas':'Coordinate check',
  Autorização:'Permission','Cavidade artificial':'Artificial cave',Acesso:'Access',Descrição:'Description',História:'History',
  Equipagem:'Rigging',Notas:'Notes',
};
const SECTIONS=new Set(['Acesso','Descrição','História','Equipagem','Notas']);
const cache=new Map<string,{expires:number;fields:CandidateSourceRecord['fields']}>();

function visible(value:string) {
  return value.replace(/<script[\s\S]*?<\/script>/giu,'').replace(/<[^>]+>/gu,'')
    .replace(/&nbsp;/gu,' ').replace(/&amp;/gu,'&').replace(/&lt;/gu,'<').replace(/&gt;/gu,'>').replace(/&#(\d+);/gu,(_,code:string)=>String.fromCodePoint(Number(code)))
    .replace(/\s+/gu,' ').trim().slice(0,2000);
}

/** Read the public cave table. The edit forms after the first sign-in button are not part of the record. */
export function parseEspeleoPtCavePage(html:string):CandidateSourceRecord['fields'] {
  const cut=html.search(/requireAuth/u),published=cut>=0?html.slice(0,cut):html;
  const fields:CandidateSourceRecord['fields']=[];
  const add=(label:string,value:string)=>{
    const text=visible(value);if(!label||!text||fields.length>=40)return;
    fields.push({label:PAGE_LABELS[label]??label,value:text});
  };
  for(const match of published.matchAll(/<th>([\s\S]*?)<\/th>\s*<td>([\s\S]*?)<\/td>/gu))add(visible(match[1]??''),match[2]??'');
  for(const match of published.matchAll(/<h2 class="section-title">([\s\S]*?)<\/h2>\s*<p[^>]*>([\s\S]*?)<\/p>/gu)){
    const title=visible(match[1]??'');if(SECTIONS.has(title))add(title,match[2]??'');
  }
  return CandidateSourceRecordSchema.parse({fields}).fields;
}

/** Fetch one published espeleoPT cave page. Any other address is refused. */
export async function readEspeleoPtCaveRecord(recordUrl:string,fetchImpl:typeof fetch=fetch):Promise<CandidateSourceRecord['fields']> {
  const id=CAVE_URL.exec(recordUrl)?.[1];if(!id)return [];
  const hit=cache.get(id);if(hit&&hit.expires>Date.now())return hit.fields;
  const response=await fetchImpl(recordUrl,{signal:AbortSignal.timeout(10_000),redirect:'error',headers:{accept:'text/html','user-agent':'Topomare-Rockdev'}});
  if(!response.ok)throw new Error('espeleoPT record is unavailable');
  const html=await response.text();
  if(html.length>1_000_000)throw new Error('espeleoPT record exceeds its size limit');
  const fields=parseEspeleoPtCavePage(html);
  if(cache.size>400)cache.clear();
  cache.set(id,{expires:Date.now()+6*60*60*1000,fields});
  return fields;
}
