import type {DrawingRevisionRequest} from '@topomare/rockdev-contracts';
/** Test-only renderer evidence, preserving the request's boulder generation. */
export function numberedPresentation(request:DrawingRevisionRequest,counts:Record<string,number>={}){
 const routes=[...request.activeLines].sort((a,b)=>Number((counts[b.problemId]??0)>0)-Number((counts[a.problemId]??0)>0)||a.stableCode.localeCompare(b.stableCode));
 return request.numbering?{presentation:{schemaVersion:5,policy:'BOULDER_PHOTO_ORDER_V1',numbering:request.numbering,
  palette:['#ff00e3'],defaultColor:'#ff00e3',routes:routes.map((line,index)=>({lineId:line.problemId,number:request.numbering!.offset+index+1,
   labelColor:'#ff00e3',labelDrawn:(counts[line.problemId]??0)>0,startPosition:(counts[line.problemId]??0)>0?[index*10,90]:null}))}}:{};
}
