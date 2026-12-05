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
  state:string;
  provisional:boolean;
  human_ink:boolean;
}
type Binding={photo:NativeSourcePhoto;holder:string;source:string;page:number;routes:Set<string>};
function indexRow<T>(map:Map<string,T[]>,key:string,row:T){
  const rows=map.get(key);
  if(rows)rows.push(row);else map.set(key,[row]);
}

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
  for(const row of imports)indexRow(byPhoto,row.photo_id,row);
  for(const line of lines)indexRow(byDrawing,line.drawing_document_id,line);
  for(const photo of photos){
    if(!photo.source_owned||!photo.drawing_id||photoCounts.get(photo.photo_id)!==1)continue;
    const associated=byPhoto.get(photo.photo_id)??[],active=byDrawing.get(photo.drawing_id)??[];
    if(!associated.length||!active.length||active.some(l=>!l.source_owned||!l.canonical_problem_id))continue;
    const first=associated[0]!;
    if(!first.source_id||!Number.isInteger(first.source_page)||first.source_page<1||!first.boulder_id||
        !associated.every(row=>row.boulder_id===first.boulder_id&&row.source_id===first.source_id&&
          row.source_page===first.source_page&&row.image_sha256===photo.image_sha256&&row.state==='APPLIED'&&row.provisional===false&&!row.human_ink&&
          Boolean(row.line_id)===Boolean(row.source_problem_id)))continue;
    const activeById=new Map(active.map(line=>[line.id,line.canonical_problem_id]));
    const importedLines=new Set<string>();
    if(associated.some(row=>{
      if(!row.line_id)return false; // APPLIED same-scope batch header with no line
      if(activeById.get(row.line_id)!==row.source_problem_id)return true;
      importedLines.add(row.line_id);return false;
    }))continue;
    // A native line with no exact source-import relation (including an
    // independently added line) vetoes suppression of that entire image.
    if(!active.every(line=>importedLines.has(line.id)))continue;
    const routes=new Set(active.map(l=>l.canonical_problem_id!));
    candidates.push({photo,holder:first.boulder_id,source:first.source_id,page:first.source_page,routes});
  }
  const groups=new Map<string,Binding[]>();
  const groupKey=(b:Binding)=>JSON.stringify([b.holder,b.source,b.page,[...b.routes].sort()]);
  for(const binding of candidates){const key=groupKey(binding);const group=groups.get(key);if(group)group.push(binding);else groups.set(key,[binding]);}
  const obsolete=new Set<string>();
  for(const group of groups.values()){
    if(group.length<2)continue;
    const basis=group[0]!;
    const protectedHashes=new Set<string>();
    let approved:Set<string>|undefined;
    let valid=true;
    for(const id of basis.routes){
      const r=byRecord.get(id),climb=r?.climb;
      if(!r||!climb||r.parentId!==ownerPlaceId||r.stage==='ARCHIVED'||!r.sources.some(s=>s.sourceId===basis.source&&s.subjectId)){
        valid=false;break;
      }
      const drawn=new Map<string,string>();
      for(const d of climb.drawings){if(!d.photoSha256){valid=false;break;}drawn.set(d.photoId,d.photoSha256);protectedHashes.add(d.photoSha256);}
      if(!valid)break;
      for(const w of climb.processing??[]){
        if(w.element!=='line'||w.status!=='PENDING')continue;
        if(!w.source?.projectedPhotoSha256){valid=false;break;}
        protectedHashes.add(w.source.projectedPhotoSha256);
        if(w.source.originalPhotoSha256)protectedHashes.add(w.source.originalPhotoSha256);
      }
      if(!valid)break;
      const current=new Set<string>();
      for(const m of r.media){
        if(m.provider!=='CATALOG')continue;
        if(!m.sha256){if(m.kind==='PHOTO'){valid=false;break;}continue;}
        protectedHashes.add(m.sha256);
        if(m.kind==='PHOTO'&&m.status==='READY'&&m.preparation?.sourceId===basis.source&&
            m.preparation.sourcePages.includes(basis.page)&&m.preparation.outputSha256===m.sha256&&
            ['CLEANED','ALREADY_CLEAN'].includes(m.preparation.outcome)&&drawn.get(m.id)===m.sha256)current.add(m.sha256);
      }
      if(!valid)break;
      approved=approved===undefined?current:new Set([...approved].filter(sha=>current.has(sha)));
      if(!approved.size){valid=false;break;}
    }
    if(!valid||!approved?.size)continue;
    const replacements=group.filter(b=>approved!.has(b.photo.image_sha256));
    if(replacements.length!==1)continue;
    // Any actively cited old photo, pending appearance, manual native work
    // or other genuine current view remains in the presentation.
    for(const b of group)if(b!==replacements[0]&&!protectedHashes.has(b.photo.image_sha256))obsolete.add(b.photo.photo_id);
  }
  return obsolete;
}
