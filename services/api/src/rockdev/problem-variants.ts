import type {DatabasePool} from '../database.js';

type DrawingProblem={id:string;variantOfId?:string|null};
type UndrawnVariant={id:string;name:string;grade:string|null;variantOfId:string};
type Drawing={problems:DrawingProblem[];undrawnVariants?:UndrawnVariant[]};

function drawings(value:unknown,found:Drawing[]=[]):Drawing[]{
  if(Array.isArray(value)){for(const item of value)drawings(item,found);return found;}
  if(!value||typeof value!=='object')return found;
  const drawing=(value as {drawing?:{problems?:unknown}}).drawing;
  if(drawing&&Array.isArray(drawing.problems))found.push(drawing as Drawing);
  for(const child of Object.values(value))if(child&&typeof child==='object')drawings(child,found);
  return found;
}

/** Each topo problem with the main problem it is a variant of, and each drawn main problem's variants that have no
 * drawing of their own (a sit or stand start sharing the line), all read from the owner records in the climbing cache
 * replica (Rockexplorer owns the link; Rockdev keeps no copy). */
export async function withProblemVariants<T>(pool:Pick<DatabasePool,'query'>,media:T):Promise<T>{
  const found=drawings(media),problems=found.flatMap(drawing=>drawing.problems.filter(p=>typeof p?.id==='string'));
  if(!problems.length)return media;
  const ids=[...new Set(problems.map(p=>p.id))];
  const rows=(await pool.query<{id:string;variant_of:string;name:string|null;grade:string|null}>(`SELECT id,record->>'variantOfId' AS variant_of,
      record->>'name' AS name,record#>>'{grade,value}' AS grade FROM rockdev.climbing_cache
    WHERE available AND record->>'kind'='PROBLEM' AND coalesce(record->>'stage','')<>'ARCHIVED'
      AND (id=ANY($1::text[]) AND record->>'variantOfId' IS NOT NULL OR record->>'variantOfId'=ANY($1::text[]))`,[ids])).rows;
  const variantOf=new Map(rows.filter(row=>ids.includes(row.id)).map(row=>[row.id,row.variant_of]));
  for(const problem of problems){const main=variantOf.get(problem.id);if(main)problem.variantOfId=main;}
  for(const drawing of found){
    const listed=new Set(drawing.problems.map(p=>p.id));
    const undrawn=rows.filter(row=>listed.has(row.variant_of)&&!listed.has(row.id)&&row.name)
      .map(row=>({id:row.id,name:row.name!,grade:row.grade,variantOfId:row.variant_of}));
    if(undrawn.length)drawing.undrawnVariants=undrawn;
  }
  return media;
}
