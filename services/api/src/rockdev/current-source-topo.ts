import type {ClimbingRecord} from '@topomare/rockexplorer/climbing/model';

/** Positive source-import provenance, never a renderer guess about matching images. */
export interface NativeSourcePhoto {
  photo_id:string;
  drawing_id:string|null;
  image_sha256:string;
  source_owned:boolean;
}
export interface NativeSourceLine {
  id:string;
  drawing_document_id:string;
  canonical_problem_id:string|null;
  source_owned:boolean;
}
export interface SourceImportLine {
  photo_id:string;
  boulder_id:string;
  source_id:string;
  source_page:number;
  image_sha256:string;
  line_id:string|null;
  source_problem_id:string|null;
  human_ink:boolean;
}
type Binding={photo:NativeSourcePhoto;holder:string;source:string;page:number;routes:Set<string>};
const sameSet=(a:ReadonlySet<string>,b:ReadonlySet<string>)=>a.size===b.size&&[...a].every(x=>b.has(x));

/** Return only photos whose complete source-managed composition has a positive,
 * independently current substitute. A photo can be a genuine second view, be
 * mixed with manually submitted material, or lack an owner/cache record.
 * Keep those cases. This is a presentation decision, never archive/delete.
 */
export function supersededCanonicalSourcePhotos(photos:readonly NativeSourcePhoto[],lines:readonly NativeSourceLine[],
    imports:readonly SourceImportLine[],problems:readonly ClimbingRecord[],ownerPlaceId:string):Set<string>{
  const candidates:Binding[]=[];
  const byPhoto=new Map<string,SourceImportLine[]>();
  const byDrawing=new Map<string,NativeSourceLine[]>();
  const byRecord=new Map(problems.map(record=>[record.id,record]));
  const photoCounts=new Map<string,number>();
  for(const photo of photos)photoCounts.set(photo.photo_id,(photoCounts.get(photo.photo_id)??0)+1);
  for(const row of imports)byPhoto.set(row.photo_id,[...byPhoto.get(row.photo_id)??[],row]);
  for(const line of lines)byDrawing.set(line.drawing_document_id,[...byDrawing.get(line.drawing_document_id)??[],line]);
  for(const photo of photos){
    if(!photo.source_owned||!photo.drawing_id||photoCounts.get(photo.photo_id)!==1)continue;
    const associated=byPhoto.get(photo.photo_id)??[],active=byDrawing.get(photo.drawing_id)??[];
    if(!associated.length||!active.length||active.some(l=>!l.source_owned||!l.canonical_problem_id))continue;
    const first=associated[0]!;
    if(!first.source_id||!Number.isInteger(first.source_page)||first.source_page<1||!first.boulder_id||
        !associated.every(row=>row.boulder_id===first.boulder_id&&row.source_id===first.source_id&&
          row.source_page===first.source_page&&row.image_sha256===photo.image_sha256&&!row.human_ink))continue;
    const importedLines=new Map(associated.flatMap(row=>row.line_id?[[row.line_id,row.source_problem_id] as const]:[]));
    // A native line with no exact source-import relation (including an
    // independently added line) vetoes suppression of that entire image.
    if(!active.every(line=>importedLines.get(line.id)===line.canonical_problem_id))continue;
    const routes=new Set(active.map(l=>l.canonical_problem_id!));
    candidates.push({photo,holder:first.boulder_id,source:first.source_id,page:first.source_page,routes});
  }
  const groups=new Map<string,Binding[]>();
  const groupKey=(b:Binding)=>JSON.stringify([b.holder,b.source,b.page,[...b.routes].sort()]);
  for(const binding of candidates){const key=groupKey(binding);const group=groups.get(key);if(group)group.push(binding);else groups.set(key,[binding]);}
  const obsolete=new Set<string>();
  for(const old of candidates){
    const replacements=(groups.get(groupKey(old))??[]).filter(next=>next.photo.photo_id!==old.photo.photo_id&&
      next.photo.image_sha256!==old.photo.image_sha256&&next.holder===old.holder&&next.source===old.source&&next.page===old.page&&
      sameSet(next.routes,old.routes)&&[...old.routes].every(id=>{
        const r=byRecord.get(id),climb=r?.climb;
        if(!r||!climb||r.parentId!==ownerPlaceId||r.stage==='ARCHIVED'||!r.sources.some(s=>s.sourceId===old.source&&s.subjectId))return false;
        // Any retained current claim for the old photograph or unscoped
        // pending line keeps its native view; even a shared route can have
        // multiple genuinely independent current angles.
        if(r.media.some(m=>m.provider==='CATALOG'&&m.sha256===old.photo.image_sha256)||
          climb.drawings.some(d=>d.photoSha256===old.photo.image_sha256)||
          climb.processing?.some(w=>w.element==='line'&&w.status==='PENDING'&&
            (!w.source?.projectedPhotoSha256||w.source.projectedPhotoSha256===old.photo.image_sha256||
             w.source.originalPhotoSha256===old.photo.image_sha256)))return false;
        return r.media.some(m=>m.provider==='CATALOG'&&m.kind==='PHOTO'&&m.status==='READY'&&
          m.sha256===next.photo.image_sha256&&m.preparation?.sourceId===old.source&&
          m.preparation.sourcePages.includes(old.page)&&m.preparation.outputSha256===m.sha256&&
          ['CLEANED','ALREADY_CLEAN'].includes(m.preparation.outcome)&&
          climb.drawings.some(d=>d.photoId===m.id&&d.photoSha256===m.sha256));
      }));
    if(replacements.length===1)obsolete.add(old.photo.photo_id);
  }
  return obsolete;
}
