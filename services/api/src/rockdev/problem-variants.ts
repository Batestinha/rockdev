import type {DatabasePool} from '../database.js';

type DrawingProblem={id:string;variantOfId?:string|null};

function drawingProblems(value:unknown,found:DrawingProblem[]=[]):DrawingProblem[]{
  if(Array.isArray(value)){for(const item of value)drawingProblems(item,found);return found;}
  if(!value||typeof value!=='object')return found;
  const drawing=(value as {drawing?:{problems?:unknown}}).drawing;
  if(drawing&&Array.isArray(drawing.problems))
    for(const problem of drawing.problems)if(problem&&typeof (problem as DrawingProblem).id==='string')found.push(problem as DrawingProblem);
  for(const child of Object.values(value))if(child&&typeof child==='object')drawingProblems(child,found);
  return found;
}

/** Each topo problem with the main problem it is a variant of, read from its owner record in the climbing cache
 * replica (Rockexplorer owns the link; Rockdev keeps no copy). */
export async function withProblemVariants<T>(pool:Pick<DatabasePool,'query'>,media:T):Promise<T>{
  const problems=drawingProblems(media);
  if(!problems.length)return media;
  const rows=(await pool.query<{id:string;variant_of:string}>(`SELECT id,record->>'variantOfId' AS variant_of FROM rockdev.climbing_cache
    WHERE id=ANY($1::text[]) AND available AND record->>'variantOfId' IS NOT NULL`,[[...new Set(problems.map(p=>p.id))]])).rows;
  const variants=new Map(rows.map(row=>[row.id,row.variant_of]));
  for(const problem of problems){const main=variants.get(problem.id);if(main)problem.variantOfId=main;}
  return media;
}
