import type {DatabasePool} from '../database.js';

export function mergedContainerNames(groups:readonly {id:string;kind:string;name:string;name_components?:readonly string[]}[]):string[]{
  const seen=new Set<string>(),result:string[]=[];
  for(const group of groups)for(const name of group.name_components?.length?group.name_components:[group.name]){
    // Auto-generated placeholders do not replace meaningful human names.
    if(name.toLowerCase()===`${group.kind.toLowerCase()} ${group.id.slice(0,8)}`)continue;
    const key=name.normalize('NFC').trim();if(!key||seen.has(key))continue;
    seen.add(key);result.push(name);
  }
  return result;
}
export function formatContainerNames(names:readonly string[],language:'en'|'pt'):string{
  return new Intl.ListFormat(language==='pt'?'pt-PT':'en-GB',{style:'long',type:'conjunction'}).format(names);
}

/** Opt-in read presentation. Old clients retain their bounded primary-name wire
 * contract; commands, immutable receipts and stored names are never localized.
 * Only IDs already present in the authorized response may contribute labels. */
export async function localizeContainerNames(pool:Pick<DatabasePool,'query'>,payload:unknown,language:'en'|'pt'){
  const targets=new Map<string,Record<string,unknown>[]>();
  const visit=(value:unknown,depth=0,parentKey='')=>{
    if(!value||typeof value!=='object'||depth>48)return;
    if(Array.isArray(value)){for(const child of value)visit(child,depth+1,parentKey);return;}
    const row=value as Record<string,unknown>;
    const id=typeof row.placeId==='string'?row.placeId:typeof row.nodeId==='string'&&row.nodeId.startsWith('place:')?row.nodeId.slice(6)
      :typeof row.id==='string'&&(['REGION','AREA','SECTOR'].includes(String(row.kind))||['region','area','sector'].includes(parentKey))?row.id:undefined;
    if(id&&/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/iu.test(id)&&typeof row.name==='string'){
      const values=targets.get(id)??[];values.push(row);targets.set(id,values);
    }
    for(const [key,child] of Object.entries(row))visit(child,depth+1,key);
  };
  visit(payload);if(!targets.size)return payload;
  if(targets.size>40000)throw Error('Container name read exceeds its bound');
  const rows=await pool.query<{id:string;name_components:string[]}>(`SELECT id,name_components FROM rockdev.development_place_containers
    WHERE id=ANY($1::uuid[]) AND cardinality(name_components)>0`,[[...targets.keys()]]);
  for(const row of rows.rows){const name=formatContainerNames(row.name_components,language);
    for(const target of targets.get(row.id)??[])target.name=name;}
  return payload;
}
