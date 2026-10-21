import {CandidateSourceRecordSchema,type CandidateSourceRecord} from '@topomare/rockdev-contracts';

const CAVE_URL=/^https:\/\/espeleopt\.com\/cave\.php\?id=(\d{1,9})$/u;
const PAGE_LABELS:Record<string,string>={
  Distrito:'District',Concelho:'Municipality',Freguesia:'Parish',Maciço:'Massif','Cota (m)':'Elevation (m)',
  'Desenvolvimento 3D (m)':'Development (m)','Desenvolvimento 2D (m)':'Plan length (m)','Desnível total (m)':'Depth (m)',
  'Desnível positivo (m)':'Positive depth (m)','Desnível negativo (m)':'Negative depth (m)',
  'Origem das coordenadas':'Coordinate source','Dispositivo GPS':'GPS device','Verificação coordenadas':'Coordinate check',
  Autorização:'Permission','Cavidade artificial':'Artificial cave',Acesso:'Access',Descrição:'Description',História:'History',
  Equipagem:'Rigging',Notas:'Notes','Relatório de atividade':'Activity report',Bibliografia:'Bibliography',
};
const SECTIONS=new Set(['Acesso','Descrição','História','Equipagem','Notas']);
const MAX_PHOTOS=24;
const MAX_PHOTO_BYTES=8*1024**2;
const PHOTO_TYPES=new Set(['image/jpeg','image/png','image/webp']);
const cache=new Map<string,{expires:number;record:CandidateSourceRecord}>();

function visible(value:string) {
  return value.replace(/<script[\s\S]*?<\/script>/giu,'').replace(/<[^>]+>/gu,'')
    .replace(/&nbsp;/gu,' ').replace(/&amp;/gu,'&').replace(/&quot;/gu,'"').replace(/&apos;|&#0*39;/gu,"'")
    .replace(/&lt;/gu,'<').replace(/&gt;/gu,'>').replace(/&#x([0-9a-f]+);/giu,(_,code:string)=>String.fromCodePoint(Number.parseInt(code,16)))
    .replace(/&#(\d+);/gu,(_,code:string)=>String.fromCodePoint(Number(code)))
    .replace(/\s+/gu,' ').trim().slice(0,2000);
}

const entrancePhoto=/<img class="entrance-photo" src="(\/fotos_entrada_cavidades\/entrada_(\d{1,9})\.jpg)"/u;
const galleryPhoto=/<a class="thumb-item" href="(\/fotos_cavidades\/foto_(\d{1,9})\.jpg)"[\s\S]*?<\/a>/gu;

/** Published photographs only. Edit forms and any other address are ignored. */
function cavePhotos(html:string):CandidateSourceRecord['photos'] {
  const photos:CandidateSourceRecord['photos']=[];
  const seen=new Set<string>();
  const add=(role:CandidateSourceRecord['photos'][number]['role'],id:string,source:string,caption:string,author?:string)=>{
    const key=`${role}:${id}`;
    if(seen.has(key)||photos.length>=MAX_PHOTOS||source!==photoPath(role,id))return;
    const text=visible(caption);if(!text)return;
    const credit=author?visible(author):'';
    seen.add(key);photos.push({role,id,caption:text.slice(0,300),...(credit?{author:credit.slice(0,200)}:{})});
  };
  const entrance=entrancePhoto.exec(html);
  if(entrance){
    const meta=/<div class="sidebar-photo-meta">([\s\S]*?)<\/div>/u.exec(html)?.[1]??'Foto de entrada';
    add('entrance',entrance[2]??'',entrance[1]??'',meta);
  }
  for(const item of html.matchAll(galleryPhoto)){
    const block=item[0]??'';
    add('gallery',item[2]??'',item[1]??'',/<span class="thumb-desc">([\s\S]*?)<\/span>/u.exec(block)?.[1]??'',
      /<span class="thumb-autor">([\s\S]*?)<\/span>/u.exec(block)?.[1]);
  }
  return photos;
}

/** Read the public cave table. The edit forms after the first sign-in button are not part of the record. */
export function parseEspeleoPtCavePage(html:string):CandidateSourceRecord {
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
  for(const item of published.matchAll(/<li class="log-item">([\s\S]*?)<\/li>/gu)){
    const block=item[1]??'';
    const when=visible(/<div class="log-date">([\s\S]*?)<\/div>/u.exec(block)?.[1]??'');
    const note=visible(/<div class="log-text">([\s\S]*?)<\/div>/u.exec(block)?.[1]??'');
    const value=[when,note].filter(Boolean).join(' — ');
    if(value)add('Relatório de atividade',value);
  }
  for(const row of published.matchAll(/<div class="bib-row-title">([\s\S]*?)<\/div>(?:\s*<div class="bib-row-meta">([\s\S]*?)<\/div>)?/gu)){
    const title=visible(row[1]??''),meta=visible(row[2]??'');
    const value=[title,meta].filter(Boolean).join(' — ');
    if(value)add('Bibliografia',value);
  }
  // Photographs sit in the sidebar after the sign-in buttons, so they are read from the whole page by their own markup.
  return CandidateSourceRecordSchema.parse({fields,photos:cavePhotos(html)});
}

/** Fetch one published espeleoPT cave page. Any other address is refused. */
export async function readEspeleoPtCaveRecord(recordUrl:string,fetchImpl:typeof fetch=fetch):Promise<CandidateSourceRecord> {
  const id=CAVE_URL.exec(recordUrl)?.[1];if(!id)return {fields:[],photos:[]};
  const hit=cache.get(id);if(hit&&hit.expires>Date.now())return hit.record;
  const response=await fetchImpl(recordUrl,{signal:AbortSignal.timeout(10_000),redirect:'error',headers:{accept:'text/html','user-agent':'Topomare-Rockdev'}});
  if(!response.ok)throw new Error('espeleoPT record is unavailable');
  const html=await response.text();
  if(html.length>1_000_000)throw new Error('espeleoPT record exceeds its size limit');
  const record=parseEspeleoPtCavePage(html);
  if(cache.size>400)cache.clear();
  cache.set(id,{expires:Date.now()+6*60*60*1000,record});
  return record;
}

export function photoPath(role:CandidateSourceRecord['photos'][number]['role'],id:string){
  return role==='entrance'?`/fotos_entrada_cavidades/entrada_${id}.jpg`:`/fotos_cavidades/foto_${id}.jpg`;
}

/** Fetch one photograph that the published cave page names. The bytes are returned only. They are not saved as a Rockdev boulder photo. */
export async function readEspeleoPtCavePhoto(recordUrl:string,photo:{role:CandidateSourceRecord['photos'][number]['role'];id:string},fetchImpl:typeof fetch=fetch){
  const record=await readEspeleoPtCaveRecord(recordUrl,fetchImpl);
  if(!record.photos.some(item=>item.role===photo.role&&item.id===photo.id))return null;
  const response=await fetchImpl(`https://espeleopt.com${photoPath(photo.role,photo.id)}`,{signal:AbortSignal.timeout(15_000),redirect:'error',
    headers:{accept:'image/jpeg,image/png,image/webp','user-agent':'Topomare-Rockdev'}});
  if(!response.ok)throw new Error('espeleoPT photo is unavailable');
  const type=(response.headers.get('content-type')??'').split(';')[0]!.trim().toLowerCase();
  if(!PHOTO_TYPES.has(type))throw new Error('espeleoPT photo is not an image');
  const body=Buffer.from(await response.arrayBuffer());
  if(body.byteLength===0||body.byteLength>MAX_PHOTO_BYTES)throw new Error('espeleoPT photo exceeds its size limit');
  const jpeg=type==='image/jpeg'&&body[0]===0xff&&body[1]===0xd8;
  const png=type==='image/png'&&body.subarray(0,8).toString('hex')==='89504e470d0a1a0a';
  const webp=type==='image/webp'&&body.subarray(0,4).toString()==='RIFF'&&body.subarray(8,12).toString()==='WEBP';
  if(!jpeg&&!png&&!webp)throw new Error('espeleoPT photo is not an image');
  return {body,type};
}
